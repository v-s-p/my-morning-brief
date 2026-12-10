// Turn ranked candidates into a conversational briefing. Provider-agnostic: takes a generate() function.
// Trust rules:
// - Source links are attached by code from the feed items the model referenced (by id). The model never writes URLs.
// - Every number in a story's "facts" must appear in the referenced feed text; otherwise the story is rejected.
// - Facts (what the sources report) and interpretation (the narrator's view) are separate fields.

const numbers = (s) => (String(s).match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(',', '.'));

export function instructions(cfg) {
  const n = cfg.narrator || {};
  return `You are ${n.name || 'the narrator'}, the user's personal morning news companion.
Personality and style: ${n.style || 'warm, curious, clear, occasionally witty'}.
Write in ${cfg.language || 'English'}. Address the user directly, like a well-read friend over morning coffee — tell stories, not headlines.

You receive numbered news items (title, summary, sources). Choose the ${cfg.stories?.min ?? 10}–${cfg.stories?.max ?? 15} most interesting items for this user.
User interests: ${(cfg.topics || []).join(', ') || 'general world news'}. Regions: ${(cfg.regions || []).join(', ') || 'worldwide'}.
Prefer variety; merge items that are the same story.

Return ONLY this JSON object (no code fence):
{"greeting": string, "stories": [{"refs": number[], "title": string, "facts": string[], "story": string, "context": string, "interpretation": string}], "closing": string}

Rules:
- refs: ids of the items the story is based on (at least one).
- facts: short statements that the referenced items actually report. Never add numbers, names or dates that are not in those items.
- story: 2–4 sentences, conversational, in the narrator's voice.
- context: 1–2 sentences of background (history, how it works, why it matters). Must not contradict the items; if you are unsure, keep it general.
- interpretation: the narrator's own view, clearly an opinion or expectation.
- Do not write URLs anywhere.`;
}

export function candidatesText(cands) {
  return cands.map((c) => `#${c.id} [${c.sources.map((s) => s.name).join(', ')}] ${c.published ? c.published.slice(0, 16).replace('T', ' ') + ' UTC' : ''}\n${c.title}\n${c.summary}`).join('\n\n');
}

