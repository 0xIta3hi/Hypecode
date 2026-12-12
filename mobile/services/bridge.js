/**
 * AI Command Bridge Mobile — Bridge Service
 *
 * Socket.IO client that connects to the backend bridge server.
 * Manages authentication, pairing, session resumption, idempotent retries,
 * and message relay for the mobile app.
 */

import { io } from 'socket.io-client';

const DEFAULT_SERVER_URL = 'http://localhost:3500';

export const ConnectionState = {
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  PAIRED: 'paired',
};

function generateId(prefix = 'msg') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

class BridgeService {
  socket = null;
  state = ConnectionState.DISCONNECTED;
  sessionId = null;
  reconnectToken = null;
  serverUrl = null;
  authToken = null;
  listeners = new Map();
  stateListeners = new Set();
  ioFactory = io;
  logHistory = [];
  commandHistory = new Map();
  latestOrchestrationState = null;

  _appendLogEntry(entry) {
    this.logHistory.push(entry);
    if (this.logHistory.length > 500) {
      this.logHistory.splice(0, this.logHistory.length - 500);
    }
  }

  getLogs() {
    return [...this.logHistory];
  }

  clearLogs() {
    this.logHistory = [];
  }

  getCommands() {
    return Array.from(this.commandHistory.values());
  }

  getOrchestrationState() {
    return this.latestOrchestrationState;
  }

  /**
   * Connect to the backend server with a JWT token.
   */
  connect(serverUrl, token) {
    if (this.socket?.connected) {
      console.warn('Already connected');
      return;
    }

    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }

    this.serverUrl = serverUrl || DEFAULT_SERVER_URL;
    this.authToken = token;
    this.setState(ConnectionState.CONNECTING);

    this.socket = this.ioFactory(this.serverUrl, {
      auth: {
        token,
        ...(this.sessionId && this.reconnectToken
          ? { sessionId: this.sessionId, reconnectToken: this.reconnectToken }
          : {}),
      },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      timeout: 10000,
    });

    this.socket.on('connect', () => {
      console.log('Connected to bridge server');
      if (this.sessionId && this.reconnectToken) {
        this.socket.emit('session:resume', {
          sessionId: this.sessionId,
          reconnectToken: this.reconnectToken,
        });
      } else {
        this.setState(ConnectionState.CONNECTED);
      }
    });

    this.socket.on('disconnect', (reason) => {
      console.log('Disconnected:', reason);
      // Preserve sessionId and reconnectToken across transient disconnects
      if (reason === 'io client disconnect') {
        this.setState(ConnectionState.DISCONNECTED);
      } else {
        this.setState(ConnectionState.CONNECTING);
      }
    });

    this.socket.on('connect_error', (error) => {
      console.error('Connection error:', error.message);
      this.setState(ConnectionState.DISCONNECTED);
      this.emit('error', {
        message: error?.message || 'Could not connect to bridge server',
      });
    });

    // Session events
    this.socket.on('session:paired', (data) => {
      this.sessionId = data.sessionId;
      if (data.reconnectToken) {
        this.reconnectToken = data.reconnectToken;
      }
      this.syncSocketAuth();
      this.setState(ConnectionState.PAIRED);
      this.emit('session:paired', data);
    });

    this.socket.on('session:resumed', (data) => {
      this.sessionId = data.sessionId;
      if (data.reconnectToken) {
        this.reconnectToken = data.reconnectToken;
      }
      this.syncSocketAuth();
      this.setState(ConnectionState.PAIRED);
      this.emit('session:resumed', data);
    });

    this.socket.on('session:resume-failed', (data) => {
      console.warn('Session resume failed:', data);
      this.sessionId = null;
      this.reconnectToken = null;
      this.syncSocketAuth();
      this.setState(ConnectionState.CONNECTED);
      this.emit('session:resume-failed', data);
    });

    this.socket.on('session:sync', (data) => {
      this.emit('session:sync', data);
      if (data?.orchestrationState) {
        this.latestOrchestrationState = data.orchestrationState;
        this.emit('orchestration:state', data.orchestrationState);
      }
    });

    this.socket.on('session:extension-disconnected', () => {
      this.setState(ConnectionState.CONNECTED);
      this.emit('session:extension-disconnected');
    });

    this.socket.on('session:extension-reconnected', (data) => {
      if (this.sessionId) {
        this.setState(ConnectionState.PAIRED);
      }
      this.emit('session:extension-reconnected', data);
    });

