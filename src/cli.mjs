#!/usr/bin/env node
// My Morning Brief — command line.
//   init                 create your config (in your config folder, never in the repo)
//   login                sign in with ChatGPT in the browser
//   status | logout      session summary (no tokens) | revoke and delete tokens
//   models | ping        list models available to your account | one tiny request
//   fetch                read feeds and show today's ranked candidates (no AI call)
//   brief [--force]      make today's briefing (Markdown + HTML); once per day
//   schedule             print the daily schedule setup for this machine
//   usage                local usage log (token counts only)
//   talk [--say]         talk with your narrator about today's briefing (type; --say reads aloud locally)
//   mcp                  read-only editorial tools over MCP (stdio) for any MCP client
// Self-hosted VM:
//   [VM]     host                    show the VM's persistent host ID
//   [laptop] handoff --to user@vm [--as brief] [--key path] [--dir ~/my-morning-brief]
//            sends the session over ssh; local tokens are deleted only after the VM confirms the import
//   [VM]     keepalive               refresh when needed (for a timer)
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform } from 'node:os';
import * as siwc from './auth/siwc.mjs';
import { fetchAll } from './news/rss.mjs';
import { rank } from './news/select.mjs';
import { makeBrief } from './brief/run.mjs';
import { loadConfig, initConfig, configPath } from './config.mjs';

const [, , cmd = 'help', ...args] = process.argv;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pickModel = async (c) => c.model || (await siwc.models())[0]?.slug || (() => { throw new Error('No models listed for this account'); })();

function scheduleText(cfg) {
  const [h, m] = cfg.schedule.split(':');
  if (platform() === 'win32') return `Windows (run once in PowerShell):
schtasks /Create /SC DAILY /ST ${cfg.schedule} /TN "MyMorningBrief" /TR "\\"${process.execPath}\\" \\"${join(root, 'src', 'cli.mjs')}\\" brief" /F`;
  return `Linux (systemd user timer):
mkdir -p ~/.config/systemd/user
cp ${join(root, 'ops/systemd')}/my-morning-brief*.{service,timer} ~/.config/systemd/user/
sed -i 's|^OnCalendar=.*|OnCalendar=*-*-* ${h}:${m}:00${cfg.timezone ? ' ' + cfg.timezone : ''}|' ~/.config/systemd/user/my-morning-brief.timer
sed -i 's|^WorkingDirectory=.*|WorkingDirectory=${root}|' ~/.config/systemd/user/my-morning-brief*.service
systemctl --user daemon-reload
systemctl --user enable --now my-morning-brief.timer my-morning-brief-keepalive.timer
loginctl enable-linger "$USER"   # run even when you are not logged in`;
}

try {
  if (cmd === 'init') { const r = initConfig(); console.log(r.created ? `Created ${r.path} — edit it, then run: node src/cli.mjs login` : `Config already exists: ${r.path}`); }
  else if (cmd === 'login') { const r = await siwc.login(); console.log(`Signed in: ${r.email ?? '(no email)'} · ${r.registered ? 'new registration' : 'reauthorized'}`); }
  else if (cmd === 'status') console.log(JSON.stringify({ ...siwc.status(), config: configPath() }, null, 2));
  else if (cmd === 'logout') console.log(JSON.stringify(await siwc.logout()));
  else if (cmd === 'models') for (const m of await siwc.models()) console.log(`${m.slug}\t${m.display_name}`);
  else if (cmd === 'ping') { const cfg = existsSync(configPath()) ? loadConfig() : {}; const r = await siwc.respond({ model: await pickModel(cfg), input: [{ role: 'user', content: 'Reply with one word: ready?' }] }); console.log(JSON.stringify({ model: r.model, text: r.text, usage: r.usage, ms: r.ms }, null, 2)); }
  else if (cmd === 'fetch') { const cfg = loadConfig(); const { items, errors } = await fetchAll(cfg.feeds); errors.forEach((e) => console.log(`feed skipped: ${e}`)); for (const c of rank(items, cfg)) console.log(`${String(c.score).padStart(5)}  ${c.title}  [${c.sources.map((s) => s.name).join(', ')}]`); }
  else if (cmd === 'brief') {
    const cfg = loadConfig(); let model = null; // model list is fetched only when a briefing is actually made
    const r = await makeBrief(cfg, { force: args.includes('--force'), generate: async (req) => siwc.respond({ model: (model ??= await pickModel(cfg)), ...req }) });
    if (r.skipped) { console.log(`Already made today: ${join(r.dir, r.date + '.html')} (use --force to redo)`); process.exit(0); }
    console.log(`${r.ok ? 'Briefing ready' : 'Briefing ready with warnings'}: ${join(r.dir, r.date + '.html')} · ${r.brief.stories.length} stories from ${r.candidates} candidates (${r.items} items, ${r.feeds} feeds)`);
    if (!r.ok) console.log(`warnings: ${r.errors.join('; ')}`);
    { const u = r.runs.map((x) => x.usage || {}); const sum = (k) => u.reduce((a, x) => a + (x[k] || 0), 0); console.log(`usage: ${u.length} call(s) · ${sum("input_tokens")} in · ${sum("output_tokens")} out · ${sum("total_tokens")} total (details: node src/cli.mjs usage)`); }
  }
  else if (cmd === 'schedule') console.log(scheduleText(loadConfig()));
  else if (cmd === 'usage') { const p = join(siwc.configDir(), 'siwc-usage.jsonl'); console.log(existsSync(p) ? readFileSync(p, 'utf8') : 'No usage recorded yet.'); }
  else if (cmd === 'mcp') { const { serveStdio } = await import('./companion/mcp.mjs'); const { outputDir } = await import('./config.mjs'); serveStdio(outputDir(loadConfig())); }
  else if (cmd === 'talk') { const { talk } = await import('./companion/talk.mjs'); await talk(loadConfig(), { say: args.includes('--say'), pickModel }); }
  else if (cmd === 'host') console.log(siwc.hostId());
  else if (cmd === 'handoff') {
    const { handoff, handoffOptions } = await import('./auth/handoff.mjs');
    await handoff(handoffOptions(args));
  }
  else if (cmd === 'import') { let s = ''; for await (const c of process.stdin) s += c; const r = await siwc.importSession(s); console.log(`Imported and refreshed: ${r.email ?? '(no email)'} · host ${r.host}`); console.log(`MMB_IMPORT_OK ${r.fingerprint}`); }
  else if (cmd === 'keepalive') console.log(JSON.stringify(await siwc.keepalive()));
  else console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
} catch (e) {
  console.error(`ERROR: ${e.message}`);
  if (e instanceof siwc.ReloginRequired) console.error('→ node src/cli.mjs login');
  if (e.status === 429 || /usage_limit/.test(String(e.code))) console.error('→ ChatGPT plan usage limit reached. See ChatGPT Settings → Usage. The reset time cannot be inferred from this error.');
  if (/not_eligible/.test(String(e.code))) console.error('→ Plan usage is not available for this account or workspace. Not retrying.');
  process.exitCode = 1;
}
