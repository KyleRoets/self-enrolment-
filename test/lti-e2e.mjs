// End-to-end LTI test against a fake Canvas platform. Run: npm test
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import http from 'node:http';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
http.createServer((q, r) => { r.setHeader('content-type','application/json'); r.end(JSON.stringify({ keys: [jwk] })); }).listen(4555);
const T = 'http://localhost:3101';
const ok = (c, m) => console.log(c ? 'PASS' : 'FAIL', m);
await new Promise(r => setTimeout(r, 1500));

// 1. OIDC login
const login = await fetch(`${T}/lti/login?iss=https://canvas.instructure.com&client_id=10000000000001&login_hint=abc&target_link_uri=${T}/lti/launch&lti_message_hint=xyz`, { redirect: 'manual' });
const loc = new URL(login.headers.get('location'));
ok(login.status === 302 && loc.pathname === '/api/lti/authorize_redirect' && loc.searchParams.get('prompt') === 'none', 'login redirects to Canvas authorize_redirect');
const state = loc.searchParams.get('state'), nonce = loc.searchParams.get('nonce');

const L = 'https://purl.imsglobal.org/spec/lti/claim';
const token = (extra = {}) => new SignJWT({
  nonce, name: 'Sipho Student',
  [`${L}/version`]: '1.3.0', [`${L}/message_type`]: 'LtiResourceLinkRequest',
  [`${L}/deployment_id`]: '1:abc', [`${L}/roles`]: ['http://purl.imsglobal.org/vocab/lis/v2/institution/person#Student'],
  [`${L}/custom`]: { canvas_user_id: '2002' }, ...extra,
}).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://canvas.instructure.com')
  .setAudience('10000000000001').setSubject('uuid-1').setIssuedAt().setExpirationTime('5m').sign(privateKey);

// 2. Launch
const post = (id_token, st = state) => fetch(`${T}/lti/launch`, { method: 'POST', body: new URLSearchParams({ id_token, state: st }) });
const launch = await post(await token());
const html = await launch.text();
const session = html.match(/name="session" content="([^"]+)"/)?.[1];
ok(launch.status === 200 && session && html.includes('Sipho Student'), 'valid launch renders catalogue with session');
const replay = await post(await token());
ok(replay.status === 401, 'replayed nonce rejected');
const forged = await post(await new SignJWT({ nonce }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode('x')), state);
ok(forged.status === 401, 'forged id_token rejected');

// 3. API
const api = (p, o = {}) => fetch(T + p, { ...o, headers: { Authorization: `Bearer ${session}` } });
const list = await (await api('/api/courses')).json();
ok(list.courses.length === 7 && !list.courses.some(c => c.id === 108), 'lists only self-enrol courses (restricted one hidden)');
ok((await api('/api/courses/108/enrol', { method: 'POST' })).status === 403, 'enrolling in non-self-enrol course refused');
const e = await (await api('/api/courses/102/enrol', { method: 'POST' })).json();
ok(e.ok, 'enrol succeeds');
const after = await (await api('/api/courses')).json();
ok(after.courses.find(c => c.id === 102).enrolled, 'course now shows as enrolled for user 2002');
ok((await fetch(`${T}/api/courses`)).status === 401, 'no session -> 401');
const cfg = await (await fetch(`${T}/lti/config.json`)).json();
ok(cfg.extensions[0].settings.placements[0].placement === 'global_navigation', 'developer key JSON has global_navigation placement');
const jw = await (await fetch(`${T}/.well-known/jwks.json`)).json();
ok(jw.keys[0].kty === 'RSA' && !jw.keys[0].d, 'JWKS publishes public key only');
const place = cfg.extensions[0].settings.placements[0];
ok(/^M[\d\sMHVQZ.]+Z$/.test(place.icon_svg_path_64 || ''), 'global nav has an inline 64px SVG icon path');
const img = await fetch(`${T}/api/courses/101/image`);
ok(img.status === 200 && img.headers.get('content-type').startsWith('image/'), 'course image served for a catalogue course');
ok((await fetch(`${T}/api/courses/108/image`)).status === 404, 'no image served for a course outside the catalogue');
ok(list.courses.find(c => c.id === 101).image === '/api/courses/101/image', 'card image points at the tool, not Canvas');
process.exit(0);
