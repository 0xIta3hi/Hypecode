/**
 * AI Command Bridge Mobile — Bridge Service
 *
 * Socket.IO client that connects to the backend bridge server.
 * Manages authentication, pairing, and message relay for the mobile app.
 */

import { io } from 'socket.io-client';

// ─── Config ─────────────────────────────────────────────────────

// Default backend URL (can be overridden from Settings)
const DEFAULT_SERVER_URL = 'http://localhost:3500';

// ─── Types ──────────────────────────────────────────────────────

export const ConnectionState = {
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  PAIRED: 'paired',
};

// ─── Bridge Service Singleton ───────────────────────────────────

class BridgeService {
  socket = null;
  state = ConnectionState.DISCONNECTED;
  sessionId = null;
  listeners = new Map();
  stateListeners = new Set();

  /**
   * Connect to the backend server with a JWT token.
   */
  connect(serverUrl, token) {
    if (this.socket?.connected) {
      console.warn('Already connected');
      return;
    }

    this.setState(ConnectionState.CONNECTING);

    this.socket = io(serverUrl || DEFAULT_SERVER_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      timeout: 10000,
    });

    this.socket.on('connect', () => {
      console.log('Connected to bridge server');
      this.setState(ConnectionState.CONNECTED);
    });

    this.socket.on('disconnect', (reason) => {
      console.log('Disconnected:', reason);
      this.setState(ConnectionState.DISCONNECTED);
      this.sessionId = null;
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
      this.setState(ConnectionState.PAIRED);
      this.emit('session:paired', data);
    });

    this.socket.on('session:extension-disconnected', () => {
      this.setState(ConnectionState.CONNECTED);
      this.emit('session:extension-disconnected');
    });

    // Command events from extension
    this.socket.on('command:pending', (envelope) => {
      this.emit('command:pending', envelope.payload);
    });

    this.socket.on('command:output', (envelope) => {
      this.emit('command:output', envelope.payload);
    });

    this.socket.on('command:complete', (envelope) => {
      this.emit('command:complete', envelope.payload);
    });

    this.socket.on('command:suggest_fix', (envelope) => {
      this.emit('command:suggest_fix', envelope.payload);
    });

