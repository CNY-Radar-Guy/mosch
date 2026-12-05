# MOSCH

**A local web chat for swapping Ollama models, that can also pause and restore the other AI agents on your GPU.**

MOSCH is a small, dependency-free Node.js app. Open it in a browser, pick any model you have in [Ollama](https://ollama.com), and chat. Create several "bots" (a model plus a system prompt and settings), stream replies with timing stats, and talk to it by voice. When a big model needs the whole GPU, one button pauses an external agent service, unloads other models, and brings everything back afterwards.

## What makes MOSCH different

Open WebUI, text-generation-webui, Jan, LM Studio and llama-swap are good at running and switching models. MOSCH is built for a machine that is *also* running other always-on AI services.

| | Status |
|---|---|
| **Pauses and restores external agent services, not just models.** Pause a home-assistant-style agent (for example Uriel) to free the GPU, with selective keep-alives so critical services (smoke-alarm detection, voice ID, speech-to-text) keep running. llama-swap only manages models it launches itself. | **Built.** Agent state preservation (snapshot of the agent's own state before a pause) is **planned**. |
| **Voice-first, conversational layout** modeled on Grok Bot, with owner-only voice verification. | **Built:** voice input with an owner-only check. A fuller voice-first layout and read-aloud replies are **planned**. |
| **Ouroboros**, a self-improving loop every three days. Gathers public feedback from X, Reddit, Hugging Face, Discord and GitHub, weights it by frequency, severity and credibility, proposes changes for approval, and appends to the header timeline with a cited revision log and an interactive, clickable timeline graph. The scheduler is not built yet. | **Planned.** |
| **Home-automation and agent ecosystem integration:** code maps (Graphify), home robots (robot rover, robot vacuum), mesh radio, Wi-Fi presence sensing. | **Planned.** |

Built today: model swap, pause and restore with a safety guard and heartbeat auto-restore, keep-alive of selected services, voice input with an owner-only check, and an installable PWA. Everything marked planned does not exist yet.

## Features (built)

- **Any Ollama model.** Lists your installed models and streams replies, including a thinking mode for models that support it. Shows load time, first-token time and tokens per second.
- **Multiple bots.** Each bot has its own model, system prompt, context size and conversation.
- **Pause and restore an external agent** (Windows):
  - Stops the agent's main process and its non-essential child processes, and unloads other Ollama models, so the chosen model gets the GPU.
  - **Safety guard:** pause is refused if the agent reports that a connected robot is armed, exploring, mapping or being driven, or if its status can't be read.
  - **Keep-alives:** services on your keep list (and Ollama) are never stopped.
  - **Auto-restore:** the browser tab sends heartbeats; if they stop (tab closed, or about 50 s with no heartbeat), MOSCH relaunches the agent and reloads the models that were loaded before. A detached watchdog restores if MOSCH itself dies, and a stale pause is restored at startup.
- **Voice-first input with an owner-only check.** Audio goes to a speaker-verification service first, and only an explicit accept from an enrolled profile is transcribed. If the check service is down, audio is dropped (fail closed).
- **Installable PWA** with a manifest, icons and a service worker (the shell is cached, `/api` never is).
- **Ouroboros timeline** in the header: a slim collapsed strip with a wireframe torus as its identity, expanding to a zoomable, pannable revision history. Future Ouroboros cycles will append entries here.

## Setup

Requirements: Node.js 18 or newer, and [Ollama](https://ollama.com) running with at least one model pulled.

```bash
git clone <this repo>
cd mosch
cp .env.example .env     # optional; edit as needed
node server.js
```

Open `http://localhost:8790`. The microphone needs `localhost` or HTTPS. Text chat works from any browser that can reach the server.

By default MOSCH listens on `127.0.0.1` only. To reach it from other devices, set `MOSH_HOST=0.0.0.0` on a network you trust. MOSCH has no login of its own.

### Configuration

All settings are environment variables (or lines in `.env`). See [`.env.example`](.env.example) for the full list.

| Variable | Default | Purpose |
|---|---|---|
| `MOSH_PORT` | `8790` | Port to listen on |
| `MOSH_HOST` | `127.0.0.1` | Bind address |
| `MOSH_DEFAULT_MODEL` | `qwen3:8b` | Model for the first bot |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Ollama endpoint |
| `VOICEID_URL` | `http://127.0.0.1:8775` | Speaker-verification service (`POST /verify`, `GET /health`) |
| `WHISPER_URL` | `http://127.0.0.1:8772` | Speech-to-text service (`POST /stt`, `GET /health`) |
| `AGENT_URL`, `AGENT_HEALTH_PATH` | `http://127.0.0.1:8765`, `/api/health` | Agent to pause and how to check it is up |
| `AGENT_CMDLINE_REGEX` | unset | Regex matching the agent's main process command line. **Pause is disabled until set.** |
| `AGENT_DIR`, `AGENT_START_SCRIPT`, `AGENT_START_ARGS` | unset | How to relaunch the agent on restore |
| `AGENT_STOP_SCRIPT` | unset | Optional stop script (called with `-ServerPid`); otherwise `taskkill /T /F` |
| `AGENT_GUARD_PATH` | unset | Optional safety-guard endpoint on the agent |
| `KEEP_PORTS`, `KEEP_PROCESS_REGEX` | Ollama only | Services and child processes that must keep running |
| `EXTRA_STOP_REGEX` | unset | Other AI processes to stop while paused |
| `MOSH_DATA`, `MOSH_LOGS` | `./data`, `./logs` | Where chats, pause snapshots and logs are stored |

Pause and restore currently uses PowerShell, so it is Windows only. Chat, voice and the PWA work on any OS with Node.

### Run at logon (Windows, optional)

`run-hidden.vbs` starts the server with no window (it needs `node` on your PATH). Create a scheduled task named `Mosh-App` that runs it at logon, and `open-mosh.vbs` will start the task if needed and open the app.

### Install as an app

Open MOSCH in a Chromium-based browser or Safari and use "Install app" or "Add to Home Screen". Installing on a phone needs HTTPS (or `localhost`).

## Roadmap

All of these are planned and not built yet:

- Per-model **Unload button** and **idle-timeout controls** (today models stay loaded for a fixed 30 minutes).
- **Memory-fit warning** before loading a model that won't fit.
- **Multiple chats per bot**, with rename, duplicate and delete.
- **Agent state snapshot** before pause, so a paused agent can be restored to the same state.
- **Ouroboros**, every three days: gather public feedback, weight it, propose changes for approval, and append to the header timeline with a cited revision log. The scheduler is not built yet.
- Saved settings presets, message edit and regenerate, chat search and export, read-aloud replies, and a standard API.

## Security notes

- MOSCH has no authentication. Keep the default local-only bind, or put it behind a VPN or reverse proxy you control.
- Chat history is stored in plain JSON under `MOSH_DATA`. Do not commit that folder (it is in `.gitignore`).
- Voice input only works with a speaker-verification service you provide, and fails closed without it.

## License

[MIT](LICENSE)
