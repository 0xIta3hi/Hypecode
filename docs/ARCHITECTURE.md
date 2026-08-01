# Architecture & Implementation Guide

## System Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                          AI Command Bridge System                          │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌─────────────────────┐                          ┌──────────────────────┐  │
│  │   VS CODE EXTENSION │                          │    MOBILE APP        │  │
│  │   (TypeScript)      │                          │    (React Native)    │  │
│  │                     │                          │                      │  │
│  │ ┌─────────────────┐ │                          │ ┌──────────────────┐ │  │
│  │ │  extension.ts   │ │   Socket.IO (WSS)        │ │  Commands Screen │ │  │
│  │ │  (entry point)  │ │  ┌──────────────────┐    │ │  approve / deny  │ │  │
│  │ └────────┬────────┘ │  │                  │    │ └────────┬─────────┘ │  │
│  │          │          │  │  BACKEND BRIDGE   │    │          │          │  │
│  │ ┌────────▼────────┐ │  │  (Node/Express/  │    │ ┌────────▼─────────┐ │  │
│  │ │ bridge-client   │◄├──┤   Socket.IO)     │────┤►│  bridge.js       │ │  │
│  │ │ (WebSocket)     │ │  │                  │    │ │  (WebSocket)     │ │  │
│  │ └────────┬────────┘ │  │ ┌──────────────┐ │    │ └──────────────────┘ │  │
│  │          │          │  │ │ Session Mgr  │ │    │                      │  │
│  │ ┌────────▼────────┐ │  │ │ Auth (JWT)   │ │    │ ┌──────────────────┐ │  │
│  │ │ command-manager │ │  │ │ Socket Relay │ │    │ │  Logs Screen     │ │  │
│  │ │ (exec + stream) │ │  │ │ HTTP Routes  │ │    │ │  (real-time)     │ │  │
│  │ └────────┬────────┘ │  │ └──────────────┘ │    │ └──────────────────┘ │  │
│  │          │          │  │                  │    │                      │  │
│  │ ┌────────▼────────┐ │  └──────────────────┘    │ ┌──────────────────┐ │  │
│  │ │ VS Code Term.   │ │                          │ │  Settings Screen │ │  │
│  │ │ + child_process │ │                          │ │  (connect/pair)  │ │  │
│  │ └─────────────────┘ │                          │ └──────────────────┘ │  │
│  └─────────────────────┘                          └──────────────────────┘  │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Component Breakdown

### 1. VS Code Extension (`extension/`)

| File | Role |
|------|------|
| `src/extension.ts` | Entry point. Activates extension, registers all commands, wires components together. |
| `src/bridge-client.ts` | Socket.IO client connecting to backend. Handles auth, session events, message relay. |
| `src/command-manager.ts` | Command lifecycle: submit → pending → approve/deny → execute → stream output. Uses `child_process.exec()` for output capture, `vscode.window.createTerminal()` for UI visibility. |
| `src/status-bar.ts` | Status bar item showing connection state and pairing code. |
| `src/tree-view.ts` | Sidebar tree view provider showing pending/completed commands. |
| `src/logger.ts` | OutputChannel-based logger for debugging. |
| `src/types.ts` | Shared TypeScript interfaces and types. |

**Key Design Decisions:**
- Dual execution: `child_process` for capturing/streaming output + VS Code Terminal for user visibility
- Risk assessment via regex pattern matching (configurable)
- Commands queue locally even when mobile is not paired

### 2. Backend Bridge (`backend/`)

| File | Role |
|------|------|
| `src/server.ts` | Express + Socket.IO server setup, CORS, graceful shutdown. |
| `src/config.ts` | Environment variable loading via dotenv with validation. |
| `src/auth.ts` | JWT generation/verification + API key validation + Socket.IO auth middleware. |
| `src/session-manager.ts` | In-memory session store with 6-digit pairing codes, socket/session mapping, auto-cleanup. |
| `src/socket-handler.ts` | Socket.IO event routing — relays events between paired extension/mobile clients. |
| `src/routes.ts` | REST API: health check, mobile token generation, session info. |

**Key Design Decisions:**
- In-memory session store (swap to Redis/Postgres for production)
- One-time pairing codes (invalidated after use)
- Bidirectional relay via Socket.IO rooms
- Auth: API key for extension, JWT for mobile

### 3. Mobile App (`mobile/`)

| File | Role |
|------|------|
| `app/_layout.js` | Expo Router tab layout with Commands, Logs, Settings tabs. |
| `app/index.js` | **Commands Screen** — shows pending commands, approve/deny buttons, custom command input. |
| `app/logs.js` | **Logs Screen** — real-time stdout/stderr stream viewer with auto-scroll. |
| `app/settings.js` | **Settings Screen** — server URL, API key, pairing code entry, connection management. |
| `services/bridge.js` | Socket.IO client singleton — connects, pairs, relays events. |
| `services/api.js` | HTTP client for REST endpoints (token fetch, health check). |
| `constants/theme.js` | Dark theme colors, risk level colors, status labels. |

---

## End-to-End Message Flow

```
STEP  DIRECTION                    EVENT               DESCRIPTION
────  ─────────                    ─────               ───────────
 1    Extension → Backend          [connect]           Extension connects with API key
 2    Backend → Extension          session:created     Backend creates session + pairing code
 3    Mobile → Backend             [connect]           Mobile connects with JWT
 4    Mobile → Backend             session:pair        Mobile sends 6-digit code
 5    Backend → Extension+Mobile   session:paired      Both notified of pairing
 6    Extension → Backend          command:pending     AI suggests "npm run build"
 7    Backend → Mobile             command:pending     Mobile sees the command
 8    Mobile → Backend             command:approve     User taps Approve
 9    Backend → Extension          command:approve     Extension receives approval
10    Extension                    [exec]              Runs command via child_process
11    Extension → Backend          command:output      Streams stdout lines
12    Backend → Mobile             command:output      Mobile sees live output
13    Extension → Backend          command:complete    Exit code + duration
14    Backend → Mobile             command:complete    Mobile sees completion
```

---

## Security Model

1. **Extension → Backend**: Authenticated via static API key (sent in Socket.IO handshake)
2. **Mobile → Backend**: Authenticated via JWT (obtained by exchanging API key at `/api/auth/mobile-token`)
3. **Session Pairing**: 6-digit code displayed in VS Code, manually entered on mobile
4. **Message Isolation**: Socket.IO rooms ensure messages only flow between paired clients
5. **Command Risk Assessment**: Regex-based classification (low/medium/high)

---

## Scaling Notes

For production deployment:

| Concern | Current | Production |
|---------|---------|------------|
| Session store | In-memory Map | Redis / PostgreSQL |
| Auth | Single API key | Per-user OAuth + API keys |
| Transport | Single server | Socket.IO with Redis adapter (multi-node) |
| Logging | Winston console | ELK stack / CloudWatch |
| Mobile auth | JWT via API key | OAuth2 / biometric |
| Rate limiting | None | Express rate-limit + Socket.IO middleware |
