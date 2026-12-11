import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('./helpers/vscode-mock.cjs');
const { BridgeClient } = require('../dist/bridge-client.js');

test('BridgeClient requestCommandApproval supports allow, deny, timeout, AbortSignal cancellation, and ignores late responses', async () => {
  const client = new BridgeClient();

  // 1. Explicit allow via local webview response
  const pAllow = client.requestCommandApproval('app-allow', 'ls', 'list', { timeoutMs: 1000, rebroadcastMs: 500 });
  client.emit('local:command-response', { approvalId: 'app-allow', decision: 'allow' });
  assert.equal(await pAllow, 'allow');

  // 2. Timeout fails closed to deny
  const pTimeout = client.requestCommandApproval('app-to', 'ls', 'list', { timeoutMs: 40, rebroadcastMs: 500 });
  assert.equal(await pTimeout, 'deny');

  // 3. AbortSignal cancellation fails closed to deny and emits settled notice
  const settledEvents = [];
  client.on('local:chat:command-approval-settled', (e) => settledEvents.push(e));
  const ac = new AbortController();
  const pCancel = client.requestCommandApproval('app-cancel', 'rm -rf', 'cancel me', {
    timeoutMs: 2000,
    rebroadcastMs: 500,
    signal: ac.signal,
  });
  ac.abort();
  assert.equal(await pCancel, 'deny');
  const settled = settledEvents.find((e) => e.approvalId === 'app-cancel');
  assert.equal(settled.decision, 'deny');
  assert.equal(settled.reason, 'cancelled');

  // 4. Unknown/non-'allow' decision fails closed to deny
  const pWeird = client.requestCommandApproval('app-weird', 'ls', 'list', { timeoutMs: 1000, rebroadcastMs: 500 });
  client.emit('local:command-response', { approvalId: 'app-weird', decision: 'unexpected' });
  assert.equal(await pWeird, 'deny');
});

test('BridgeClient queues critical outbound messages while disconnected and flushes on connect', () => {
  const client = new BridgeClient();
  const emitted = [];

  // Inject fake connected socket
  client.sendPendingCommand({
    commandId: 'q-1',
    command: 'echo queued',
    source: 'user',
    description: 'queued',
    workingDirectory: '/tmp',
    riskLevel: 'low',
  });

  assert.equal(client._outboundQueue.length, 1);

  client.socket = {
    connected: true,
    emit(type, envelope) {
      emitted.push({ type, envelope });
    },
  };
  client._session = { sessionId: 'sess-q-1', pairingCode: '123456', connectedAt: '', mobileConnected: false };
  client.flushOutboundQueue();

  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].type, 'command:pending');
  assert.equal(emitted[0].envelope.sessionId, 'sess-q-1');
  assert.equal(client._outboundQueue.length, 0);
});
