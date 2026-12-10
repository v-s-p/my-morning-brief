// End-to-end test of the SIWC provider against a mock OpenAI server (no real network).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, createSign, createHash } from 'node:crypto';
import { mkdtempSync, statSync, readFileSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import { join } from 'node:path';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
let base, server, state = { codes: new Map(), refresh: 'r1', usedRefresh: new Set(), sawResponsesBody: null };
const sign = (payload) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = enc({ alg: 'RS256', kid: 'k1' }), p = enc(payload);
  return `${h}.${p}.${createSign('RSA-SHA256').update(`${h}.${p}`).sign(privateKey).toString('base64url')}`;
};
const form = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(Object.fromEntries(new URLSearchParams(b)))); });
const json = (res, code, o) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));

before(async () => {
  server = createServer(async (req, res) => {
    const u = new URL(req.url, base);
    if (u.pathname === '/.well-known/openid-configuration') return json(res, 200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, revocation_endpoint: `${base}/revoke` });
    if (u.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
    if (u.pathname === '/authorize') {
      const q = Object.fromEntries(u.searchParams);
      assert.equal(q.code_challenge_method, 'S256'); assert.equal(q.resource, 'https://api.openai.com/v1');
      assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/); assert.match(q.ext_agent_host_id, /^urn:uuid:/);
      assert.ok(q.scope.includes('chatgpt.tokens.use.direct'));
      const first = q.client_id === 'dynamic_agent_client';
      if (first) assert.ok(q.agent_name_hint); else assert.equal(q.agent_name_hint, undefined);
      const code = 'c' + Math.random(); state.codes.set(code, { challenge: q.code_challenge, nonce: q.nonce, redirect: q.redirect_uri });
      const back = new URL(q.redirect_uri); back.search = new URLSearchParams({ code, state: q.state, scope: q.scope, ...(first ? { client_id: 'oaiapp_test' } : {}) });
      res.writeHead(302, { location: back.toString() }).end(); return;
    }
    if (u.pathname === '/token') {
      const f = await form(req);
      assert.equal(f.client_id, 'oaiapp_test'); assert.equal(f.resource, 'https://api.openai.com/v1'); assert.equal(f.scope, undefined);
      if (f.grant_type === 'authorization_code') {
        const c = state.codes.get(f.code); assert.ok(c); assert.equal(c.redirect, f.redirect_uri);
        assert.equal(createHash('sha256').update(f.code_verifier).digest('base64url'), c.challenge);
        const now = Math.floor(Date.now() / 1000);
        state.refresh = 'L' + Math.random().toString(36).slice(2); return json(res, 200, { access_token: 'at-' + Math.random().toString(36).slice(2), refresh_token: state.refresh, token_type: 'Bearer', expires_in: 3600, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
          id_token: sign({ iss: base, aud: 'oaiapp_test', sub: 'user-1', email: 'owner@example.com', nonce: c.nonce, exp: now + 3600, iat: now }) });
      }
      if (f.grant_type === 'refresh_token') {
        if (state.usedRefresh.has(f.refresh_token)) return json(res, 400, { error: 'refresh_token_reused' });
        state.usedRefresh.add(f.refresh_token); state.refresh = 'r' + (state.usedRefresh.size + 1);
        return json(res, 200, { access_token: 'a' + (state.usedRefresh.size + 1), refresh_token: state.refresh, expires_in: 3600, token_type: 'Bearer' });
      }
    }
    if (u.pathname === '/revoke') { await form(req); return res.writeHead(200).end(); }
    if (u.pathname === '/v1/models') return json(res, 200, { models: [{ slug: 'm-hidden', visibility: 'hide' }, { slug: 'gpt-x', display_name: 'GPT X', visibility: 'list' }] });
    if (u.pathname === '/v1/responses') {
      let b = ''; for await (const c of req) b += c; const body = JSON.parse(b); state.sawResponsesBody = body;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'req_1' });
      const out = 'ready';
      for (const part of [out.slice(0, 20), out.slice(20)]) res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: part })}\n\n`);
      res.end(`data: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_1', model: body.model, usage: { input_tokens: 120, output_tokens: 60, total_tokens: 180 } } })}\n\n`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.SIWC_AUTH_BASE = base; process.env.SIWC_ISSUER = base; process.env.SIWC_API_BASE = `${base}/v1`;
  process.env.MMB_HOME = mkdtempSync(join(tmpdir(), 'siwc-'));
});
after(() => server.close());

