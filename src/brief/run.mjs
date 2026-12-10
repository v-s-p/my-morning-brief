// Fetch → rank → compose → write. Used by the CLI and the tests.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fetchAll } from '../news/rss.mjs';
import { rank } from '../news/select.mjs';
import { compose, toMarkdown, toHtml } from './compose.mjs';
import { outputDir } from '../config.mjs';

// The briefing date follows the configured timezone (falls back to the machine's).
export const briefDate = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export async function makeBrief(cfg, { generate, log = console.log, force = false } = {}) {
  const date = briefDate(cfg.timezone), dir = outputDir(cfg);
  // One briefing per day: a timer retry or a manual run does not spend plan usage twice.
  if (!force && existsSync(join(dir, `${date}.md`))) return { skipped: true, date, dir };
  const { items, errors } = await fetchAll(cfg.feeds);
  for (const e of errors) log(`feed skipped: ${e}`);
  const cands = rank(items, cfg);
  if (!cands.length) throw new Error('No recent news items from your feeds');
  const out = await compose(cands, cfg, generate);
  if (!out.brief?.stories?.length) throw new Error(`Briefing failed validation: ${out.errors.join('; ')}`);
  mkdirSync(dir, { recursive: true });
  const opts = { date, narrator: cfg.narrator?.name, lang: cfg.lang || 'en', labels: cfg.labels };
  writeFileSync(join(dir, `${date}.md`), toMarkdown(out.brief, opts));
  writeFileSync(join(dir, `${date}.html`), toHtml(out.brief, opts));
  writeFileSync(join(dir, 'latest.html'), toHtml(out.brief, opts));
  // Structured copy for the read-only editorial interface (voice companion, MCP).
  writeFileSync(join(dir, `${date}.json`), JSON.stringify({ date, narrator: cfg.narrator?.name || null, language: cfg.language, ...out.brief }, null, 2));
  return { ...out, date, dir, feeds: cfg.feeds.length, items: items.length, candidates: cands.length };
}

