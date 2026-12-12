/**
 * AI Command Bridge — End-to-End Test Script
 *
 * Simulates the full flow: Extension → Backend → Mobile → Backend → Extension
 * Includes assertions for approval hardening, deduplication, and reconnection.
 * Run with: node test/e2e-flow.mjs
 *
 * Prerequisites: Backend server running on localhost:3500
 */

import assert from 'node:assert/strict';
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
  assert.equal(res.status, 200);
  const data = await res.json();
  return data.token;
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack) => resolve(ack));
  });
}

async function main() {
  console.log('═══════════════════════════════════════════════');
  console.log('  AI Command Bridge — End-to-End Flow Test');
  console.log('═══════════════════════════════════════════════\n');

  log('TEST', 'Step 1: Checking server health...');
  const healthRes = await fetch(`${SERVER_URL}/health`);
  const health = await healthRes.json();
  assert.equal(health.status, 'ok');
  log('TEST', `Server status: ${health.status}, uptime: ${health.uptime.toFixed(1)}s`);

  log('TEST', 'Step 2: Connecting extension client...');
  let extensionSocket = io(SERVER_URL, {
    auth: { apiKey: API_KEY },
    transports: ['websocket'],
    reconnection: false,
  });

  const sessionCreated = await new Promise((resolve) => {
    extensionSocket.on('session:created', (data) => {
      log('EXT', `Session created: ${data.sessionId}`);
      log('EXT', `Pairing code: ${data.pairingCode}`);
      resolve(data);
    });
  });
  assert.ok(sessionCreated.reconnectToken, 'Expected reconnectToken on session:created');

  await sleep(200);

  log('TEST', 'Step 3: Connecting mobile client...');
  const mobileToken = await getToken();
  let mobileSocket = io(SERVER_URL, {
    auth: { token: mobileToken },
    transports: ['websocket'],
    reconnection: false,
  });

  await new Promise((resolve) => {
    mobileSocket.on('connect', () => {
      log('MOBILE', 'Connected');
      resolve();
    });
  });

  log('TEST', `Step 4: Pairing mobile with code: ${sessionCreated.pairingCode}`);
  const pairedPromise = Promise.all([
    new Promise((resolve) => {
      mobileSocket.on('session:paired', (data) => {
        log('MOBILE', `Paired! Session: ${data.sessionId}`);
        resolve(data);
      });
    }),
    new Promise((resolve) => {
      extensionSocket.on('session:paired', (data) => {
        log('EXT', `Mobile paired! Session: ${data.sessionId}`);
        resolve(data);
      });
    }),
  ]);
  mobileSocket.emit('session:pair', { pairingCode: sessionCreated.pairingCode });
  const [mobilePaired] = await pairedPromise;
  assert.ok(mobilePaired.reconnectToken, 'Expected mobile reconnectToken on session:paired');

  log('TEST', 'Step 5: Extension sends pending command...');
  const commandId = 'test-cmd-' + Date.now();
  const mobileReceived = new Promise((resolve) => {
    mobileSocket.on('command:pending', (envelope) => resolve(envelope));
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

  log('TEST', 'Step 6: Mobile approves command (and duplicate retry is suppressed)...');
  let approveCount = 0;
  const extensionReceived = new Promise((resolve) => {
    extensionSocket.on('command:approve', (envelope) => {
      approveCount++;
      resolve(envelope);
    });
  });

  const approveEnv = {
    id: `approve-${commandId}`,
    idempotencyKey: `approve-${commandId}`,
    type: 'command:approve',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: {
      commandId,
      approvedBy: 'mobile-user',
      modifications: null,
    },
  };
  const ack1 = await emitWithAck(mobileSocket, 'command:approve', approveEnv);
  const ack2 = await emitWithAck(mobileSocket, 'command:approve', approveEnv);
  await extensionReceived;
  await sleep(100);
  assert.equal(ack1.ok, true);
  assert.equal(ack2.ok, true);
  assert.equal(ack2.duplicate, true);
  assert.equal(approveCount, 1);

  log('TEST', 'Step 7: Verifying denied command cannot be approved...');
  const deniedCmdId = 'test-deny-' + Date.now();
  const denyPending = new Promise((resolve) => {
    mobileSocket.once('command:pending', resolve);
  });
  extensionSocket.emit('command:pending', {
    id: 'msg-deny-pending',
    type: 'command:pending',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: {
      commandId: deniedCmdId,
      command: 'rm -rf /tmp/danger',
      source: 'copilot',
      description: 'Denied command',
      workingDirectory: '/tmp',
      riskLevel: 'high',
    },
  });
  await denyPending;

  const denyAck = await emitWithAck(mobileSocket, 'command:deny', {
    id: `deny-${deniedCmdId}`,
    idempotencyKey: `deny-${deniedCmdId}`,
    type: 'command:deny',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: { commandId: deniedCmdId, deniedBy: 'mobile-user', reason: 'blocked' },
  });
  assert.equal(denyAck.ok, true);

  const lateApproveAck = await emitWithAck(mobileSocket, 'command:approve', {
    id: `approve-${deniedCmdId}`,
    idempotencyKey: `approve-${deniedCmdId}`,
    type: 'command:approve',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: { commandId: deniedCmdId, approvedBy: 'mobile-user' },
  });
  assert.equal(lateApproveAck.ok, false);
  assert.equal(lateApproveAck.code, 'ALREADY_SETTLED');

  log('TEST', 'Step 8: Testing extension & mobile reconnection resumption...');
  extensionSocket.disconnect();
  await sleep(100);
  extensionSocket = io(SERVER_URL, {
    auth: {
      apiKey: API_KEY,
      sessionId: sessionCreated.sessionId,
      reconnectToken: sessionCreated.reconnectToken,
    },
    transports: ['websocket'],
    reconnection: false,
  });
  await new Promise((resolve, reject) => {
    extensionSocket.once('session:resumed', (data) => {
      assert.equal(data.sessionId, sessionCreated.sessionId);
      resolve();
    });
    extensionSocket.once('session:created', () => reject(new Error('Should have resumed existing session')));
  });

  mobileSocket.disconnect();
  await sleep(100);
  mobileSocket = io(SERVER_URL, {
    auth: {
      token: mobileToken,
      sessionId: sessionCreated.sessionId,
      reconnectToken: mobilePaired.reconnectToken,
    },
    transports: ['websocket'],
    reconnection: false,
  });
  await new Promise((resolve) => {
    mobileSocket.once('session:resumed', (data) => {
      assert.equal(data.sessionId, sessionCreated.sessionId);
      resolve();
    });
  });

  log('TEST', 'Step 9: Verifying multi-agent orchestration relay...');
  const orchReceived = new Promise((resolve) => {
    mobileSocket.once('orchestration:state', (env) => resolve(env));
  });
  extensionSocket.emit('orchestration:state', {
    id: 'e2e-orch-1',
    type: 'orchestration:state',
    sessionId: sessionCreated.sessionId,
    timestamp: new Date().toISOString(),
    payload: {
      sessionId: sessionCreated.sessionId,
      activeAgentId: 'claude-1',
      agents: [{
        agentId: 'claude-1',
        agentType: 'claude',
        name: 'Claude #1',
        cwd: '/tmp',
        status: 'running',
        managed: true,
        startedAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
        editedFiles: ['README.md'],
        recentCommands: [],
      }],
      recentActivities: [],
      timestamp: new Date().toISOString(),
    },
  });
  const orchEnv = await orchReceived;
  assert.equal(orchEnv.payload.activeAgentId, 'claude-1');

  const syncAfterOrch = new Promise((resolve) => {
    mobileSocket.once('session:sync', (sync) => resolve(sync));
  });
  mobileSocket.emit('session:sync-request', {});
  const syncData = await syncAfterOrch;
  assert.equal(syncData.orchestrationState?.activeAgentId, 'claude-1');

  console.log('\n═══════════════════════════════════════════════');
  console.log('  ✅ End-to-End Flow Test PASSED');
  console.log('═══════════════════════════════════════════════');

  extensionSocket.disconnect();
  mobileSocket.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
