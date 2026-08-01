# Hypecode

Hypecode is an all-in-one CLI to run AI agents (Claude, Copilot, Ollama) with mobile pairing via AI Command Bridge.

## Quick Start

```bash
npm install -g hypecode
hypecode start
```

## Features

- **Mobile Control**: Approve or deny AI commands from your phone.
- **Terminal Mirroring**: See real-time terminal output on your mobile device.
- **Self-Healing**: Automatically detects common CLI errors and suggests fixes.
- **Context Handoff**: Generate markdown summaries of your session to pass context between agents.
- **File Watching**: Automatically tracks file changes and builds a session timeline.
- **TUI Mode**: A beautiful terminal dashboard for managing your AI sessions.

## Local Development And Testing

### Prerequisites

- Node.js >= 18
- npm
- Expo (for mobile app)

### 1) Install Dependencies

```bash
cd ai-command-bridge/npm-package
npm install
```

### 2) Build

```bash
npm run build
```

### 3) Test Locally (No Global Install)

```bash
node dist/cli.js --help
node dist/cli.js info
node dist/cli.js mobile
node dist/cli.js start --help
node dist/cli.js server --help
```

### 4) Link Locally (Optional)

```bash
npm link
hypecode info
hypecode start
```

If `hypecode: command not found` appears after `npm link`, your npm global bin is not on `PATH`.

Use one of these:

```bash
# reliable local execution
node dist/cli.js info

# find npm global bin and add it to PATH for current shell
npm prefix -g
export PATH="$(npm prefix -g)/bin:$PATH"

# then retry
hypecode info
```

## Run The Full System

### Terminal 1: Mobile App

```bash
cd ../mobile
npm install
npx expo start
```

### Terminal 2: Hypecode Bridge

```bash
cd ../npm-package
hypecode start
```

Hypecode prints:

- Server URL
- API Key
- Pairing code

## Agent Launch Flow

`hypecode start` does not auto-start any agent.

After pairing, choose and start the agent from the mobile app Agents tab.

When started from the app, the package runs the agent as a managed session so output is streamed back to the app.

`hypecode connect` can still launch an agent in a separate terminal when used.

You can choose agents from the app:

```bash
# choose in app: claude / copilot / ollama-claude
```

## TUI Mode

Run a terminal UI dashboard:

```bash
hypecode start --tui
```

Inside TUI:

- `s` start server
- `a` start claude
- `x` stop sessions
- `c` clear logs
- `h` help
- `q` quit

## Commands

### `hypecode start`

Start bridge + pairing flow.

Note for VS Code users:

- Use one integrated terminal tab for `hypecode start`
- Choose/start agent from the mobile app Agents tab

Options:

- `-p, --port <port>` server port (default `3500`)
- `-d, --cwd <dir>` working directory
- `-v, --verbose` verbose logs
- `--tui` launch TUI mode

### `hypecode server`

Start bridge server only.

### `hypecode connect`

Connect to an existing bridge server.

### `hypecode mobile`

Show mobile setup instructions.

### `hypecode info`

Show network and runtime info.

## Publishing

For complete npm release steps, see [PUBLISHING.md](./PUBLISHING.md).

## License

MIT
