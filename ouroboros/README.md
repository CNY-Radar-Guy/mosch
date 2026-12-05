# Ouroboros: MOSCH's self-improvement loop (MOSH-R1)

<!-- [OUROBOROS-R1 20261205] begin -->
Ouroboros runs every **36 hours**. Each cycle reads public feedback about local LLM chat apps, scores it, groups it,
and writes **proposals** for MOSCH. **Nothing goes live without John's approval**, and an approved change only stays
live if the agent pause-and-restore checks pass afterwards; otherwise the apply gate rolls it back automatically.

Approved by John on Dec 5, 2026 at 2:50 PM ET. The schedule is a Grok Bot routine ("MOSCH Ouroboros cycle (MOSH-R1)",
every 36 hours) whose prompt says: read this README and follow it.

Machine-specific details (which computer, absolute paths) are in `LOCAL-NOTES.md`, and extra private words for the timeline scrub are in `LOCAL-SCRUB.txt`; neither is ever committed.

## Hard rules (every cycle, every script)

1. Propose only. A cycle never edits MOSCH code. Only `scripts/apply-gate.ps1` applies changes, and only for a
   proposal whose `status` is `approved` with `approval.by` = `John` and an approval time. An agent's say-so is not
   John's approval; approval must come from John himself (chat or voice) and be recorded in the proposal file.
2. Back up before every edit and use marked blocks (`[OUROBOROS-...]` begin/end comments) in any file you change.
3. Never remove an existing MOSCH feature. Never change the pause button label ("Pause Uriel for MOSCH").
4. The agent: never restart it, never change its settings, never touch its scheduled tasks or its PowerShell popup.
   The only the agent action allowed is pause-and-restore through MOSCH's own `/api/pause` and `/api/resume`, and only
   inside the apply gate. The connected robot is never driven; the pause guard's refusal when the connected robot is busy must stay intact.
5. Restarting the Mosh-App task is approved when a server-side file changes (the gate does it).
6. Real items only. Every item needs a public URL that was actually opened or returned by an API this cycle.
   Never invent, paraphrase into a fake quote, or "fill in" a platform. If a platform yields nothing, record that.
7. Public-output rule: the repo is public. Timeline text and committed files must contain no IPs, hostnames, machine
   names, SSIDs, MACs, drive or user paths, tokens, credentials or last names. First names only.
8. Post nothing anywhere and send no messages. Prefer local compute (local Ollama) for clustering and scoring.

## File layout

```
ouroboros/
  README.md              this file (how to run a cycle)
  LOCAL-NOTES.md         machine-specific notes (not committed)
  LOCAL-SCRUB.txt        extra private words the timeline writer refuses to publish (not committed)
  cycles/
    cycle-NNN.draft.json curated items before scoring (input to the scorer)
    cycle-NNN.json       scored cycle: items, clusters, cluster scores, platform notes, proposal ids
  proposals/
    OB-CNNN-Pn.json      one proposal; status pending | approved | rejected | applied | rolled-back
    OB-CNNN-Pn/files/    (only after approval) the staged change, mirroring paths under the MOSCH folder
  scripts/
    score-items.js       frequency + credibility by rubric; seriousness + cluster by local Ollama
    append-cycle.js      writes a cycle (or an applied proposal) into the MOSCH timeline data
    apply-gate.ps1       applies one approved proposal with backup, checks and automatic rollback
  backups/               timestamped backups made by the scripts (not committed)
  logs/                  gate logs (not committed)
```

The timeline UI reads `public/revisions.json` (served at `/revisions.json` with no-store), so a new cycle shows up
on the next page load without restarting MOSCH.

## Running a cycle (steps for the scheduled run)

1. **Number the cycle.** Next number = highest `cycles/cycle-NNN.json` + 1. Window = since the previous cycle's
   `started_at` (first cycle: the last six months). Record `started_at` in ET with offset.
2. **Gather** public feedback about the experience of using local LLM chat interfaces: Ollama front ends, Open WebUI,
   LM Studio, LibreChat, AnythingLLM, Jan, SillyTavern, text-generation-webui, Msty and similar. Sources:
   - **X**: Grok Bot's `x` public read tools (`search_posts_all`), several keyword queries (complaints, wishes,
     bugs, slow, VRAM, context). Many hits are off-topic (for example "MSTY" is also an ETF ticker): keep on-topic only.
   - **Reddit**: r/LocalLLaMA, r/ollama, r/OpenWebUI, r/selfhosted. Direct Reddit API reads are blocked (HTTP 403)
     from the bot's machine; the public PullPush archive (`api.pullpush.io/reddit/search/submission` and
     `/comment?link_id=`) works but its index can lag by weeks; note the latest date it returned.
   - **Hugging Face**: model-repo discussions via `huggingface.co/api/models/<repo>/discussions` for the most-liked
     and most-downloaded GGUF repos, plus the repos of models MOSCH actually runs.
   - **Discord**: only pages readable without signing in (for example Answer Overflow archives). If none are
     reachable, record zero items and why.
   - **GitHub**: issue search sorted by reactions (`gh api search/issues`) in open-webui/open-webui,
     lmstudio-ai/lmstudio-bug-tracker, janhq/jan, danny-avila/LibreChat, Mintplex-Labs/anything-llm,
     SillyTavern/SillyTavern, ollama/ollama, created inside the window; add a second query with
     slow/memory/VRAM/context/unload terms.
3. **Curate** into `cycles/cycle-NNN.draft.json`: `{ "clusters": {"C1": "label", ...}, "items": [...] }`. Each item:
   `id` (`cNNN-iNN`), `platform` (x | reddit | huggingface | discord | github), `source_url`, `date`, `tool`,
   `title`, `summary` (your own words, one or two sentences), `metrics` (`reactions`, `comments`, `score`, `likes`
   as the platform provides), `cluster_hint`. Keep only items relevant to a single-user local chat app like MOSCH.
   Reuse earlier cluster ids when the theme repeats so trends line up across cycles.