    // Command events from PC / extension
    this.socket.on('command:pending', (envelope) => {
      const payload = envelope.payload;
      if (payload?.commandId && !this.commandHistory.has(payload.commandId)) {
        this.commandHistory.set(payload.commandId, {
          ...payload,
          status: 'pending',
          output: '',
          receivedAt: new Date().toISOString(),
        });
      }
      this.emit('command:pending', payload);
    });

    this.socket.on('command:output', (envelope) => {
      const payload = envelope.payload;
      if (payload?.commandId) {
        const existing = this.commandHistory.get(payload.commandId);
        if (existing) {
          existing.output = ((existing.output || '') + (payload.data || '')).slice(-8000);
        }
      }
      this._appendLogEntry({
        id: `${payload.commandId}-${payload.sequence}`,
        type: 'output',
        stream: payload.stream,
        data: payload.data,
        commandId: payload.commandId,
        timestamp: new Date().toISOString(),
      });
      this.emit('command:output', payload);
    });

    this.socket.on('command:complete', (envelope) => {
      const payload = envelope.payload;
      const nextStatus = payload.cancelled
        ? 'cancelled'
        : payload.timedOut
          ? 'timed_out'
          : payload.exitCode === 0
            ? 'completed'
            : 'failed';
      if (payload?.commandId && this.commandHistory.has(payload.commandId)) {
        const existing = this.commandHistory.get(payload.commandId);
        existing.status = nextStatus;
        existing.exitCode = payload.exitCode;
      }
      this._appendLogEntry({
        id: `complete-${payload.commandId}`,
        type: 'complete',
        data: `exit ${payload.exitCode}  (${payload.duration}ms)`,
        commandId: payload.commandId,
        exitCode: payload.exitCode,
        timestamp: new Date().toISOString(),
      });
      this.emit('command:complete', payload);
    });

    this.socket.on('command:status', (envelope) => {
      const payload = envelope.payload;
      if (payload?.commandId && this.commandHistory.has(payload.commandId)) {
        const existing = this.commandHistory.get(payload.commandId);
        existing.status = payload.status;
        existing.decisionReason = payload.reason;
      }
      this.emit('command:status', payload);
    });

    this.socket.on('command:suggest_fix', (envelope) => {
      this.emit('command:suggest_fix', envelope.payload);
    });

    this.socket.on('log:entry', (envelope) => {
      const payload = envelope.payload;
      this._appendLogEntry({
        id: `log-${Date.now()}-${Math.random()}`,
        type: 'log',
        level: payload.level,
        data: payload.message,
        source: payload.source,
        timestamp: new Date().toISOString(),
      });
      this.emit('log:entry', payload);
    });

    // Chat events from extension
    this.socket.on('chat:message', (envelope) => {
      this.emit('chat:message', envelope.payload);
    });

    this.socket.on('chat:stream', (envelope) => {
      this.emit('chat:stream', envelope.payload);
    });

    this.socket.on('chat:stream-end', (envelope) => {
      this.emit('chat:stream-end', envelope.payload);
    });

    this.socket.on('chat:command', (envelope) => {
      this.emit('chat:command', envelope.payload);
    });

    this.socket.on('chat:models', (envelope) => {
      this.emit('chat:models', envelope.payload);
    });

    this.socket.on('chat:mode-change', (envelope) => {
      this.emit('chat:mode-change', envelope.payload);
    });

    this.socket.on('chat:cancel-current', (envelope) => {
      this.emit('chat:cancel-current', envelope.payload);
    });

    this.socket.on('chat:tool-action', (envelope) => {
      this.emit('chat:tool-action', envelope.payload);
    });

    this.socket.on('chat:command-approval', (envelope) => {
      this.emit('chat:command-approval', envelope.payload);
    });

    this.socket.on('chat:command-approval-settled', (envelope) => {
      this.emit('chat:command-approval-settled', envelope.payload);
    });

    // CLI Session Events
    this.socket.on('cli:output', (envelope) => {
      this.emit('cli:output', envelope.payload);
    });

    this.socket.on('cli:status', (envelope) => {
      this.emit('cli:status', envelope.payload);
    });

    // Orchestration Events
    this.socket.on('orchestration:state', (envelope) => {
      this.latestOrchestrationState = envelope.payload;
      this.emit('orchestration:state', envelope.payload);
    });

