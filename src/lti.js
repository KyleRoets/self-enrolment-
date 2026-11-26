// LTI 1.3 / LTI Advantage plumbing for Canvas:
//   - OIDC third-party login initiation
//   - id_token launch validation
//   - Tool JWKS
//   - Canvas Developer Key JSON (manual install)
//   - LTI Dynamic Registration (one-click install from Canvas)
import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { getToolKey, findPlatform, saveRegistration, useNonce } from './store.js';

const LTI = 'https://purl.imsglobal.org/spec/lti/claim';
const secret = new TextEncoder().encode(config.sessionSecret);
const jwksCache = new Map();
const remoteJwks = (url) => {
  if (!jwksCache.has(url)) jwksCache.set(url, createRemoteJWKSet(new URL(url)));
  return jwksCache.get(url);
};

export const urls = {
  login: () => `${config.toolUrl}/lti/login`,
  launch: () => `${config.toolUrl}/lti/launch`,
  jwks: () => `${config.toolUrl}/.well-known/jwks.json`,
  icon: () => `${config.toolUrl}/icon.svg`,
};

// Open-book icon on a 64x64 grid. Canvas draws this path inline in the global navigation,
// at the menu's own size and colour (white), like its built-in items. Inner shapes wind the
// opposite way to the outer ones so they render as holes with the default fill rule.
export const ICON_PATH_64 = [
  'M4 12H27Q32 12 32 17V55Q32 50 27 50H4Z', //        left page (outer)
  'M8 16V46H28V18Q28 16 26 16Z', //                  left page (hole)
  'M60 12H37Q32 12 32 17V55Q32 50 37 50H60Z', //     right page (outer)
  'M56 16V46H36V18Q36 16 38 16Z', //                 right page (hole)
  'M41 24H51V28H41Z', //                             text line
  'M41 32H51V36H41Z', //                             text line
].join('');

// Variables Canvas substitutes into the launch. $Canvas.user.id is the key one:
// it is the Canvas user ID of whoever is logged in, so the enrolment lands on their account.
const customFields = {
  canvas_user_id: '$Canvas.user.id',
  canvas_user_login_id: '$Canvas.user.loginId',
  canvas_root_account_id: '$Canvas.root_account.id',
  canvas_api_domain: '$Canvas.api.domain',
};

