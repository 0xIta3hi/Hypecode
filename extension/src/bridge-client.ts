/**
 * AI Command Bridge — Bridge Client
 *
 * WebSocket client that connects to the backend bridge server via Socket.IO.
 * Handles authentication, session pairing, and message relay.
 */

import { io, Socket } from 'socket.io-client';
import { v4 as uuidv4 } from 'uuid';
import { EventEmitter } from 'events';
import { logger } from './logger';
import type {
  MessageEnvelope,
  ConnectionState,
  SessionInfo,
  CommandPendingPayload,
  CommandOutputPayload,
  CommandCompletePayload,
  CommandSuggestFixPayload,
  CommandRollbackPayload,
  LogEntryPayload,
} from './types';
import type { FileChangeEvent } from './file-watcher';

export class BridgeClient extends EventEmitter {
  private socket: Socket | null = null;
  private _state: ConnectionState = 'disconnected';
  private _session: SessionInfo | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;

  get state(): ConnectionState {
    return this._state;
  }

  get session(): SessionInfo | null {
    return this._session;
  }

  get isConnected(): boolean {
    return this._state === 'connected' || this._state === 'paired';
  }

  /**
   * Connect to the backend bridge server.
   */
  connect(serverUrl: string, apiKey: string): void {
    if (this.socket?.connected) {
      logger.warn('Already connected to bridge server');
      return;
    }

    this.setState('connecting');
    logger.info(`Connecting to bridge server: ${serverUrl}`);

    this.socket = io(serverUrl, {
      auth: { apiKey },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: this.maxReconnectAttempts,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 10000,
    });

    this.setupEventHandlers();
  }

