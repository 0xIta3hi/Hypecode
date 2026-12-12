import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BridgeService, ConnectionState } from '../services/bridge.js';

class FakeSocket extends EventEmitter {
  constructor(auth) {
    super();
    this.auth = auth;
    this.connected = true;
    this.emitted = [];
  }
  emit(event, ...args) {
    if (event === 'session:pair' || event === 'session:resume' || event === 'chat:command-response' || event === 'command:approve' || event === 'command:custom') {
      this.emitted.push({ event, args });
      return true;
    }
    return super.emit(event, ...args);
  }
  triggerServer(event, ...args) {
    return super.emit(event, ...args);
  }
  disconnect() {
    this.connected = false;
  }
}

test('BridgeService respondCommandApproval clears fallback timer after ack and uses stable idempotencyKey', async () => {
  const svc = new BridgeService();
  let fakeSocket;
  svc.ioFactory = (_url, opts) => {
    fakeSocket = new FakeSocket(opts.auth);
    return fakeSocket;
  };

  svc.connect('http://localhost:3500', 'jwt-1');
  fakeSocket.triggerServer('connect');
  fakeSocket.triggerServer('session:paired', { sessionId: 'sess-1', reconnectToken: 'tok-1' });

  let deliveredCount = 0;
  svc.on('approval:delivered', () => { deliveredCount++; });

  svc.respondCommandApproval('app-1', 'allow');
  assert.equal(fakeSocket.emitted.filter((e) => e.event === 'chat:command-response').length, 1);

  const sent = fakeSocket.emitted.find((e) => e.event === 'chat:command-response');
  const envelope = sent.args[0];
  const ack = sent.args[1];
  assert.equal(envelope.idempotencyKey, 'approval:app-1');

  // Invoke ack synchronously -> fallback timer must be cleared so no retry fires
  ack({ ok: true });
  assert.equal(deliveredCount, 1);

  // Clean up
  svc.disconnect();
});

test('BridgeService preserves sessionId and reconnectToken across transient disconnect and resumes on reconnect', () => {
  const svc = new BridgeService();
  let fakeSocket;
  svc.ioFactory = (_url, opts) => {
    fakeSocket = new FakeSocket(opts.auth);
    return fakeSocket;
  };

  svc.connect('http://localhost:3500', 'jwt-1');
  fakeSocket.triggerServer('connect');
  fakeSocket.triggerServer('session:paired', { sessionId: 'sess-99', reconnectToken: 'mob-tok-99' });
  assert.equal(svc.state, ConnectionState.PAIRED);

  // Transient disconnect (e.g. ping timeout)
  fakeSocket.connected = false;
  fakeSocket.triggerServer('disconnect', 'ping timeout');
  assert.equal(svc.state, ConnectionState.CONNECTING);
  assert.equal(svc.sessionId, 'sess-99');
  assert.equal(svc.reconnectToken, 'mob-tok-99');

  // Socket.IO reconnects
  fakeSocket.connected = true;
  fakeSocket.triggerServer('connect');

  const resumeCall = fakeSocket.emitted.find((e) => e.event === 'session:resume');
  assert.ok(resumeCall, 'Mobile should emit session:resume on reconnect');
  assert.deepEqual(resumeCall.args[0], {
    sessionId: 'sess-99',
    reconnectToken: 'mob-tok-99',
  });

  // Explicit disconnect clears session identity
  svc.disconnect();
  assert.equal(svc.sessionId, null);
  assert.equal(svc.reconnectToken, null);
  assert.equal(svc.state, ConnectionState.DISCONNECTED);
});

test('BridgeService emits orchestration:state from session:sync and sends agent control events', () => {
  const svc = new BridgeService();
  let fakeSocket;
  svc.ioFactory = (_url, opts) => {
    fakeSocket = new FakeSocket(opts.auth);
    return fakeSocket;
  };
  // Track sendMessage emissions on fakeSocket
  const origEmit = FakeSocket.prototype.emit;
  FakeSocket.prototype.emit = function (event, ...args) {
    if (event.startsWith('agent:') || event.startsWith('orchestration:')) {
      this.emitted.push({ event, args });
      return true;
    }
    return origEmit.call(this, event, ...args);
  };

  svc.connect('http://localhost:3500', 'jwt-1');
  fakeSocket.triggerServer('connect');
  fakeSocket.triggerServer('session:paired', { sessionId: 'sess-orch', reconnectToken: 'tok-orch' });

  let syncedOrch = null;
  svc.on('orchestration:state', (state) => { syncedOrch = state; });

  fakeSocket.triggerServer('session:sync', {
    sessionId: 'sess-orch',
    pendingCommands: [],
    orchestrationState: { activeAgentId: 'claude-1', agents: [{ agentId: 'claude-1' }] },
  });
  assert.equal(syncedOrch?.activeAgentId, 'claude-1');

  svc.startAgent('claude', '/tmp/work');
  svc.focusAgent('claude-1');
  svc.stopAgent('claude-1');

  assert.ok(fakeSocket.emitted.some((e) => e.event === 'agent:start' && e.args[0].payload.agent === 'claude'));
  assert.ok(fakeSocket.emitted.some((e) => e.event === 'agent:focus' && e.args[0].payload.agentId === 'claude-1'));
  assert.ok(fakeSocket.emitted.some((e) => e.event === 'agent:stop' && e.args[0].payload.agentId === 'claude-1'));

  FakeSocket.prototype.emit = origEmit;
  svc.disconnect();
});

test('BridgeService buffers command outputs and logs across screens', () => {
  const svc = new BridgeService();
  let fakeSocket;
  svc.ioFactory = (_url, opts) => {
    fakeSocket = new FakeSocket(opts.auth);
    return fakeSocket;
  };

  svc.connect('http://localhost:3500', 'jwt-1');
  fakeSocket.triggerServer('connect');
  fakeSocket.triggerServer('command:pending', {
    payload: { commandId: 'cmd-out-1', command: 'echo hello', source: 'cli', riskLevel: 'low' },
  });
  fakeSocket.triggerServer('command:output', {
    payload: { commandId: 'cmd-out-1', stream: 'stdout', data: 'hello\n', sequence: 1 },
  });
  fakeSocket.triggerServer('command:complete', {
    payload: { commandId: 'cmd-out-1', exitCode: 0, duration: 5 },
  });

  const cmds = svc.getCommands();
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].output, 'hello\n');
  assert.equal(cmds[0].status, 'completed');

  const logs = svc.getLogs();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].data, 'hello\n');
  assert.equal(logs[1].type, 'complete');

  svc.disconnect();
});