/* ------------------------------------------------------------------ */
/* Canvas Developer Key JSON (Admin > Developer Keys > + LTI Key > Paste JSON) */
/* ------------------------------------------------------------------ */
export function developerKeyJson() {
  return {
    title: config.toolTitle,
    description: 'Browse courses that allow self-enrolment and enrol yourself in one click.',
    oidc_initiation_url: urls.login(),
    target_link_uri: urls.launch(),
    public_jwk_url: urls.jwks(),
    scopes: [],
    custom_fields: customFields,
    extensions: [
      {
        platform: 'canvas.instructure.com',
        privacy_level: 'public',
        domain: new URL(config.toolUrl).host,
        tool_id: 'self-enrol-course-catalogue',
        settings: {
          placements: [
            {
              placement: 'global_navigation',
              message_type: 'LtiResourceLinkRequest',
              target_link_uri: urls.launch(),
              text: config.toolTitle,
              icon_url: urls.icon(),
              icon_svg_path_64: ICON_PATH_64,
              // 'default' keeps Canvas chrome around the tool (iframe in the content area)
              display_type: 'default',
              enabled: true,
            },
          ],
        },
      },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* OIDC login initiation (step 1 of the launch)                        */
/* ------------------------------------------------------------------ */
export async function handleLogin(req, res) {
  const p = { ...req.query, ...req.body };
  const platform = findPlatform(p.iss, p.client_id);
  if (!platform) return res.status(400).send(`Unknown LTI platform/client: ${escape(p.iss)} / ${escape(p.client_id)}`);

  const nonce = randomBytes(16).toString('hex');
  // Stateless signed state: works inside Canvas' iframe where 3rd-party cookies are blocked.
  const state = await new SignJWT({ nonce, iss: p.iss, cid: platform.clientId, tl: p.target_link_uri })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('10m')
    .sign(secret);

  const auth = new URL(platform.authEndpoint);
  Object.entries({
    scope: 'openid',
    response_type: 'id_token',
    response_mode: 'form_post',
    prompt: 'none',
    client_id: platform.clientId,
    redirect_uri: urls.launch(),
    login_hint: p.login_hint,
    state,
    nonce,
    ...(p.lti_message_hint ? { lti_message_hint: p.lti_message_hint } : {}),
  }).forEach(([k, v]) => auth.searchParams.set(k, v));
  res.redirect(302, auth.toString());
}

/* ------------------------------------------------------------------ */
/* Launch (step 2): validate id_token and return the launch context    */
/* ------------------------------------------------------------------ */
export async function validateLaunch(body) {
  if (!body.id_token || !body.state) throw new Error('Missing id_token or state');

  const { payload: st } = await jwtVerify(body.state, secret).catch(() => {
    throw new Error('Launch state is invalid or expired. Please click the menu item again.');
  });
  const platform = findPlatform(st.iss, st.cid);
  if (!platform) throw new Error('Unknown platform');

  const { payload: t } = await jwtVerify(body.id_token, remoteJwks(platform.jwksUrl), {
    issuer: platform.issuer,
    audience: platform.clientId,
    algorithms: ['RS256'],
  });

  if (t.nonce !== st.nonce || !useNonce(t.nonce)) throw new Error('Nonce mismatch or replayed launch');
  if (t[`${LTI}/version`] !== '1.3.0') throw new Error('Unsupported LTI version');
  if (t[`${LTI}/message_type`] !== 'LtiResourceLinkRequest') throw new Error('Unsupported message type');

  const deploymentId = t[`${LTI}/deployment_id`];
  const allowed = config.platform.deploymentIds;
  if (allowed.length && !allowed.includes(deploymentId)) throw new Error('Deployment not allowed');

  const custom = t[`${LTI}/custom`] || {};
  const canvasUserId = String(custom.canvas_user_id || '');
  if (!/^\d+$/.test(canvasUserId)) {
    throw new Error('Canvas did not send $Canvas.user.id. Check the custom_fields and privacy level (public) on the developer key.');
  }

  return {
    canvasUserId,
    name: t.name || [t.given_name, t.family_name].filter(Boolean).join(' ') || 'Learner',
    email: t.email || null,
    roles: t[`${LTI}/roles`] || [],
    issuer: t.iss,
    clientId: platform.clientId,
    deploymentId,
    locale: t.locale || 'en',
  };
}

/* ------------------------------------------------------------------ */
/* Catalogue session (short-lived bearer token handed to the page)     */
/* ------------------------------------------------------------------ */
export function issueSession(ctx) {
  return new SignJWT({ name: ctx.name, iss_p: ctx.issuer, dep: ctx.deploymentId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(ctx.canvasUserId)
    .setIssuedAt()
    .setExpirationTime('2h')
    .sign(secret);
}

export async function requireSession(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    req.learner = { canvasUserId: payload.sub, name: payload.name };
    next();
  } catch {
    res.status(401).json({ error: 'Your session has expired. Click the Course Catalogue menu item again.' });
  }
}

/* ------------------------------------------------------------------ */
/* JWKS                                                                */
/* ------------------------------------------------------------------ */
export async function jwks(_req, res) {
  const { publicJwk } = await getToolKey();
  res.json({ keys: [publicJwk] });
}

/* ------------------------------------------------------------------ */
/* LTI Dynamic Registration (IMS spec, supported by Canvas)            */
/* Admin > Developer Keys > + LTI Registration > paste {TOOL_URL}/lti/register */
/* ------------------------------------------------------------------ */
export async function handleDynamicRegistration(req, res) {
  const { openid_configuration, registration_token } = req.query;
  if (!openid_configuration) return res.status(400).send('Missing openid_configuration');

  try {
    const oc = await fetchJson(openid_configuration, {
      headers: registration_token ? { Authorization: `Bearer ${registration_token}` } : {},
    });

    const body = {
      application_type: 'web',
      client_name: config.toolTitle,
      logo_uri: urls.icon(),
      grant_types: ['client_credentials', 'implicit'],
      response_types: ['id_token'],
      initiate_login_uri: urls.login(),
      redirect_uris: [urls.launch()],
      jwks_uri: urls.jwks(),
      token_endpoint_auth_method: 'private_key_jwt',
      scope: '',
      'https://purl.imsglobal.org/spec/lti-tool-configuration': {
        domain: new URL(config.toolUrl).host,
        description: 'Browse courses that allow self-enrolment and enrol yourself.',
        target_link_uri: urls.launch(),
        custom_parameters: customFields,
        claims: ['iss', 'sub', 'name', 'given_name', 'family_name', 'email', 'locale'],
        messages: [
          {
            type: 'LtiResourceLinkRequest',
            target_link_uri: urls.launch(),
            label: config.toolTitle,
            icon_uri: urls.icon(),
            placements: ['global_navigation'],
            'https://canvas.instructure.com/lti/display_type': 'default',
          },
        ],
        'https://canvas.instructure.com/lti/privacy_level': 'public',
      },
    };

    const reg = await fetchJson(oc.registration_endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(registration_token ? { Authorization: `Bearer ${registration_token}` } : {}),
      },
      body: JSON.stringify(body),
    });

    saveRegistration({
      issuer: oc.issuer,
      clientId: reg.client_id,
      authEndpoint: oc.authorization_endpoint,
      jwksUrl: oc.jwks_uri,
      tokenEndpoint: oc.token_endpoint,
      deploymentId: reg['https://purl.imsglobal.org/spec/lti-tool-configuration']?.deployment_id || null,
    });

    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Registered</title>
<body style="font-family:Lato,system-ui,sans-serif;padding:24px;color:#273540">
<h2>${escape(config.toolTitle)} registered</h2>
<p>Client ID <code>${escape(reg.client_id)}</code>. In Canvas, switch the new key <b>On</b> to finish.</p>
<script>(window.opener || window.parent).postMessage({ subject: 'org.imsglobal.lti.close' }, '*');</script>`);
  } catch (err) {
    console.error('[dynamic-registration]', err);
    res.status(500).type('text').send(`Registration failed: ${err.message}`);
  }
}

async function fetchJson(url, opts = {}) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${opts.method || 'GET'} ${url} -> ${r.status} ${await r.text()}`);
  return r.json();
}

export function escape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
