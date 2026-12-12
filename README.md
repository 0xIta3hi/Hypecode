# Hypecode — AI Command Bridge

**Hypecode (AI Command Bridge)** lets you run AI coding agents and shell commands locally on your PC while controlling approvals, streaming output, inspecting file diffs, and recovering sessions from your mobile device over a hardened WebSocket relay.

Execution always stays on your PC. The backend coordinates authentication, pairing, state validation, and real-time relay; the mobile app acts as your remote approval controller and live terminal/timeline interface.

---

## Key Features

- **Hardened Command Approval Gate** — Commands cannot execute without transitioning through an explicit `approved` state (`pending` → `approved` → `executing`). Denied, timed-out, cancelled, and unregistered decisions are rejected on both the relay and host runtime.
- **Risk Assessment & Git Snapshots** — Classifies commands (`low`, `medium`, `high`), flags shell chaining/redirection, automatically creates pre-execution Git checkpoint commits for high-risk commands, and supports one-tap workspace rollback from mobile.
- **Timeouts, Cancellation & Error Recovery** — Configurable approval expiration and execution watchdogs with `SIGTERM` → `SIGKILL` escalation, `AbortSignal`-linked cancellation for agent tool calls, and self-healing fix suggestions on command failures.
- **Idempotent Duplicate Suppression** — Stable `idempotencyKey` tracking across mobile, relay, and host prevents double execution when requests retry or sockets reconnect mid-flight.
- **Resumable Sessions & State Sync** — Transient disconnects preserve sessions through a grace period and automatically resume using timing-safe `reconnectToken`s, re-syncing pending commands and approvals via `session:sync` without requiring re-pairing.
- **Structured Audit Logging** — JSON-structured lifecycle events (`command.*`, `approval.*`, `session.*`, `chat.*`) with correlation IDs (`sessionId`, `commandId`, `approvalId`, `idempotencyKey`, `durationMs`, `exitCode`).
- **Standalone CLI (`hypecode`) & Multi-Agent Orchestrator** — Embedded bridge server, concurrent PTY agent orchestration (`agy`, `claude`, `copilot`, `ollama-claude`, `codex`), laptop process & file-diff attribution, terminal UI (`--tui`), and React Native / Expo mobile companion with a live **Orchestrator** screen.

---

## Architecture

```text
                   MOBILE CLIENT
               (React Native / Expo)
        Approvals · Live PTY · Timeline · Logs
                         │
                    HTTPS / WSS
                         │
               BACKEND BRIDGE SERVER
               (Node.js / Socket.IO)
        JWT + API Key Auth · Session Resumption
        Approval State Guard · Idempotency Cache
                         │
                     WebSocket
                         │
                    PC RUNTIME
         ┌───────────────┴───────────────┐
         │  Hypecode CLI (npm-package/)  │
         │  VS Code Extension (archived) │
         └───────────────────────────────┘
         Command Execution · Git Snapshots · PTY
```

---

## Repository Structure

| Directory | Purpose |
|---|---|
| [`backend/`](backend/) | Express + Socket.IO relay server with JWT/API-key auth, `SessionManager`, `AgentSessionStore`, and structured Winston logging |
| [`npm-package/`](npm-package/) | Standalone `hypecode` / `hpc` CLI + embedded server + `node-pty` multi-agent runner + TUI |
| [`mobile/`](mobile/) | Expo / React Native mobile app (Orchestrator, Agent CLI, Commands, Timeline, Logs, Settings) |
| [`extension/`](extension/) | VS Code extension runtime *(archived — see [`extension/ARCHIVED.md`](extension/ARCHIVED.md))* |
| [`test/`](test/) | End-to-end Socket.IO verification script ([`test/e2e-flow.mjs`](test/e2e-flow.mjs)) |
| [`docs/`](docs/) | Architecture, message schemas, extending, and testing documentation |

---

## Quick Start

### Prerequisites

- **Node.js** `>= 18` (tested on Node 20+ / 26)
- **npm** `>= 9`
- **Expo Go** on iOS/Android (or an emulator) for the mobile client

### Option 1: Standalone CLI (`hypecode`)

Run the bridge server and CLI host directly without VS Code:

```bash
cd npm-package
npm install
npm run build

# Start embedded bridge server + CLI client (prints Server URL, API Key, and 6-digit Pairing Code)
node dist/cli.js start
```

Other useful CLI modes:

```bash
node dist/cli.js start -a agy                      # Start with Antigravity CLI (agy) as default agent
node dist/cli.js start --tui                       # Launch interactive multi-agent TUI dashboard
node dist/cli.js connect -s <url> -k <key> -a copilot  # Connect CLI host to an existing server
node dist/cli.js run -s <url> -k <key> npm test    # Submit a single command for mobile approval
node dist/cli.js server                            # Start only the relay server
node dist/cli.js info                              # Show local LAN IP and environment info
```