  /**
   * Disconnect from the bridge server.
   */
  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this._session = null;
    this.setState('disconnected');
    logger.info('Disconnected from bridge server');
  }

  /**
   * Send a pending command to the bridge for mobile approval.
   */
  sendPendingCommand(payload: CommandPendingPayload): void {
    this.sendMessage('command:pending', payload);
  }

  /**
   * Stream command output to the bridge.
   */
  sendCommandOutput(payload: CommandOutputPayload): void {
    this.sendMessage('command:output', payload);
  }

  /**
   * Send command completion notification.
   */
  sendCommandComplete(payload: CommandCompletePayload): void {
    this.sendMessage('command:complete', payload);
  }

  /**
   * Send a fix suggestion for a failed command.
   */
  sendCommandSuggestFix(payload: CommandSuggestFixPayload): void {
    this.sendMessage('command:suggest_fix', payload);
  }

  /**
   * Send a log entry to the bridge.
   */
  sendLog(payload: LogEntryPayload): void {
    this.sendMessage('log:entry', payload);
  }

  /**
   * Send a command execution event to the bridge (for context switching and timeline).
   */
  sendAgentCommandRun(payload: { command: string; exit_code: number; output: string; snapshot_hash?: string }): void {
    this.sendMessage('agent:command-run', payload);
  }

  /**
   * Send a file change event to the bridge (for context switching).
   * Includes diff and SHA256 hashes of before/after content.
   */
  sendFileChange(payload: FileChangeEvent): void {
    this.sendMessage('agent:file-change', payload);
  }

  /**
   * Initialize an agent session for context switching.
   * Should be called once when the extension first connects.
   */
  initializeAgentSession(projectRoot: string, activeAgent: string): void {
    this.sendMessage('agent:init-session', {
      projectRoot,
      activeAgent,
    });
  }

  /**
   * Send a chat message (user or assistant) to mobile.
   * Also emits locally so the VS Code webview panel can display it.
   */
  sendChatMessage(payload: { id: string; role: string; content: string; timestamp: string; source: string; toolActions?: unknown[] }): void {
    this.sendMessage('chat:message', payload);
    this.emit('local:chat:message', payload);
  }

  /**
   * Stream a chunk of an assistant response to mobile.
   * Also emits locally so the VS Code webview panel can display it.
   */
  sendChatStream(payload: { chunk: string; timestamp: string; replace?: boolean; streamKind?: string }): void {
    this.sendMessage('chat:stream', payload);
    this.emit('local:chat:stream', payload);
  }

  /**
   * Signal end of a streamed assistant response.
   * Also emits locally so the VS Code webview panel can display it.
   * Includes per-prompt credit info (modelMultiplier, creditCost) when available.
   */
  sendChatStreamEnd(payload: { timestamp: string; modelId?: string; modelFamily?: string; modelMultiplier?: number; creditCost?: string }): void {
    this.sendMessage('chat:stream-end', payload);
    this.emit('local:chat:stream-end', payload);
  }

  /**
   * Send an AI-extracted command to mobile (shows in Commands tab for one-tap execute).
   */
  sendChatCommand(payload: { command: string; description: string; source: string; timestamp: string }): void {
    this.sendMessage('chat:command', payload);
  }

  /**
   * Send a structured tool action event to webview and mobile.
   * Used by the agentic loop to report tool progress.
   */
  sendToolAction(payload: { tool: string; status: string; title: string; detail?: string; subItems?: Array<{ label: string; detail?: string }> }): void {
    const event = { ...payload, timestamp: new Date().toISOString() };
    this.sendMessage('chat:tool-action', event);
    this.emit('local:chat:tool-action', event);
  }

  /**
   * Request command approval from BOTH mobile and VS Code webview.
   * Returns a promise that resolves to 'allow' or 'deny'.
   * Whichever side responds first wins.
   *
   * Reliability features:
   * - Checks a pre-arrival buffer for responses that came before the listener was set up
   * - Re-broadcasts the approval request every 8 seconds so mobile can re-approve
   * - Sends a cancellation notice on settlement so mobile clears the approval card
   */
  requestCommandApproval(approvalId: string, command: string, description?: string): Promise<'allow' | 'deny'> {
    return new Promise((resolve) => {
      let settled = false;
      const payload = { approvalId, command, description: description || '', timestamp: new Date().toISOString() };

      const settle = (decision: 'allow' | 'deny') => {
        if (settled) { return; }
        settled = true;
        cleanup();
        // Notify mobile that this approval is settled (so it clears the card)
        this.sendMessage('chat:command-approval-settled', { approvalId, decision });
        this.emit('local:chat:command-approval-settled', { approvalId, decision });
        resolve(decision);
      };

      const onResponse = (resp: { approvalId: string; decision: string }) => {
        if (settled || resp.approvalId !== approvalId) { return; }
        settle(resp.decision === 'allow' ? 'allow' : 'deny');
      };

      // Listen for response from mobile (via socket) and webview (via local emit)
      this.on('chat:command-response', onResponse);
      this.on('local:command-response', onResponse);

      // Check if a response already arrived before this listener was set up
      const buffered = this._approvalBuffer.get(approvalId);
      if (buffered) {
        this._approvalBuffer.delete(approvalId);
        logger.info(`Found buffered approval response for ${approvalId}: ${buffered}`);
        settle(buffered === 'allow' ? 'allow' : 'deny');
        return;
      }

      const cleanup = () => {
        this.removeListener('chat:command-response', onResponse);
        this.removeListener('local:command-response', onResponse);
        clearTimeout(timer);
        clearInterval(rebroadcast);
      };

      // Auto-deny after 120 seconds (extended from 60s to give retries time)
      const timer = setTimeout(() => {
        settle('deny');
      }, 120_000);

      // Re-broadcast approval request every 8 seconds so mobile gets another chance
      const rebroadcast = setInterval(() => {
        if (settled) { return; }
        logger.debug(`Re-broadcasting approval request: ${approvalId}`);
        this.sendMessage('chat:command-approval', { ...payload, retry: true });
        this.emit('local:chat:command-approval', { ...payload, retry: true });
      }, 8_000);

      // Send to mobile via socket
      this.sendMessage('chat:command-approval', payload);
      // Send to webview via local event
      this.emit('local:chat:command-approval', payload);
    });
  }

  /**
   * Buffer for approval responses that arrive before the listener is set up.
   * Maps approvalId → decision string.
   */
  private _approvalBuffer = new Map<string, string>();

  /**
   * Called from setupEventHandlers to buffer early approval responses.
   */
  private _bufferApprovalResponse(resp: { approvalId: string; decision: string }): void {
    // Only buffer if nobody is listening for this specific approvalId yet
    // (i.e., requestCommandApproval hasn't been called yet)
    this._approvalBuffer.set(resp.approvalId, resp.decision);
    // Auto-expire buffer entries after 30 seconds
    setTimeout(() => { this._approvalBuffer.delete(resp.approvalId); }, 30_000);
  }

  /**
   * Trigger a chat message originating from the VS Code webview panel.
   * Handled by the same mobile proxy logic as mobile messages.
   */
  triggerVSCodeMessage(message: string, mode: 'agent' | 'ask' | 'plan' = 'agent'): void {
    const id = `vscode-${Date.now()}`;
    this.emit('chat:mobile-message', { message, id, source: 'vscode', mode });
  }

  /**
   * Broadcast a mode change to both mobile (via socket) and webview (via local event).
   */
  sendModeChange(mode: 'agent' | 'ask' | 'plan'): void {
    this.sendMessage('chat:mode-change', { mode });
    this.emit('local:mode-change', { mode });
  }

  /**
   * Cancel the currently running model task.
   * Broadcasts to mobile and emits locally so chat-participant can abort immediately.
   */
  cancelCurrentTask(): void {
    this.sendMessage('chat:cancel-current', { timestamp: new Date().toISOString() });
    this.emit('local:cancel-current', { source: 'vscode' });
  }

  /**
   * Change the active AI model preference.
   * Emits locally so chat-participant.ts picks it up.
   */
  selectModel(modelId: string): void {
    this.emit('chat:select-model', modelId);
  }

  /**
   * Request the list of available models (answered via local:models event).
   */
  requestModelList(): void {
    this.emit('chat:request-models');
  }

  /**
   * Send the model list to BOTH the local webview (local:models) and mobile (chat:models socket).
   */
  sendModelList(models: Array<{ id: string; name: string; family: string }>, activeId: string): void {
    const data = { models, active: activeId };
    this.emit('local:models', data);
    this.sendMessage('chat:models', data);
  }

  // ─── CLI Session Events ──────────────────────────────────────

  /**
   * Send CLI output to mobile.
   */
  sendCLIOutput(payload: { sessionId: string; data: string; timestamp: string; stream: string }): void {
    this.sendMessage('cli:output', payload);
  }

  /**
   * Send CLI status update to mobile.
   */
  sendCLIStatus(payload: { sessionId: string; running: boolean; exitCode?: number; error?: string }): void {
    this.sendMessage('cli:status', payload);
  }

  /**
   * Send a typed message envelope to the bridge server.
   */
  private sendMessage<T>(type: string, payload: T): void {
    if (!this.socket?.connected) {
      logger.error(`Cannot send ${type}: not connected`);
      return;
    }

    const envelope: MessageEnvelope<T> = {
      id: uuidv4(),
      type,
      sessionId: this._session?.sessionId ?? '',
      timestamp: new Date().toISOString(),
      payload,
    };

    this.socket.emit(type, envelope);
    logger.debug(`Sent: ${type}`, envelope.id);
  }

  /**
   * Set up Socket.IO event handlers.
   */
  private setupEventHandlers(): void {
    if (!this.socket) {return;}

    this.socket.on('connect', () => {
      this.reconnectAttempts = 0;
      this.setState('connected');
      logger.info('Connected to bridge server');
    });

    this.socket.on('disconnect', (reason) => {
      logger.warn(`Disconnected: ${reason}`);
      if (reason !== 'io client disconnect') {
        this.setState('connecting');
      } else {
        this.setState('disconnected');
      }
    });

    this.socket.on('connect_error', (error) => {
      this.reconnectAttempts++;
      logger.error(`Connection error (attempt ${this.reconnectAttempts}): ${error.message}`);

      if (this.reconnectAttempts >= this.maxReconnectAttempts) {
        this.setState('disconnected');
        this.emit('connection:failed', error.message);
      }
    });

    // Session events
    this.socket.on('session:created', (data: { sessionId: string; pairingCode: string }) => {
      this._session = {
        sessionId: data.sessionId,
        pairingCode: data.pairingCode,
        connectedAt: new Date().toISOString(),
        mobileConnected: false,
      };
      logger.info(`Session created: ${data.sessionId}, pairing code: ${data.pairingCode}`);
      this.emit('session:created', this._session);
    });

    this.socket.on('session:paired', (data: { sessionId: string }) => {
      if (this._session) {
        this._session.mobileConnected = true;
      }
      this.setState('paired');
      logger.info('Mobile device paired successfully');
      this.emit('session:paired', data);
    });

    this.socket.on('session:mobile-disconnected', () => {
      if (this._session) {
        this._session.mobileConnected = false;
      }
      this.setState('connected');
      logger.warn('Mobile device disconnected');
      this.emit('session:mobile-disconnected');
    });

    // Command decision events (from mobile via backend)
    this.socket.on('command:approve', (envelope: MessageEnvelope) => {
      logger.info(`Command approved: ${JSON.stringify(envelope.payload)}`);
      this.emit('command:approve', envelope.payload);
    });

    this.socket.on('command:deny', (envelope: MessageEnvelope) => {
      logger.info(`Command denied: ${JSON.stringify(envelope.payload)}`);
      this.emit('command:deny', envelope.payload);
    });

    this.socket.on('command:custom', (envelope: MessageEnvelope) => {
      logger.info(`Custom command received: ${JSON.stringify(envelope.payload)}`);
      this.emit('command:custom', envelope.payload);
    });

    this.socket.on('command:rollback', (envelope: MessageEnvelope) => {
      logger.info(`Rollback request received: ${JSON.stringify(envelope.payload)}`);
      this.emit('command:rollback', envelope.payload);
    });

    this.socket.on('command:rollback-to', (envelope: MessageEnvelope) => {
      logger.info(`Rollback-to request received: ${JSON.stringify(envelope.payload)}`);
      this.emit('command:rollback-to', envelope.payload);
    });

    // Chat events (from mobile via backend)
    this.socket.on('chat:mobile-message', (envelope: MessageEnvelope) => {
      logger.info(`Chat from mobile: ${JSON.stringify(envelope.payload)}`);
      this.emit('chat:mobile-message', envelope.payload);
    });

    // Mode change from mobile via backend
    this.socket.on('chat:mode-change', (envelope: MessageEnvelope) => {
      const mode = (envelope.payload as { mode?: string })?.mode;
      if (mode) {
        logger.info(`Mode change from mobile: ${mode}`);
        this.emit('local:mode-change', { mode });
      }
    });

    // Model selection from mobile via backend
    this.socket.on('chat:select-model', (envelope: MessageEnvelope) => {
      const modelId = (envelope.payload as { modelId?: string })?.modelId;
      if (modelId) {
        logger.info(`Model selection from mobile: ${modelId}`);
        this.emit('chat:select-model', modelId);
      }
    });

    // Mobile requests the model list
    this.socket.on('chat:request-models', () => {
      logger.info('Mobile requested model list');
      this.emit('chat:request-models');
    });

    // Mobile requests cancellation of current model generation
    this.socket.on('chat:cancel-current', () => {
      logger.info('Cancel-current request from mobile');
      this.emit('local:cancel-current', { source: 'mobile' });
    });

    // Command approval response from mobile
    this.socket.on('chat:command-response', (envelope: MessageEnvelope) => {
      const resp = envelope.payload as { approvalId: string; decision: string };
      logger.info(`Command approval response from mobile: ${JSON.stringify(resp)}`);
      // Buffer the response in case the listener isn't set up yet (quick approval race)
      this._bufferApprovalResponse(resp);
      this.emit('chat:command-response', resp);
    });

    // ─── CLI Session Events from Mobile ──────────────────────────

    // Mobile requests to start a CLI session
    this.socket.on('cli:start', (envelope: MessageEnvelope) => {
      const config = envelope.payload as { agent: string; args?: string[]; cwd?: string };
      logger.info(`CLI start request from mobile: ${config.agent}`);
      this.emit('cli:start', config);
    });

    // Mobile sends input to CLI session
    this.socket.on('cli:input', (envelope: MessageEnvelope) => {
      const { sessionId, data } = envelope.payload as { sessionId: string; data: string };
      logger.debug(`CLI input from mobile: ${JSON.stringify(data)}`);
      this.emit('cli:input', { sessionId, data });
    });

    // Mobile requests to stop a CLI session
    this.socket.on('cli:stop', (envelope: MessageEnvelope) => {
      const { sessionId } = envelope.payload as { sessionId: string };
      logger.info(`CLI stop request from mobile: ${sessionId}`);
      this.emit('cli:stop', { sessionId });
    });

    // Approval settled notification from extension → mobile (for clearing UI)
    // (no-op on receive side — this is only sent outbound, but listed for completeness)

    // Error events
    this.socket.on('error', (envelope: MessageEnvelope) => {
      logger.error(`Server error: ${JSON.stringify(envelope.payload)}`);
      this.emit('bridge:error', envelope.payload);
    });
  }

  private setState(state: ConnectionState): void {
    const prev = this._state;
    this._state = state;
    if (prev !== state) {
      this.emit('state:changed', { from: prev, to: state });
    }
  }
}
