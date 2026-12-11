/**
 * AI Command Bridge — Bridge Client
 *
 * WebSocket client that connects to the backend bridge server via Socket.IO.
 * Handles authentication, session pairing/resumption, queued critical relays,
 * and hardened command approval workflows.
 */

import { io, Socket } from 'socket.io-client';
import { v4 as uuidv4 } from 'uuid';
import { EventEmitter } from 'events';
import { logEvent, logger } from './logger';
import type {
  MessageEnvelope,
  ConnectionState,
  SessionInfo,
  CommandPendingPayload,
  CommandOutputPayload,
  CommandCompletePayload,
  CommandStatusPayload,
  CommandSuggestFixPayload,
  LogEntryPayload,
} from './types';
import type { FileChangeEvent } from './file-watcher';

export interface ApprovalRequestOptions {
  timeoutMs?: number;
  rebroadcastMs?: number;
  signal?: AbortSignal;
}

const QUEUEABLE_EVENTS = new Set([
  'command:pending',
  'command:complete',
  'command:status',
  'chat:command-approval-settled',
  'agent:command-run',
]);

export class BridgeClient extends EventEmitter {
  private socket: Socket | null = null;
  private _state: ConnectionState = 'disconnected';
  private _session: SessionInfo | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private _approvalBuffer = new Map<string, string>();
  private _settledApprovals = new Map<string, number>();
  private _outboundQueue: Array<{ type: string; envelope: MessageEnvelope }> = [];
  private readonly maxQueueSize = 100;
  private serverUrl = '';
  private apiKey = '';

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

    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }

    this.serverUrl = serverUrl;
    this.apiKey = apiKey;
    this.setState('connecting');
    logger.info(`Connecting to bridge server: ${serverUrl}`);

    this.socket = io(serverUrl, {
      auth: {
        apiKey,
        ...(this._session?.sessionId && this._session?.reconnectToken
          ? { sessionId: this._session.sessionId, reconnectToken: this._session.reconnectToken }
          : {}),
      },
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
   * Disconnect from the bridge server intentionally (clears session state).
   */
  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this._session = null;
    this._outboundQueue = [];
    this._approvalBuffer.clear();
    this._settledApprovals.clear();
    this.setState('disconnected');
    logEvent('info', 'session.client_disconnected');
  }

  sendPendingCommand(payload: CommandPendingPayload): void {
    this.sendMessage('command:pending', payload);
  }

  sendCommandOutput(payload: CommandOutputPayload): void {
    this.sendMessage('command:output', payload);
  }

  sendCommandComplete(payload: CommandCompletePayload): void {
    this.sendMessage('command:complete', payload);
  }

  sendCommandStatus(payload: CommandStatusPayload): void {
    this.sendMessage('command:status', payload);
  }

  sendCommandSuggestFix(payload: CommandSuggestFixPayload): void {
    this.sendMessage('command:suggest_fix', payload);
  }

  sendLog(payload: LogEntryPayload): void {
    this.sendMessage('log:entry', payload);
  }

  sendAgentCommandRun(payload: { command: string; exit_code: number; output: string; snapshot_hash?: string }): void {
    this.sendMessage('agent:command-run', payload);
  }

  sendFileChange(payload: FileChangeEvent): void {
    this.sendMessage('agent:file-change', payload);
  }

  initializeAgentSession(projectRoot: string, activeAgent: string): void {
    this.sendMessage('agent:init-session', {
      projectRoot,
      activeAgent,
    });
  }

  sendChatMessage(payload: { id: string; role: string; content: string; timestamp: string; source: string; toolActions?: unknown[] }): void {
    this.sendMessage('chat:message', payload);
    this.emit('local:chat:message', payload);
  }

  sendChatStream(payload: { chunk: string; timestamp: string; replace?: boolean; streamKind?: string }): void {
    this.sendMessage('chat:stream', payload);
    this.emit('local:chat:stream', payload);
  }

  sendChatStreamEnd(payload: { timestamp: string; modelId?: string; modelFamily?: string; modelMultiplier?: number; creditCost?: string }): void {
    this.sendMessage('chat:stream-end', payload);
    this.emit('local:chat:stream-end', payload);
  }

  sendChatCommand(payload: { command: string; description: string; source: string; timestamp: string }): void {
    this.sendMessage('chat:command', payload);
  }

  sendToolAction(payload: { tool: string; status: string; title: string; detail?: string; subItems?: Array<{ label: string; detail?: string }> }): void {
    const event = { ...payload, timestamp: new Date().toISOString() };
    this.sendMessage('chat:tool-action', event);
    this.emit('local:chat:tool-action', event);
  }

  /**
   * Request command approval from BOTH mobile and VS Code webview.
   * Fail-closed: timeout, cancellation, or invalid responses resolve to 'deny'.
   */
  requestCommandApproval(
    approvalId: string,
    command: string,
    description?: string,
    options: ApprovalRequestOptions = {},
  ): Promise<'allow' | 'deny'> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const rebroadcastMs = options.rebroadcastMs ?? 8_000;

    if (options.signal?.aborted) {
      logEvent('info', 'approval.cancelled', {
        sessionId: this._session?.sessionId,
        approvalId,
        reason: 'already_aborted',
      });
      return Promise.resolve('deny');
    }

    return new Promise((resolve) => {
      let settled = false;
      const payload = { approvalId, command, description: description || '', timestamp: new Date().toISOString() };

      const cleanup = () => {
        this.removeListener('chat:command-response', onResponse);
        this.removeListener('local:command-response', onResponse);
        options.signal?.removeEventListener('abort', onAbort);
        clearTimeout(timer);
        clearInterval(rebroadcast);
      };

      const settle = (decision: 'allow' | 'deny', reason: string) => {
        if (settled) { return; }
        settled = true;
        cleanup();
        this._approvalBuffer.delete(approvalId);
        this.markApprovalSettled(approvalId);

        logEvent('info', decision === 'allow' ? 'approval.approved' : 'approval.denied', {
          sessionId: this._session?.sessionId,
          approvalId,
          decision,
          reason,
        });

        this.sendMessage('chat:command-approval-settled', { approvalId, decision, reason });
        this.emit('local:chat:command-approval-settled', { approvalId, decision, reason });
        resolve(decision);
      };

      const onResponse = (resp: { approvalId?: string; decision?: string }) => {
        if (settled || resp?.approvalId !== approvalId) { return; }
        settle(resp.decision === 'allow' ? 'allow' : 'deny', 'user');
      };

      const onAbort = () => {
        logEvent('info', 'approval.cancelled', {
          sessionId: this._session?.sessionId,
          approvalId,
          reason: 'signal_aborted',
        });
        settle('deny', 'cancelled');
      };

      this.on('chat:command-response', onResponse);
      this.on('local:command-response', onResponse);
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const buffered = this._approvalBuffer.get(approvalId);
      if (buffered !== undefined) {
        this._approvalBuffer.delete(approvalId);
        logger.info(`Found buffered approval response for ${approvalId}: ${buffered}`);
        settle(buffered === 'allow' ? 'allow' : 'deny', 'buffered');
        return;
      }

      const timer = setTimeout(() => {
        logEvent('warn', 'approval.timed_out', {
          sessionId: this._session?.sessionId,
          approvalId,
          timeoutMs,
        });
        settle('deny', 'timeout');
      }, timeoutMs);

      const rebroadcast = setInterval(() => {
        if (settled) { return; }
        logger.debug(`Re-broadcasting approval request: ${approvalId}`);
        this.sendMessage('chat:command-approval', { ...payload, retry: true });
        this.emit('local:chat:command-approval', { ...payload, retry: true });
      }, rebroadcastMs);

      logEvent('info', 'approval.requested', {
        sessionId: this._session?.sessionId,
        approvalId,
      });

      this.sendMessage('chat:command-approval', payload);
      this.emit('local:chat:command-approval', payload);
    });
  }

  private markApprovalSettled(approvalId: string): void {
    this._settledApprovals.set(approvalId, Date.now() + 300_000);
    if (this._settledApprovals.size > 500) {
      const oldest = this._settledApprovals.keys().next().value;
      if (oldest) { this._settledApprovals.delete(oldest); }
    }
  }

  private isApprovalSettled(approvalId: string): boolean {
    const exp = this._settledApprovals.get(approvalId);
    if (!exp) { return false; }
    if (exp < Date.now()) {
      this._settledApprovals.delete(approvalId);
      return false;
    }
    return true;
  }

  private _bufferApprovalResponse(resp: { approvalId: string; decision: string }): void {
    if (this.isApprovalSettled(resp.approvalId)) {
      return;
    }
    const normalized = resp.decision === 'allow' ? 'allow' : 'deny';
    this._approvalBuffer.set(resp.approvalId, normalized);
    setTimeout(() => { this._approvalBuffer.delete(resp.approvalId); }, 30_000).unref?.();
  }

  triggerVSCodeMessage(message: string, mode: 'agent' | 'ask' | 'plan' = 'agent'): void {
    const id = `vscode-${Date.now()}-${uuidv4().slice(0, 8)}`;
    this.emit('chat:mobile-message', { message, id, source: 'vscode', mode });
  }

  sendModeChange(mode: 'agent' | 'ask' | 'plan'): void {
    this.sendMessage('chat:mode-change', { mode });
    this.emit('local:mode-change', { mode });
  }

  cancelCurrentTask(): void {
    this.sendMessage('chat:cancel-current', { timestamp: new Date().toISOString() });
    this.emit('local:cancel-current', { source: 'vscode' });
  }

  selectModel(modelId: string): void {
    this.emit('chat:select-model', modelId);
  }

  requestModelList(): void {
    this.emit('chat:request-models');
  }

  sendModelList(models: Array<{ id: string; name: string; family: string }>, activeId: string): void {
    const data = { models, active: activeId };
    this.emit('local:models', data);
    this.sendMessage('chat:models', data);
  }

  sendCLIOutput(payload: { sessionId: string; data: string; timestamp: string; stream: string }): void {
    this.sendMessage('cli:output', payload);
  }

  sendCLIStatus(payload: { sessionId: string; running: boolean; exitCode?: number; error?: string }): void {
    this.sendMessage('cli:status', payload);
  }

  private sendMessage<T>(type: string, payload: T): void {
    const envelope: MessageEnvelope<T> = {
      id: uuidv4(),
      type,
      sessionId: this._session?.sessionId ?? '',
      timestamp: new Date().toISOString(),
      payload,
    };

    if (!this.socket?.connected) {
      if (QUEUEABLE_EVENTS.has(type)) {
        if (this._outboundQueue.length >= this.maxQueueSize) {
          this._outboundQueue.shift();
        }
        this._outboundQueue.push({ type, envelope });
        logEvent('debug', 'bridge.message_queued', { type, queueSize: this._outboundQueue.length });
      } else {
        logger.debug(`Skipped ${type}: not connected`);
      }
      return;
    }

    this.socket.emit(type, envelope);
    logger.debug(`Sent: ${type}`, envelope.id);
  }

  private flushOutboundQueue(): void {
    if (!this.socket?.connected || this._outboundQueue.length === 0) {
      return;
    }
    const items = this._outboundQueue.splice(0, this._outboundQueue.length);
    for (const item of items) {
      item.envelope.sessionId = this._session?.sessionId ?? item.envelope.sessionId;
      this.socket.emit(item.type, item.envelope);
    }
    logEvent('info', 'bridge.queue_flushed', {
      sessionId: this._session?.sessionId,
      count: items.length,
    });
  }

  private syncSocketAuth(): void {
    if (!this.socket) { return; }
    this.socket.auth = {
      apiKey: this.apiKey,
      ...(this._session?.sessionId && this._session?.reconnectToken
        ? { sessionId: this._session.sessionId, reconnectToken: this._session.reconnectToken }
        : {}),
    };
  }

  private setupEventHandlers(): void {
    if (!this.socket) { return; }

    this.socket.on('connect', () => {
      this.reconnectAttempts = 0;
      this.setState(this._session?.mobileConnected ? 'paired' : 'connected');
      logEvent('info', 'session.connected', { sessionId: this._session?.sessionId });
      this.flushOutboundQueue();
    });

    this.socket.on('disconnect', (reason) => {
      logEvent('warn', 'session.disconnected', { sessionId: this._session?.sessionId, reason });
      if (reason !== 'io client disconnect') {
        this.setState('connecting');
      } else {
        this.setState('disconnected');
      }
    });

    this.socket.on('connect_error', (error) => {
      this.reconnectAttempts++;
      logEvent('error', 'session.connect_error', {
        sessionId: this._session?.sessionId,
        attempt: this.reconnectAttempts,
        error: error.message,
      });

      if (this.reconnectAttempts >= this.maxReconnectAttempts) {
        this.setState('disconnected');
        this.emit('connection:failed', error.message);
      }
    });

    this.socket.on('session:created', (data: { sessionId: string; pairingCode: string; reconnectToken?: string }) => {
      this._session = {
        sessionId: data.sessionId,
        pairingCode: data.pairingCode,
        reconnectToken: data.reconnectToken,
        connectedAt: new Date().toISOString(),
        mobileConnected: false,
      };
      this.syncSocketAuth();
      logEvent('info', 'session.created', {
        sessionId: data.sessionId,
        pairingCode: data.pairingCode,
      });
      this.emit('session:created', this._session);
    });

    this.socket.on('session:resumed', (data: { sessionId: string; pairingCode: string; reconnectToken?: string; mobileConnected?: boolean }) => {
      this._session = {
        sessionId: data.sessionId,
        pairingCode: data.pairingCode,
        reconnectToken: data.reconnectToken ?? this._session?.reconnectToken,
        connectedAt: this._session?.connectedAt ?? new Date().toISOString(),
        mobileConnected: !!data.mobileConnected,
      };
      this.syncSocketAuth();
      this.setState(data.mobileConnected ? 'paired' : 'connected');
      logEvent('info', 'session.resumed', {
        sessionId: data.sessionId,
        mobileConnected: !!data.mobileConnected,
      });
      this.flushOutboundQueue();
      this.emit('session:resumed', this._session);
    });

    this.socket.on('session:paired', (data: { sessionId: string }) => {
      if (this._session) {
        this._session.mobileConnected = true;
      }
      this.setState('paired');
      logEvent('info', 'session.paired', { sessionId: data?.sessionId ?? this._session?.sessionId });
      this.emit('session:paired', data);
    });

    this.socket.on('session:mobile-reconnected', (data: { sessionId?: string }) => {
      if (this._session) {
        this._session.mobileConnected = true;
      }
      this.setState('paired');
      logEvent('info', 'session.mobile_reconnected', { sessionId: data?.sessionId ?? this._session?.sessionId });
      this.emit('session:mobile-reconnected', data);
    });

    this.socket.on('session:mobile-disconnected', () => {
      if (this._session) {
        this._session.mobileConnected = false;
      }
      this.setState('connected');
      logEvent('warn', 'session.mobile_disconnected', { sessionId: this._session?.sessionId });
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
      this.emit('command:custom', {
        ...(envelope.payload as Record<string, unknown>),
        idempotencyKey: (envelope.payload as Record<string, unknown>)?.idempotencyKey || envelope.idempotencyKey || envelope.id,
      });
    });

    this.socket.on('command:cancel', (envelope: MessageEnvelope) => {
      logger.info(`Cancel command received: ${JSON.stringify(envelope.payload)}`);
      this.emit('command:cancel', envelope.payload);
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

    this.socket.on('chat:mode-change', (envelope: MessageEnvelope) => {
      const mode = (envelope.payload as { mode?: string })?.mode;
      if (mode) {
        logger.info(`Mode change from mobile: ${mode}`);
        this.emit('local:mode-change', { mode });
      }
    });

    this.socket.on('chat:select-model', (envelope: MessageEnvelope) => {
      const modelId = (envelope.payload as { modelId?: string })?.modelId;
      if (modelId) {
        logger.info(`Model selection from mobile: ${modelId}`);
        this.emit('chat:select-model', modelId);
      }
    });

    this.socket.on('chat:request-models', () => {
      logger.info('Mobile requested model list');
      this.emit('chat:request-models');
    });

    this.socket.on('chat:cancel-current', () => {
      logger.info('Cancel-current request from mobile');
      this.emit('local:cancel-current', { source: 'mobile' });
    });

    this.socket.on('chat:command-response', (envelope: MessageEnvelope) => {
      const resp = envelope.payload as { approvalId?: string; decision?: string };
      if (!resp?.approvalId) { return; }

      if (this.isApprovalSettled(resp.approvalId)) {
        logEvent('debug', 'approval.late_response_ignored', {
          sessionId: this._session?.sessionId,
          approvalId: resp.approvalId,
        });
        return;
      }

      const normalized = {
        approvalId: resp.approvalId,
        decision: resp.decision === 'allow' ? 'allow' : 'deny',
      };
      this._bufferApprovalResponse(normalized);
      this.emit('chat:command-response', normalized);
    });

    // CLI Session Events from Mobile
    this.socket.on('cli:start', (envelope: MessageEnvelope) => {
      const config = envelope.payload as { agent: string; args?: string[]; cwd?: string };
      logger.info(`CLI start request from mobile: ${config.agent}`);
      this.emit('cli:start', config);
    });

    this.socket.on('cli:input', (envelope: MessageEnvelope) => {
      const { sessionId, data } = envelope.payload as { sessionId: string; data: string };
      logger.debug(`CLI input from mobile: ${JSON.stringify(data)}`);
      this.emit('cli:input', { sessionId, data });
    });

    this.socket.on('cli:stop', (envelope: MessageEnvelope) => {
      const { sessionId } = envelope.payload as { sessionId: string };
      logger.info(`CLI stop request from mobile: ${sessionId}`);
      this.emit('cli:stop', { sessionId });
    });

    this.socket.on('error', (envelope: MessageEnvelope) => {
      logEvent('error', 'bridge.server_error', {
        sessionId: this._session?.sessionId,
        payload: envelope.payload,
      });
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
