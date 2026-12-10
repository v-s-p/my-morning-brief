// Sign in with ChatGPT (SIWC) provider — official token-sharing flow, direct Responses API.
// Docs: https://developers.openai.com/siwc/token-sharing-open-source
// Authentication + inference only. No news logic here.
// No dependencies: Node 20+ (fetch, crypto, http).
//
// Rules (from the docs):
// - First registration: client_id=dynamic_agent_client + agent_name_hint + ext_agent_host_id; the issued client_id is saved.
// - Redirect URI http://127.0.0.1:<port>/auth/callback (not localhost); the listener starts before the browser opens.
// - PKCE S256, fresh state and nonce on every attempt.
// - ID token: signature (JWKS), iss, aud=client_id, exp, nonce. Plan permission is checked in the token response scope.
// - Credentials live outside the repository, atomic writes, 0600. Never logged.
// - Refresh: grant_type=refresh_token, saved client_id, resource; no scope. Refresh tokens rotate; refreshes are serialized per session (lock file).
// - Inference: store:false, stream:true, input array; only response.completed means success.

import { createHash, randomBytes, randomUUID, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, openSync, closeSync, unlinkSync, statSync, appendFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

export const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const RESOURCE = 'https://api.openai.com/v1';
const AGENT_NAME = 'My Morning Brief';

// Tests point these at a mock server; never set them in real use.
const AUTH_BASE = () => process.env.SIWC_AUTH_BASE || 'https://auth.openai.com';
const API_BASE = () => process.env.SIWC_API_BASE || 'https://api.openai.com/v1';
const ISSUER = () => process.env.SIWC_ISSUER || 'https://auth.openai.com';

export function configDir() {
  if (process.env.MMB_HOME) return process.env.MMB_HOME;
  if (platform() === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'my-morning-brief');
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'my-morning-brief');
}
const siwcDir = () => join(configDir(), 'siwc');
const recordPath = (label) => join(siwcDir(), `${label}.json`);

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64url(randomBytes(32));
export function pkcePair() {
  const verifier = random();
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

function writeSecret(path, obj) {
  mkdirSync(siwcDir(), { recursive: true, mode: 0o700 });
  if (platform() !== 'win32') { chmodSync(configDir(), 0o700); chmodSync(siwcDir(), 0o700); } // tighten if created earlier with wider permissions
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  renameSync(tmp, path); // atomik
}
export function loadRecord(label = 'owner') {
  const p = recordPath(label);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

/** Persistent ext_agent_host_id (urn:uuid) for this machine. An opaque label, not a credential. */
export function hostId() {
  const p = join(configDir(), 'host.json');
  if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8')).ext_agent_host_id;
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const id = `urn:uuid:${randomUUID()}`;
  writeFileSync(p, JSON.stringify({ ext_agent_host_id: id, created_at: new Date().toISOString() }, null, 2), { mode: 0o600 });
  return id;
}

let discoveryCache = null;
async function discovery() {
  if (discoveryCache) return discoveryCache;
  const r = await fetch(`${AUTH_BASE()}/.well-known/openid-configuration`);
  if (!r.ok) throw new Error(`Could not load OpenID configuration (${r.status})`);
  return (discoveryCache = await r.json());
}
async function jwks() {
  const d = await discovery();
  const r = await fetch(d.jwks_uri);
  if (!r.ok) throw new Error(`Could not load JWKS (${r.status})`);
  return (await r.json()).keys || [];
}

/** Validate an ID token: signature + iss + aud + exp + nonce. Returns the payload. */
export async function validateIdToken(idToken, { clientId, nonce, allowExpired = false }) {
  const [h, p, s] = String(idToken).split('.');
  if (!h || !p || !s) throw new Error('Malformed ID token');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (header.alg !== 'RS256') throw new Error(`Unexpected signing algorithm: ${header.alg}`);
  const jwk = (await jwks()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('ID token key not found in JWKS');
  const ok = cryptoVerify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('Invalid ID token signature');
  if (payload.iss !== ISSUER()) throw new Error('ID token issuer mismatch');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(clientId)) throw new Error('ID token audience does not match the issued client_id');
  if (!allowExpired && !(payload.exp * 1000 > Date.now())) throw new Error('ID token expired');
  if (nonce !== undefined && payload.nonce !== nonce) throw new Error('ID token nonce mismatch');
  if (!payload.sub) throw new Error('ID token has no subject');
  return payload;
}

function openBrowser(url) {
  const cmd = platform() === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]] : platform() === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, windowsVerbatimArguments: platform() === 'win32' }).unref(); } catch { /* the address was already printed */ }
}

