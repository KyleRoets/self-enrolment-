import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import {
  handleLogin, validateLaunch, issueSession, requireSession, jwks,
  developerKeyJson, handleDynamicRegistration, escape, ICON_PATH_64,
} from './lti.js';
import { canvas } from './canvas.js';

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// Canvas renders the tool in an iframe, so allow framing by the Canvas origin only.
app.use((_req, res, next) => {
  const frameAncestors = config.mock ? "'self'" : `'self' ${config.canvas.baseUrl} https://*.instructure.com`;
  res.set('Content-Security-Policy', `frame-ancestors ${frameAncestors}`);
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

const publicDir = path.join(config.root, 'public');
app.use(express.static(publicDir, { index: false }));
const catalogueTemplate = fs.readFileSync(path.join(publicDir, 'catalogue.html'), 'utf8');

function renderCatalogue(res, session, learner) {
  res.type('html').send(
    catalogueTemplate
      .replaceAll('{{TITLE}}', escape(config.toolTitle))
      .replace('{{SESSION}}', escape(session))
      .replace('{{LEARNER}}', escape(learner))
      .replace('{{MOCK}}', config.mock ? 'true' : 'false'),
  );
}

/* ---------------- LTI endpoints ---------------- */
app.all('/lti/login', handleLogin);

app.post('/lti/launch', async (req, res) => {
  try {
    const ctx = await validateLaunch(req.body);
    renderCatalogue(res, await issueSession(ctx), ctx.name);
  } catch (err) {
    console.warn('[launch]', err.message);
    res.status(401).type('html').send(`<p style="font-family:system-ui;padding:24px">Launch failed: ${escape(err.message)}</p>`);
  }
});

app.get('/.well-known/jwks.json', jwks);
app.get('/lti/config.json', (_req, res) => res.json(developerKeyJson()));
app.get('/lti/register', handleDynamicRegistration);

/* ---------------- Catalogue API ---------------- */
app.get('/api/courses', requireSession, async (req, res) => {
  try {
    const [courses, enrolled] = await Promise.all([
      canvas.listSelfEnrolCourses(),
      canvas.enrolledCourseIds(req.learner.canvasUserId),
    ]);
    res.json({
      learner: req.learner.name,
      courses: courses.map((c) => ({ ...c, enrolled: enrolled.has(c.id) })),
    });
  } catch (err) {
    console.error('[courses]', err.message);
    res.status(502).json({ error: 'Could not load courses from Canvas.' });
  }
});

// Course card images. No session needed (an <img> can't send one), but only courses that are
// in the self-enrol catalogue are served, so this can't be used to read other Canvas files.
app.get('/api/courses/:id/image', async (req, res) => {
  const courseId = Number(req.params.id);
  if (!Number.isInteger(courseId) || courseId <= 0) return res.sendStatus(400);
  try {
    const img = await canvas.courseImage(courseId);
    if (!img) return res.sendStatus(404);
    res.set({
      'Content-Type': img.type,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    });
    res.send(img.buf);
  } catch (err) {
    console.warn('[image]', err.message);
    res.sendStatus(502);
  }
});

app.post('/api/courses/:id/enrol', requireSession, async (req, res) => {
  const courseId = Number(req.params.id);
  if (!Number.isInteger(courseId) || courseId <= 0) return res.status(400).json({ error: 'Invalid course' });
  try {
    const enrolled = await canvas.enrolledCourseIds(req.learner.canvasUserId);
    if (enrolled.has(courseId)) return res.json({ ok: true, alreadyEnrolled: true });
    const result = await canvas.enrol(req.learner.canvasUserId, courseId);
    console.log(`[enrol] user ${req.learner.canvasUserId} -> course ${courseId}`);
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[enrol]', err.message);
    res.status(err.status === 403 ? 403 : 502).json({
      error: err.status === 403 ? err.message : 'Canvas could not complete the enrolment. Please try again.',
    });
  }
});

/* ---------------- Local demo (MOCK_CANVAS=true only) ---------------- */
if (config.mock) {
  app.get('/', (_req, res) => res.redirect('/dev/launch'));
  // Preview of the global-nav icon in a Canvas-style menu (demo only)
  app.get('/dev/nav-icon', (_req, res) => {
    const item = (label, d, active) => `<div class="i${active ? ' a' : ''}"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="${d}"/></svg><span>${label}</span></div>`;
    const cal = 'M10 12H54V54H10ZM14 24V50H50V24ZM20 30H28V36H20ZM36 30H44V36H36Z';
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Nav icon</title><style>
body{margin:0;font-family:Lato,system-ui,sans-serif;background:#f5f5f5}nav{width:84px;background:#394B58;min-height:100vh;padding-top:8px}
.i{display:flex;flex-direction:column;align-items:center;color:#fff;padding:10px 0;font-size:12px;text-align:center}.i svg{width:26px;height:26px;fill:currentColor;margin-bottom:4px}
.a{background:#fff;color:#0374B5}</style><nav>${item('Calendar', cal)}${item('Course<br>Catalogue', ICON_PATH_64)}${item('Course<br>Catalogue', ICON_PATH_64, true)}</nav>`);
  });
  app.get('/dev/launch', async (req, res) => {
    const ctx = { canvasUserId: String(req.query.user || '1001'), name: String(req.query.name || 'Thandi Learner') };
    renderCatalogue(res, await issueSession(ctx), ctx.name);
  });
}

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.listen(config.port, () => {
  console.log(`${config.toolTitle} listening on :${config.port}${config.mock ? ' (MOCK MODE: open /dev/launch)' : ''}`);
  console.log(`  Developer key JSON:   ${config.toolUrl}/lti/config.json`);
  console.log(`  Dynamic registration: ${config.toolUrl}/lti/register`);
});
