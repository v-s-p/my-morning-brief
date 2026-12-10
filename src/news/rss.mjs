// Minimal RSS 2.0 / Atom reader. No dependencies, no scraping: only what the feed publishes
// (title, link, date, short summary). Full articles are never fetched or stored.

const UA = 'MyMorningBrief/0.1 (+https://github.com/v-s-p/my-morning-brief)';
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decode(s = '') {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
export const stripHtml = (s = '') => decode(decode(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1] : ''; };
const attr = (xml, name, a) => { const m = xml.match(new RegExp(`<${name}\\b[^>]*\\b${a}="([^"]*)"`, 'i')); return m ? decode(m[1]) : ''; };

function atomLink(entry) {
  const links = [...entry.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1]);
  const pick = links.find((a) => !/\brel="/.test(a) || /\brel="alternate"/.test(a)) || links[0] || '';
  const m = pick.match(/\bhref="([^"]*)"/); return m ? decode(m[1]) : '';
}

export function parseFeed(xml, fallbackName = '') {
  const atom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const channel = atom ? xml : tag(xml, 'channel') || xml;
  const source = stripHtml(tag(channel.replace(/<(item|entry)[\s>][\s\S]*$/i, ''), 'title')) || fallbackName;
  const blocks = xml.match(atom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi) || [];
  return blocks.map((b) => {
    const link = atom ? atomLink(b) : stripHtml(tag(b, 'link')) || stripHtml(tag(b, 'guid'));
    const date = stripHtml(tag(b, atom ? 'updated' : 'pubDate') || tag(b, 'published') || tag(b, 'dc:date'));
    const summary = stripHtml(tag(b, atom ? 'summary' : 'description') || tag(b, 'content')).slice(0, 500);
    return { title: stripHtml(tag(b, 'title')), link, published: Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : null, summary, source };
  }).filter((i) => i.title && /^https?:\/\//.test(i.link));
}

export async function fetchFeed({ url, name }, { timeoutMs = 15000 } = {}) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return parseFeed(await res.text(), name).map((i) => ({ ...i, source: name || i.source, feed: url }));
}

/** Fetch all feeds (a few at a time). Failed feeds are reported, not fatal. */
export async function fetchAll(feeds, { concurrency = 4 } = {}) {
  const items = [], errors = [];
  const queue = [...feeds];
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) { const f = queue.shift(); try { items.push(...await fetchFeed(f)); } catch (e) { errors.push(`${f.name || f.url}: ${e.message}`); } }
  }));
  return { items, errors };
}