async function listen(ports) {
  for (const port of ports) {
    const server = createServer();
    const ok = await new Promise((res) => { server.once('error', () => res(false)); server.listen(port, '127.0.0.1', () => res(true)); });
    if (ok) return { server, port: server.address().port };
  }
  throw new Error(`Could not open a callback port: ${ports.join(', ')}`);
}

/**
 * Browser sign-in. First time: dynamic registration. Later: reauthorization with the saved client_id.
 * opts.open: browser opener (replaceable in tests). opts.ports: callback ports.
 */
export async function login({ label = 'owner', open = openBrowser, ports = [1455, 54321], log = console.log, timeoutMs = 5 * 60_000 } = {}) {
  const existing = loadRecord(label);
  const host = hostId();
  const { verifier, challenge } = pkcePair();
  const state = random(), nonce = random();
  const { server, port } = await listen(ports);
  const redirectUri = `http://127.0.0.1:${port}/auth/callback`;
  const reauth = Boolean(existing?.client_id);
  const q = new URLSearchParams({
    response_type: 'code', client_id: reauth ? existing.client_id : 'dynamic_agent_client', redirect_uri: redirectUri,
    scope: SCOPES, resource: RESOURCE, state, nonce, code_challenge_method: 'S256', code_challenge: challenge, ext_agent_host_id: host,
  });
  if (!reauth) q.set('agent_name_hint', AGENT_NAME);
  else if (existing.email) q.set('login_hint', existing.email);
  const d = await discovery().catch(() => null);
  const authUrl = `${d?.authorization_endpoint || `${AUTH_BASE()}/api/accounts/authorize`}?${q}`;

  const callback = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { server.close(); reject(new Error('Sign-in timed out')); }, timeoutMs);
    server.on('request', (req, res) => {
      const u = new URL(req.url, redirectUri);
      if (u.pathname !== '/auth/callback') { res.writeHead(404).end(); return; }
      const p = Object.fromEntries(u.searchParams);
      const done = (msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<p style="font:16px system-ui">${msg}</p>`); clearTimeout(timer); server.close(); };
      if (p.state !== state) { done('Invalid request (state).'); reject(new Error('State mismatch — sign-in rejected')); return; }
      if (p.error) { done('Sign-in cancelled.'); reject(new Error(`Authorization denied: ${p.error}`)); return; }
      done('My Morning Brief: signed in. You can close this tab.');
      resolve(p);
    });
  });
  log(`Opening ChatGPT sign-in in your browser. If it does not open, paste this address into a browser:\n${authUrl}\n`);
  open(authUrl);
  const cb = await callback;

  const clientId = cb.client_id || (reauth ? existing.client_id : null);
  if (!clientId) throw new Error('Registration incomplete: no client_id in the callback');
  if (reauth && cb.client_id && cb.client_id !== existing.client_id) throw new Error('Callback client_id does not match the saved one — rejected');

  const tokenRes = await fetch(d?.token_endpoint || `${AUTH_BASE()}/api/accounts/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: cb.code, code_verifier: verifier, redirect_uri: redirectUri, resource: RESOURCE }),
  });
  const tok = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok) throw new Error(`Code exchange failed: ${tok.error || tokenRes.status}`);

  const scopes = String(tok.scope || cb.scope || '').split(/\s+/).filter(Boolean);
  if (!scopes.includes('chatgpt.tokens.use.direct')) throw new Error('ChatGPT plan usage permission (chatgpt.tokens.use.direct) was not granted');
  const claims = await validateIdToken(tok.id_token, { clientId, nonce });
  if (existing?.subject && existing.subject !== claims.sub) throw new Error('Signed in with a different account; saved identity left unchanged');

  const record = {
    email: claims.email ?? existing?.email ?? null, issuer: claims.iss, subject: claims.sub, client_id: clientId, ext_agent_host_id: host,
    id_token: tok.id_token, access_token: tok.access_token, refresh_token: tok.refresh_token, token_type: tok.token_type || 'Bearer',
    expires_in: tok.expires_in, scopes, saved_at: new Date().toISOString(),
  };
  writeSecret(recordPath(label), record);
  return { email: record.email, client_id: clientId, scopes, registered: !reauth };
}

// Refreshes for one session are serialized with a lock file (stale lock dropped after 60 s).
async function withLock(label, fn) {
  const lock = `${recordPath(label)}.lock`;
  mkdirSync(siwcDir(), { recursive: true, mode: 0o700 });
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx')); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 60_000) { unlinkSync(lock); continue; } } catch { continue; }
      if (i > 300) throw new Error('Could not acquire refresh lock');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try { return await fn(); } finally { try { unlinkSync(lock); } catch {} }
}

