// Feed parsing, ranking and briefing validation with local mock feeds and a fake model (no network).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFeed, fetchAll } from '../src/news/rss.mjs';
import { rank, dedupe } from '../src/news/select.mjs';
import { validate, compose } from '../src/brief/compose.mjs';
import { makeBrief } from '../src/brief/run.mjs';

const now = new Date().toUTCString();
const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Mock World</title>
<item><title>Probe lands on Europa after 6 year trip</title><link>https://ex.org/a?utm_source=x</link><pubDate>${now}</pubDate><description><![CDATA[<p>The probe travelled 6 years &amp; 628 million km.</p>]]></description></item>
<item><title>Storm hits coast, 12 ports closed</title><link>https://ex.org/b</link><pubDate>${now}</pubDate><description>Twelve ports closed on Tuesday.</description></item>
<item><title>Old story</title><link>https://ex.org/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>old</description></item>
<item><title>Celebrity gossip roundup</title><link>https://ex.org/g</link><pubDate>${now}</pubDate><description>gossip</description></item>
</channel></rss>`;
const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Mock Science</title>
<entry><title>Probe lands on Europa after six-year trip</title><link rel="alternate" href="https://sci.org/europa"/><updated>${new Date().toISOString()}</updated><summary>Europa landing confirmed, 6 years after launch.</summary></entry>
<entry><title>New battery chemistry doubles density</title><link href="https://sci.org/battery"/><updated>${new Date().toISOString()}</updated><summary>Researchers report 2x energy density.</summary></entry>
</feed>`;
let server, base;
before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/rss') return res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(rss);
    if (req.url === '/atom') return res.writeHead(200, { 'content-type': 'application/atom+xml' }).end(atom);
    res.writeHead(500).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.MMB_HOME = mkdtempSync(join(tmpdir(), 'mmb-'));
});
after(() => server.close());

test('RSS and Atom parse; HTML and entities stripped', () => {
  const r = parseFeed(rss); assert.equal(r[0].source, 'Mock World'); assert.equal(r[0].summary, 'The probe travelled 6 years & 628 million km.');
  const a = parseFeed(atom); assert.equal(a[0].link, 'https://sci.org/europa'); assert.equal(a[1].link, 'https://sci.org/battery');
});

test('dedupe merges the same story across sources; ranking filters old and excluded items', async () => {
  const { items, errors } = await fetchAll([{ name: 'World', url: `${base}/rss` }, { name: 'Science', url: `${base}/atom` }, { name: 'Broken', url: `${base}/nope` }]);
  assert.equal(errors.length, 1);
  assert.equal(dedupe(items).find((c) => /Europa/.test(c.title)).related.length, 2);
  const c = rank(items, { topics: ['space', 'Europa'], exclude: ['gossip'], hours: 30 });
  assert.ok(c[0].title.includes('Europa')); assert.equal(c[0].sources.length, 2);
  assert.ok(!c.some((x) => /Old story|gossip/i.test(x.title)));
  assert.ok(c[0].sources.every((s) => !s.url.includes('utm_')), 'tracking parameters removed');
});

test('topic and exclude matching is whole-word, not substring', () => {
  const now = Date.parse('2026-12-28T06:00:00Z');
  const it = (title, summary) => ({ title, summary, link: `https://ex.org/${encodeURIComponent(title)}`, published: '2026-12-28T04:00:00Z', source: 'S', feed: 'f' });
  const items = [it('Markets end lower', 'Investors said they were waiting for data.'), it('Trade deal signed', 'Ministers met in Bursa.')];
  const c = rank(items, { topics: ['ai'], exclude: ['ad'], hours: 30 }, now);
  assert.equal(c.length, 2, 'the exclude term "ad" must not drop "Trade"');
  assert.ok(c.every((x) => x.score < 1), `scores should carry no topic points, got ${c.map((x) => x.score)}`);
});

const cands = [{ id: 1, title: 'Probe lands on Europa after 6 year trip', summary: 'The probe travelled 6 years and 628 million km.', sources: [{ name: 'World', url: 'https://ex.org/a' }] },
  { id: 2, title: 'Storm hits coast, 12 ports closed', summary: 'Twelve ports closed on Tuesday.', sources: [{ name: 'World', url: 'https://ex.org/b' }] }];
const cfg = { stories: { min: 2, max: 15 }, narrator: { name: 'Ada' } };
const story = (refs, facts, extra = {}) => ({ refs, title: 't', facts, story: 's', context: 'c', interpretation: 'i', ...extra });

test('validation: links come from feeds, invented numbers and URLs are rejected', () => {
  const good = validate(JSON.stringify({ greeting: 'Good morning', stories: [story([1], ['It took 6 years.']), story([2], ['12 ports closed.'])], closing: 'Bye' }), cands, cfg);
  assert.equal(good.ok, true, good.errors.join('; ')); assert.equal(good.brief.stories[0].sources[0].url, 'https://ex.org/a');
  const bad = validate(JSON.stringify({ greeting: 'x', stories: [story([1], ['It took 7 years.']), story([9], ['x']), story([2], ['ok'], { story: 'see https://evil.example' })] }), cands, cfg);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('"7"'))); assert.ok(bad.errors.some((e) => e.includes('no valid refs'))); assert.ok(bad.errors.some((e) => e.includes('URL')));
});

test('compose repairs once with the validation errors', async () => {
  const calls = [];
  const gen = async (req) => { calls.push(req); return { text: calls.length === 1 ? 'not json' : JSON.stringify({ greeting: 'g', stories: [story([1], ['6 years']), story([2], ['12 ports'])] }) }; };
  const r = await compose(cands, cfg, gen);
  assert.equal(r.ok, true); assert.equal(calls.length, 2); assert.match(calls[1].input.at(-1).content, /failed validation/);
  assert.match(calls[0].instructions, /Ada/); assert.ok(!/https?:\/\//.test(calls[0].input[0].content), 'model never sees URLs');
});

test('makeBrief writes Markdown and HTML with source links', async () => {
  const conf = { ...cfg, feeds: [{ name: 'World', url: `${base}/rss` }, { name: 'Science', url: `${base}/atom` }], topics: ['space'], hours: 30, labels: {} };
  const r = await makeBrief(conf, { log: () => {}, generate: async () => ({ text: JSON.stringify({ greeting: 'Günaydın', stories: [story([1], ['6 years']), story([2], ['done'])], closing: 'Bye' }) }) });
  assert.equal(r.ok, true);
  const html = readFileSync(join(r.dir, `${r.date}.html`), 'utf8');
  assert.match(html, /href="https:\/\//); assert.ok(existsSync(join(r.dir, `${r.date}.md`)));
});

test('one briefing per day: a second run is skipped unless forced', async () => {
  const conf = { ...cfg, feeds: [{ name: 'World', url: `${base}/rss` }], topics: [], hours: 30, labels: {}, timezone: 'Europe/Istanbul', output_dir: mkdtempSync(join(tmpdir(), 'once-')) };
  let calls = 0; const gen = async () => { calls++; return { text: JSON.stringify({ greeting: 'g', stories: [story([1], ['6 years']), story([2], ['12 ports'])] }) }; };
  await makeBrief(conf, { log: () => {}, generate: gen });
  assert.equal((await makeBrief(conf, { log: () => {}, generate: gen })).skipped, true);
  await makeBrief(conf, { log: () => {}, generate: gen, force: true });
  assert.equal(calls, 2);
});
