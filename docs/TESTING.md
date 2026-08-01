# Local Testing Guide

## Prerequisites

- Node.js 20+
- npm 10+
- VS Code 1.85+
- Expo CLI (`npx expo`) for mobile

---

## Step 1: Start the Backend Server

```bash
cd backend
npm install
cp .env.example .env    # edit JWT_SECRET and API_KEY for production
npm run dev
```

You should see:
```
🚀 AI Command Bridge server running at http://0.0.0.0:3500
```

Verify with:
```bash
curl http://localhost:3500/health
```

---

## Step 2: Launch the VS Code Extension

```bash
cd extension
npm install
npm run compile

```

Then in VS Code:
1. Open the `extension/` folder
2. Press **F5** to launch the Extension Development Host
3. In the new VS Code window, run command: **AI Bridge: Connect**
4. Enter the API key (default: `dev-api-key`)
5. Note the 6-digit pairing code shown in the notification

---

## Step 3: Run the Mobile App

```bash
cd mobile
npm install
npx expo start
```

Then on your phone or simulator:
1. Open the app → go to **Settings** tab
2. Enter server URL: `http://<your-local-ip>:3500`
   - Use your machine's LAN IP, not `localhost` (the phone can't reach localhost)
   - Find it with: `hostname -I` (Linux) or `ifconfig | grep inet` (macOS)
3. Enter API key: `dev-api-key`
4. Tap **Connect**
5. Enter the 6-digit pairing code from VS Code
6. Tap **Pair**

---

## Step 4: Test the Flow

### From VS Code:
1. Run command: **AI Bridge: Submit Command for Approval**
2. Enter a command like: `echo "Hello from AI Bridge"`
3. Watch it appear on the mobile app

### From Mobile:
1. Tap **Approve** on the command card
2. Watch the output stream in the **Logs** tab
3. Or tap **Deny** to reject

### Custom Command from Mobile:
1. In the **Commands** tab, use the input field at the bottom
2. Type `ls -la` and tap **Send**
3. It will execute in VS Code and stream output back

---

## Step 5: Run the E2E Test

This automated test verifies the full flow without needing the extension or mobile app:

```bash
# Make sure the backend is running first
cd test
npm install
npm run e2e
```

Expected output:
```
═══════════════════════════════════════════════
  AI Command Bridge — End-to-End Flow Test
═══════════════════════════════════════════════

[...timestamped log entries...]

═══════════════════════════════════════════════
  ✅ End-to-End Flow Test PASSED
═══════════════════════════════════════════════
```

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Mobile can't connect | Use LAN IP instead of localhost. Ensure same WiFi network. |
| "Authentication failed" | Check API_KEY matches in .env and client config. |
| "Invalid pairing code" | Code is one-time-use. Restart extension to get a new one. |
| Extension doesn't activate | Check Output panel → "AI Command Bridge" for errors. |
| CORS errors | Add your mobile's Expo dev URL to CORS_ORIGINS in .env. |

---

## Development Workflow

### Backend: auto-restart on changes
```bash
cd backend && npm run dev    # uses tsx watch
```

### Extension: watch mode
```bash
cd extension && npm run watch   # recompile on changes, then reload extension host
```

### Mobile: Expo hot-reload
```bash
cd mobile && npx expo start    # auto-reloads on save
```
