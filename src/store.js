// Tiny JSON-file store for tool keys and LTI registrations.
// Swap for Postgres/Redis if you run more than one instance.
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPair, exportJWK, importJWK } from 'jose';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
const file = (name) => path.join(config.dataDir, name);
const read = (name, d) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), 'utf8')) : d);
const write = (name, v) => fs.writeFileSync(file(name), JSON.stringify(v, null, 2), { mode: 0o600 });

/* ---------- Tool signing key (RS256) ---------- */
let keyCache;
export async function getToolKey() {
  if (keyCache) return keyCache;
  let stored = read('tool-key.json', null);
  if (!stored) {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
    const kid = randomUUID();
    stored = {
      kid,
      publicJwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' },
      privateJwk: { ...(await exportJWK(privateKey)), kid, alg: 'RS256' },
    };
    write('tool-key.json', stored);
  }
  keyCache = { ...stored, privateKey: await importJWK(stored.privateJwk, 'RS256') };
  return keyCache;
}

/* ---------- Platform registrations ---------- */
// Each: { issuer, clientId, authEndpoint, jwksUrl, tokenEndpoint, deploymentId?, registeredAt }
export function listRegistrations() {
  return read('registrations.json', []);
}
export function saveRegistration(reg) {
  const regs = listRegistrations().filter((r) => !(r.issuer === reg.issuer && r.clientId === reg.clientId));
  regs.push({ ...reg, registeredAt: new Date().toISOString() });
  write('registrations.json', regs);
}

/** Find platform settings for an issuer + client id (dynamic registrations first, then env). */
export function findPlatform(issuer, clientId) {
  const reg = listRegistrations().find((r) => r.issuer === issuer && (!clientId || r.clientId === clientId));
  if (reg) return reg;
  const p = config.platform;
  if (issuer === p.issuer && (!clientId || p.clientIds.includes(clientId))) {
    return { issuer: p.issuer, clientId: clientId || p.clientIds[0], authEndpoint: p.authEndpoint, jwksUrl: p.jwksUrl };
  }
  return null;
}

/* ---------- One-time nonces (replay protection) ---------- */
const nonces = new Map();
export function useNonce(nonce, ttlMs = 10 * 60 * 1000) {
  const now = Date.now();
  for (const [k, exp] of nonces) if (exp < now) nonces.delete(k);
  if (nonces.has(nonce)) return false;
  nonces.set(nonce, now + ttlMs);
  return true;
}
