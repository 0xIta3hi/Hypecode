/**
 * AI Command Bridge — Socket.IO Handler
 *
 * Handles all real-time communication between extension and mobile clients.
 * Routes messages between paired sessions.
 */

import type { Server, Socket } from 'socket.io';
import { SessionManager } from './session-manager.js';
import { AgentSessionStore } from './agent-session-store.js';
import { ErrorParser } from './error-parser.js';
import { HandoffSummarizer } from './handoff-summarizer.js';
import { generateToken } from './auth.js';
import { logger } from './logger.js';
import type { MessageEnvelope, FileChangePayload } from './types.js';

export function setupSocketHandlers(io: Server, sessionManager: SessionManager, agentStore: AgentSessionStore): void {

  io.on('connection', (socket: Socket) => {
    const clientType = socket.data.clientType as string;
    logger.info(`Client connected: ${socket.id} (${clientType})`);

    // ─── Extension Client ────────────────────────────────────

    if (clientType === 'extension') {
      handleExtensionConnection(socket, sessionManager, agentStore);
    }

    // ─── Mobile Client ───────────────────────────────────────

    if (clientType === 'mobile') {
      handleMobileConnection(socket, io, sessionManager, agentStore);
    }

    // ─── Disconnection ───────────────────────────────────────

    socket.on('disconnect', (reason) => {
      logger.info(`Client disconnected: ${socket.id}, reason: ${reason}`);
      const { session, clientType: disconnectedType } = sessionManager.handleDisconnect(socket.id);

      if (session && disconnectedType === 'mobile' && session.extensionSocketId) {
        // Notify extension that mobile disconnected
        io.to(session.extensionSocketId).emit('session:mobile-disconnected');
      }

      if (session && disconnectedType === 'extension' && session.mobileSocketId) {
        // Notify mobile that extension disconnected
        io.to(session.mobileSocketId).emit('session:extension-disconnected');
      }
    });
  });
}

// ─── Extension Connection Handler ───────────────────────────────