/** Parse + validate the model's JSON against the candidates. Returns { ok, brief?, errors[] }. */
export function validate(text, cands, cfg) {
  let v;
  try { v = JSON.parse(String(text).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch (e) { return { ok: false, errors: [`not JSON: ${e.message}`] }; }
  const errors = [], byId = new Map(cands.map((c) => [c.id, c]));
  if (typeof v?.greeting !== 'string' || !Array.isArray(v?.stories)) return { ok: false, errors: ['missing greeting or stories'] };
  const stories = [];
  v.stories.forEach((s, i) => {
    const refs = (Array.isArray(s.refs) ? s.refs : []).map(Number).filter((id) => byId.has(id));
    if (!refs.length) { errors.push(`story ${i + 1}: no valid refs`); return; }
    for (const k of ['title', 'story', 'interpretation']) if (typeof s[k] !== 'string' || !s[k].trim()) errors.push(`story ${i + 1}: empty ${k}`);
    const facts = Array.isArray(s.facts) ? s.facts.filter((f) => typeof f === 'string' && f.trim()) : [];
    if (!facts.length) errors.push(`story ${i + 1}: no facts`);
    const known = new Set(refs.flatMap((id) => numbers(`${byId.get(id).title} ${byId.get(id).summary} ${byId.get(id).published || ''}`)));
    for (const f of facts) for (const n of numbers(f)) if (!known.has(n)) errors.push(`story ${i + 1}: number "${n}" not in its sources`);
    if (/https?:\/\//.test(`${s.story} ${s.context} ${s.interpretation} ${facts.join(' ')}`)) errors.push(`story ${i + 1}: contains a URL`);
    const sources = []; const seen = new Set();
    for (const id of refs) for (const src of byId.get(id).sources) if (!seen.has(src.url)) { seen.add(src.url); sources.push(src); }
    stories.push({ title: s.title, story: s.story, facts, context: typeof s.context === 'string' ? s.context : '', interpretation: s.interpretation, sources });
  });
  const min = Math.min(cfg.stories?.min ?? 10, cands.length), max = cfg.stories?.max ?? 15;
  if (stories.length < min) errors.push(`only ${stories.length} stories, need at least ${min}`);
  if (stories.length > max) errors.push(`${stories.length} stories, at most ${max}`);
  const brief = { greeting: v.greeting, stories: stories.slice(0, max), closing: typeof v.closing === 'string' ? v.closing : '' };
  return errors.length ? { ok: false, brief, errors } : { ok: true, brief, errors };
}

/** generate({instructions, input}) → { text, usage, ... }. One repair attempt. */
export async function compose(cands, cfg, generate) {
  const sys = instructions(cfg), news = candidatesText(cands);
  const first = await generate({ instructions: sys, input: [{ role: 'user', content: news }] });
  let check = validate(first.text, cands, cfg); const runs = [first];
  if (!check.ok) {
    const second = await generate({ instructions: sys, input: [
      { role: 'user', content: news }, { role: 'assistant', content: first.text },
      { role: 'user', content: `Your JSON failed validation: ${check.errors.slice(0, 12).join('; ')}. Return the corrected JSON only.` }] });
    runs.push(second); check = validate(second.text, cands, cfg);
  }
  return { ...check, runs };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function toMarkdown(brief, { date, narrator, labels = {} }) {
  const L = { facts: 'Reported', context: 'Context', view: 'My take', sources: 'Sources', ...labels };
  const out = [`# ${narrator ? `${narrator} · ` : ''}${date}`, '', brief.greeting, ''];
  brief.stories.forEach((s, i) => {
    out.push(`## ${i + 1}. ${s.title}`, '', s.story, '', `**${L.facts}:**`, ...s.facts.map((f) => `- ${f}`), '');
    if (s.context) out.push(`**${L.context}:** ${s.context}`, '');
    out.push(`**${L.view}:** ${s.interpretation}`, '', `${L.sources}: ${s.sources.map((x) => `[${x.name}](${x.url})`).join(' · ')}`, '');
  });
  if (brief.closing) out.push('---', '', brief.closing, '');
  return out.join('\n');
}

export function toHtml(brief, { date, narrator, lang = 'en', labels = {} }) {
  const L = { facts: 'Reported', context: 'Context', view: 'My take', sources: 'Sources', ...labels };
  const stories = brief.stories.map((s, i) => `<article><h2><span>${i + 1}</span>${esc(s.title)}</h2><p class="story">${esc(s.story)}</p>
<div class="facts"><b>${esc(L.facts)}</b><ul>${s.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>
${s.context ? `<p class="context"><b>${esc(L.context)}:</b> ${esc(s.context)}</p>` : ''}<p class="view"><b>${esc(L.view)}:</b> ${esc(s.interpretation)}</p>
<p class="src">${esc(L.sources)}: ${s.sources.map((x) => `<a href="${esc(x.url)}" rel="noopener">${esc(x.name)}</a>`).join(' · ')}</p></article>`).join('\n');
  return `<!doctype html><html lang="${esc(lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(narrator || 'Morning brief')} · ${esc(date)}</title>
<style>body{margin:0;background:#0d1117;color:#e6e1d6;font:17px/1.6 Georgia,serif}main{max-width:720px;margin:auto;padding:28px 20px 60px}h1{font:600 15px system-ui;letter-spacing:.12em;text-transform:uppercase;color:#c9a75d}.greet{font-size:20px}article{border-top:1px solid #2a3140;padding:22px 0}h2{font:600 21px/1.3 system-ui;margin:0 0 10px}h2 span{color:#c9a75d;margin-right:10px}.facts{font:15px/1.5 system-ui;background:#151b24;border-radius:10px;padding:10px 14px}.facts ul{margin:6px 0 0;padding-left:18px}.context,.view{font-size:16px}.view{color:#cdbf9f}.src{font:13px system-ui;color:#8b93a1}a{color:#9fb7d9}@media(prefers-color-scheme:light){body{background:#faf7f0;color:#1d1d1d}.facts{background:#efe9dc}article{border-color:#ddd}.view{color:#6b5320}}</style>
<main><h1>${esc(narrator || '')} · ${esc(date)}</h1><p class="greet">${esc(brief.greeting)}</p>
${stories}
${brief.closing ? `<p class="greet">${esc(brief.closing)}</p>` : ''}</main></html>`;
}