export class ReloginRequired extends Error {}

export async function refresh(label = 'owner', { force = false } = {}) {
  return withLock(label, async () => {
    const rec = loadRecord(label);
    if (!rec?.refresh_token) throw new ReloginRequired('Not signed in — run login first');
    // Another process may have refreshed while we waited for the lock.
    if (!force && !nearExpiry(rec)) return rec;
    const d = await discovery().catch(() => null);
    const r = await fetch(d?.token_endpoint || `${AUTH_BASE()}/api/accounts/oauth/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: rec.client_id, refresh_token: rec.refresh_token, resource: RESOURCE }),
    });
    const tok = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (['invalid_grant', 'refresh_token_reused'].includes(tok.error)) {
        writeSecret(recordPath(label), { ...rec, access_token: null, refresh_token: null, id_token: rec.id_token, saved_at: new Date().toISOString() });
        throw new ReloginRequired(`Refresh token unusable (${tok.error}) — sign in again`);
      }
      throw new Error(`Refresh failed: ${tok.error || r.status}`);
    }
    const next = {
      ...rec, access_token: tok.access_token, refresh_token: tok.refresh_token || rec.refresh_token, expires_in: tok.expires_in,
      scopes: tok.scope ? String(tok.scope).split(/\s+/).filter(Boolean) : rec.scopes, id_token: tok.id_token || rec.id_token, saved_at: new Date().toISOString(),
    };
    writeSecret(recordPath(label), next);
    return next;
  });
}

function nearExpiry(rec) {
  const exp = Date.parse(rec.saved_at) + Number(rec.expires_in || 0) * 1000;
  return !rec.access_token || !Number.isFinite(exp) || exp - Date.now() < 5 * 60_000;
}
async function accessToken(label) {
  let rec = loadRecord(label);
  if (!rec) throw new ReloginRequired('Not signed in — run login first');
  if (nearExpiry(rec)) rec = await refresh(label);
  return rec.access_token;
}

async function api(label, path, init = {}, retried = false) {
  const res = await fetch(`${API_BASE()}${path}`, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${await accessToken(label)}` } });
  if (res.status === 401 && !retried) { await refresh(label, { force: true }); return api(label, path, init, true); }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const code = body?.error?.code || body?.error?.type || body?.error || res.status;
    const err = new Error(`${path} → ${res.status} ${code}${res.headers.get('x-request-id') ? ` (istek ${res.headers.get('x-request-id')})` : ''}`);
    err.status = res.status; err.code = code; throw err;
  }
  return res;
}

/** Models visible to the account (visibility=list), server order preserved. */
export async function models(label = 'owner') {
  const j = await (await api(label, '/models')).json();
  return (j.models || j.data || []).filter((m) => (m.visibility ?? 'list') === 'list').map((m) => ({ slug: m.slug || m.id, display_name: m.display_name || m.slug || m.id }));
}

/** Process the SSE stream until response.completed. Returns { text, usage, id, model, requestId, ms }. */
export async function respond({ model, instructions, input, label = 'owner', extra = {} }) {
  const t0 = Date.now();
  const body = { model, store: false, stream: true, input: Array.isArray(input) ? input : [{ role: 'user', content: String(input) }], ...extra };
  if (instructions) body.instructions = instructions;
  const res = await api(label, '/responses', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body) });
  const requestId = res.headers.get('x-request-id');
  let text = '', completed = null, buf = '';
  const dec = new TextDecoder();
  const handle = (ev) => {
    if (ev.type === 'response.output_text.delta') text += ev.delta;
    else if (ev.type === 'response.completed') completed = ev.response;
    else if (['response.failed', 'response.incomplete', 'error'].includes(ev.type)) {
      const e = ev.response?.error || ev.error || ev.response?.incomplete_details || {};
      const err = new Error(`Inference ${ev.type}: ${e.code || e.reason || e.message || 'unknown'}`); err.code = e.code || e.reason; throw err;
    }
  };
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (data && data !== '[DONE]') handle(JSON.parse(data));
    }
  }
  if (!completed) throw new Error('Stream ended without response.completed — treated as failure');
  const out = { text, usage: completed.usage ?? null, id: completed.id ?? null, model: completed.model ?? model, requestId, ms: Date.now() - t0 };
  recordUsage(out);
  return out;
}

// Local usage log: counts and timing only, never tokens.
function recordUsage({ usage, model, ms, requestId }) {
  try {
    mkdirSync(configDir(), { recursive: true, mode: 0o700 });
    appendFileSync(join(configDir(), 'siwc-usage.jsonl'), JSON.stringify({ at: new Date().toISOString(), model, ms, requestId, usage }) + '\n');
  } catch {}
}

