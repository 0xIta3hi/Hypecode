import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const vscodeMock = require('./helpers/vscode-mock.cjs');
const { CommandManager } = require('../dist/command-manager.js');

class MockBridge extends EventEmitter {
  constructor() {
    super();
    this.session = { sessionId: 'sess-test-1' };
    this.sent = [];
  }
  sendPendingCommand(p) { this.sent.push({ type: 'command:pending', payload: p }); }
  sendCommandOutput(p) { this.sent.push({ type: 'command:output', payload: p }); }
  sendCommandComplete(p) { this.sent.push({ type: 'command:complete', payload: p }); }
  sendCommandStatus(p) { this.sent.push({ type: 'command:status', payload: p }); }
  sendCommandSuggestFix(p) { this.sent.push({ type: 'command:suggest_fix', payload: p }); }
  sendAgentCommandRun(p) { this.sent.push({ type: 'agent:command-run', payload: p }); }
}

test('CommandManager blocks unapproved and denied commands from executing', async () => {
  vscodeMock.__setRequireApproval(true);
  const bridge = new MockBridge();
  const manager = new CommandManager(bridge, { approvalTimeoutMs: 5_000, executionTimeoutMs: 5_000 });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-cmd-test-'));
  const marker = path.join(tmpDir, 'should-not-exist.txt');

  try {
    const pending = manager.submitCommand(`touch "${marker}"`, 'copilot', 'create marker', tmpDir);
    assert.equal(pending.status, 'pending');

    // Direct call to executeCommand on pending command MUST be blocked
    await manager.executeCommand(pending.commandId);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(manager.getCommand(pending.commandId).status, 'pending');

    // Deny command, then verify executeCommand & late approve both refuse to execute
    bridge.emit('command:deny', { commandId: pending.commandId, deniedBy: 'mobile', reason: 'no' });
    assert.equal(manager.getCommand(pending.commandId).status, 'denied');

    await manager.executeCommand(pending.commandId);
    bridge.emit('command:approve', { commandId: pending.commandId, approvedBy: 'mobile' });
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(fs.existsSync(marker), false);
    assert.equal(manager.getCommand(pending.commandId).status, 'denied');
  } finally {
    manager.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CommandManager executes approved command exactly once and re-assesses modified risk', async () => {
  vscodeMock.__setRequireApproval(true);
  const bridge = new MockBridge();
  const manager = new CommandManager(bridge);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-cmd-once-'));
  const counterFile = path.join(tmpDir, 'count.log');

  try {
    const pending = manager.submitCommand('echo safe', 'user', 'safe cmd', tmpDir);
    assert.equal(pending.riskLevel, 'low');

    // Approve with modification that appends once to counterFile
    bridge.emit('command:approve', {
      commandId: pending.commandId,
      approvedBy: 'mobile-user',
      modifications: `echo ran >> "${counterFile}"`,
    });

    // Duplicate approve should be ignored
    bridge.emit('command:approve', {
      commandId: pending.commandId,
      approvedBy: 'mobile-user',
    });

    await new Promise((r) => setTimeout(r, 200));

    const cmd = manager.getCommand(pending.commandId);
    assert.equal(cmd.status, 'completed');
    assert.equal(cmd.originalCommand, 'echo safe');
    assert.equal(cmd.riskLevel, 'medium');

    const lines = fs.readFileSync(counterFile, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1, 'Command must execute exactly once');

    const completions = bridge.sent.filter((m) => m.type === 'command:complete');
    assert.equal(completions.length, 1);
    assert.equal(completions[0].payload.exitCode, 0);
  } finally {
    manager.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CommandManager deduplicates command:custom by idempotencyKey and enforces requireApproval', async () => {
  vscodeMock.__setRequireApproval(true);
  const bridge = new MockBridge();
  const manager = new CommandManager(bridge);

  try {
    bridge.emit('command:custom', { command: 'echo hi', description: 'hi', idempotencyKey: 'custom-dup-1' });
    bridge.emit('command:custom', { command: 'echo hi', description: 'hi', idempotencyKey: 'custom-dup-1' });

    const all = manager.getAllCommands();
    assert.equal(all.length, 1);
    assert.equal(all[0].status, 'pending', 'Custom command must stay pending when requireApproval=true');
  } finally {
    manager.dispose();
  }
});

test('CommandManager handles approval timeout, execution timeout, and cancellation', async () => {
  vscodeMock.__setRequireApproval(true);
  const bridge = new MockBridge();
  const manager = new CommandManager(bridge, {
    approvalTimeoutMs: 60,
    executionTimeoutMs: 120,
    killGraceMs: 50,
  });

  try {
    // 1. Approval timeout
    const p1 = manager.submitCommand('echo never', 'user');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(manager.getCommand(p1.commandId).status, 'timed_out');
    assert.equal(manager.approveCommand(p1.commandId, 'mobile'), false);

    // 2. Execution timeout
    const p2 = manager.submitCommand('sleep 5', 'user');
    assert.equal(manager.approveCommand(p2.commandId, 'mobile'), true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(manager.getCommand(p2.commandId).status, 'timed_out');

    // 3. Cancellation while running
    const p3 = manager.submitCommand('sleep 5', 'user');
    assert.equal(manager.approveCommand(p3.commandId, 'mobile'), true);
    await new Promise((r) => setTimeout(r, 40));
    const cancelled = manager.cancelCommand(p3.commandId, 'user_stopped');
    assert.equal(cancelled, true);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(manager.getCommand(p3.commandId).status, 'cancelled');
  } finally {
    manager.dispose();
  }
});
