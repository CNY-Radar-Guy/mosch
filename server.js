// MOSCH - local chat app for any Ollama model, with owner-only voice input and a
// "pause external agent & free the GPU" feature (with safety guard and auto-restore).
// All hosts, ports, paths and names are configured with environment variables (see .env.example).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const ROOT = __dirname;
// Optional .env loader (KEY=VALUE per line). Real environment variables win.
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (e) {}
const E = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const withScheme = (u) => (/^https?:\/\//i.test(u) ? u : 'http://' + u).replace(/\/+$/, '');
const PORT = Number(E('MOSH_PORT', 8790));
const HOST = E('MOSH_HOST', '127.0.0.1');
const OLLAMA = withScheme(E('OLLAMA_HOST', 'http://127.0.0.1:11434'));
const VOICEID = withScheme(E('VOICEID_URL', 'http://127.0.0.1:8775'));
const WHISPER = withScheme(E('WHISPER_URL', 'http://127.0.0.1:8772'));
const AGENT = withScheme(E('AGENT_URL', 'http://127.0.0.1:8765'));
const AGENT_HEALTH_PATH = E('AGENT_HEALTH_PATH', '/api/health');
const AGENT_GUARD_PATH = E('AGENT_GUARD_PATH', ''); // optional safety-guard endpoint on the agent, e.g. /api/robot/status
const OWNER_NAME = E('MOSH_OWNER_NAME', 'the owner');
const DATA = E('MOSH_DATA', path.join(ROOT, 'data'));
const LOGS = E('MOSH_LOGS', path.join(ROOT, 'logs'));
const STATE_FILE = path.join(DATA, 'state.json');
const SNAP_FILE = path.join(DATA, 'pause-snapshot.json');
const PAUSE_LOG = path.join(LOGS, 'pause-log.jsonl');
const DEFAULT_MODEL = E('MOSH_DEFAULT_MODEL', 'qwen3:8b');
const HEARTBEAT_TIMEOUT_MS = Number(E('MOSH_HEARTBEAT_TIMEOUT_MS', 50000));
const BEACON_GRACE_MS = 8000;
const PS = 'powershell.exe';
// Pause/restore config (Windows only). Pause stays disabled until AGENT_CMDLINE_REGEX is set.
const AGENT_CMDLINE_REGEX = E('AGENT_CMDLINE_REGEX', '');          // regex matching the agent's main process command line
const AGENT_DIR = E('AGENT_DIR', '');                              // working directory used to relaunch the agent
const AGENT_START_SCRIPT = E('AGENT_START_SCRIPT', '');            // PowerShell script that starts the agent
const AGENT_START_ARGS = E('AGENT_START_ARGS', '');                // extra args for the start script
const AGENT_STOP_SCRIPT = E('AGENT_STOP_SCRIPT', '');              // optional PowerShell stop script (called with -ServerPid <pid>)
let KEEP_PORTS = { 11434: 'Ollama' };                              // services that must keep running: port -> label
try { if (process.env.KEEP_PORTS) KEEP_PORTS = Object.assign({}, KEEP_PORTS, JSON.parse(process.env.KEEP_PORTS)); } catch (e) {}
const KEEP_RX = new RegExp('ollama' + (E('KEEP_PROCESS_REGEX', '') ? '|' + E('KEEP_PROCESS_REGEX', '') : ''), 'i'); // child processes never stopped
const EXTRA_STOP_RX = E('EXTRA_STOP_REGEX', '') ? new RegExp(E('EXTRA_STOP_REGEX', ''), 'i') : null; // other AI processes to stop while paused
fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(LOGS, { recursive: true });
// PowerShell helpers read this file, because processes launched through WMI do not inherit our environment.
try { fs.writeFileSync(path.join(DATA, 'runtime-config.json'), JSON.stringify({ port: PORT, ollama: OLLAMA, agentUrl: AGENT, agentHealthPath: AGENT_HEALTH_PATH, agentStartScript: AGENT_START_SCRIPT, agentStartArgs: AGENT_START_ARGS, agentCmdlineRegex: AGENT_CMDLINE_REGEX, keepPorts: Object.keys(KEEP_PORTS).map(Number) }, null, 2)); } catch (e) {}

function log(...a) { const line = new Date().toISOString() + ' ' + a.join(' '); console.log(line); try { fs.appendFileSync(path.join(LOGS, 'app.log'), line + '\n'); } catch (e) {} }
function readJSON(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; } }
function writeJSON(p, o) { const t = p + '.tmp'; fs.writeFileSync(t, JSON.stringify(o, null, 2)); fs.renameSync(t, p); }
function pauseLog(o) { try { fs.appendFileSync(PAUSE_LOG, JSON.stringify(Object.assign({ t: new Date().toISOString() }, o)) + '\n'); } catch (e) {} log('pause-log', JSON.stringify(o)); }
const uid = () => crypto.randomBytes(6).toString('hex');

