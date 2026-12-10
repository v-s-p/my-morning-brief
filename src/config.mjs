// User configuration lives next to the credentials (outside the repository): <config dir>/config.json.
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDir } from './auth/siwc.mjs';

export const configPath = () => process.env.MMB_CONFIG || join(configDir(), 'config.json');
export const examplePath = () => join(dirname(fileURLToPath(import.meta.url)), '..', 'config.example.json');

export const DEFAULTS = { language: 'English', narrator: { name: 'Your companion', style: 'warm, curious, clear, occasionally witty' },
  stories: { min: 10, max: 15 }, topics: [], regions: [], exclude: [], hours: 30, candidates: 45, feeds: [], model: null, schedule: '06:30', timezone: null, output_dir: null, labels: {} };

export function loadConfig() {
  const p = configPath();
  if (!existsSync(p)) throw new Error(`No config at ${p} — run: node src/cli.mjs init`);
  const c = { ...DEFAULTS, ...JSON.parse(readFileSync(p, 'utf8')) };
  c.stories = { ...DEFAULTS.stories, ...(c.stories || {}) };
  if (!Array.isArray(c.feeds) || !c.feeds.length) throw new Error('Config has no feeds');
  for (const f of c.feeds) if (!/^https?:\/\//.test(f?.url || '')) throw new Error(`Bad feed url: ${JSON.stringify(f)}`);
  if (!/^\d{2}:\d{2}$/.test(c.schedule)) throw new Error('schedule must be HH:MM');
  if (c.timezone && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(c.timezone)) throw new Error('timezone must be an IANA name like Europe/Istanbul');
  return c;
}

export function initConfig() {
  const p = configPath();
  if (existsSync(p)) return { created: false, path: p };
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  copyFileSync(examplePath(), p);
  return { created: true, path: p };
}

export const outputDir = (c) => c.output_dir || join(configDir(), 'briefs');
export { writeFileSync };
