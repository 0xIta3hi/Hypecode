/**
 * AI Command Bridge — Bridge Client
 *
 * Manages Socket.IO connection, session resumption, queued critical messages,
 * and hardened approval request/response lifecycle.
 */

import { io, Socket } from 'socket.io-client';
import { v4 as uuidv4 } from 'uuid';
import { EventEmitter } from 'events';
import { logEvent, logger } from '../shared/logger.js';
import type {
  MessageEnvelope,
  ConnectionState,
  SessionInfo,
  CommandPendingPayload,
  CommandOutputPayload,
  CommandCompletePayload,
  CommandStatusPayload,
  CommandSuggestFixPayload,
  OrchestrationState,
  OrchestrationActivity,
  AgentInstance,
} from '../shared/types.js';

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
  private apiKey?: string;

  get state(): ConnectionState {
    return this._state;
  }

  get session(): SessionInfo | null {
    return this._session;
  }

  get isConnected(): boolean {
    return this._state === 'connected' || this._state === 'paired';
  }

  connect(serverUrl: string, apiKey?: string): void {
    if (this.socket?.connected) {
      logger.warn('Already connected');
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
    logger.info(`Connecting to ${serverUrl}`);

    this.socket = io(serverUrl, {
      auth: {
        apiKey,
        clientType: 'extension',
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
  }

  sendCLIOutput(payload: { sessionId: string; agentId?: string; agentType?: string; agentName?: string; data: string; timestamp: string }): void {
    this.sendMessage('cli:output', payload);
  }

  sendCLIStatus(payload: { sessionId: string; agentId?: string; agentType?: string; agentName?: string; running: boolean; pid?: number; exitCode?: number; error?: string }): void {
    this.sendMessage('cli:status', payload);
  }

  // ─── Command Lifecycle Events ───────────────────────────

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

  sendLog(payload: { level: 'info' | 'warn' | 'error' | 'debug'; message: string; source: string }): void {
    this.sendMessage('log:entry', payload);
  }

  // ─── Orchestration Events ───────────────────────────────

  sendOrchestrationState(state: OrchestrationState): void {
    this.sendMessage('orchestration:state', state);
  }

  sendOrchestrationActivity(activity: OrchestrationActivity): void {
    this.sendMessage('orchestration:activity', activity);
  }

  sendOrchestrationAgentUpdate(agent: AgentInstance): void {
    this.sendMessage('orchestration:agent-update', agent);
  }

  // ─── Agent Events ───────────────────────────────────────

  initializeAgentSession(projectRoot: string, activeAgent: string): void {
    this.sendMessage('agent:init-session', { projectRoot, activeAgent });
  }

  sendAgentFileChange(payload: any): void {
    this.sendMessage('agent:file-change', payload);
  }

  sendAgentCommandRun(payload: any): void {
    this.sendMessage('agent:command-run', payload);
  }

  sendAgentError(payload: { agent: string; errorText: string }): void {
    this.sendMessage('agent:error', payload);
  }

  requestHandoffSummary(toAgent: string): void {
    this.sendMessage('agent:request-handoff-summary', { toAgent });
  }

  requestCommandApproval(
    approvalId: string,
    command: string,
    description?: string,
    options: ApprovalRequestOptions = {},
  ): Promise<'allow' | 'deny'> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const rebroadcastMs = options.rebroadcastMs ?? 8_000;

    if (options.signal?.aborted) {
      logEvent('info', 'approval.cancelled', { approvalId, reason: 'already_aborted' });
      return Promise.resolve('deny');
    }

    return new Promise((resolve) => {
      let settled = false;
      const payload = { approvalId, command, description: description || '', timestamp: new Date().toISOString() };

      const cleanup = () => {
        this.removeListener('chat:command-response', onResponse);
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
        resolve(decision);
      };

      const onResponse = (resp: { approvalId?: string; decision?: string }) => {
        if (settled || resp?.approvalId !== approvalId) { return; }
        settle(resp.decision === 'allow' ? 'allow' : 'deny', 'user');
      };

      const onAbort = () => {
        settle('deny', 'cancelled');
      };

      this.on('chat:command-response', onResponse);
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const buffered = this._approvalBuffer.get(approvalId);
      if (buffered !== undefined) {
        this._approvalBuffer.delete(approvalId);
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
        this.sendMessage('chat:command-approval', { ...payload, retry: true });
      }, rebroadcastMs);

      logEvent('info', 'approval.requested', {
        sessionId: this._session?.sessionId,
        approvalId,
      });
      this.sendMessage('chat:command-approval', payload);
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
      }
      return;
    }

    this.socket.emit(type, envelope);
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
  }

  private syncSocketAuth(): void {
    if (!this.socket) { return; }
    this.socket.auth = {
      apiKey: this.apiKey,
      clientType: 'extension',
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
      logger.success('Connected to server');
      this.flushOutboundQueue();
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
      logger.error(`Connection error: ${error.message}`);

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

    this.socket.on('session:paired', () => {
      if (this._session) {
        this._session.mobileConnected = true;
      }
      this.setState('paired');
      logger.success('📱 Mobile paired!');
      this.emit('session:paired');
    });

    this.socket.on('session:mobile-reconnected', () => {
      if (this._session) {
        this._session.mobileConnected = true;
      }
      this.setState('paired');
      this.emit('session:mobile-reconnected');
    });

    this.socket.on('session:mobile-disconnected', () => {
      if (this._session) {
        this._session.mobileConnected = false;
      }
      this.setState('connected');
      logger.warn('📱 Mobile disconnected');
      this.emit('session:mobile-disconnected');
    });

    this.socket.on('chat:mobile-message', (envelope: MessageEnvelope) => {
      this.emit('chat:mobile-message', envelope.payload);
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
      const normalized = resp.decision === 'allow' ? 'allow' : 'deny';
      this._approvalBuffer.set(resp.approvalId, normalized);
      setTimeout(() => this._approvalBuffer.delete(resp.approvalId!), 30_000).unref?.();
      this.emit('chat:command-response', { approvalId: resp.approvalId, decision: normalized });
    });

    this.socket.on('cli:start', (envelope: MessageEnvelope) => {
      this.emit('cli:start', envelope.payload);
    });

    this.socket.on('cli:input', (envelope: MessageEnvelope) => {
      this.emit('cli:input', envelope.payload);
    });

    this.socket.on('cli:stop', (envelope: MessageEnvelope) => {
      this.emit('cli:stop', envelope.payload);
    });

    // Command decisions & control from mobile
    this.socket.on('command:approve', (envelope: MessageEnvelope) => {
      this.emit('command:approve', envelope.payload);
    });

    this.socket.on('command:deny', (envelope: MessageEnvelope) => {
      this.emit('command:deny', envelope.payload);
    });

    this.socket.on('command:custom', (envelope: MessageEnvelope) => {
      const payload = (envelope.payload ?? {}) as Record<string, unknown>;
      this.emit('command:custom', {
        ...payload,
        idempotencyKey: payload.idempotencyKey || envelope.idempotencyKey || envelope.id,
      });
    });

    this.socket.on('command:cancel', (envelope: MessageEnvelope) => {
      this.emit('command:cancel', envelope.payload);
    });

    this.socket.on('command:rollback', (envelope: MessageEnvelope) => {
      this.emit('command:rollback', envelope.payload);
    });

    this.socket.on('command:rollback-to', (envelope: MessageEnvelope) => {
      this.emit('command:rollback-to', envelope.payload);
    });

    // Orchestration controls from mobile
    this.socket.on('orchestration:request-state', () => {
      this.emit('orchestration:request-state');
    });

    this.socket.on('agent:start', (envelope: MessageEnvelope) => {
      this.emit('agent:start', envelope.payload);
    });

    this.socket.on('agent:stop', (envelope: MessageEnvelope) => {
      this.emit('agent:stop', envelope.payload);
    });

    this.socket.on('agent:focus', (envelope: MessageEnvelope) => {
      this.emit('agent:focus', envelope.payload);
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
