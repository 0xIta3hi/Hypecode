/**
 * AI Command Bridge — End-to-End Test Script
 *
 * Simulates the full flow: Extension → Backend → Mobile → Backend → Extension
 * Run with: node test/e2e-flow.mjs
 *
 * Prerequisites: Backend server running on localhost:3500
 */

import { io } from 'socket.io-client';

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:3500';
const API_KEY = process.env.API_KEY || 'dev-api-key';

function log(label, ...args) {
  console.log(`[${new Date().toISOString()}] [${label}]`, ...args);
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getToken() {
  const res = await fetch(`${SERVER_URL}/api/auth/mobile-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: API_KEY }),
  });
  const data = await res.json();
  return data.token;
}

async function main() {
  console.log('═══════════════════════════════════════════════');
  console.log('  AI Command Bridge — End-to-End Flow Test');
  console.log('═══════════════════════════════════════════════\n');

  // ─── Step 1: Health Check ──────────────────────────────────

  log('TEST', 'Step 1: Checking server health...');
  const healthRes = await fetch(`${SERVER_URL}/health`);
  const health = await healthRes.json();
  log('TEST', `Server status: ${health.status}, uptime: ${health.uptime.toFixed(1)}s`);

  // ─── Step 2: Connect Extension Client ──────────────────────

  log('TEST', 'Step 2: Connecting extension client...');
  const extensionSocket = io(SERVER_URL, {
    auth: { apiKey: API_KEY },
    transports: ['websocket'],
  });

  const sessionCreated = await new Promise((resolve) => {
    extensionSocket.on('session:created', (data) => {
      log('EXT', `Session created: ${data.sessionId}`);
      log('EXT', `Pairing code: ${data.pairingCode}`);
      resolve(data);
    });
  });

  await sleep(500);

  // ─── Step 3: Connect Mobile Client ─────────────────────────

  log('TEST', 'Step 3: Connecting mobile client...');
  const mobileToken = await getToken();
  log('MOBILE', `Got JWT token: ${mobileToken.slice(0, 20)}...`);

  const mobileSocket = io(SERVER_URL, {
    auth: { token: mobileToken },
    transports: ['websocket'],
  });

  await new Promise((resolve) => {
    mobileSocket.on('connect', () => {
      log('MOBILE', 'Connected');
      resolve();
    });
  });

  await sleep(500);

  // ─── Step 4: Pair Mobile with Extension ────────────────────

  log('TEST', `Step 4: Pairing mobile with code: ${sessionCreated.pairingCode}`);
  mobileSocket.emit('session:pair', { pairingCode: sessionCreated.pairingCode });

  await Promise.all([
    new Promise((resolve) => {
      mobileSocket.on('session:paired', (data) => {
        log('MOBILE', `Paired! Session: ${data.sessionId}`);
        resolve();
      });
    }),
    new Promise((resolve) => {
      extensionSocket.on('session:paired', (data) => {
        log('EXT', `Mobile paired! Session: ${data.sessionId}`);
        resolve();
      });
    }),
  ]);

  await sleep(500);

  // ─── Optional Chat Relay Check ───────────────────────────
  log('TEST', 'Step 4.5: Chat relay smoke test');
  const extChatReceived = new Promise((resolve) => {
    extensionSocket.on('chat:mobile-message', (env) => {
      log('EXT', 'Received chat from mobile:', env.payload.message);
      resolve();
    });
  });

  const mobChatReceived = new Promise((resolve) => {
    mobileSocket.on('chat:message', (env) => {
      log('MOBILE', 'Received chat from extension:', env.payload);
      resolve();
    });
  });

  // send one from extension
  extensionSocket.emit('chat:message', {
    id: 'chat-1',
    type: 'chat:message',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: { id: 'c1', role: 'assistant', content: 'Hello mobile', timestamp: new Date().toISOString(), source: 'vscode' },
  });

  // send one from mobile
  mobileSocket.emit('chat:mobile-message', {
    id: 'chat-2',
    type: 'chat:mobile-message',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: { message: 'Hello extension', id: 'm1' },
  });

  await Promise.all([extChatReceived, mobChatReceived]);
  await sleep(500);

  // ─── Step 5: Extension Sends Pending Command ───────────────

  log('TEST', 'Step 5: Extension sends pending command...');
  const commandId = 'test-cmd-' + Date.now();

  const mobileReceived = new Promise((resolve) => {
    mobileSocket.on('command:pending', (envelope) => {
      log('MOBILE', `Received pending command: ${envelope.payload.command}`);
      log('MOBILE', `Risk level: ${envelope.payload.riskLevel}`);
      resolve(envelope);
    });
  });

  extensionSocket.emit('command:pending', {
    id: 'msg-1',
    type: 'command:pending',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: {
      commandId,
      command: 'npm run build',
      source: 'copilot',
      description: 'Build the project',
      workingDirectory: '/home/user/project',
      riskLevel: 'medium',
    },
  });

  await mobileReceived;
  await sleep(500);

  // ─── Step 6: Mobile Approves Command ───────────────────────

  log('TEST', 'Step 6: Mobile approves command...');

  const extensionReceived = new Promise((resolve) => {
    extensionSocket.on('command:approve', (envelope) => {
      log('EXT', `Command approved! ID: ${envelope.payload.commandId}`);
      resolve(envelope);
    });
  });

  mobileSocket.emit('command:approve', {
    id: 'msg-2',
    type: 'command:approve',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: {
      commandId,
      approvedBy: 'mobile-user',
      modifications: null,
    },
  });

  await extensionReceived;
  await sleep(500);

  // ─── Step 7: Extension Streams Output ──────────────────────

  log('TEST', 'Step 7: Extension streams command output...');

  const outputReceived = new Promise((resolve) => {
    let count = 0;
    mobileSocket.on('command:output', (envelope) => {
      log('MOBILE', `Output [${envelope.payload.stream}]: ${envelope.payload.data.trim()}`);
      count++;
      if (count >= 3) resolve();
    });
  });

  for (let i = 1; i <= 3; i++) {
    extensionSocket.emit('command:output', {
      id: `msg-out-${i}`,
      type: 'command:output',
      sessionId: sessionCreated.sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        commandId,
        stream: 'stdout',
        data: `Building module ${i}/3...\n`,
        sequence: i,
      },
    });
    await sleep(200);
  }

  await outputReceived;
  await sleep(500);

  // ─── Step 8: Extension Sends Completion ────────────────────

  log('TEST', 'Step 8: Extension sends completion...');

  const completionReceived = new Promise((resolve) => {
    mobileSocket.on('command:complete', (envelope) => {
      log('MOBILE', `Command complete! Exit: ${envelope.payload.exitCode}, Duration: ${envelope.payload.duration}ms`);
      resolve(envelope);
    });
  });

  extensionSocket.emit('command:complete', {
    id: 'msg-done',
    type: 'command:complete',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: {
      commandId,
      exitCode: 0,
      duration: 2400,
    },
  });

  await completionReceived;

  // ─── Done ──────────────────────────────────────────────────

  console.log('\n═══════════════════════════════════════════════');
  console.log('  ✅ End-to-End Flow Test PASSED');
  console.log('═══════════════════════════════════════════════');
  console.log('\nFull message flow verified:');
  console.log('  Extension → Backend → Mobile  (command:pending)');
  console.log('  Mobile → Backend → Extension  (command:approve)');
  console.log('  Extension → Backend → Mobile  (command:output × 3)');
  console.log('  Extension → Backend → Mobile  (command:complete)');

  // Cleanup
  extensionSocket.disconnect();
  mobileSocket.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