    this.socket.on('log:entry', (envelope) => {
      this.emit('log:entry', envelope.payload);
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

    // AI-extracted commands from chat responses
    this.socket.on('chat:command', (envelope) => {
      this.emit('chat:command', envelope.payload);
    });

    // Model list from extension (for model selector)
    this.socket.on('chat:models', (envelope) => {
      this.emit('chat:models', envelope.payload);
    });

    // Mode change from extension (sync mode pills)
    this.socket.on('chat:mode-change', (envelope) => {
      this.emit('chat:mode-change', envelope.payload);
    });

    // Extension requests cancellation of current model generation
    this.socket.on('chat:cancel-current', (envelope) => {
      this.emit('chat:cancel-current', envelope.payload);
    });

    // Structured tool progress events from extension
    this.socket.on('chat:tool-action', (envelope) => {
      this.emit('chat:tool-action', envelope.payload);
    });

    // Command approval request from extension
    this.socket.on('chat:command-approval', (envelope) => {
      this.emit('chat:command-approval', envelope.payload);
    });

    // Approval settled — extension confirms it received a response
    this.socket.on('chat:command-approval-settled', (envelope) => {
      this.emit('chat:command-approval-settled', envelope.payload);
    });

    // ─── CLI Session Events ─────────────────────────────────────

    // CLI output stream from extension
    this.socket.on('cli:output', (envelope) => {
      this.emit('cli:output', envelope.payload);
    });

    // CLI session status updates
    this.socket.on('cli:status', (envelope) => {
      this.emit('cli:status', envelope.payload);
    });

    // ─── Timeline Events ────────────────────────────────────────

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

  /**
   * Disconnect from the backend server.
   */
  disconnect() {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.sessionId = null;
    this.setState(ConnectionState.DISCONNECTED);
  }

  /**
   * Pair with a VS Code session using a 6-digit code.
   */
  pair(pairingCode) {
    if (!this.socket?.connected) {
      console.error('Not connected');
      return;
    }
    this.socket.emit('session:pair', { pairingCode });
  }

  /**
   * Request the full timeline from the server.
   */
  requestTimeline() {
    if (!this.socket?.connected) return;
    this.socket.emit('timeline:request', {});
  }

  /**
   * Rollback the workspace state to a specific git hash.
   */
  rollbackTo(hash) {
    this.sendMessage('command:rollback-to', { hash });
  }

  /**
   * Approve a pending command.
   */
  approveCommand(commandId) {
    this.sendMessage('command:approve', {
      commandId,
      approvedBy: 'mobile-user',
      modifications: null,
    });
  }

  /**
   * Deny a pending command.
   */
  denyCommand(commandId, reason = '') {
    this.sendMessage('command:deny', {
      commandId,
      deniedBy: 'mobile-user',
      reason,
    });
  }

  /**
   * Send a custom command to VS Code.
   */
  sendCustomCommand(command, description = '') {
    this.sendMessage('command:custom', {
      command,
      description: description || `Remote command: ${command}`,
    });
  }

  /**
   * Request a rollback for a failed high-risk command.
   */
  rollbackCommand(commandId) {
    this.sendMessage('command:rollback', { commandId });
  }

  /**
   * Send a chat message from mobile to VS Code.
   * @param {string} message - The user's message text
   * @param {'agent'|'ask'|'plan'} [mode='agent'] - Chat mode
   */
  sendChatMessage(message, mode = 'agent') {
    this.sendMessage('chat:mobile-message', {
      message,
      id: `mobile-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      mode,
    });
  }

  /**
   * Notify the extension that mobile changed chat mode.
   * @param {'agent'|'ask'|'plan'} mode
   */
  sendModeChange(mode) {
    this.sendMessage('chat:mode-change', { mode });
  }

  /**
   * Request cancellation of the currently running model task.
   */
  cancelCurrentTask() {
    this.sendMessage('chat:cancel-current', { timestamp: new Date().toISOString() });
  }

  /**
   * Select a different AI model (sent to VS Code extension).
   */
  selectModel(modelId) {
    this.sendMessage('chat:select-model', { modelId });
  }

  /**
   * Request the list of available models from the extension.
   */
  requestModels() {
    this.sendMessage('chat:request-models', {});
  }

  /**
   * Respond to a command approval request (allow or deny).
   * Uses Socket.IO acknowledgment to confirm delivery.
   * Retries up to 3 times if the ack indicates failure or times out.
   */
  respondCommandApproval(approvalId, decision, _retryCount = 0) {
    const MAX_RETRIES = 3;
    const RETRY_DELAY = 1500;

    if (!this.socket?.connected) {
      console.error('Cannot send approval response: not connected');
      // Retry after reconnect delay
      if (_retryCount < MAX_RETRIES) {
        setTimeout(() => this.respondCommandApproval(approvalId, decision, _retryCount + 1), RETRY_DELAY);
      }
      return;
    }

    const envelope = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      type: 'chat:command-response',
      sessionId: this.sessionId || '',
      timestamp: new Date().toISOString(),
      payload: { approvalId, decision },
    };

    // Emit with ack callback
    this.socket.emit('chat:command-response', envelope, (ackStatus) => {
      if (ackStatus?.ok) {
        console.log(`Approval response delivered for ${approvalId}: ${decision}`);
        this.emit('approval:delivered', { approvalId, decision });
      } else {
        console.warn(`Approval ack failed for ${approvalId}, retry #${_retryCount + 1}`);
        if (_retryCount < MAX_RETRIES) {
          setTimeout(() => this.respondCommandApproval(approvalId, decision, _retryCount + 1), RETRY_DELAY);
        } else {
          console.error(`Approval delivery failed after ${MAX_RETRIES} retries for ${approvalId}`);
          this.emit('approval:failed', { approvalId, decision });
        }
      }
    });

    // Timeout fallback: if no ack within 4s, retry
    setTimeout(() => {
      // The ack callback may or may not have fired. We check if we need to retry
      // by seeing if an 'approval:delivered' was emitted for this approvalId.
      // Since we can't easily check that, just re-send idempotently on timeout
      // (the extension ignores duplicate approvalIds once settled).
      if (_retryCount < MAX_RETRIES) {
        // Re-emit as a safety net — idempotent on extension side
        if (this.socket?.connected) {
          this.socket.emit('chat:command-response', envelope);
        }
      }
    }, 4000);
  }

  // ─── CLI Session Methods ─────────────────────────────────────

  /**
   * Start a CLI agent session (e.g., GitHub Copilot CLI).
   * @param {string} agent - Agent name ('copilot', 'gh', etc.)
   * @param {string[]} [args] - Command line arguments
   * @param {string} [cwd] - Working directory
   */
  startCLI(agent, args = [], cwd = '') {
    this.sendMessage('cli:start', { agent, args, cwd });
  }

  /**
   * Start a CLI agent session with full config (supports Claude Code, Ollama, Copilot).
   * @param {{ agent: string, agentType?: string, args?: string[], cwd?: string, ollamaModel?: string }} config
   */
  startCLIAgent({ agent, agentType, args = [], cwd = '', ollamaModel }) {
    this.sendMessage('cli:start', { agent, agentType, args, cwd, ollamaModel });
  }

  /**
   * Send input to a running CLI session.
   * @param {string} sessionId - CLI session ID
   * @param {string} data - Input text or control key name
   */
  sendCLIInput(sessionId, data) {
    this.sendMessage('cli:input', { sessionId, data });
  }

  /**
   * Stop a running CLI session.
   * @param {string} sessionId - CLI session ID
   */
  stopCLI(sessionId) {
    this.sendMessage('cli:stop', { sessionId });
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

  // ─── Private ────────────────────────────────────────────────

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

  sendMessage(type, payload) {
    if (!this.socket?.connected) {
      console.error(`Cannot send ${type}: not connected`);
      return;
    }

    const envelope = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      type,
      sessionId: this.sessionId || '',
      timestamp: new Date().toISOString(),
      payload,
    };

    this.socket.emit(type, envelope);
  }
}

// Export singleton
export const bridgeService = new BridgeService();
export default bridgeService;
