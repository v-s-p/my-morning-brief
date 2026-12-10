// Read-only editorial interface, MCP handler and conversational session (fake model, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editorialStore } from '../src/companion/editorial.mjs';
import { handler } from '../src/companion/mcp.mjs';
import { createSession, parseIntent } from '../src/companion/session.mjs';

const dir = mkdtempSync(join(tmpdir(), 'comp-'));
const story = (t) => ({ title: t, story: `${t} story.`, facts: [`${t} fact.`], context: `${t} background.`, interpretation: `${t} view.`, sources: [{ name: 'Src', url: `https://ex.org/${t}` }] });
writeFileSync(join(dir, '2026-12-09.json'), JSON.stringify({ date: '2026-12-09', narrator: 'Freyja', greeting: 'Hi old', stories: [story('Old Europa probe')], closing: 'bye' }));
writeFileSync(join(dir, '2026-12-10.json'), JSON.stringify({ date: '2026-12-10', narrator: 'Freyja', greeting: 'Günaydın', stories: [story('Ferrari'), story('Europa'), story('Steel tariffs')], closing: 'Görüşürüz' }));
const store = editorialStore(dir);

test('read-only interface: latest brief, story, sources, search; path traversal refused', () => {
  const b = store.get_daily_brief();
  assert.equal(b.date, '2026-12-10'); assert.deepEqual(b.stories.map((s) => s.n), [1, 2, 3]);
  const s = store.get_story({ n: 2 }); assert.equal(s.title, 'Europa'); assert.deepEqual(s.reported_facts, ['Europa fact.']); assert.equal(s.interpretation, 'Europa view.');
  assert.equal(store.get_story_sources({ n: 2 }).sources[0].url, 'https://ex.org/Europa');
  assert.equal(store.search_editorial_archive({ query: 'europa' }).hits.length, 2);
  assert.equal(store.get_daily_brief({ date: '../../etc/passwd' }).error, 'no_brief');
});

test('MCP: initialize, tools/list, tools/call, unknown tool', () => {
  const h = handler(store);
  assert.equal(h({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }).result.serverInfo.name, 'my-morning-brief');
  assert.equal(h({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).result.tools.length, 4);
  const r = h({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_story', arguments: { n: 3 } } });
  assert.equal(JSON.parse(r.result.content[0].text).title, 'Steel tariffs');
  assert.equal(h({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'constructor', arguments: {} } }).error.code, -32602);
});

test('intents (Turkish and English)', () => {
  assert.equal(parseIntent('sonraki').type, 'next'); assert.equal(parseIntent('skip').type, 'next');
  assert.deepEqual(parseIntent('3. haberi aç'), { type: 'goto', n: 3 });
  assert.equal(parseIntent('kaynaklar neler').type, 'sources'); assert.equal(parseIntent('dur').type, 'pause');
  assert.deepEqual(parseIntent('çelik hakkında'), { type: 'topic', query: 'çelik' });
  assert.equal(parseIntent('Bu neden önemli?').type, 'question');
});

test('session: narrate, skip, jump, question with facts vs view, resume from saved position', async () => {
  const statePath = join(dir, '.pos.json'); const calls = [];
  const generate = async (req) => { calls.push(req); return { text: 'Kaynaklar şunu söylüyor… benim yorumum…' }; };
  const s = createSession({ store, generate, cfg: { narrator: { name: 'Freyja' }, language: 'Türkçe', labels: { facts: 'Haberde geçen', view: "Freyja'nın yorumu" } }, statePath });
  const first = s.start(); assert.equal(first[0], 'Günaydın'); assert.match(first[1], /^1\/3\. Ferrari/); assert.ok(first.some((l) => l.startsWith('Haberde geçen:'))); assert.ok(first.some((l) => l.startsWith("Freyja'nın yorumu:")));
  assert.match((await s.handle('sonraki'))[0], /^2\/3\. Europa/);
  const q = await s.handle('Bu neden önemli?'); assert.match(q[0], /yorumum/);
  assert.match(calls[0].input[0].content, /Reported facts: Europa fact\./); assert.match(calls[0].input[0].content, /Interpretation: Europa view\./); assert.match(calls[0].instructions, /Freyja/);
  assert.match((await s.handle('3. haber'))[0], /^3\/3\. Steel/);
  assert.equal((await s.handle('next'))[0], 'Görüşürüz');
  const again = createSession({ store, generate, cfg: {}, statePath }); assert.equal(again.state.n, 3, 'resumes');
  assert.match((await again.handle('kaynak'))[0], /https:\/\/ex\.org\/Steel tariffs/);
});
