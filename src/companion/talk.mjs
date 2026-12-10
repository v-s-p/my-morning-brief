// Terminal companion: type to interrupt, ask, skip or jump. With --say, text is read aloud by the
// operating system's own speech engine (Windows SAPI, or espeak-ng / spd-say on Linux) — local, free, no account.
// Typing anything while it speaks stops the current sentence (interruption).
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { platform } from 'node:os';
import * as siwc from '../auth/siwc.mjs';
import { editorialStore } from './editorial.mjs';
import { createSession } from './session.mjs';
import { outputDir } from '../config.mjs';

function speaker() {
  if (platform() === 'win32') return () => null; // handled inline (text via stdin)
  for (const bin of ['espeak-ng', 'spd-say']) if (spawnSync('which', [bin]).status === 0) return (t, lang) => spawn(bin, bin === 'espeak-ng' ? ['-v', lang || 'en', t] : ['-w', t], { stdio: 'ignore' });
  return null;
}

export async function talk(cfg, { say = false, pickModel }) {
  const dir = outputDir(cfg);
  let model = null;
  const session = createSession({ store: editorialStore(dir), cfg, statePath: join(dir, '.talk-position.json'),
    generate: async (req) => siwc.respond({ model: (model ??= await pickModel(cfg)), ...req }) });
  if (session.error) { console.log(`No briefing yet (${session.error}). Run: node src/cli.mjs brief`); return; }
  const speak = say ? speaker() : null; let current = null;
  const out = async (lines) => {
    for (const l of lines) {
      console.log(`\n${l}`);
      if (speak) await new Promise((res) => {
        const p = platform() === 'win32' ? spawn('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak([Console]::In.ReadToEnd())'], { stdio: ['pipe', 'ignore', 'ignore'] }) : speak(l, cfg.lang);
        if (platform() === 'win32') { p.stdin.end(l); }
        current = p; p.on('exit', () => { current = null; res(); });
      });
      if (interrupted) { interrupted = false; break; }
    }
  };
  let interrupted = false;
  const rl = createInterface({ input: process.stdin });
  console.log('(Enter = next · "dur/stop" · "tekrar/repeat" · "kaynak/sources" · "5. haber" · or ask a question · Ctrl+C to quit)');
  let busy = out(session.start());
  await new Promise((done) => {
    rl.on('line', (line) => {
      if (current) { interrupted = true; current.kill(); } // interruption: stop the sentence being spoken
      busy = busy.then(async () => { try { await out(await session.handle(line)); } catch (e) { console.log(`(${e.message})`); } });
    });
    rl.on('close', () => busy.then(done));
  });
}