    this.socket.on('orchestration:activity', (envelope) => {
      this.emit('orchestration:activity', envelope.payload);
    });

    this.socket.on('orchestration:agent-update', (envelope) => {
      this.emit('orchestration:agent-update', envelope.payload);
    });

    // Timeline Events
    this.socket.on('timeline:sync', (data) => {
      this.emit('timeline:sync', data);
    });

    this.socket.on('agent:file-change', (envelope) => {
      this.emit('agent:file-change', envelope.payload);
    });

    this.socket.on('agent:command-run', (envelope) => {
      this.emit('agent:command-run', envelope.payload);
    });

    this.socket.on('error', (envelope) => {
      this.emit('error', envelope.payload);
    });
  }

  syncSocketAuth() {
    if (!this.socket) return;
    this.socket.auth = {
      token: this.authToken,
      ...(this.sessionId && this.reconnectToken
        ? { sessionId: this.sessionId, reconnectToken: this.reconnectToken }
        : {}),
    };
  }

  /**
   * Disconnect intentionally from the backend server (clears session state).
   */
  disconnect() {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.sessionId = null;
    this.reconnectToken = null;
    this.setState(ConnectionState.DISCONNECTED);
  }

  pair(pairingCode) {
    if (!this.socket?.connected) {
      console.error('Not connected');
      return;
    }
    this.socket.emit('session:pair', { pairingCode });
  }

  requestSessionSync() {
    if (!this.socket?.connected) return;
    this.socket.emit('session:sync-request', {});
  }

  requestTimeline() {
    if (!this.socket?.connected) return;
    this.socket.emit('timeline:request', {});
  }

  rollbackTo(hash) {
    this.sendMessage('command:rollback-to', { hash });
  }

  /**
   * Approve a pending command with stable idempotency key.
   */
  approveCommand(commandId, idempotencyKey = `approve:${commandId}`) {
    this.sendMessage('command:approve', {
      commandId,
      approvedBy: 'mobile-user',
      modifications: null,
    }, idempotencyKey);
  }

  /**
   * Deny a pending command with stable idempotency key.
   */
  denyCommand(commandId, reason = '', idempotencyKey = `deny:${commandId}`) {
    this.sendMessage('command:deny', {
      commandId,
      deniedBy: 'mobile-user',
      reason,
    }, idempotencyKey);
  }

  /**
   * Cancel a pending or executing command.
   */
  cancelCommand(commandId, reason = 'mobile_cancelled') {
    this.sendMessage('command:cancel', { commandId, reason }, `cancel:${commandId}`);
  }

  /**
   * Send a custom command to VS Code with a stable idempotency key.
   */
  sendCustomCommand(command, description = '', idempotencyKey = generateId('custom')) {
    this.sendMessage('command:custom', {
      command,
      description: description || `Remote command: ${command}`,
      idempotencyKey,
    }, idempotencyKey);
  }

  rollbackCommand(commandId) {
    this.sendMessage('command:rollback', { commandId });
  }

  sendChatMessage(message, mode = 'agent', idempotencyKey = generateId('mobile')) {
    this.sendMessage('chat:mobile-message', {
      message,
      id: idempotencyKey,
      mode,
    }, idempotencyKey);
  }

  sendModeChange(mode) {
    this.sendMessage('chat:mode-change', { mode });
  }

  cancelCurrentTask() {
    this.sendMessage('chat:cancel-current', { timestamp: new Date().toISOString() });
  }

  selectModel(modelId) {
    this.sendMessage('chat:select-model', { modelId });
  }

  requestModels() {
    this.sendMessage('chat:request-models', {});
  }

  /**
   * Respond to a command approval request (allow or deny).
   * Uses a stable idempotencyKey across retries and clears the ack-timeout timer on settlement.
   */
  respondCommandApproval(approvalId, decision, _retryCount = 0, _idempotencyKey = `approval:${approvalId}`) {
    const MAX_RETRIES = 3;
    const RETRY_DELAY = 1500;
    const ACK_TIMEOUT_MS = 4000;
    const normalizedDecision = decision === 'allow' ? 'allow' : 'deny';

    if (!this.socket?.connected) {
      console.error('Cannot send approval response: not connected');
      if (_retryCount < MAX_RETRIES) {
        setTimeout(
          () => this.respondCommandApproval(approvalId, normalizedDecision, _retryCount + 1, _idempotencyKey),
          RETRY_DELAY,
        );
      } else {
        this.emit('approval:failed', { approvalId, decision: normalizedDecision, reason: 'disconnected' });
      }
      return;
    }

    const envelope = {
      id: _idempotencyKey,
      idempotencyKey: _idempotencyKey,
      type: 'chat:command-response',
      sessionId: this.sessionId || '',
      timestamp: new Date().toISOString(),
      payload: { approvalId, decision: normalizedDecision },
    };

    let settled = false;

    const retryOrFail = (reason) => {
      if (_retryCount < MAX_RETRIES) {
        setTimeout(
          () => this.respondCommandApproval(approvalId, normalizedDecision, _retryCount + 1, _idempotencyKey),
          RETRY_DELAY,
        );
      } else {
        console.error(`Approval delivery failed after ${MAX_RETRIES} retries for ${approvalId}: ${reason}`);
        this.emit('approval:failed', { approvalId, decision: normalizedDecision, reason });
      }
    };

    const ackTimeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      console.warn(`Approval ack timed out for ${approvalId}, retry #${_retryCount + 1}`);
      retryOrFail('ack_timeout');
    }, ACK_TIMEOUT_MS);

    this.socket.emit('chat:command-response', envelope, (ackStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(ackTimeout);

      if (ackStatus?.ok) {
        console.log(`Approval response delivered for ${approvalId}: ${normalizedDecision}`);
        this.emit('approval:delivered', { approvalId, decision: normalizedDecision });
      } else if (ackStatus?.code === 'ALREADY_SETTLED' || ackStatus?.code === 'EXPIRED' || ackStatus?.code === 'NOT_FOUND') {
        console.warn(`Approval rejected by server for ${approvalId}: ${ackStatus.code}`);
        this.emit('approval:failed', { approvalId, decision: normalizedDecision, reason: ackStatus.code });
      } else {
        console.warn(`Approval ack failed for ${approvalId}, retry #${_retryCount + 1}`);
        retryOrFail(ackStatus?.code || 'ack_failed');
      }
    });
  }

  // ─── CLI Session Methods ─────────────────────────────────────

  startCLI(agent, args = [], cwd = '') {
    this.sendMessage('cli:start', { agent, args, cwd });
  }

  startCLIAgent({ agent, agentType, args = [], cwd = '', ollamaModel }) {
    this.sendMessage('cli:start', { agent, agentType, args, cwd, ollamaModel });
  }

  sendCLIInput(sessionId, data) {
    this.sendMessage('cli:input', { sessionId, data });
  }

  stopCLI(sessionId) {
    this.sendMessage('cli:stop', { sessionId });
  }

  // ─── Multi-Agent Orchestration Methods ───────────────────────

  requestOrchestrationState() {
    this.sendMessage('orchestration:request-state', {});
  }

  startAgent(agent, cwd = '', args = []) {
    this.sendMessage('agent:start', { agent, cwd: cwd || undefined, args });
  }

  stopAgent(agentId) {
    this.sendMessage('agent:stop', { agentId });
  }

  focusAgent(agentId) {
    this.sendMessage('agent:focus', { agentId });
  }

  // ─── Event System ───────────────────────────────────────────

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);
    return () => this.listeners.get(event)?.delete(callback);
  }

  onStateChange(callback) {
    this.stateListeners.add(callback);
    return () => this.stateListeners.delete(callback);
  }

  emit(event, data) {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      for (const cb of callbacks) {
        try { cb(data); } catch (e) { console.error('Listener error:', e); }
      }
    }
  }

  setState(state) {
    this.state = state;
    for (const cb of this.stateListeners) {
      try { cb(state); } catch (e) { console.error('State listener error:', e); }
    }
  }

  sendMessage(type, payload, idempotencyKey = generateId('msg'), ack = undefined) {
    if (!this.socket?.connected) {
      console.error(`Cannot send ${type}: not connected`);
      return;
    }

    const envelope = {
      id: idempotencyKey,
      idempotencyKey,
      type,
      sessionId: this.sessionId || '',
      timestamp: new Date().toISOString(),
      payload,
    };

    if (typeof ack === 'function') {
      this.socket.emit(type, envelope, ack);
    } else {
      this.socket.emit(type, envelope);
    }
  }
}

export const bridgeService = new BridgeService();
export { BridgeService };
export default bridgeService;