function handleExtensionConnection(socket: Socket, sessionManager: SessionManager, agentStore: AgentSessionStore): void {
  // Auto-create session on extension connect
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

  // ─── Agent Event Capture (separate from relay) ──────────────

  socket.on('agent:file-change', async (envelope: any) => {
    try {
      // Extract payload from MessageEnvelope sent by bridge-client
      const payload: FileChangePayload = envelope.payload || envelope;
      await agentStore.addFileChangeEvent(session.id, 'unknown', payload, payload.projectRoot);
      logger.debug(`Captured file change event for session ${session.id}`);
    } catch (err) {
      logger.error(`Failed to capture file change: ${(err as Error).message}`);
    }

    // Still relay to mobile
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

    // Still relay to mobile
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

      // Parse error and classify it
      const errorPayload = ErrorParser.parseError(errorText, agent);
      ErrorParser.logErrorClassification(errorText, agent, errorPayload);

      // Add error to session store
      await agentStore.addErrorEvent(session.id, agent, errorPayload);

      // If context limit detected, notify extension + mobile for handoff
      if (errorPayload.triggered_handoff) {
        logger.warn(`🚨 Context limit detected for agent ${agent} in session ${session.id}`);
        
        // Notify extension
        socket.emit('agent:context-limit-detected', {
          agent,
          message: `${agent} hit context limit. Ready to handoff?`,
          sessionId: session.id,
        });

        // Notify mobile
        const sess = sessionManager.getSessionBySocket(socket.id);
        if (sess?.mobileSocketId) {
          socket.to(`session:${sess.id}`).emit('agent:context-limit-detected', {
            agent,
            message: `${agent} hit context limit. Ready to handoff?`,
            sessionId: session.id,
          });
        }
      }

      logger.debug(`Captured error event for session ${session.id}: ${errorPayload.code}`);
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

      // Generate summary from event log
      const summary = HandoffSummarizer.generateHandoffSummary(agentSession);
      const stats = HandoffSummarizer.getSummaryStats(summary);

      logger.info(
        `Generated handoff summary for session ${session.id}`,
        {
          to_agent: data.toAgent,
          from_agent: agentSession.active_agent,
          size: stats.chars,
          files: stats.files,
        }
      );

      // Send summary to extension
      socket.emit('agent:handoff-summary', {
        toAgent: data.toAgent,
        fromAgent: agentSession.active_agent,
        summary,
        stats,
      });

      // Also relay to mobile so it can display the handoff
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

  // ─── Relay events from extension → mobile ────────────────

  const relayToMobile = (eventType: string) => {
    socket.on(eventType, (envelope: MessageEnvelope) => {
      const sess = sessionManager.getSessionBySocket(socket.id);
      if (sess?.mobileSocketId) {
        // Ensure session ID is set
        envelope.sessionId = sess.id;
        socket.to(`session:${sess.id}`).emit(eventType, envelope);
        logger.debug(`Relayed ${eventType} → mobile`, { sessionId: sess.id });
      } else {
        logger.warn(`No mobile client paired for ${eventType}`, { sessionId: sess?.id });
      }
    });
  };

  relayToMobile('command:pending');
  relayToMobile('command:output');
  relayToMobile('command:complete');
  relayToMobile('command:suggest_fix');
  relayToMobile('log:entry');

  // Chat events: extension → mobile
  relayToMobile('chat:message');
  relayToMobile('chat:stream');
  relayToMobile('chat:stream-end');
  relayToMobile('chat:command');
  relayToMobile('chat:models');       // model list for mobile selector
  relayToMobile('chat:tool-action');  // structured tool progress events
  relayToMobile('chat:command-approval');  // command approval request for mobile
  relayToMobile('chat:command-approval-settled'); // notify mobile that approval was resolved
  relayToMobile('chat:mode-change');               // extension mode change → mobile
  relayToMobile('chat:cancel-current');            // extension stop-generation signal → mobile

  // CLI session events: extension → mobile
  relayToMobile('cli:output');   // CLI output stream
  relayToMobile('cli:status');   // CLI session status updates
}

// ─── Mobile Connection Handler ──────────────────────────────────

function handleMobileConnection(socket: Socket, io: Server, sessionManager: SessionManager, agentStore: AgentSessionStore): void {

  // ─── Pairing ─────────────────────────────────────────────

  socket.on('session:pair', (data: { pairingCode: string }) => {
    const session = sessionManager.pairMobile(data.pairingCode, socket.id);

    if (session) {
      // Join session room
      socket.join(`session:${session.id}`);

      // Notify both sides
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

      logger.info(`Session paired: ${session.id}`);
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

  // ─── Relay events from mobile → extension ────────────────

  const relayToExtension = (eventType: string) => {
    socket.on(eventType, (envelope: MessageEnvelope) => {
      const sess = sessionManager.getSessionBySocket(socket.id);
      if (sess?.extensionSocketId) {
        envelope.sessionId = sess.id;
        io.to(sess.extensionSocketId).emit(eventType, envelope);
        logger.debug(`Relayed ${eventType} → extension`, { sessionId: sess.id });
      } else {
        logger.warn(`No extension connected for ${eventType}`, { sessionId: sess?.id });
      }
    });
  };

  relayToExtension('command:approve');
  relayToExtension('command:deny');
  relayToExtension('command:custom');
  relayToExtension('command:rollback');
  relayToExtension('command:rollback-to');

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

  // Chat events: mobile → extension
  relayToExtension('chat:mobile-message');
  relayToExtension('chat:select-model');    // mobile model selection
  relayToExtension('chat:request-models'); // mobile requests model list
  relayToExtension('chat:mode-change');    // mobile mode change → extension
  relayToExtension('chat:cancel-current'); // mobile requests cancel of current generation

  // CLI session events: mobile → extension
  relayToExtension('cli:start');   // start a CLI agent session
  relayToExtension('cli:input');   // send input to CLI session
  relayToExtension('cli:stop');    // stop a CLI session

  // ─── Command approval response: ack-based relay ──────────
  // Uses Socket.IO acknowledgments so mobile knows the response was delivered.
  // If the extension socket is unavailable, sends a negative ack so mobile can retry.
  socket.on('chat:command-response', (envelope: MessageEnvelope, ack?: (status: { ok: boolean }) => void) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (sess?.extensionSocketId) {
      envelope.sessionId = sess.id;
      const extSocket = io.sockets.sockets.get(sess.extensionSocketId);
      if (extSocket) {
        extSocket.emit('chat:command-response', envelope);
        logger.info(`Relayed chat:command-response → extension`, { sessionId: sess.id, approvalId: (envelope.payload as Record<string, unknown>)?.approvalId });
        if (typeof ack === 'function') { ack({ ok: true }); }
      } else {
        logger.warn(`Extension socket not found for approval relay`, { sessionId: sess?.id });
        if (typeof ack === 'function') { ack({ ok: false }); }
      }
    } else {
      logger.warn(`No extension connected for chat:command-response`, { sessionId: sess?.id });
      if (typeof ack === 'function') { ack({ ok: false }); }
    }
  });
}
