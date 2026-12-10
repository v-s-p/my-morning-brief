// Conversational companion over the read-only editorial interface.
// Audio-agnostic: input arrives as text (keyboard today, local speech-to-text later), output is text to speak.
// Supports: present the briefing story by story, interrupt, skip, go back, jump, repeat, sources,
// follow-up questions about the current story, topic search, and resume from the saved position.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const has = (t, words) => words.some((w) => new RegExp(`(^|\\s)${w}(\\s|$|[.!?,])`, 'i').test(t));

export function parseIntent(raw) {
  const t = String(raw).trim().toLocaleLowerCase('tr');
  if (!t) return { type: 'continue' };
  const num = t.match(/(?:^|\s)(\d{1,2})(?:\.|\s|$)/);
  if (num && has(t, ['haber', 'haberi', 'story', 'number', 'numara', 'git', 'go', 'aç'])) return { type: 'goto', n: Number(num[1]) };
  if (has(t, ['sonraki', 'geç', 'atla', 'next', 'skip', 'devam et', 'sıradaki'])) return { type: 'next' };
  if (has(t, ['önceki', 'geri', 'previous', 'back'])) return { type: 'previous' };
  if (has(t, ['tekrar', 'yeniden', 'repeat', 'again'])) return { type: 'repeat' };
  if (has(t, ['kaynak', 'kaynaklar', 'kaynakları', 'sources', 'source'])) return { type: 'sources' };
  if (has(t, ['dur', 'durdur', 'bekle', 'stop', 'pause'])) return { type: 'pause' };
  if (has(t, ['devam', 'kaldığımız', 'resume', 'continue'])) return { type: 'resume' };
  if (has(t, ['liste', 'başlıklar', 'özet', 'outline', 'headlines'])) return { type: 'outline' };
  const topic = t.match(/^(?:(.+?)\s+(?:hakkında|ile ilgili)(?:\s.*)?|(?:about|anything on)\s+(.+))$/);
  if (topic) return { type: 'topic', query: (topic[1] || topic[2]).trim() };
  return { type: 'question', text: String(raw).trim() };
}

export function createSession({ store, generate, cfg = {}, statePath }) {
  const L = { facts: 'Reported', context: 'Context', view: 'My take', sources: 'Sources', ...(cfg.labels || {}) };
  const saved = statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  const brief = store.get_daily_brief({});
  if (brief.error) return { error: brief.error };
  const st = { date: brief.date, n: saved.date === brief.date ? saved.n || 1 : 1, total: brief.stories.length, paused: false };
  const persist = () => { if (statePath) { mkdirSync(dirname(statePath), { recursive: true }); writeFileSync(statePath, JSON.stringify({ date: st.date, n: st.n })); } };

  const narrate = (n) => {
    const s = store.get_story({ date: st.date, n });
    if (s.error) return [];
    st.n = n; persist();
    return [`${n}/${s.of}. ${s.title}`, s.story, `${L.facts}: ${s.reported_facts.join(' ')}`, ...(s.context ? [`${L.context}: ${s.context}`] : []), `${L.view}: ${s.interpretation}`];
  };

  async function answer(question) {
    const s = store.get_story({ date: st.date, n: st.n });
    const ctx = `Story ${st.n}: ${s.title}\nNarration: ${s.story}\nReported facts: ${s.reported_facts.join(' | ')}\nContext: ${s.context}\nInterpretation: ${s.interpretation}\nSources: ${store.get_story_sources({ date: st.date, n: st.n }).sources.map((x) => x.name).join(', ')}`;
    const r = await generate({
      instructions: `You are ${cfg.narrator?.name || 'the narrator'}, ${cfg.narrator?.style || 'a warm, well-read companion'}. Reply in ${cfg.language || 'English'}, in 2–4 spoken sentences.
Answer the user's question about the story below. Say clearly which part is what the sources report and which part is your own view or general background. If the sources do not cover it, say so instead of guessing. No URLs, no lists.`,
      input: [{ role: 'user', content: `${ctx}\n\nQuestion: ${question}` }],
    });
    return [r.text.trim()];
  }

  return {
    state: st,
    start() { return [brief.greeting, ...(st.n > 1 ? [`(${st.n}. haberden devam ediyoruz / resuming at story ${st.n})`] : []), ...narrate(st.n)]; },
    async handle(input) {
      const it = parseIntent(input);
      switch (it.type) {
        case 'continue': case 'next': return st.n < st.total ? narrate(st.n + 1) : [brief.closing || '—'];
        case 'previous': return narrate(Math.max(1, st.n - 1));
        case 'repeat': return narrate(st.n);
        case 'goto': return it.n >= 1 && it.n <= st.total ? narrate(it.n) : [`1–${st.total}`];
        case 'outline': return brief.stories.map((s) => `${s.n}. ${s.title}`);
        case 'sources': return store.get_story_sources({ date: st.date, n: st.n }).sources.map((x) => `${L.sources}: ${x.name} — ${x.url}`);
        case 'pause': st.paused = true; return ['…'];
        case 'resume': st.paused = false; return narrate(st.n);
        case 'topic': {
          const today = brief.stories.find((s) => s.title.toLocaleLowerCase('tr').includes(it.query));
          if (today) return narrate(today.n);
          const hits = store.search_editorial_archive({ query: it.query, limit: 3 }).hits || [];
          return hits.length ? hits.map((h) => `${h.date} · ${h.title}`) : ['—'];
        }
        default: return answer(it.text);
      }
    },
  };
}