/** Logout: revoke the refresh token and delete tokens; client_id and host ID are kept (per the docs). */
export async function logout(label = 'owner') {
  const rec = loadRecord(label);
  if (!rec?.refresh_token) return { revoked: false, reason: 'oturum yok' };
  const d = await discovery();
  const r = await fetch(d.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: rec.refresh_token, token_type_hint: 'refresh_token', client_id: rec.client_id }) });
  if (!r.ok) throw new Error(`Revocation failed (${r.status}) — tokens kept`);
  writeSecret(recordPath(label), { ...rec, access_token: null, refresh_token: null, saved_at: new Date().toISOString() });
  return { revoked: true };
}

// ---- Self-hosted VM handoff — https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms
// Docs: sign in on a local computer, move the protected credential file to the VM over SSH, keep the VM's host ID,
// and let the VM own later refreshes. After handoff the local tokens are deleted so the laptop never refreshes
// (not revoked: revoking would also kill the session now owned by the VM).

/** Build a handoff package (base64). Local tokens are NOT touched here: they are deleted only after the VM confirms import. */
export function packageSession(label = 'owner') {
  const rec = loadRecord(label);
  if (!rec?.refresh_token) throw new ReloginRequired('No session to hand off — run login first');
  const { ext_agent_host_id, ...portable } = rec;
  return Buffer.from(JSON.stringify({ v: 1, exported_at: new Date().toISOString(), record: portable })).toString('base64');
}
/** Proof that a VM imported exactly this package (printed by `import`, checked by `handoff`). */
export const packageFingerprint = (pkg) => createHash('sha256').update(String(pkg).trim()).digest('hex').slice(0, 16);
/** Delete local tokens after a confirmed handoff (not revoked: that would end the VM's session too). */
export function forgetLocalTokens(label = 'owner') {
  const rec = loadRecord(label); if (!rec) return;
  writeSecret(recordPath(label), { ...rec, access_token: null, refresh_token: null, handed_off_at: new Date().toISOString(), saved_at: new Date().toISOString() });
}

/** Import a handoff package: keep this machine's host ID, verify the ID token signature/aud, refresh immediately (the session now belongs here). */
export async function importSession(pkgText, label = 'owner') {
  let pkg;
  try { pkg = JSON.parse(Buffer.from(String(pkgText).trim(), 'base64').toString('utf8')); } catch { throw new Error('Could not read handoff package'); }
  const rec = pkg?.record;
  if (pkg?.v !== 1 || !rec?.client_id || !rec?.refresh_token || !rec?.id_token) throw new Error('Incomplete handoff package');
  if (!Array.isArray(rec.scopes) || !rec.scopes.includes('chatgpt.tokens.use.direct')) throw new Error('Package lacks plan usage permission');
  const claims = await validateIdToken(rec.id_token, { clientId: rec.client_id, allowExpired: true });
  if (claims.sub !== rec.subject) throw new Error('Package identity does not match its ID token');
  const existing = loadRecord(label);
  if (existing?.subject && existing.subject !== rec.subject) throw new Error('A different account is saved on this machine — not overwritten');
  const host = hostId(); // the VM's own ID; a copied laptop ID is never written
  writeSecret(recordPath(label), { ...rec, ext_agent_host_id: host, imported_at: new Date().toISOString(), saved_at: new Date().toISOString(), expires_in: 0 });
  await refresh(label, { force: true }); // rotation: any leftover laptop copy becomes invalid
  return { email: rec.email, client_id: rec.client_id, host, fingerprint: packageFingerprint(pkgText) };
}

/** Unattended maintenance: refresh tokens live 30 days; refresh if older than 3 days or close to expiry. */
export async function keepalive(label = 'owner') {
  const rec = loadRecord(label);
  if (!rec?.refresh_token) throw new ReloginRequired('Not signed in');
  const age = Date.now() - Date.parse(rec.saved_at);
  if (age > 3 * 86400_000 || nearExpiry(rec)) { await refresh(label, { force: true }); return { refreshed: true }; }
  return { refreshed: false };
}

/** Status summary without any tokens. */
export function status(label = 'owner') {
  const rec = loadRecord(label);
  if (!rec) return { signedIn: false, host: existsSync(join(configDir(), 'host.json')) ? hostId() : null };
  const exp = Date.parse(rec.saved_at) + Number(rec.expires_in || 0) * 1000;
  return { signedIn: Boolean(rec.refresh_token), email: rec.email, client_id: rec.client_id, host: rec.ext_agent_host_id, scopes: rec.scopes,
    access_expires_at: Number.isFinite(exp) ? new Date(exp).toISOString() : null, file: recordPath(label) };
}