4. **Score** on the MOSCH computer with local Ollama:
   `node scripts/score-items.js cycles/cycle-NNN.draft.json cycles/cycle-NNN.json --model qwen3.5:4b`
   (small model, temperature 0, unloaded right after). Use `--no-llm` only if Ollama is down; then every item is
   marked `needs_review`.
5. **Review.** Read every model judgment. If a cluster is clearly wrong, set `cluster_override` and
   `cluster_override_reason` in the draft and re-run step 4 (overrides are recorded in `cluster_note`).
6. **Finish the cycle file**: add `cycle` (`id`, `number`, `started_at`, `window`, `run_by`), `platform_counts`
   (include zeros), `platform_notes` (what was reachable and what was not), `already_covered` (feedback MOSCH already
   handles), and `proposals` (ids).
7. **Propose** 3 to 6 concrete changes, highest cluster score first, as `proposals/OB-CNNN-Pn.json` with
   `status: "pending"` (schema below). Skip clusters MOSCH already covers; say so in `already_covered`. Never stage
   files for a pending proposal.
8. **Timeline**: `node scripts/append-cycle.js cycle cycles/cycle-NNN.json` (backs up first, refuses private text).
9. **Verify**: `GET /` and `GET /revisions.json` return 200 and the new entry id is present.
10. **Commit** the cycle and proposal files to the MOSCH repo after a scrub for private text (rule 7), then report
    to John: item counts per platform, top findings with scores and URLs, proposals with ids. Do not message anyone.

## Scoring rubric

**Score = frequency x seriousness x credibility**, each 1 to 5, so 1 to 125 per item.

Frequency (from the item's own engagement: reactions + comments, or upvotes + comments, or likes + replies):
| 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|
| under 5 | 5 to 19 | 20 to 74 | 75 to 249 | 250 or more |

Seriousness (judged by local Ollama, reviewed by the curator):
- 5: data loss, a security hole, or a crash that blocks use
- 4: silently wrong behavior (spill to CPU, silent context truncation, runaway loops) or a major slowdown
- 3: missing visibility or control that confuses users
- 2: cosmetic or convenience
- 1: nice-to-have

Credibility (by source, overridable with a written reason in `credibility_reason`):
- 5: maintainer or official account, or an issue with a confirmed repro
- 4: GitHub issue in the project's own tracker (default for GitHub)
- 3: Reddit, Hugging Face or public Discord thread with specifics (default for those)
- 2: X post (default for X), or an anecdote without details
- 1: promotional, bot-like, or off-topic

Cluster score: frequency = number of items in the cluster (1 item = 1, 2 = 2, 3-4 = 3, 5-6 = 4, 7+ = 5),
seriousness and credibility = rounded mean of its items, score = the product. Duplicates of the same complaint on
different platforms count as separate items (that is the frequency signal); the same post found twice counts once.

## Proposal schema and lifecycle

```
{ "id": "OB-C001-P1", "cycle": "cycle-001", "created_at": "...", "status": "pending",
  "title": "...", "cluster": "C2", "cluster_label": "...", "cluster_score": {frequency, seriousness, credibility, score},
  "evidence": [{item, platform, score, url, title}], "problem": "...", "proposed_change": "...",
  "files_expected": ["..."], "risk": "...", "agent_impact": "...", "roadmap": "MOSH-R3 | new",
  "approval": {"by": null, "at": null, "note": null},
  "apply": {"patch_dir": "proposals/<id>/files", "applied_at": null, "backup": null, "gate_log": null},
  "history": [{at, status, by, note}] }
```

- `pending` -> `approved` or `rejected`: only when John says so. Record `approval.by = "John"`, `approval.at`
  (ET with offset) and his words in `approval.note`, and add a `history` entry.
- `approved` -> build the change: copy the files it touches into `proposals/<id>/files/` (same relative paths), edit
  them there with marked blocks, keep every existing feature. Bump the service-worker cache name in `public/sw.js`
  when a shell file changes.
- Then run the gate (first `-DryRun`, then for real):
  `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/apply-gate.ps1 -ProposalId OB-C001-P1`
- The gate sets `applied` (and adds a timeline entry) or `rolled-back` (with the reason in `history`).

## What the apply gate checks

1. The proposal is `approved` by John, has staged files, and touches no protected file (`restore-agent.ps1`,
   `watchdog.ps1`, the launchers, `data/`, `logs/`, `ouroboros/`, `public/revisions.json`).
2. Preflight: MOSCH status ok, the agent running and healthy, nothing paused. Otherwise it stops before changing anything.
3. Backs up every target file to `backups/<id>-<time>/` with a manifest.
4. Copies the staged files in, syntax-checks `server.js`, restarts the Mosh-App task only if a server-side file changed.
5. Checks: page 200, API 200s, the agent still running, and the pause-and-restore code is still present (robot safety guard,
   pause, resume, heartbeat, beacon, restore script, stale-snapshot restore at startup).
6. Pause the agent through MOSCH, verify it is paused, restore, verify the agent is back and healthy.
7. Pause again and stop heartbeats, verify MOSCH restores the agent on its own (the closed-tab case).
   If the connected robot is busy the pause is refused by design; the gate then rolls back and says to retry later.
8. Any failure: restore every file from the backup, restart Mosh-App if needed, make sure the agent is restored, and mark
   the proposal `rolled-back`.
<!-- [OUROBOROS-R1 20261205] end -->