const follow = async (url) => { const r = await fetch(url, { redirect: 'manual' }); await fetch(r.headers.get('location')); };

test('login: dynamic registration, PKCE, ID token validation, protected storage', async () => {
  const siwc = await import('../src/auth/siwc.mjs');
  const r = await siwc.login({ open: follow, ports: [0], log: () => {} });
  assert.equal(r.client_id, 'oaiapp_test'); assert.equal(r.registered, true);
  const st = siwc.status(); assert.equal(st.signedIn, true); assert.equal(st.email, 'owner@example.com');
  { const rec = siwc.loadRecord(), js = JSON.stringify(st); for (const k of ['access_token', 'refresh_token', 'id_token']) assert.ok(!js.includes(rec[k]), 'status shows no token: ' + k); }
  if (platform() !== 'win32') assert.equal(statSync(st.file).mode & 0o777, 0o600);
  // second login: reauthorize with the saved client_id, same host id
  const r2 = await siwc.login({ open: follow, ports: [0], log: () => {} });
  assert.equal(r2.registered, false); assert.equal(siwc.status().host, st.host);
});

test('model catalog keeps visibility=list only', async () => {
  const siwc = await import('../src/auth/siwc.mjs');
  assert.deepEqual(await siwc.models(), [{ slug: 'gpt-x', display_name: 'GPT X' }]);
});


test('refresh stores the rotated token; a reused token requires sign-in', async () => {
  const siwc = await import('../src/auth/siwc.mjs');
  const r1 = siwc.loadRecord().refresh_token;
  await siwc.refresh('owner', { force: true });
  const r2 = siwc.loadRecord().refresh_token; assert.notEqual(r1, r2);
  state.usedRefresh.add(r2); // as if another process used it
  await assert.rejects(siwc.refresh('owner', { force: true }), siwc.ReloginRequired);
  assert.equal(siwc.loadRecord().refresh_token, null); assert.equal(siwc.loadRecord().client_id, 'oaiapp_test');
});