// ---------------- state (bots + conversations) ----------------
let state = readJSON(STATE_FILE, null);
if (!state || !Array.isArray(state.bots)) {
  const id = uid();
  state = { bots: [{ id, name: DEFAULT_MODEL, model: DEFAULT_MODEL, system: '', think: false, num_ctx: null, created: new Date().toISOString() }], convos: { [id]: [] }, activeBot: id };
  writeJSON(STATE_FILE, state);
}
let saveTimer = null;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { writeJSON(STATE_FILE, state); } catch (e) { log('save error', e.message); } }, 150); }
function saveNow() { clearTimeout(saveTimer); writeJSON(STATE_FILE, state); }
const botById = (id) => state.bots.find(b => b.id === id);

// ---------------- helpers ----------------
function send(res, code, obj) { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': b.length }); res.end(b); }
function readRaw(req, limit) {
  return new Promise((ok, bad) => { const c = []; let n = 0, big = false; req.on('data', d => { if (big) return; n += d.length; if (n > limit) { big = true; return; } c.push(d); }); req.on('end', () => ok(big ? null : Buffer.concat(c))); req.on('error', bad); });
}
async function readBody(req) { const b = await readRaw(req, 2e6); if (!b || !b.length) return {}; try { return JSON.parse(b.toString('utf8')); } catch (e) { return {}; } }
async function fetchJSON(url, opts = {}, ms = 5000) {
  const r = await fetch(url, Object.assign({}, opts, { signal: AbortSignal.timeout(ms) }));
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, json: j };
}
function psRun(script, ms = 30000) {
  return new Promise((ok) => {
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    execFile(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { timeout: ms, windowsHide: true, maxBuffer: 8 << 20 }, (e, so, se) => ok({ ok: !e, out: String(so || ''), err: String(se || (e && e.message) || '') }));
  });
}
async function psJSON(script, ms) { const r = await psRun(script, ms); try { return JSON.parse(r.out.trim() || 'null'); } catch (e) { return null; } }
// Launch a process outside this app's job object (via WMI) so it survives this app / its scheduled task stopping.
function wmiLaunchScript(cmdline, cwd) {
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  return `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=${q(cmdline)}; CurrentDirectory=${q(cwd)}; ProcessStartupInformation=$si}
@{ rc = [int]$r.ReturnValue; pid = [int]$r.ProcessId } | ConvertTo-Json -Compress`;
}

// ---------------- Ollama ----------------
async function ollamaTags() { const r = await fetchJSON(OLLAMA + '/api/tags', {}, 5000); return (r.json.models || []).map(m => ({ name: m.name, size: m.size, family: m.details && m.details.family, params: m.details && m.details.parameter_size, quant: m.details && m.details.quantization_level, modified: m.modified_at })); }
async function ollamaPs() {
  const r = await fetchJSON(OLLAMA + '/api/ps', {}, 4000);
  return (r.json.models || []).map(m => ({ name: m.name, size: m.size, size_vram: m.size_vram, gpu_pct: m.size ? Math.round(100 * m.size_vram / m.size) : 0, cpu_pct: m.size ? 100 - Math.round(100 * m.size_vram / m.size) : 0, expires_at: m.expires_at, context_length: m.context_length }));
}
async function ollamaUnload(name) { try { const r = await fetchJSON(OLLAMA + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: name, keep_alive: 0 }) }, 60000); return r.ok; } catch (e) { return false; } }

