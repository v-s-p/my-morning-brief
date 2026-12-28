// Deduplicate, filter and rank news items against the user's interests. Pure functions, no network.

const words = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}]+/gu) || [];
const canon = (url) => { try { const u = new URL(url); for (const k of [...u.searchParams.keys()]) if (/^(utm_|at_|cmp|ref$|fbclid|gclid)/i.test(k)) u.searchParams.delete(k); u.hash = ''; return u.toString(); } catch { return url; } };
const similar = (a, b) => { const A = new Set(a.filter((w) => w.length > 3)), B = new Set(b.filter((w) => w.length > 3)); if (A.size < 3 || B.size < 3) return false; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size) >= 0.6; };
// Whole-word, phrase-aware match: the term "ai" must not hit "said" or "waiting".
const hits = (text, terms) => {
  const hay = ` ${words(text).join(' ')} `;
  return terms.reduce((n, t) => { const w = words(t).join(' '); return n + (w && hay.includes(` ${w} `) ? 1 : 0); }, 0);
};

/** Merge the same story reported by several sources into one cluster. */
export function dedupe(items) {
  const clusters = [], seen = new Set();
  for (const it of items) {
    const link = canon(it.link);
    if (seen.has(link)) continue; seen.add(link);
    const w = words(it.title);
    const c = clusters.find((x) => similar(x.w, w));
    if (c) c.items.push({ ...it, link }); else clusters.push({ w, items: [{ ...it, link }] });
  }
  return clusters.map(({ items: g }) => ({ ...g.slice().sort((a, b) => (b.summary?.length || 0) - (a.summary?.length || 0))[0], related: g }));
}

/** Score and keep the best candidates for the editor. */
export function rank(items, cfg, now = Date.now()) {
  const hours = cfg.hours ?? 30, topics = cfg.topics || [], regions = cfg.regions || [], exclude = cfg.exclude || [];
  return dedupe(items)
    .filter((c) => !c.published || now - Date.parse(c.published) <= hours * 3600_000)
    .filter((c) => !hits(`${c.title} ${c.summary}`, exclude))
    .map((c) => {
      const text = `${c.title} ${c.summary}`;
      const interest = hits(c.title, topics) * 3 + hits(c.summary, topics) + hits(text, regions) * 2;
      const ageH = c.published ? (now - Date.parse(c.published)) / 3600_000 : hours / 2;
      const score = interest + (c.related.length - 1) * 1.5 + Math.max(0, 1 - ageH / hours);
      return { ...c, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, cfg.candidates ?? 45)
    .map((c, i) => ({ id: i + 1, title: c.title, summary: c.summary, published: c.published, sources: c.related.map((r) => ({ name: r.source, url: r.link })), score: Math.round(c.score * 10) / 10 }));
}
