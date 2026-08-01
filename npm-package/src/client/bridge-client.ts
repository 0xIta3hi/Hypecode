/**
 * AI Command Bridge — Bridge Client
 */

import { io, Socket } from 'socket.io-client';
import { v4 as uuidv4 } from 'uuid';
import { EventEmitter } from 'events';
import { logger } from '../shared/logger.js';
import type { MessageEnvelope, ConnectionState, SessionInfo } from '../shared/types.js';

export class BridgeClient extends EventEmitter {
  private socket: Socket | null = null;
  private _state: ConnectionState = 'disconnected';
  private _session: SessionInfo | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private _approvalBuffer = new Map<string, string>();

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

    this.setState('connecting');
    logger.info(`Connecting to ${serverUrl}`);

    this.socket = io(serverUrl, {
      auth: { apiKey, clientType: 'extension' },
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
    this.setState('disconnected');
  }

  sendCLIOutput(payload: { sessionId: string; data: string; timestamp: string }): void {
    this.sendMessage('cli:output', payload);
  }

  sendCLIStatus(payload: { sessionId: string; running: boolean; exitCode?: number; error?: string }): void {
    this.sendMessage('cli:status', payload);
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

  requestCommandApproval(approvalId: string, command: string, description?: string): Promise<'allow' | 'deny'> {
    return new Promise((resolve) => {
      let settled = false;
      const payload = { approvalId, command, description: description || '', timestamp: new Date().toISOString() };

      const settle = (decision: 'allow' | 'deny') => {
        if (settled) return;
        settled = true;
        cleanup();
        this.sendMessage('chat:command-approval-settled', { approvalId, decision });
        resolve(decision);
      };

      const onResponse = (resp: { approvalId: string; decision: string }) => {
        if (settled || resp.approvalId !== approvalId) return;
        settle(resp.decision === 'allow' ? 'allow' : 'deny');
      };

      this.on('chat:command-response', onResponse);

      const buffered = this._approvalBuffer.get(approvalId);
      if (buffered) {
        this._approvalBuffer.delete(approvalId);
        settle(buffered === 'allow' ? 'allow' : 'deny');
        return;
      }

      const cleanup = () => {
        this.removeListener('chat:command-response', onResponse);
        clearTimeout(timer);
        clearInterval(rebroadcast);
      };

      const timer = setTimeout(() => settle('deny'), 120_000);
      const rebroadcast = setInterval(() => {
        if (settled) return;
        this.sendMessage('chat:command-approval', { ...payload, retry: true });
      }, 8_000);

      this.sendMessage('chat:command-approval', payload);
    });
  }

  private sendMessage<T>(type: string, payload: T): void {
    if (!this.socket?.connected) {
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
  }

  private setupEventHandlers(): void {
    if (!this.socket) return;

    this.socket.on('connect', () => {
      this.reconnectAttempts = 0;
      this.setState('connected');
      logger.success('Connected to server');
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

    this.socket.on('session:created', (data: { sessionId: string; pairingCode: string }) => {
      this._session = {
        sessionId: data.sessionId,
        pairingCode: data.pairingCode,
        connectedAt: new Date().toISOString(),
        mobileConnected: false,
      };
      this.emit('session:created', this._session);
    });

    this.socket.on('session:paired', () => {
      if (this._session) {
        this._session.mobileConnected = true;
      }
      this.setState('paired');
      logger.success('📱 Mobile paired!');
      this.emit('session:paired');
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
      const resp = envelope.payload as { approvalId: string; decision: string };
      this._approvalBuffer.set(resp.approvalId, resp.decision);
      setTimeout(() => this._approvalBuffer.delete(resp.approvalId), 30_000);
      this.emit('chat:command-response', resp);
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
  }

  private setState(state: ConnectionState): void {
    const prev = this._state;
    this._state = state;
    if (prev !== state) {
      this.emit('state:changed', { from: prev, to: state });
    }
  }
}