// ---------------- chat streaming ----------------
async function handleChat(req, res) {
  const b = await readBody(req);
  const bot = botById(b.botId); const text = String(b.text || '').trim();
  if (!bot) return send(res, 404, { ok: false, error: 'bot not found' });
  if (!text) return send(res, 400, { ok: false, error: 'empty message' });
  const convo = state.convos[bot.id] = state.convos[bot.id] || [];
  convo.push({ role: 'user', content: text, ts: new Date().toISOString(), via: b.via === 'voice' ? 'voice' : 'text' }); save();
  const msgs = [];
  if (bot.system) msgs.push({ role: 'system', content: bot.system });
  for (const m of convo.slice(-40)) msgs.push({ role: m.role, content: m.content });
  const think = typeof b.think === 'boolean' ? b.think : !!bot.think;
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const out = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch (e) {} };
  const ac = new AbortController(); let finished = false;
  res.on('close', () => { if (!finished) ac.abort(); });
  const t0 = Date.now(); let firstTok = 0, content = '', thinking = '', stats = {};
  const body = { model: bot.model, messages: msgs, stream: true, think, keep_alive: '30m' };
  if (bot.num_ctx) body.options = { num_ctx: Number(bot.num_ctx) };
  async function run(bodyObj) {
    const r = await fetch(OLLAMA + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyObj), signal: ac.signal });
    if (!r.ok) { const t = await r.text(); throw Object.assign(new Error(t.slice(0, 300) || ('HTTP ' + r.status)), { status: r.status }); }
    const dec = new TextDecoder(); let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        let j; try { j = JSON.parse(line); } catch (e) { continue; }
        if (j.error) throw new Error(j.error);
        const m = j.message || {};
        if (m.thinking) { thinking += m.thinking; out({ t: 'think', c: m.thinking }); }
        if (m.content) { if (!firstTok) firstTok = Date.now(); content += m.content; out({ t: 'tok', c: m.content }); }
        if (j.done) stats = { eval_count: j.eval_count, eval_ms: Math.round((j.eval_duration || 0) / 1e6), load_ms: Math.round((j.load_duration || 0) / 1e6), prompt_ms: Math.round((j.prompt_eval_duration || 0) / 1e6) };
      }
    }
  }
  try {
    try { await run(body); }
    catch (e) { if (/does not support thinking/i.test(e.message) && !content) { delete body.think; out({ t: 'info', c: 'This model has no thinking mode; answered without it.' }); await run(body); } else throw e; }
    const ms = Date.now() - t0;
    const tps = stats.eval_ms ? +(stats.eval_count / (stats.eval_ms / 1000)).toFixed(1) : null;
    const meta = { model: bot.model, ms, first_token_ms: firstTok ? firstTok - t0 : null, tok_s: tps, load_ms: stats.load_ms, think };
    convo.push({ role: 'assistant', content, thinking: thinking || undefined, ts: new Date().toISOString(), meta }); save();
    finished = true; out({ t: 'done', meta }); res.end();
    log('chat', bot.model, 'ms=' + ms, 'first=' + meta.first_token_ms, 'tok/s=' + tps);
  } catch (e) {
    finished = true;
    if (content) { convo.push({ role: 'assistant', content: content + '\n\n[stopped]', ts: new Date().toISOString(), meta: { model: bot.model, stopped: true } }); save(); }
    out({ t: 'error', c: ac.signal.aborted ? 'stopped' : String(e.message || e) }); try { res.end(); } catch (x) {}
    log('chat error', bot.model, e.message);
  }
}

