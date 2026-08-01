/**
 * AI Command Bridge — Socket Handler
 *
 * Handles all real-time communication between CLI/extension and mobile clients.
 * Routes messages between paired sessions.
 */

import type { Server, Socket } from 'socket.io';
import { SessionManager } from './session-manager.js';
import { AgentSessionStore } from '../shared/agent-session-store.js';
import { ErrorParser } from '../shared/error-parser.js';
import { HandoffSummarizer } from '../shared/handoff-summarizer.js';
import { logger } from '../shared/logger.js';
import type { MessageEnvelope, FileChangePayload } from '../shared/types.js';

export function setupSocketHandlers(io: Server, sessionManager: SessionManager, agentStore: AgentSessionStore): void {
  io.on('connection', (socket: Socket) => {
    const clientType = socket.data.clientType as string;
    logger.debug(`Client connected: ${socket.id} (${clientType})`);

    // ─── Extension/CLI Client ────────────────────────────────

    if (clientType === 'extension') {
      handleExtensionConnection(socket, sessionManager, agentStore);
    }

    // ─── Mobile Client ───────────────────────────────────────

    if (clientType === 'mobile') {
      handleMobileConnection(socket, io, sessionManager, agentStore);
    }

    // ─── Disconnection ───────────────────────────────────────

    socket.on('disconnect', (reason) => {
      logger.debug(`Client disconnected: ${socket.id}, reason: ${reason}`);
      const { session, clientType: disconnectedType } = sessionManager.handleDisconnect(socket.id);

      if (session && disconnectedType === 'mobile' && session.extensionSocketId) {
        io.to(session.extensionSocketId).emit('session:mobile-disconnected');
      }

      if (session && disconnectedType === 'extension' && session.mobileSocketId) {
        io.to(session.mobileSocketId).emit('session:extension-disconnected');
      }
    });
  });
}

// ─── Extension/CLI Connection Handler ───────────────────────────

function handleExtensionConnection(socket: Socket, sessionManager: SessionManager, agentStore: AgentSessionStore): void {
  // Auto-create session on connect
  const session = sessionManager.createSession(socket.id);

  socket.emit('session:created', {
    sessionId: session.id,
    pairingCode: session.pairingCode,
  });

  // Join a room for this session
  socket.join(`session:${session.id}`);

  // ─── Agent Session Initialization ──────────────────────────

  socket.on('agent:init-session', async (envelope: any) => {
    try {
      const data = envelope.payload || envelope;
      const agentSession = await agentStore.initializeSession(
        session.id,
        data.projectRoot,
        data.activeAgent
      );
      socket.emit('agent:session-ready', {
        sessionId: session.id,
        agentSession,
      });
      logger.info(`Agent session initialized for ${session.id}`);
    } catch (err) {
      logger.error(`Failed to initialize agent session: ${(err as Error).message}`);
      socket.emit('agent:error', {
        code: 'SESSION_INIT_FAILED',
        message: (err as Error).message,
      });
    }
  });

  // ─── Agent Event Capture ──────────────────────────────

  socket.on('agent:file-change', async (envelope: any) => {
    try {
      const payload: FileChangePayload = envelope.payload || envelope;
      await agentStore.addFileChangeEvent(session.id, 'unknown', payload, payload.projectRoot);
      logger.debug(`Captured file change event for session ${session.id}`);
    } catch (err) {
      logger.error(`Failed to capture file change: ${(err as Error).message}`);
    }

    // Relay to mobile
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (sess?.mobileSocketId) {
      const relayEnvelope: MessageEnvelope = {
        id: '',
        type: 'agent:file-change',
        sessionId: sess.id,
        timestamp: new Date().toISOString(),
        payload: envelope.payload || envelope,
      };
      socket.to(`session:${sess.id}`).emit('agent:file-change', relayEnvelope);
    }
  });

  socket.on('agent:command-run', async (envelope: any) => {
    try {
      const payload: any = envelope.payload || envelope;
      await agentStore.addCommandEvent(session.id, 'unknown', payload);
      logger.debug(`Captured command run event for session ${session.id}`);
    } catch (err) {
      logger.error(`Failed to capture command run: ${(err as Error).message}`);
    }

    // Relay to mobile
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (sess?.mobileSocketId) {
      const relayEnvelope: MessageEnvelope = {
        id: '',
        type: 'agent:command-run',
        sessionId: sess.id,
        timestamp: new Date().toISOString(),
        payload: envelope.payload || envelope,
      };
      socket.to(`session:${sess.id}`).emit('agent:command-run', relayEnvelope);
    }
  });

  // ─── Agent Error Capture & Classification ──────────────────

  socket.on('agent:error', async (envelope: any) => {
    try {
      const data = envelope.payload || envelope;
      const { agent, errorText } = data;

      const errorPayload = ErrorParser.parseError(errorText, agent);
      ErrorParser.logErrorClassification(errorText, agent, errorPayload);

      await agentStore.addErrorEvent(session.id, agent, errorPayload);

      if (errorPayload.triggered_handoff) {
        logger.warn(`🚨 Context limit detected for ${agent} in session ${session.id}`);
        
        socket.emit('agent:context-limit-detected', {
          agent,
          message: `${agent} hit context limit. Ready to handoff?`,
          sessionId: session.id,
        });

        const sess = sessionManager.getSessionBySocket(socket.id);
        if (sess?.mobileSocketId) {
          socket.to(`session:${sess.id}`).emit('agent:context-limit-detected', {
            agent,
            message: `${agent} hit context limit. Ready to handoff?`,
            sessionId: session.id,
          });
        }
      }
    } catch (err) {
      logger.error(`Failed to capture error event: ${(err as Error).message}`);
    }
  });

  // ─── Handoff Summarizer ─────────────────────────────────────

  socket.on('agent:request-handoff-summary', async (envelope: any) => {
    try {
      const data = envelope.payload || envelope;
      const agentSession = agentStore.getSession(session.id);
      if (!agentSession) {
        socket.emit('agent:handoff-summary-error', {
          code: 'SESSION_NOT_FOUND',
          message: `No session found for ${session.id}`,
        });
        return;
      }

      const summary = HandoffSummarizer.generateHandoffSummary(agentSession);
      const stats = HandoffSummarizer.getSummaryStats(summary);

      socket.emit('agent:handoff-summary', {
        toAgent: data.toAgent,
        fromAgent: agentSession.active_agent,
        summary,
        stats,
      });

      const sess = sessionManager.getSessionBySocket(socket.id);
      if (sess?.mobileSocketId) {
        socket.to(`session:${sess.id}`).emit('agent:handoff-summary-ready', {
          toAgent: data.toAgent,
          fromAgent: agentSession.active_agent,
          stats,
        });
      }
    } catch (err) {
      logger.error(`Failed to generate handoff summary: ${(err as Error).message}`);
      socket.emit('agent:handoff-summary-error', {
        code: 'GENERATION_FAILED',
        message: (err as Error).message,
      });
    }
  });

  // ─── Relay events from extension/CLI → mobile ────────────────

  const relayToMobile = (eventType: string) => {
    socket.on(eventType, (envelope: MessageEnvelope) => {
      const sess = sessionManager.getSessionBySocket(socket.id);
      if (sess?.mobileSocketId) {
        envelope.sessionId = sess.id;
        socket.to(`session:${sess.id}`).emit(eventType, envelope);
      }
    });
  };

  [
    'command:pending', 'command:output', 'command:complete', 'command:suggest_fix', 'log:entry',
    'chat:message', 'chat:stream', 'chat:stream-end', 'chat:command',
    'chat:models', 'chat:tool-action', 'chat:command-approval',
    'chat:command-approval-settled', 'chat:mode-change', 'chat:cancel-current',
    'cli:output', 'cli:status'
  ].forEach(relayToMobile);
}

