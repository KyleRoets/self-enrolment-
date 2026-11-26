import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import {
  handleLogin, validateLaunch, issueSession, requireSession, jwks,
  developerKeyJson, handleDynamicRegistration, escape,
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