// ---------------- voice (owner-only, fail closed) ----------------
async function handleVoice(req, res) {
  const audio = await readRaw(req, 8e6);
  if (!audio) return send(res, 413, { ok: false, verified: false, error: 'audio too long' });
  if (audio.length < 200) return send(res, 400, { ok: false, verified: false, error: 'voice not verified (empty audio)' });
  let v;
  try {
    const r = await fetch(VOICEID + '/verify', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: audio, signal: AbortSignal.timeout(20000) });
    v = await r.json().catch(() => null);
    if (!r.ok || !v) throw new Error('voiceid HTTP ' + r.status);
  } catch (e) {
    log('voice: voiceid unreachable -> fail closed', e.message);
    return send(res, 403, { ok: false, verified: false, reason: 'voiceid_unreachable', error: 'Voice not verified: the speaker check service is not reachable, so the audio was dropped.' });
  }
  // Accept ONLY an explicit accept from an active, enrolled filter.
  if (!(v.active === true && v.decision === 'accept' && v.accepted === true)) {
    log('voice: rejected', v.decision, v.score);
    const why = { reject: "that doesn't match the owner's voice", unclear: 'the match was too close to call', too_short: 'not enough speech', no_profile: 'no enrolled voice profile' }[v.decision] || ('decision ' + v.decision);
    return send(res, 403, { ok: false, verified: false, reason: v.decision, score: v.score, threshold: v.threshold, error: 'Voice not verified (' + why + '). Nothing was sent.' });
  }
  try {
    const ct = String(req.headers['content-type'] || 'application/octet-stream');
    const r = await fetch(WHISPER + '/stt?vad=1&language=en', { method: 'POST', headers: { 'Content-Type': ct }, body: audio, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return send(res, 502, { ok: false, verified: true, error: 'transcription failed: ' + (j.error || r.status) });
    const segs = (j.segments || []).filter(s => !(s.no_speech_prob > 0.6 && s.avg_logprob < -1));
    const text = segs.map(s => String(s.text || '').trim()).join(' ').replace(/\s+/g, ' ').trim();
    log('voice: verified score=' + v.score, 'stt ms=' + j.ms);
    return send(res, 200, { ok: true, verified: true, score: v.score, threshold: v.threshold, text, stt_ms: j.ms });
  } catch (e) { return send(res, 503, { ok: false, verified: true, error: 'transcription service not reachable' }); }
}
async function voiceHealth() {
  const o = { voiceid: { ok: false }, whisper: { ok: false } };
  try { const r = await fetchJSON(VOICEID + '/health', {}, 1500); o.voiceid = { ok: !!r.json.ok, active: !!r.json.active, profile: !!r.json.profile, threshold: r.json.threshold, clips: r.json.clips }; } catch (e) {}
  try { const r = await fetchJSON(WHISPER + '/health', {}, 1500); o.whisper = { ok: !!r.json.ok, model: r.json.main, device: r.json.device }; } catch (e) {}
  return o;
}

// ---------------- Pause external agent & free the GPU ----------------
let pauseBusy = false;
let hb = { last: 0, deadline: 0, beaconAt: 0 };
let agentCache = { t: 0, v: null };
let lastRestore = readJSON(path.join(DATA, 'last-restore.json'), null);

async function agentHealth(ms = 1500) {
  try { const r = await fetchJSON(AGENT + AGENT_HEALTH_PATH, {}, ms); return r.ok && r.json.ok ? { up: true, pid: r.json.pid } : { up: false }; } catch (e) { return { up: false }; }
}
async function agentHealthCached() { if (Date.now() - agentCache.t < 4000 && agentCache.v) return agentCache.v; agentCache = { t: Date.now(), v: await agentHealth() }; return agentCache.v; }
async function procList() {
  return (await psJSON(`Get-CimInstance Win32_Process | select ProcessId,ParentProcessId,Name,CommandLine,@{n='Created';e={$_.CreationDate.ToString('o')}} | ConvertTo-Json -Compress -Depth 2`, 30000)) || [];
}
function descendants(list, pid) { const out = []; const walk = (p) => { for (const c of list) if (c.ParentProcessId === p && c.ProcessId !== p) { out.push(c); walk(c.ProcessId); } }; walk(pid); return out; }

// Safety guard: if the agent exposes a status endpoint for a connected robot/actuator, refuse to pause while it is active.
async function safetyGuard() {
  if (!AGENT_GUARD_PATH) return { safe: true, note: 'No safety guard configured.' };
  let r;
  try { r = await fetchJSON(AGENT + AGENT_GUARD_PATH, {}, 40000); }
  catch (e) { return { safe: false, reason: "Couldn't read the robot's status from the agent (" + e.message + "), so I'm not pausing." }; }
  const p = r.json || {};
  const busy = [];
  if (p.armed) busy.push('armed'); if (p.explore_running) busy.push(p.explore_paused ? 'exploring (paused)' : 'exploring'); if (p.mapping_running) busy.push('mapping');
  if (p.manual_drive && p.manual_drive.active) busy.push('manual drive active');
  if (busy.length) return { safe: false, reason: 'The robot is ' + busy.join(', ') + '. The agent hosts its drive stop, so it stays running.', status: r.status };
  if (r.status === 200) return { safe: true, note: 'Robot idle (not armed, no explore/mapping).' };
  if (p.unreachable) return { safe: true, note: 'Robot is offline/unreachable from the agent and its last flags show not armed, no mission.' };
  return { safe: false, reason: 'The agent returned an unexpected robot status (HTTP ' + r.status + '), so I\'m not pausing.' };
}

async function doPause(keepModel) {
  if (pauseBusy) return { ok: false, error: 'busy' };
  const snapNow = readJSON(SNAP_FILE, null);
  if (snapNow && ['paused', 'pausing', 'restoring'].includes(snapNow.status)) return { ok: false, error: 'already ' + snapNow.status };
  pauseBusy = true;
  try {
    const keep = keepModel || DEFAULT_MODEL;
    if (!AGENT_CMDLINE_REGEX) return { ok: false, refused: true, error: 'Pause is not configured (set AGENT_CMDLINE_REGEX, see README).' };
    const uh = await agentHealth(3000);
    const guard = uh.up ? await safetyGuard() : { safe: true, note: 'Agent not running; nothing to guard.' };
    if (!guard.safe) { pauseLog({ ev: 'pause_refused', reason: guard.reason }); return { ok: false, refused: true, error: guard.reason }; }
    const list = await procList();
    const agentRx = new RegExp(AGENT_CMDLINE_REGEX, 'i');
    const uri = list.find(p => agentRx.test(p.CommandLine || ''));
    const kids = uri ? descendants(list, uri.ProcessId) : [];
    const stopKids = kids.filter(k => !KEEP_RX.test(k.CommandLine || '') && !/^conhost\.exe$/i.test(k.Name));
    const keptKids = kids.filter(k => KEEP_RX.test(k.CommandLine || ''));
    const loaded = await ollamaPs().catch(() => []);
    const snap = {
      status: 'pausing', pausedAt: new Date().toISOString(), keepModel: keep, guard,
      agent: uri ? { pid: uri.ProcessId, commandLine: (uri.CommandLine || '').trim(), cwd: AGENT_DIR, created: uri.Created,
        startScript: AGENT_START_SCRIPT, startArgs: AGENT_START_ARGS, health: uh } : null,
      agentChildrenStopped: stopKids.map(k => ({ pid: k.ProcessId, name: k.Name, cmd: k.CommandLine })),
      keptRunning: Object.entries(KEEP_PORTS).map(([p, n]) => ({ port: +p, name: n })).concat(keptKids.map(k => ({ pid: k.ProcessId, name: k.Name, cmd: k.CommandLine, note: 'agent child kept running' }))),
      otherAiProcesses: (EXTRA_STOP_RX ? list.filter(p => EXTRA_STOP_RX.test(p.CommandLine || '') && !KEEP_RX.test(p.CommandLine || '')) : []).map(p => ({ pid: p.ProcessId, cmd: p.CommandLine })),
      ollamaLoaded: loaded, ollamaUnloaded: [], stopped: []
    };
    writeJSON(SNAP_FILE, snap);
    pauseLog({ ev: 'pause_start', agent_pid: uri && uri.ProcessId, loaded: loaded.map(m => m.name) });
    for (const m of loaded) if (m.name !== keep) { const ok = await ollamaUnload(m.name); snap.ollamaUnloaded.push({ name: m.name, ok }); }
    if (uri) {
      const r = AGENT_STOP_SCRIPT ? await psRun(`& '${AGENT_STOP_SCRIPT.replace(/'/g, "''")}' -ServerPid ${uri.ProcessId}`, 30000)
        : await psRun(`taskkill /PID ${uri.ProcessId} /T /F 2>&1 | Out-String`, 30000);
      snap.stopped.push({ what: 'External agent (main process)', pid: uri.ProcessId, how: AGENT_STOP_SCRIPT ? 'stop script' : 'taskkill /T', out: r.out.trim() });
      for (const k of stopKids) {
        const r2 = await psRun(`taskkill /PID ${k.ProcessId} /T /F 2>&1 | Out-String`, 15000);
        snap.stopped.push({ what: 'Agent child: ' + (k.CommandLine || k.Name).slice(0, 140), pid: k.ProcessId, how: 'taskkill /T', out: r2.out.trim().slice(0, 200) });
      }
    }
    for (const p of snap.otherAiProcesses) { await psRun(`taskkill /PID ${p.pid} /T /F`, 15000); snap.stopped.push({ what: 'AI process: ' + p.cmd.slice(0, 140), pid: p.pid, how: 'taskkill /T' }); }
    await new Promise(r => setTimeout(r, 1500));
    snap.agentDownVerified = !(await agentHealth(1500)).up;
    snap.status = 'paused';
    writeJSON(SNAP_FILE, snap);
    hb = { last: Date.now(), deadline: Date.now() + HEARTBEAT_TIMEOUT_MS, beaconAt: 0 }; agentCache.t = 0;
    launchWatchdog();
    pauseLog({ ev: 'paused', stopped: snap.stopped.map(s => s.pid), unloaded: snap.ollamaUnloaded, agent_down: snap.agentDownVerified });
    return { ok: true, snapshot: snap };
  } catch (e) {
    pauseLog({ ev: 'pause_error', error: e.message });
    const s = readJSON(SNAP_FILE, null); if (s && s.status === 'pausing') { s.status = 'paused'; writeJSON(SNAP_FILE, s); }
    restore('pause error').catch(() => {});
    return { ok: false, error: e.message };
  } finally { pauseBusy = false; }
}

let restoring = null;
function restore(reason) {
  if (restoring) return restoring;
  restoring = (async () => {
    const s = readJSON(SNAP_FILE, null);
    if (!s || !['paused', 'pausing', 'restoring'].includes(s.status)) return { ok: true, note: 'nothing to restore' };
    pauseLog({ ev: 'restore_start', reason });
    const r = await psRun(`& '${path.join(ROOT, 'restore-agent.ps1')}' -Reason '${String(reason).replace(/'/g, '')}'`, 240000);
    const res = readJSON(path.join(DATA, 'last-restore.json'), null) || { ok: false, raw: r.out.slice(-500) + r.err.slice(-300) };
    lastRestore = res; agentCache.t = 0; hb = { last: 0, deadline: 0, beaconAt: 0 };
    return res;
  })().finally(() => { restoring = null; });
  return restoring;
}
function launchWatchdog() {
  const cmd = `"${PS}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${path.join(ROOT, 'watchdog.ps1')}"`;
  psRun(wmiLaunchScript(cmd, ROOT), 20000).then(r => log('watchdog launch', r.out.trim()));
}
// heartbeat monitor
setInterval(() => {
  const s = readJSON(SNAP_FILE, null);
  if (!s || s.status !== 'paused' || restoring || pauseBusy) return;
  if (!hb.deadline) hb.deadline = Date.now() + HEARTBEAT_TIMEOUT_MS;
  if (Date.now() > hb.deadline) restore(hb.beaconAt ? 'tab closed (beacon)' : 'missed heartbeats').catch(e => log('restore err', e.message));
}, 2000);
// app exit -> restore detached (covers normal exits / crashes); watchdog covers hard kills; startup covers the rest
let exitHooked = false;
function onExit(sig) {
  if (exitHooked) return; exitHooked = true;
  const s = readJSON(SNAP_FILE, null);
  if (s && ['paused', 'pausing'].includes(s.status)) {
    try {
      const cmd = `"${PS}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${path.join(ROOT, 'restore-agent.ps1')}" -Reason "app exit ${sig}"`;
      const enc = Buffer.from(wmiLaunchScript(cmd, ROOT), 'utf16le').toString('base64');
      require('child_process').execFileSync(PS, ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { timeout: 15000, windowsHide: true });
    } catch (e) {}
  }
}
process.on('SIGINT', () => { onExit('SIGINT'); process.exit(0); });
process.on('SIGTERM', () => { onExit('SIGTERM'); process.exit(0); });
process.on('SIGBREAK', () => { onExit('SIGBREAK'); process.exit(0); });
process.on('uncaughtException', (e) => { log('uncaught', e.stack || e.message); onExit('crash'); process.exit(1); });

async function statusObj() {
  const s = readJSON(SNAP_FILE, null);
  const [ps, uh, vh] = await Promise.all([ollamaPs().catch(() => null), agentHealthCached(), voiceHealth()]);
  const paused = !!(s && ['paused', 'pausing', 'restoring'].includes(s.status));
  return {
    ok: true, time: new Date().toISOString(), ollama: { up: ps !== null, loaded: ps || [] },
    agent: { running: uh.up, pid: uh.pid || null, state: uh.up ? 'running' : (paused ? 'paused' : 'down') },
    pause: paused ? { status: restoring ? 'restoring' : s.status, pausedAt: s.pausedAt, keepModel: s.keepModel, stopped: s.stopped, unloaded: s.ollamaUnloaded, kept: s.keptRunning, guard: s.guard,
      restoreInSec: hb.deadline ? Math.max(0, Math.round((hb.deadline - Date.now()) / 1000)) : null, reason: hb.beaconAt ? 'tab closing' : 'heartbeat' } : null,
    lastRestore, voice: vh
  };
}

// ---------------- HTTP ----------------
const INDEX = path.join(ROOT, 'public', 'index.html');
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname; const M = req.method;
  try {
    if (M === 'GET' && (p === '/' || p === '/index.html')) { const b = fs.readFileSync(INDEX); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(b); }
    // [PWA 20261205] begin: installable web app files (manifest, icons, service worker)
    const PWA = { '/manifest.webmanifest': ['application/manifest+json; charset=utf-8', 'no-cache'], '/sw.js': ['text/javascript; charset=utf-8', 'no-cache'],
      '/icon-192.png': ['image/png', 'max-age=86400'], '/icon-512.png': ['image/png', 'max-age=86400'], '/icon-maskable-512.png': ['image/png', 'max-age=86400'], '/apple-touch-icon.png': ['image/png', 'max-age=86400'] };
    if (M === 'GET' && PWA[p]) { try { const b = fs.readFileSync(path.join(ROOT, 'public', p.slice(1))); const h = { 'Content-Type': PWA[p][0], 'Cache-Control': PWA[p][1], 'Content-Length': b.length }; if (p === '/sw.js') h['Service-Worker-Allowed'] = '/'; res.writeHead(200, h); return res.end(b); } catch (e) { return send(res, 404, { ok: false }); } }
    // [PWA 20261205] end
    // [TIMELINE 20261205] begin: static Ouroboros/timeline assets from public/
    if (M === 'GET' && (p === '/revisions.json' || p === '/ouroboros.js')) {
      try {
        const b = fs.readFileSync(path.join(ROOT, 'public', p.slice(1)));
        const type = p.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/json; charset=utf-8';
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': p.endsWith('.json') ? 'no-store' : 'no-cache' });
        return res.end(b);
      } catch (e) { return send(res, 404, { ok: false }); }
    }
    // [TIMELINE 20261205] end
    if (M === 'GET' && ['/favicon.ico', '/favicon.svg', '/icon.png'].includes(p)) { const f = { '/favicon.ico': ['public/favicon.ico', 'image/x-icon'], '/favicon.svg': ['public/favicon.svg', 'image/svg+xml'], '/icon.png': ['public/icon.png', 'image/png'] }[p]; try { const b = fs.readFileSync(path.join(ROOT, f[0])); res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': 'max-age=86400' }); return res.end(b); } catch (e) { return send(res, 404, { ok: false }); } }
    if (M === 'GET' && p === '/api/alive') return send(res, 200, { ok: true, pid: process.pid });
    if (M === 'GET' && p === '/api/models') return send(res, 200, { ok: true, models: await ollamaTags() });
    if (M === 'GET' && p === '/api/status') return send(res, 200, await statusObj());
    if (M === 'GET' && p === '/api/bots') return send(res, 200, { ok: true, bots: state.bots, activeBot: state.activeBot });
    if (M === 'POST' && p === '/api/bots') {
      const b = await readBody(req); const id = uid();
      const bot = { id, name: String(b.name || b.model || 'New bot').slice(0, 60), model: String(b.model || DEFAULT_MODEL), system: String(b.system || '').slice(0, 8000), think: !!b.think, num_ctx: b.num_ctx ? Number(b.num_ctx) : null, created: new Date().toISOString() };
      state.bots.push(bot); state.convos[id] = []; state.activeBot = id; save(); return send(res, 200, { ok: true, bot });
    }
    let m = p.match(/^\/api\/bots\/([a-f0-9]+)(\/messages)?$/);
    if (m) {
      const bot = botById(m[1]); if (!bot) return send(res, 404, { ok: false, error: 'bot not found' });
      if (m[2]) {
        if (M === 'GET') { state.activeBot = bot.id; save(); return send(res, 200, { ok: true, messages: state.convos[bot.id] || [] }); }
        if (M === 'DELETE') { state.convos[bot.id] = []; save(); return send(res, 200, { ok: true }); }
      } else {
        if (M === 'PATCH') {
          const b = await readBody(req);
          if (b.name != null) bot.name = String(b.name).slice(0, 60) || bot.name;
          if (b.model != null) bot.model = String(b.model);
          if (b.system != null) bot.system = String(b.system).slice(0, 8000);
          if (b.think != null) bot.think = !!b.think;
          if (b.num_ctx !== undefined) bot.num_ctx = b.num_ctx ? Number(b.num_ctx) : null;
          save(); return send(res, 200, { ok: true, bot });
        }
        if (M === 'DELETE') { state.bots = state.bots.filter(x => x.id !== bot.id); delete state.convos[bot.id]; if (state.activeBot === bot.id) state.activeBot = state.bots[0] && state.bots[0].id; save(); return send(res, 200, { ok: true }); }
      }
    }
    if (M === 'POST' && p === '/api/chat') return handleChat(req, res);
    if (M === 'POST' && p === '/api/voice') return handleVoice(req, res);
    if (M === 'POST' && p === '/api/pause') { const b = await readBody(req); const r = await doPause(b.keepModel); return send(res, r.ok ? 200 : (r.refused ? 409 : 500), r); }
    if (M === 'POST' && p === '/api/resume') { const r = await restore(String((await readBody(req)).reason || 'manual Resume now')); return send(res, 200, r); }
    if (M === 'POST' && p === '/api/pause/heartbeat') { if (hb.deadline || readJSON(SNAP_FILE, {}).status === 'paused') { hb.last = Date.now(); hb.deadline = Date.now() + HEARTBEAT_TIMEOUT_MS; hb.beaconAt = 0; } return send(res, 200, { ok: true }); }
    if (M === 'POST' && p === '/api/pause/beacon') { await readRaw(req, 1e4); if (readJSON(SNAP_FILE, {}).status === 'paused') { hb.beaconAt = Date.now(); hb.deadline = Math.min(hb.deadline || Infinity, Date.now() + BEACON_GRACE_MS); } res.writeHead(204); return res.end(); }
    send(res, 404, { ok: false, error: 'not found' });
  } catch (e) { log('req error', p, e.message); if (!res.headersSent) send(res, 500, { ok: false, error: e.message }); else try { res.end(); } catch (x) {} }
});
server.requestTimeout = 0; server.headersTimeout = 30000;
server.listen(PORT, HOST, async () => {
  log(`MOSCH listening on http://${HOST}:${PORT} pid ${process.pid}`);
  const s = readJSON(SNAP_FILE, null);
  if (s && ['paused', 'pausing', 'restoring'].includes(s.status)) { log('stale pause snapshot found at startup -> restoring now'); restore('app start: stale paused snapshot').then(r => log('startup restore', JSON.stringify(r).slice(0, 300))); }
});