// ─── Mobile Connection Handler ──────────────────────────────────

function handleMobileConnection(socket: Socket, io: Server, sessionManager: SessionManager, agentStore: AgentSessionStore): void {
  socket.on('session:pair', (data: { pairingCode: string }) => {
    const session = sessionManager.pairMobile(data.pairingCode, socket.id);

    if (session) {
      socket.join(`session:${session.id}`);

      socket.emit('session:paired', {
        sessionId: session.id,
        pairedAt: new Date().toISOString(),
      });

      if (session.extensionSocketId) {
        io.to(session.extensionSocketId).emit('session:paired', {
          sessionId: session.id,
          pairedAt: new Date().toISOString(),
        });
      }

      logger.success(`Mobile paired: ${session.id}`);
    } else {
      socket.emit('error', {
        id: '',
        type: 'error',
        sessionId: '',
        timestamp: new Date().toISOString(),
        payload: {
          code: 'INVALID_PAIRING_CODE',
          message: 'Invalid or expired pairing code',
        },
      });
    }
  });

  // ─── Relay events from mobile → CLI/extension ────────────────

  const relayToExtension = (eventType: string) => {
    socket.on(eventType, (envelope: MessageEnvelope) => {
      const sess = sessionManager.getSessionBySocket(socket.id);
      if (sess?.extensionSocketId) {
        envelope.sessionId = sess.id;
        io.to(sess.extensionSocketId).emit(eventType, envelope);
      }
    });
  };

  [
    'command:approve', 'command:deny', 'command:custom', 'command:rollback', 'command:rollback-to',
    'chat:mobile-message', 'chat:select-model', 'chat:request-models',
    'chat:mode-change', 'chat:cancel-current',
    'cli:start', 'cli:input', 'cli:stop'
  ].forEach(relayToExtension);

  // ─── Timeline Sync ───────────────────────────────────────

  socket.on('timeline:request', () => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) return;

    const timeline = agentStore.getFullTimeline(sess.id);
    socket.emit('timeline:sync', {
      sessionId: sess.id,
      events: timeline,
      timestamp: new Date().toISOString(),
    });
    logger.info(`Timeline synced for session ${sess.id} (${timeline.length} events)`);
  });

  // ─── Command approval response: ack-based relay ──────────
  socket.on('chat:command-response', (envelope: MessageEnvelope, ack?: (status: { ok: boolean }) => void) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (sess?.extensionSocketId) {
      envelope.sessionId = sess.id;
      const extSocket = io.sockets.sockets.get(sess.extensionSocketId);
      if (extSocket) {
        extSocket.emit('chat:command-response', envelope);
        if (typeof ack === 'function') ack({ ok: true });
      } else {
        if (typeof ack === 'function') ack({ ok: false });
      }
    } else {
      if (typeof ack === 'function') ack({ ok: false });
    }
  });
}
