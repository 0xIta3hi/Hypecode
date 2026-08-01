# AI Command Bridge — PC Runtime + Mobile Continuation

This project runs the AI agent on your **PC** (inside VS Code extension runtime), while your phone acts as a **remote control + mirror**.

You can:
- run the same agent from mobile,
- approve/deny commands,
- see streamed responses,
- continue from where you left off after reconnecting mobile.

---

## 1) Install GitHub Copilot CLI (first step)

> Copilot CLI is optional for this bridge runtime today, but install it now so your machine is ready for direct CLI workflows.

### Prerequisites
- GitHub account with Copilot access
- `gh` (GitHub CLI)

### Install `gh`

Linux (Debian/Ubuntu):

```bash
sudo apt update
sudo apt install gh
```

Authenticate:

```bash
gh auth login
```

### Install Copilot CLI extension

```bash
gh extension install github/gh-copilot
```

Verify:

```bash
gh copilot --help
```

Optional smoke test:

```bash
gh copilot suggest "how do I list files in bash"
```

---

## 2) Start backend bridge on PC

From repo root:

```bash
cd ai-command-bridge/backend
npm install
npm run build
npm run dev
```

Server should be available at:

```text
http://<PC-LAN-IP>:3500
```

If needed, open firewall port `3500` for LAN devices.

---

## 3) Run VS Code extension on PC

1. Open folder `ai-command-bridge/extension` in VS Code.
2. Install dependencies:

```bash
npm install
npm run build
```

3. Press `F5` to launch Extension Development Host.
4. In the dev host, run command: **AI Bridge: Connect**.
5. Set `ai-bridge.serverUrl` to your backend URL and provide API key.
6. You will get a 6-digit pairing code.

At this point, the agent runtime is active on PC.

---

## 4) Run mobile app and pair

From repo root:

```bash
cd ai-command-bridge/mobile
npm install
npx expo start
```

On mobile:
1. Open **Settings** tab.
2. Enter backend URL (`http://<PC-LAN-IP>:3500`) and API key.
3. Connect.
4. Enter the 6-digit pairing code from VS Code.

---

## 5) What runs where

- **PC (source of truth):** AI loop, tools, file edits, command execution, approvals processing.
- **Backend bridge:** Socket relay between extension and mobile.
- **Mobile app:** UI mirror + input device for messages, model/mode control, allow/deny.

---

## 6) Continue from where you left off

When mobile re-pairs to the same active extension session, the extension now replays recent chat history to mobile.

That means mobile can recover:
- previous user/assistant messages,
- tool action summaries attached to assistant messages,
- ongoing flow context from the same PC-side agent session.

Notes:
- Session persistence is tied to the active extension session.
- If extension restarts and session is recreated, a new pairing is required.

---

## 7) "Just like CLI" behavior status

Currently supported end-to-end:
- message send/receive (mobile ↔ extension),
- streamed response chunks,
- command allow/deny flow,
- model selection,
- mode sync (`agent`, `ask`, `plan`),
- cancel current generation,
- session history replay on re-pair.

Roadmap for fuller CLI parity (next):
- direct process adapter to mirror raw `gh copilot` terminal transcript/events,
- richer command execution timeline with exact stdout/stderr chunks,
- explicit run/session IDs exposed in mobile UI.

---

## 8) Quick troubleshooting

- Mobile cannot connect:
	- verify backend is running,
	- use PC LAN IP (not `localhost`) on phone,
	- verify port `3500` is reachable.

- Paired but no responses:
	- ensure VS Code extension is connected and Copilot is signed in,
	- check VS Code output logs for extension errors.

- Approval seems stuck:
	- app retries approval delivery automatically,
	- if session changed, re-pair with the latest code.