### Option 2: All-in-One Dev Launcher

From the repository root:

```bash
./start.sh --install   # Installs deps and starts backend, pure-CLI host, and mobile Expo
```

Flags: `--no-mobile`, `--no-cli`, `--legacy-ext`, `--tunnel`.

### Option 3: Manual Setup (Backend + Mobile)

1. **Start the Backend**:
   ```bash
   cd backend
   npm install
   npm run build
   npm run dev
   ```
   Verify health at `http://localhost:3500/health`.

2. **Start the Mobile App**:
   ```bash
   cd mobile
   npm install
   npx expo start
   ```
   In the mobile **Settings** tab:
   - **Server URL**: `http://<PC-LAN-IP>:3500` *(use your machine's LAN IP on a physical phone, not `localhost`)*
   - **API Key**: `dev-api-key` *(or your `API_KEY` from `backend/.env`)*
   - Tap **Connect**, enter the **6-digit pairing code** displayed by the PC host, and tap **Pair**.

---

## Security & Reliability Model

| Mechanism | Behavior |
|---|---|
| **Authentication** | Extension/CLI authenticates with `API_KEY`; mobile exchanges `API_KEY` at `POST /api/auth/mobile-token` for a signed JWT. |
| **One-Time Pairing** | 6-digit pairing codes are invalidated immediately upon pairing. |
| **Token-Based Resume** | Both sides receive secret `reconnectToken`s validated via `crypto.timingSafeEqual` during `reconnectGraceMs` (default 5 min). |
| **Strict Approval State** | `executeCommand` refuses any command not in `approved` state; relay rejects `command:approve` / `chat:command-response` for unknown, expired, or settled IDs. |
| **Duplicate Prevention** | Requests carry stable `idempotencyKey`s deduplicated by a bounded TTL cache on the relay and host runtime. |
| **Execution Safeguards** | Shell metacharacters prevent `low`-risk classification; high-risk commands snapshot dirty Git working trees before execution. |

### Key Environment Variables (`backend/`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3500` | HTTP / WebSocket server port |
| `HOST` | `0.0.0.0` | Bind interface |
| `API_KEY` | `dev-api-key` | Shared secret for host auth and mobile token exchange |
| `JWT_SECRET` | `dev-secret-change-in-production` | Signing secret for mobile JWTs |
| `SESSION_EXPIRY` | `86400` | Session & JWT TTL in seconds |
| `RECONNECT_GRACE_MS` | `300000` | Grace window to resume a disconnected session |
| `APPROVAL_TIMEOUT_MS` | `120000` | Expiration window for pending command approvals |
| `IDEMPOTENCY_TTL_MS` | `600000` | Deduplication cache TTL |
| `LOG_LEVEL` | `info` | Winston log level (`debug`, `info`, `warn`, `error`) |

---

## Running Automated Tests

All packages include automated build + test checks using Node's built-in test runner (`node --test`):

```bash
# Backend unit + Socket.IO reconnection & deduplication tests
npm --prefix backend test

# Extension CommandManager & BridgeClient unit tests
npm --prefix extension test

# CLI package server + client integration tests
npm --prefix npm-package test

# Mobile BridgeService reconnection & retry tests
npm --prefix mobile test
```

To run the full end-to-end flow against a running backend on `localhost:3500`:

```bash
cd test
npm install
npm run e2e
```

---

## Cloud Deployment

`backend/` is stateless across sessions (in-memory coordination with optional `.hypecode/session.json` workspace event persistence) and can be containerized behind any HTTPS/WSS reverse proxy or load balancer (AWS EC2, Amazon EKS, or Docker):

1. Build with `cd backend && npm run build`.
2. Inject production `JWT_SECRET`, `API_KEY`, and `CORS_ORIGINS` at runtime.
3. Expose `/health` for readiness/liveness probes and enable WebSocket upgrade support on your reverse proxy.

---

## Troubleshooting

- **Mobile cannot connect on LAN**: Confirm your phone and PC are on the same Wi-Fi network, use `http://<PC-LAN-IP>:3500` (not `localhost`), and ensure port `3500` is open in your firewall.
- **Invalid or expired pairing code**: Pairing codes are single-use. If the session expired past `RECONNECT_GRACE_MS`, reconnect the PC host to generate a fresh code.
- **Inspecting audit logs**: Check the backend terminal for JSON-formatted `event` logs, or pass `HYPECODE_JSON_LOGS=1` when running the `hypecode` CLI.
