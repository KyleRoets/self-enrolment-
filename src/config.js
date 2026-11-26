import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no extra dependency)
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = (k, d = '') => (process.env[k] ?? d).trim();
const bool = (k, d = false) => /^(1|true|yes)$/i.test(env(k, String(d)));
const list = (k) => env(k).split(',').map((s) => s.trim()).filter(Boolean);

const port = Number(env('PORT', '3000'));
const canvasBase = env('CANVAS_BASE_URL', 'https://canvas.example.com').replace(/\/$/, '');

export const config = {
  root: ROOT,
  dataDir: path.join(ROOT, 'data'),
  port,
  // TOOL_URL wins; otherwise use the public URL the host provides (Render sets RENDER_EXTERNAL_URL).
  toolUrl: (env('TOOL_URL') || env('RENDER_EXTERNAL_URL') || `http://localhost:${port}`).replace(/\/+$/, ''),
  toolTitle: env('TOOL_TITLE', 'Course Catalogue'),
  sessionSecret: env('SESSION_SECRET', ''),
  mock: bool('MOCK_CANVAS'),

  canvas: {
    baseUrl: canvasBase,
    accountId: env('CANVAS_ACCOUNT_ID', '1'),
    token: env('CANVAS_API_TOKEN'),
  },

  platform: {
    issuer: env('LTI_PLATFORM_ISS', 'https://canvas.instructure.com'),
    authEndpoint: env('LTI_AUTH_ENDPOINT') || `${canvasBase}/api/lti/authorize_redirect`,
    jwksUrl: env('LTI_JWKS_URL') || `${canvasBase}/api/lti/security/jwks`,
    clientIds: list('LTI_CLIENT_ID'),
    deploymentIds: list('LTI_DEPLOYMENT_IDS'),
  },

  cacheMinutes: Number(env('CATALOGUE_CACHE_MINUTES', '10')),
  hideConcluded: bool('HIDE_CONCLUDED', true),
  // Extra term names to hide on cards (Canvas' default term in your language)
  hideTermNames: list('HIDE_TERM_NAMES'),
  addToFavourites: bool('ADD_TO_FAVOURITES'),
  notifyOnEnrol: bool('NOTIFY_ON_ENROL'),
};

if (!config.sessionSecret) {
  if (!config.mock) {
    console.error('SESSION_SECRET is required. Set it in .env');
    process.exit(1);
  }
  config.sessionSecret = 'mock-mode-only-secret-do-not-use-in-production';
}
if (!config.mock && !config.toolUrl.startsWith('https://')) {
  console.warn(`[warn] Tool URL is ${config.toolUrl}. Canvas needs a public https:// address: set TOOL_URL.`);
}
if (!config.mock && !config.canvas.token) {
  console.warn('[warn] CANVAS_API_TOKEN is empty: catalogue and enrolment calls will fail.');
}
