// [OUROBOROS-R1 20261205] MOSCH Ouroboros scorer.
// Usage: node score-items.js <cycle draft json> <output cycle json> [--model qwen3.5:4b] [--no-llm]
// Frequency and credibility are computed from the rubric in ../README.md.
// Seriousness and cluster are judged by a small local Ollama model (prefer local compute),
// falling back to the curator's cluster_hint when the model is unavailable.
'use strict';
const fs = require('fs');
const OLLAMA = 'http://127.0.0.1:11434';
const args = process.argv.slice(2);
const inFile = args[0], outFile = args[1];
const model = (args.indexOf('--model') >= 0) ? args[args.indexOf('--model') + 1] : 'qwen3.5:4b';
const noLlm = args.includes('--no-llm');
if (!inFile || !outFile) { console.error('usage: node score-items.js <draft.json> <cycle.json> [--model m] [--no-llm]'); process.exit(2); }

function engagement(m) { m = m || {}; return (m.reactions || 0) + (m.comments || 0) + (m.score || 0) + (m.likes || 0) + (m.replies || 0); }
function freqBand(e) { return e >= 250 ? 5 : e >= 75 ? 4 : e >= 20 ? 3 : e >= 5 ? 2 : 1; }
const CRED_DEFAULT = { github: 4, huggingface: 3, reddit: 3, discord: 3, x: 2 };
function clusterFreq(n) { return n >= 7 ? 5 : n >= 5 ? 4 : n >= 3 ? 3 : n >= 2 ? 2 : 1; }
const clamp = (v) => Math.max(1, Math.min(5, Math.round(Number(v) || 0)));

async function judge(item, clusters) {
  const sys = 'You score user feedback about local LLM chat apps for a small local chat app called MOSCH. Reply with JSON only.';
  const prompt = 'Clusters:\n' + Object.entries(clusters).map(([k, v]) => k + ': ' + v).join('\n') +
    '\n\nSeriousness rubric (1-5): 5 = data loss, security hole, or crash that blocks use; 4 = silently wrong behavior (silent spill to CPU, silent context truncation, runaway loops) or a major slowdown; ' +
    '3 = missing visibility or control that confuses users; 2 = cosmetic or convenience; 1 = nice-to-have.\n\n' +
    'Feedback item:\nTool: ' + item.tool + '\nTitle: ' + item.title + '\nSummary: ' + item.summary +
    '\n\nReturn {"cluster":"C1..C7","seriousness":1-5,"reason":"one short sentence"}';
  const body = { model, stream: false, format: 'json', think: false, keep_alive: '60s', options: { temperature: 0 },
    messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }] };
  const r = await fetch(OLLAMA + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error('ollama HTTP ' + r.status);
  const j = await r.json();
  return JSON.parse(j.message.content);
}

(async () => {
  const draft = JSON.parse(fs.readFileSync(inFile, 'utf8'));
  const clusters = draft.clusters;
  let llmOk = !noLlm, llmFailures = 0;
  for (const it of draft.items) {
    it.frequency = freqBand(engagement(it.metrics));
    it.credibility = it.credibility_override ? clamp(it.credibility_override) : (CRED_DEFAULT[it.platform] || 2);
    let j = null;
    if (llmOk) {
      try { j = await judge(it, clusters); } catch (e) { llmFailures++; if (llmFailures >= 3) llmOk = false; console.error('llm fail', it.id, e.message); }
    }
    if (j && clusters[j.cluster] && j.seriousness) {
      it.seriousness = clamp(j.seriousness); it.cluster = j.cluster; it.seriousness_reason = String(j.reason || '').slice(0, 200);
      it.scored_by = 'local-ollama:' + model;
      if (it.cluster_hint && it.cluster_hint !== it.cluster) it.cluster_note = 'model chose ' + j.cluster + ', curator hint ' + it.cluster_hint;
    } else {
      it.seriousness = clamp(it.seriousness_hint || 3); it.cluster = it.cluster_hint; it.scored_by = 'rubric-fallback'; it.needs_review = true;
    }
    if (it.cluster_override && clusters[it.cluster_override]) { // curator review (README step 5): reason is recorded
      it.cluster_note = 'model chose ' + it.cluster + ', curator set ' + it.cluster_override + ': ' + (it.cluster_override_reason || '');
      it.cluster = it.cluster_override;
    }
    it.score = it.frequency * it.seriousness * it.credibility;
    console.log(it.id, it.platform, 'F' + it.frequency, 'S' + it.seriousness, 'C' + it.credibility, '=', it.score, it.cluster, it.cluster_note || '');
  }
  // unload the scoring model right away so it never sits on the GPU
  try { await fetch(OLLAMA + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }) }); } catch (e) {}
  const out = Object.assign({}, draft);
  out.scored_at = new Date().toISOString();
  out.scoring = { formula: 'frequency x seriousness x credibility (each 1-5, max 125)', model: noLlm ? null : model };
  out.cluster_scores = Object.keys(clusters).map((k) => {
    const its = draft.items.filter((i) => i.cluster === k);
    if (!its.length) return null;
    const f = clusterFreq(its.length) , s = clamp(its.reduce((a, i) => a + i.seriousness, 0) / its.length), c = clamp(its.reduce((a, i) => a + i.credibility, 0) / its.length);
    return { id: k, label: clusters[k], items: its.map((i) => i.id), platforms: [...new Set(its.map((i) => i.platform))], frequency: f, seriousness: s, credibility: c, score: f * s * c,
      top_item: its.slice().sort((a, b) => b.score - a.score)[0].id };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log('clusters:'); out.cluster_scores.forEach((c) => console.log(' ', c.id, c.score, 'F' + c.frequency, 'S' + c.seriousness, 'C' + c.credibility, c.items.length + ' items', c.label));
})().catch((e) => { console.error(e); process.exit(1); });