test('VM handoff: laptop login → handoff → VM import; VM host ID kept, laptop copy dead, VM refreshes itself', async () => {
  const siwc = await import('../src/auth/siwc.mjs');
  const dell = mkdtempSync(join(tmpdir(), 'laptop-')), vm = mkdtempSync(join(tmpdir(), 'vm-'));
  process.env.MMB_HOME = vm; const vmHost = siwc.hostId();
  process.env.MMB_HOME = dell;
  await siwc.login({ open: follow, ports: [0], log: () => {} });
  const dellHost = siwc.status().host, dellRefresh = siwc.loadRecord().refresh_token;
  assert.notEqual(dellHost, vmHost);
  const pkg = siwc.packageSession();
  assert.equal(siwc.loadRecord().refresh_token, dellRefresh, 'packaging alone never deletes laptop tokens');
  assert.ok(!pkg.includes(dellRefresh), 'package is not plain text');
  process.env.MMB_HOME = vm;
  const r = await siwc.importSession(pkg);
  assert.equal(r.host, vmHost); assert.equal(siwc.status().host, vmHost, 'VM host id kept');
  assert.notEqual(siwc.loadRecord().refresh_token, dellRefresh, 'rotated on import');
  if (platform() !== 'win32') { assert.equal(statSync(siwc.status().file).mode & 0o777, 0o600); assert.equal(statSync(join(vm, 'siwc')).mode & 0o777, 0o700); }
  // the laptop's old refresh token no longer works
  const f = await fetch(`${base}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'oaiapp_test', refresh_token: dellRefresh, resource: 'https://api.openai.com/v1' }) });
  assert.equal(f.status, 400);
  // unattended VM: models, inference, keepalive
  assert.equal((await siwc.models())[0].slug, 'gpt-x');
  assert.equal((await siwc.respond({ model: 'gpt-x', input: 'ping' })).requestId, 'req_1');
  assert.deepEqual(await siwc.keepalive(), { refreshed: false });
});

test('malformed package is rejected', async () => {
  const siwc = await import('../src/auth/siwc.mjs');
  await assert.rejects(siwc.importSession('garbage'), /Could not read|Incomplete/);
});

// Regression (OWNER 10 Ara): SSH refused (publickey) but the old handoff had already deleted the laptop tokens.
test('handoff: failed transfer keeps local tokens; only a confirmed import deletes them', async () => {
  const siwc = await import('../src/auth/siwc.mjs');
  const { handoff } = await import('../src/auth/handoff.mjs');
  const dell = mkdtempSync(join(tmpdir(), 'laptop2-')); process.env.MMB_HOME = dell;
  await siwc.login({ open: follow, ports: [0], log: () => {} });
  const rt = siwc.loadRecord().refresh_token;
  const fake = (script) => ({ ssh: process.execPath, sshArgs: ['-e', script, '--'] }); // fake "ssh": node -e <script> -- <to> <cmd>
  const quiet = { to: 'ubuntu@vm', as: 'brief', log: () => {} };
  // 1) SSH refuses before reading stdin
  await assert.rejects(handoff({ ...quiet, ...fake("process.stderr.write('ubuntu@vm: Permission denied (publickey).\\n');process.exit(255)") }), /Permission denied.*kept/s);
  assert.equal(siwc.loadRecord().refresh_token, rt, 'kept after SSH failure');
  // 2) remote import fails
  await assert.rejects(handoff({ ...quiet, ...fake("process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write('ERROR: Incomplete handoff package\\n');process.exit(1)})") }), /kept/);
  assert.equal(siwc.loadRecord().refresh_token, rt, 'kept after import error');
  // 3) exit 0 but no confirmation of THIS package
  await assert.rejects(handoff({ ...quiet, ...fake("process.stdin.resume();process.stdin.on('end',()=>{console.log('MMB_IMPORT_OK 0000000000000000')})") }), /kept/);
  assert.equal(siwc.loadRecord().refresh_token, rt, 'kept without matching confirmation');
  // 4) real confirmation: fingerprint of the received package
  const ok = "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{console.log('MMB_IMPORT_OK '+require('crypto').createHash('sha256').update(s.trim()).digest('hex').slice(0,16))})";
  assert.deepEqual(await handoff({ ...quiet, ...fake(ok) }), { ok: true });
  assert.equal(siwc.loadRecord().refresh_token, null, 'deleted only after confirmed import');
  assert.equal(siwc.loadRecord().client_id, 'oaiapp_test');
});

// Regression (OWNER 10 Ara): "--to" as the first flag was ignored → "handoff needs --to".
test('handoff options: flags parsed in any position, including first', async () => {
  const { handoffOptions } = await import('../src/auth/handoff.mjs');
  assert.deepEqual(handoffOptions(['--to', 'ubuntu@1.2.3.4', '--as', 'brief', '--key', 'D:\\secrets\\k.key']), { to: 'ubuntu@1.2.3.4', as: 'brief', dir: undefined, key: 'D:\\secrets\\k.key' });
  assert.equal(handoffOptions(['--as', 'brief', '--to', 'u@h']).to, 'u@h');
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['src/cli.mjs', 'handoff', '--to', 'u@h'], { encoding: 'utf8', env: { ...process.env, MMB_HOME: mkdtempSync(join(tmpdir(), 'none-')) } });
  assert.doesNotMatch(r.stderr, /needs --to/); assert.match(r.stderr, /No session to hand off/);
});

test('handoff remote command: sudo to the dedicated user when --as is given', async () => {
  const { remoteCommand } = await import('../src/auth/handoff.mjs');
  assert.equal(remoteCommand({ as: 'brief' }), "sudo -u brief -H bash -lc 'cd ~/my-morning-brief && node src/cli.mjs import'");
  assert.equal(remoteCommand({}), "bash -lc 'cd ~/my-morning-brief && node src/cli.mjs import'");
});
