// Read-only editorial interface over the saved briefings. No writes, no network, no credentials.
// Operations: get_daily_brief, get_story, get_story_sources, search_editorial_archive.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function editorialStore(dir) {
  const dates = () => (existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort() : []);
  const load = (date) => {
    const d = date || dates().at(-1);
    if (!d || !DATE.test(d) || !existsSync(join(dir, `${d}.json`))) return null; // DATE check keeps paths inside dir
    return JSON.parse(readFileSync(join(dir, `${d}.json`), 'utf8'));
  };
  const outline = (b) => ({ date: b.date, narrator: b.narrator, greeting: b.greeting, closing: b.closing, stories: b.stories.map((s, i) => ({ n: i + 1, title: s.title })) });
  return {
    get_daily_brief({ date } = {}) { const b = load(date); return b ? outline(b) : { error: 'no_brief', available: dates().slice(-7) }; },
    get_story({ date, n }) {
      const b = load(date); const s = b?.stories?.[Number(n) - 1];
      if (!s) return { error: 'no_story' };
      return { date: b.date, n: Number(n), of: b.stories.length, title: s.title, story: s.story, reported_facts: s.facts, context: s.context, interpretation: s.interpretation };
    },
    get_story_sources({ date, n }) { const b = load(date); const s = b?.stories?.[Number(n) - 1]; return s ? { date: b.date, n: Number(n), sources: s.sources } : { error: 'no_story' }; },
    search_editorial_archive({ query, limit = 10 }) {
      const q = String(query || '').toLocaleLowerCase().trim(); if (q.length < 2) return { error: 'query_too_short' };
      const hits = [];
      for (const d of dates().reverse()) {
        const b = load(d);
        b.stories.forEach((s, i) => { const text = `${s.title} ${s.story} ${s.facts.join(' ')} ${s.context}`.toLocaleLowerCase(); if (text.includes(q)) hits.push({ date: d, n: i + 1, title: s.title }); });
        if (hits.length >= limit) break;
      }
      return { query, hits: hits.slice(0, limit) };
    },
  };
}

export const TOOLS = [
  { name: 'get_daily_brief', description: "Outline of a day's briefing (default: latest): greeting, numbered story titles, closing.", inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' } } } },
  { name: 'get_story', description: 'One story: narration, reported facts, context and the narrator\'s interpretation (kept separate).', inputSchema: { type: 'object', properties: { date: { type: 'string' }, n: { type: 'integer', minimum: 1 } }, required: ['n'] } },
  { name: 'get_story_sources', description: 'Source names and links for one story.', inputSchema: { type: 'object', properties: { date: { type: 'string' }, n: { type: 'integer', minimum: 1 } }, required: ['n'] } },
  { name: 'search_editorial_archive', description: 'Find earlier stories by text.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', maximum: 50 } }, required: ['query'] } },
];
