import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { SessionManager } from '../dist/session-manager.js';
import { AgentSessionStore } from '../dist/agent-session-store.js';
import { generateToken, socketAuthMiddleware } from '../dist/auth.js';
import { setupSocketHandlers } from '../dist/socket-handler.js';

async function startTestServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new SocketIOServer(httpServer, { transports: ['websocket'] });
  const sessionManager = new SessionManager({
    reconnectGraceMs: 10_000,
    approvalTimeoutMs: 5_000,
    cleanupIntervalMs: 60_000,
  });
  const agentStore = new AgentSessionStore();

  io.use((socket, next) => socketAuthMiddleware(socket, next));
  setupSocketHandlers(io, sessionManager, agentStore);

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  const url = `http://127.0.0.1:${addr.port}`;

  return {
    url,
    sessionManager,
    async close() {
      sessionManager.dispose();
      await agentStore.dispose();
      io.close();
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
}

function waitForEvent(socket, event, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for event: ${event}`));
    }, timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack) => resolve(ack));
  });
}

test('Socket relay hardens approvals, suppresses duplicates, and resumes sessions across reconnects', async () => {
  const srv = await startTestServer();
  const apiKey = process.env.API_KEY ?? 'dev-api-key';
  const mobileToken = generateToken({ clientType: 'mobile' });

  let ext = ioClient(srv.url, { auth: { apiKey }, transports: ['websocket'], reconnection: false });
  let mob = ioClient(srv.url, { auth: { token: mobileToken }, transports: ['websocket'], reconnection: false });

  try {
    const created = await waitForEvent(ext, 'session:created');
    assert.ok(created.sessionId);
    assert.ok(created.reconnectToken);

    await waitForEvent(mob, 'connect');

    const pairedPromise = waitForEvent(mob, 'session:paired');
    mob.emit('session:pair', { pairingCode: created.pairingCode });
    const paired = await pairedPromise;
    assert.equal(paired.sessionId, created.sessionId);
    assert.ok(paired.reconnectToken);

    // 1. Unregistered/fabricated command:approve is rejected
    const unregAck = await emitWithAck(mob, 'command:approve', {
      id: 'id-unreg',
      type: 'command:approve',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: { commandId: 'fake-cmd-id', approvedBy: 'mobile-user' },
    });
    assert.equal(unregAck.ok, false);
    assert.equal(unregAck.code, 'NOT_FOUND');

    // 2. Register pending command, deny it, then verify late approve fails
    const pendingReceived = waitForEvent(mob, 'command:pending');
    ext.emit('command:pending', {
      id: 'env-pend-1',
      type: 'command:pending',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        commandId: 'cmd-deny-test',
        command: 'rm -rf /tmp/foo',
        source: 'copilot',
        description: 'Dangerous command',
        workingDirectory: '/tmp',
        riskLevel: 'high',
      },
    });
    await pendingReceived;

    const extDenyPromise = waitForEvent(ext, 'command:deny');
    const denyAck = await emitWithAck(mob, 'command:deny', {
      id: 'idem-deny-1',
      idempotencyKey: 'idem-deny-1',
      type: 'command:deny',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: { commandId: 'cmd-deny-test', deniedBy: 'mobile-user', reason: 'Too risky' },
    });
    assert.equal(denyAck.ok, true);
    await extDenyPromise;

    const lateApproveAck = await emitWithAck(mob, 'command:approve', {
      id: 'idem-approve-after-deny',
      type: 'command:approve',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: { commandId: 'cmd-deny-test', approvedBy: 'mobile-user' },
    });
    assert.equal(lateApproveAck.ok, false);
    assert.equal(lateApproveAck.code, 'ALREADY_SETTLED');

    // 3. Duplicate command:custom with same idempotencyKey relays only once
    let customCount = 0;
    ext.on('command:custom', () => { customCount++; });

    const customPayload = {
      id: 'custom-1',
      idempotencyKey: 'custom-1',
      type: 'command:custom',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: { command: 'echo hello', description: 'test' },
    };
    const cAck1 = await emitWithAck(mob, 'command:custom', customPayload);
    const cAck2 = await emitWithAck(mob, 'command:custom', customPayload);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(cAck1.ok, true);
    assert.equal(cAck2.ok, true);
    assert.equal(cAck2.duplicate, true);
    assert.equal(customCount, 1);

    // 4. Duplicate chat:command-response relays only once
    let chatRespCount = 0;
    ext.on('chat:command-response', () => { chatRespCount++; });

    const approvalProm = waitForEvent(mob, 'chat:command-approval');
    ext.emit('chat:command-approval', {
      id: 'app-env-1',
      type: 'chat:command-approval',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: { approvalId: 'app-1', command: 'npm test', description: 'run tests' },
    });
    await approvalProm;

    const respEnvelope = {
      id: 'approval:app-1',
      idempotencyKey: 'approval:app-1',
      type: 'chat:command-response',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: { approvalId: 'app-1', decision: 'allow' },
    };
    const rAck1 = await emitWithAck(mob, 'chat:command-response', respEnvelope);
    const rAck2 = await emitWithAck(mob, 'chat:command-response', respEnvelope);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(rAck1.ok, true);
    assert.equal(rAck2.ok, true);
    assert.equal(rAck2.duplicate, true);
    assert.equal(chatRespCount, 1);

    // 5. Pending command + orchestration state stay queued for sync across mobile reconnect
    const pend2Prom = waitForEvent(mob, 'command:pending');
    ext.emit('command:pending', {
      id: 'env-pend-2',
      type: 'command:pending',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        commandId: 'cmd-sync-1',
        command: 'git status',
        source: 'user',
        description: 'status',
        workingDirectory: '/tmp',
        riskLevel: 'low',
      },
    });
    await pend2Prom;

    const orchProm = waitForEvent(mob, 'orchestration:state');
    ext.emit('orchestration:state', {
      id: 'env-orch-1',
      type: 'orchestration:state',
      sessionId: created.sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        sessionId: created.sessionId,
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
          editedFiles: ['src/index.ts'],
          recentCommands: [],
        }],
        recentActivities: [],
        timestamp: new Date().toISOString(),
      },
    });
    await orchProm;

    // Extension disconnects and reconnects with reconnectToken
    const mobExtDisconn = waitForEvent(mob, 'session:extension-disconnected');
    ext.disconnect();
    await mobExtDisconn;

    const mobExtReconn = waitForEvent(mob, 'session:extension-reconnected');
    ext = ioClient(srv.url, {
      auth: { apiKey, sessionId: created.sessionId, reconnectToken: created.reconnectToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const extResumed = await waitForEvent(ext, 'session:resumed');
    await mobExtReconn;
    assert.equal(extResumed.sessionId, created.sessionId);
    assert.equal(extResumed.mobileConnected, true);

    // Mobile disconnects and reconnects with reconnectToken, receiving session:sync
    const extMobDisconn = waitForEvent(ext, 'session:mobile-disconnected');
    mob.disconnect();
    await extMobDisconn;

    const extMobReconn = waitForEvent(ext, 'session:mobile-reconnected');
    mob = ioClient(srv.url, {
      auth: { token: mobileToken, sessionId: created.sessionId, reconnectToken: paired.reconnectToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const [mobResumed, mobSync] = await Promise.all([
      waitForEvent(mob, 'session:resumed'),
      waitForEvent(mob, 'session:sync'),
      extMobReconn,
    ]);

    assert.equal(mobResumed.sessionId, created.sessionId);
    assert.equal(mobSync.extensionConnected, true);
    assert.ok(mobSync.pendingCommands.some((c) => c.commandId === 'cmd-sync-1'));
    assert.equal(mobSync.orchestrationState?.activeAgentId, 'claude-1');
    assert.equal(mobSync.orchestrationState?.agents?.[0]?.name, 'Claude #1');
  } finally {
    ext.disconnect();
    mob.disconnect();
    await srv.close();
  }
});
