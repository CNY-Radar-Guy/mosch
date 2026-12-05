// [OUROBOROS-R1 20261205] Append an Ouroboros cycle (or an applied proposal) to the MOSCH timeline.
// Usage:
//   node append-cycle.js cycle <cycles/cycle-NNN.json>      add or refresh the cycle entry (idempotent by id)
//   node append-cycle.js applied <proposals/ID.json>        add a revision entry for a proposal the gate applied
//   node append-cycle.js entry <entry.json>                 add or refresh a manual entry (same schema as revisions.json)
// The timeline data is public/revisions.json (served at /revisions.json, read with no-store, so no restart is needed).
// A timestamped backup goes to ouroboros/backups/ before every write. Text written here is public: no paths, IPs,
// hostnames, tokens or last names.
'use strict';
const fs = require('fs');
const path = require('path');
const OURO = path.resolve(__dirname, '..');
const ROOT = path.resolve(OURO, '..');
const REV = path.join(ROOT, 'public', 'revisions.json');
const BK = path.join(OURO, 'backups');
const LOOP = { name: 'Ouroboros', status: 'active', cadence_hours: 36,
  note: 'Ouroboros runs every 36 hours. Each cycle gathers public feedback, scores it, and proposes changes; nothing goes live until John approves it and the agent pause-and-restore checks pass.' };

const PLAT = { x: 'X', reddit: 'Reddit', huggingface: 'Hugging Face', discord: 'Discord', github: 'GitHub' };
const [mode, file] = process.argv.slice(2);
if (!mode || !file) { console.error('usage: node append-cycle.js cycle|applied|entry <file>'); process.exit(2); }
const SCRUB = [/\b\d{1,3}(\.\d{1,3}){3}\b/, /[A-Za-z]:\\/, /\\\\/, /gh[pousr]_[A-Za-z0-9]{20,}/, /\b([0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/i];
// Extra private words (machine names, family names) live in LOCAL-SCRUB.txt next to this README, one per line; it is never committed.
try { fs.readFileSync(path.join(OURO, 'LOCAL-SCRUB.txt'), 'utf8').split(/\r?\n/).map((w) => w.trim()).filter(Boolean)
  .forEach((w) => SCRUB.push(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))); } catch (e) {}
function scrubCheck(o) { const s = JSON.stringify(o); for (const re of SCRUB) if (re.test(s)) throw new Error('refusing to write: entry text matches private pattern ' + re); }
function stamp() { return new Date().toISOString().replace(/[-:]/g, '').replace('.', '-').replace('Z', ''); } // ms, so two runs in one second never share a backup
function nextVersion(revs) {
  const vs = revs.map((r) => String(r.version || '')).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).map((v) => v.split('.').map(Number));
  vs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const t = vs.length ? vs[vs.length - 1] : [0, 1, 0];
  return t[0] + '.' + t[1] + '.' + (t[2] + 1);
}

const data = JSON.parse(fs.readFileSync(REV, 'utf8'));
data.revisions = data.revisions || [];
let entry;
if (mode === 'cycle') {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  const n = c.cycle.number; const pad = String(n).padStart(3, '0');
  const items = c.items.slice().sort((a, b) => b.score - a.score);
  const top = c.cluster_scores[0];
  const counts = Object.entries(c.platform_counts).map(([k, v]) => (PLAT[k] || k) + ' ' + v).join(', ');
  const props = (c.proposals || []).map((id) => { try { return JSON.parse(fs.readFileSync(path.join(OURO, 'proposals', id + '.json'), 'utf8')); } catch (e) { return { id, title: id, status: 'missing' }; } });
  entry = {
    id: c.cycle.started_at.slice(0, 10).replace(/-/g, '') + '-ouroboros-cycle-' + pad,
    version: 'cycle ' + n,
    at: c.cycle.completed_at || c.cycle.started_at,
    kind: 'ouroboros-cycle',
    title: 'Ouroboros cycle ' + n + ': ' + c.items.length + ' feedback items, ' + props.length + ' proposals pending',
    changed: 'Nothing changed in the app. Ouroboros read public feedback about local LLM chat apps (' + counts + '), scored each item and grouped them. ' +
      'Top clusters: ' + c.cluster_scores.slice(0, 4).map((k) => k.label + ' (' + k.score + ')').join('; ') + '. ' +
      'Proposals waiting for John: ' + props.map((p) => p.id + ' ' + p.title).join('; ') + '.',
    why: 'Scheduled Ouroboros cycle (every 36 hours). Score = frequency x seriousness x credibility, each 1-5.',
    source: 'ouroboros',
    sources: items.slice(0, 15).map((i) => ({ url: i.source_url, label: '[' + i.score + '] ' + (PLAT[i.platform] || i.platform) + ' · ' + i.tool + ': ' + i.title })),
    scores: { frequency: top.frequency, severity: top.seriousness, credibility: top.credibility, weighted: top.score, cluster: top.label },
    cycle: {
      number: n, items: c.items.length, platform_counts: c.platform_counts, platform_notes: c.platform_notes,
      clusters: c.cluster_scores.map((k) => ({ id: k.id, label: k.label, score: k.score, frequency: k.frequency, seriousness: k.seriousness, credibility: k.credibility, items: k.items.length })),
      proposals: props.map((p) => ({ id: p.id, title: p.title, status: p.status, cluster: p.cluster, score: p.cluster_score && p.cluster_score.score })),
    },
  };
} else if (mode === 'applied') {
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (p.status !== 'applied') throw new Error('proposal is not applied');
  entry = { id: (p.apply.applied_at || new Date().toISOString()).slice(0, 10).replace(/-/g, '') + '-' + p.id.toLowerCase(), version: nextVersion(data.revisions), at: p.apply.applied_at,
    kind: 'ouroboros-applied', title: p.title, changed: p.proposed_change, why: p.problem + ' Approved by ' + (p.approval.by || 'John') + '.', source: 'ouroboros',
    sources: p.evidence.slice(0, 10).map((e) => ({ url: e.url, label: '[' + e.score + '] ' + (PLAT[e.platform] || e.platform) + ' · ' + e.title })),
    scores: { frequency: p.cluster_score.frequency, severity: p.cluster_score.seriousness, credibility: p.cluster_score.credibility, weighted: p.cluster_score.score } };
} else if (mode === 'entry') {
  entry = JSON.parse(fs.readFileSync(file, 'utf8'));
} else { console.error('unknown mode'); process.exit(2); }

scrubCheck(entry);
fs.mkdirSync(BK, { recursive: true });
let bk = path.join(BK, 'revisions.json.' + stamp() + '.bak');
while (fs.existsSync(bk)) bk = bk.replace(/\.bak$/, '-x.bak');
fs.copyFileSync(REV, bk);
data.loop = Object.assign({}, data.loop || {}, LOOP);
const i = data.revisions.findIndex((r) => r.id === entry.id);
if (i >= 0) data.revisions[i] = entry; else data.revisions.push(entry);
const tmp = REV + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n'); fs.renameSync(tmp, REV);
console.log(JSON.stringify({ ok: true, id: entry.id, replaced: i >= 0, backup: path.relative(ROOT, bk), revisions: data.revisions.length }));
