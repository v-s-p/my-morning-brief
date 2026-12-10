// Fetch → rank → compose → write. Used by the CLI and the tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchAll } from '../news/rss.mjs';
import { rank } from '../news/select.mjs';
import { compose, toMarkdown, toHtml } from './compose.mjs';
import { outputDir } from '../config.mjs';

const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export async function makeBrief(cfg, { generate, log = console.log } = {}) {
  const { items, errors } = await fetchAll(cfg.feeds);
  for (const e of errors) log(`feed skipped: ${e}`);
  const cands = rank(items, cfg);
  if (!cands.length) throw new Error('No recent news items from your feeds');
  const out = await compose(cands, cfg, generate);
  if (!out.brief?.stories?.length) throw new Error(`Briefing failed validation: ${out.errors.join('; ')}`);
  const date = localDate(), dir = outputDir(cfg);
  mkdirSync(dir, { recursive: true });
  const opts = { date, narrator: cfg.narrator?.name, lang: cfg.lang || 'en', labels: cfg.labels };
  writeFileSync(join(dir, `${date}.md`), toMarkdown(out.brief, opts));
  writeFileSync(join(dir, `${date}.html`), toHtml(out.brief, opts));
  writeFileSync(join(dir, 'latest.html'), toHtml(out.brief, opts));
  return { ...out, date, dir, feeds: cfg.feeds.length, items: items.length, candidates: cands.length };
}

