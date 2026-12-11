import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../dist/session-manager.js';

test('SessionManager creates session, pairs mobile once, and enforces one-time pairing code', () => {
  const manager = new SessionManager({ cleanupIntervalMs: 60_000 });
  try {
    const session = manager.createSession('ext-sock-1');
    assert.equal(session.status, 'created');
    assert.ok(session.extensionReconnectToken);
    assert.equal(session.pairingCode.length, 6);

    const paired = manager.pairMobile(session.pairingCode, 'mob-sock-1');
    assert.ok(paired);
    assert.equal(paired.id, session.id);
    assert.equal(paired.status, 'paired');
    assert.ok(paired.mobileReconnectToken);

    // One-time pairing code cannot be reused
    const secondPair = manager.pairMobile(session.pairingCode, 'mob-sock-2');
    assert.equal(secondPair, null);
  } finally {
    manager.dispose();
  }
});

test('SessionManager keeps session during reconnect grace period and validates resume tokens', () => {
  const manager = new SessionManager({ reconnectGraceMs: 5_000, cleanupIntervalMs: 60_000 });
  try {
    const session = manager.createSession('ext-1');
    manager.pairMobile(session.pairingCode, 'mob-1');

    // Disconnect both sides transiently
    manager.handleDisconnect('ext-1', 'transport close');
    manager.handleDisconnect('mob-1', 'ping timeout');

    const preserved = manager.getSession(session.id);
    assert.ok(preserved);
    assert.equal(preserved.status, 'disconnected');

    // Wrong token rejected
    const badResume = manager.resumeSession(session.id, 'wrong-token', 'extension', 'ext-2');
    assert.equal(badResume.ok, false);
    assert.equal(badResume.code, 'INVALID_TOKEN');

    // Valid extension resume
    const extResume = manager.resumeSession(session.id, session.extensionReconnectToken, 'extension', 'ext-2');
    assert.equal(extResume.ok, true);
    assert.equal(extResume.session?.extensionSocketId, 'ext-2');

    // Valid mobile resume
    const mobResume = manager.resumeSession(session.id, session.mobileReconnectToken, 'mobile', 'mob-2');
    assert.equal(mobResume.ok, true);
    assert.equal(mobResume.session?.mobileSocketId, 'mob-2');
    assert.equal(mobResume.session?.status, 'paired');
  } finally {
    manager.dispose();
  }
});

test('SessionManager destroys session after grace timeout expires', async () => {
  const manager = new SessionManager({ reconnectGraceMs: 30, cleanupIntervalMs: 60_000 });
  try {
    const session = manager.createSession('ext-1');
    manager.handleDisconnect('ext-1', 'transport close');

    await new Promise((r) => setTimeout(r, 60));
    manager.cleanup();

    assert.equal(manager.getSession(session.id), null);
  } finally {
    manager.dispose();
  }
});

test('SessionManager enforces command and approval decision state machine and timeouts', async () => {
  const manager = new SessionManager({ approvalTimeoutMs: 50, cleanupIntervalMs: 60_000 });
  try {
    const session = manager.createSession('ext-1');

    // Unknown command cannot be approved
    const unknown = manager.decideCommand(session.id, 'nonexistent', 'approve', 'mobile-user');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'NOT_FOUND');

    // Deny then attempt late approve -> ALREADY_SETTLED
    manager.registerPendingCommand(session.id, {
      commandId: 'cmd-1',
      command: 'echo hi',
      source: 'user',
      riskLevel: 'low',
    });
    const denyRes = manager.decideCommand(session.id, 'cmd-1', 'deny', 'mobile-user', 'nope');
    assert.equal(denyRes.ok, true);
    assert.equal(denyRes.command?.status, 'denied');

    const lateApprove = manager.decideCommand(session.id, 'cmd-1', 'approve', 'mobile-user');
    assert.equal(lateApprove.ok, false);
    assert.equal(lateApprove.code, 'ALREADY_SETTLED');

    // Timeout expiry prevents late approval
    manager.registerPendingCommand(session.id, {
      commandId: 'cmd-2',
      command: 'ls',
      source: 'user',
      riskLevel: 'low',
    });
    manager.registerPendingApproval(session.id, {
      approvalId: 'app-1',
      command: 'npm test',
      timeoutMs: 40,
    });

    await new Promise((r) => setTimeout(r, 70));

    const expiredCmd = manager.decideCommand(session.id, 'cmd-2', 'approve', 'mobile-user');
    assert.equal(expiredCmd.ok, false);
    assert.equal(expiredCmd.code, 'EXPIRED');

    const expiredApproval = manager.decideApproval(session.id, 'app-1', 'allow');
    assert.equal(expiredApproval.ok, false);
    assert.equal(expiredApproval.code, 'EXPIRED');
  } finally {
    manager.dispose();
  }
});
