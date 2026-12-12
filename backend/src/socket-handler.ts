/**
 * AI Command Bridge — Socket.IO Handler
 *
 * Handles real-time communication between extension and mobile clients:
 * - Session creation, one-time pairing, and token-based session resumption
 * - Validated command/approval state transitions on the relay
 * - Idempotent deduplication for retried messages
 * - Structured lifecycle logging
 */

import type { Server, Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { SessionManager } from './session-manager.js';
import { AgentSessionStore } from './agent-session-store.js';
import { ErrorParser } from './error-parser.js';
import { HandoffSummarizer } from './handoff-summarizer.js';
import { logEvent, logger } from './logger.js';
import type { MessageEnvelope, FileChangePayload, Session } from './types.js';

type AckCallback = (status: Record<string, unknown>) => void;

function buildSyncPayload(session: Session, sessionManager: SessionManager) {
  return {
    sessionId: session.id,
    status: session.status,
    extensionConnected: !!session.extensionSocketId,
    mobileConnected: !!session.mobileSocketId,
    pendingCommands: sessionManager.getPendingCommands(session.id),
    pendingApprovals: sessionManager.getPendingApprovals(session.id),
    orchestrationState: sessionManager.getOrchestrationState(session.id),
    timestamp: new Date().toISOString(),
  };
}

function getIdempotencyKey(envelope: MessageEnvelope<any>): string | null {
  const payload = envelope?.payload;
  const key =
    envelope?.idempotencyKey ||
    (payload && typeof payload === 'object' ? payload.idempotencyKey || payload.id : undefined) ||
    envelope?.id;
  return typeof key === 'string' && key.trim().length > 0 ? key.trim() : null;
}

export function setupSocketHandlers(io: Server, sessionManager: SessionManager, agentStore: AgentSessionStore): void {
  io.on('connection', (socket: Socket) => {
    const clientType = socket.data.clientType as string;
    logEvent('info', 'socket.connected', {
      socketId: socket.id,
      clientType,
    });

    if (clientType === 'extension') {
      handleExtensionConnection(socket, io, sessionManager, agentStore);
    }

    if (clientType === 'mobile') {
      handleMobileConnection(socket, io, sessionManager, agentStore);
    }

    socket.on('disconnect', (reason) => {
      const { session, clientType: disconnectedType } = sessionManager.handleDisconnect(socket.id, reason);

      if (session && disconnectedType === 'mobile' && session.extensionSocketId) {
        io.to(session.extensionSocketId).emit('session:mobile-disconnected', {
          sessionId: session.id,
          reason,
          timestamp: new Date().toISOString(),
        });
      }

      if (session && disconnectedType === 'extension' && session.mobileSocketId) {
        io.to(session.mobileSocketId).emit('session:extension-disconnected', {
          sessionId: session.id,
          reason,
          timestamp: new Date().toISOString(),
        });
      }
    });
  });
}

// ─── Extension Connection Handler ───────────────────────────────

function handleExtensionConnection(
  socket: Socket,
  io: Server,
  sessionManager: SessionManager,
  agentStore: AgentSessionStore,
): void {
  let session: Session | null = null;
  let resumed = false;

  const resumeSessionId = socket.data.resumeSessionId as string | undefined;
  const reconnectToken = socket.data.reconnectToken as string | undefined;

  if (resumeSessionId && reconnectToken) {
    const res = sessionManager.resumeSession(resumeSessionId, reconnectToken, 'extension', socket.id);
    if (res.ok && res.session) {
      session = res.session;
      resumed = true;
    }
  }

  if (!session) {
    session = sessionManager.createSession(socket.id);
  }

  socket.join(`session:${session.id}`);

  if (resumed) {
    socket.emit('session:resumed', {
      sessionId: session.id,
      pairingCode: session.pairingCode,
      reconnectToken: session.extensionReconnectToken,
      mobileConnected: !!session.mobileSocketId,
      pendingCommands: sessionManager.getPendingCommands(session.id),
      pendingApprovals: sessionManager.getPendingApprovals(session.id),
    });

    if (session.mobileSocketId) {
      io.to(session.mobileSocketId).emit('session:extension-reconnected', {
        sessionId: session.id,
        timestamp: new Date().toISOString(),
      });
      io.to(session.mobileSocketId).emit('session:sync', buildSyncPayload(session, sessionManager));
    }
  } else {
    socket.emit('session:created', {
      sessionId: session.id,
      pairingCode: session.pairingCode,
      reconnectToken: session.extensionReconnectToken,
    });
  }

  const getActiveSession = (): Session | null => sessionManager.getSessionBySocket(socket.id);

  // Explicit resume request (in case reconnect occurred without auth metadata)
  socket.on('session:resume', (data: { sessionId: string; reconnectToken: string }, ack?: AckCallback) => {
    const current = getActiveSession();
    const res = sessionManager.resumeSession(data?.sessionId, data?.reconnectToken, 'extension', socket.id);
    if (!res.ok || !res.session) {
      socket.emit('session:resume-failed', { code: res.code, sessionId: data?.sessionId });
      if (typeof ack === 'function') { ack({ ok: false, code: res.code }); }
      return;
    }

    if (current && current.id !== res.session.id) {
      socket.leave(`session:${current.id}`);
      // Clean up the auto-created empty placeholder session if no mobile paired
      if (!current.mobileSocketId && !current.mobileReconnectToken) {
        sessionManager.destroySession(current.id, 'superseded_by_resume');
      }
    }

    socket.join(`session:${res.session.id}`);
    socket.emit('session:resumed', {
      sessionId: res.session.id,
      pairingCode: res.session.pairingCode,
      reconnectToken: res.session.extensionReconnectToken,
      mobileConnected: !!res.session.mobileSocketId,
      pendingCommands: sessionManager.getPendingCommands(res.session.id),
      pendingApprovals: sessionManager.getPendingApprovals(res.session.id),
    });

    if (res.session.mobileSocketId) {
      io.to(res.session.mobileSocketId).emit('session:extension-reconnected', {
        sessionId: res.session.id,
        timestamp: new Date().toISOString(),
      });
      io.to(res.session.mobileSocketId).emit('session:sync', buildSyncPayload(res.session, sessionManager));
    }

    if (typeof ack === 'function') { ack({ ok: true, sessionId: res.session.id }); }
  });

  // ─── Agent Session Initialization ──────────────────────────

  socket.on('agent:init-session', async (envelope: any) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    try {
      const data = envelope.payload || envelope;
      const agentSession = await agentStore.initializeSession(
        sess.id,
        data.projectRoot,
        data.activeAgent,
      );
      socket.emit('agent:session-ready', {
        sessionId: sess.id,
        agentSession,
      });
      logger.info(`Agent session initialized for ${sess.id}`);
    } catch (err) {
      logger.error(`Failed to initialize agent session: ${(err as Error).message}`);
      socket.emit('agent:error', {
        code: 'SESSION_INIT_FAILED',
        message: (err as Error).message,
      });
    }
  });

  // ─── Agent Event Capture ───────────────────────────────────

  socket.on('agent:file-change', async (envelope: any) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    try {
      const payload: FileChangePayload = envelope.payload || envelope;
      const agentName = payload.agentName || payload.agentId || 'unknown';
      await agentStore.addFileChangeEvent(sess.id, agentName, payload, payload.projectRoot);
      logger.debug(`Captured file change event for session ${sess.id} (${agentName})`);
    } catch (err) {
      logger.error(`Failed to capture file change: ${(err as Error).message}`);
    }

    if (sess.mobileSocketId) {
      const relayEnvelope: MessageEnvelope = {
        id: envelope?.id || uuidv4(),
        type: 'agent:file-change',
        sessionId: sess.id,
        timestamp: new Date().toISOString(),
        payload: envelope.payload || envelope,
      };
      socket.to(`session:${sess.id}`).emit('agent:file-change', relayEnvelope);
    }
  });

  socket.on('agent:command-run', async (envelope: any) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    try {
      const payload: any = envelope.payload || envelope;
      const agentName = payload.agentName || payload.agentId || 'unknown';
      await agentStore.addCommandEvent(sess.id, agentName, payload);
      logger.debug(`Captured command run event for session ${sess.id} (${agentName})`);
    } catch (err) {
      logger.error(`Failed to capture command run: ${(err as Error).message}`);
    }

    if (sess.mobileSocketId) {
      const relayEnvelope: MessageEnvelope = {
        id: envelope?.id || uuidv4(),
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
    const sess = getActiveSession();
    if (!sess) { return; }
    try {
      const data = envelope.payload || envelope;
      const { agent, errorText } = data;

      const errorPayload = ErrorParser.parseError(errorText, agent);
      ErrorParser.logErrorClassification(errorText, agent, errorPayload);

      await agentStore.addErrorEvent(sess.id, agent, errorPayload);

      if (errorPayload.triggered_handoff) {
        logger.warn(`Context limit detected for agent ${agent} in session ${sess.id}`);

        socket.emit('agent:context-limit-detected', {
          agent,
          message: `${agent} hit context limit. Ready to handoff?`,
          sessionId: sess.id,
        });

        if (sess.mobileSocketId) {
          socket.to(`session:${sess.id}`).emit('agent:context-limit-detected', {
            agent,
            message: `${agent} hit context limit. Ready to handoff?`,
            sessionId: sess.id,
          });
        }
      }
    } catch (err) {
      logger.error(`Failed to capture error event: ${(err as Error).message}`);
    }
  });

  // ─── Handoff Summarizer ─────────────────────────────────────

  socket.on('agent:request-handoff-summary', async (envelope: any) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    try {
      const data = envelope.payload || envelope;
      const agentSession = agentStore.getSession(sess.id);
      if (!agentSession) {
        socket.emit('agent:handoff-summary-error', {
          code: 'SESSION_NOT_FOUND',
          message: `No session found for ${sess.id}`,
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

      if (sess.mobileSocketId) {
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

  // ─── Command & Approval Lifecycle (Extension → Mobile) ──────

  socket.on('command:pending', (envelope: MessageEnvelope<any>) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    const p = envelope?.payload;
    if (p?.commandId) {
      sessionManager.registerPendingCommand(sess.id, {
        commandId: p.commandId,
        command: p.command,
        source: p.source ?? 'unknown',
        description: p.description,
        workingDirectory: p.workingDirectory,
        riskLevel: p.riskLevel ?? 'medium',
        idempotencyKey: envelope.idempotencyKey || envelope.id,
      });
      logEvent('info', 'command.submitted', {
        sessionId: sess.id,
        commandId: p.commandId,
        riskLevel: p.riskLevel,
        source: p.source,
      });
    }

    if (sess.mobileSocketId) {
      envelope.id = envelope.id || uuidv4();
      envelope.sessionId = sess.id;
      socket.to(`session:${sess.id}`).emit('command:pending', envelope);
    }
  });

  socket.on('command:complete', (envelope: MessageEnvelope<any>) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    const p = envelope?.payload;
    if (p?.commandId) {
      sessionManager.completeCommand(sess.id, p.commandId, p.exitCode ?? -1, {
        timedOut: p.timedOut,
        cancelled: p.cancelled,
      });
      const eventName = p.cancelled
        ? 'command.cancelled'
        : p.timedOut
          ? 'command.timed_out'
          : p.exitCode === 0
            ? 'command.completed'
            : 'command.failed';
      logEvent(p.exitCode === 0 ? 'info' : 'warn', eventName, {
        sessionId: sess.id,
        commandId: p.commandId,
        exitCode: p.exitCode,
        durationMs: p.duration,
        reason: p.reason,
      });
    }

    if (sess.mobileSocketId) {
      envelope.id = envelope.id || uuidv4();
      envelope.sessionId = sess.id;
      socket.to(`session:${sess.id}`).emit('command:complete', envelope);
    }
  });

  socket.on('chat:command-approval', (envelope: MessageEnvelope<any>) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    const p = envelope?.payload;
    if (p?.approvalId) {
      sessionManager.registerPendingApproval(sess.id, {
        approvalId: p.approvalId,
        command: p.command,
        description: p.description,
      });
      if (p.retry) {
        logEvent('debug', 'approval.rebroadcast', {
          sessionId: sess.id,
          approvalId: p.approvalId,
        });
      } else {
        logEvent('info', 'approval.requested', {
          sessionId: sess.id,
          approvalId: p.approvalId,
        });
      }
    }

    if (sess.mobileSocketId) {
      envelope.id = envelope.id || uuidv4();
      envelope.sessionId = sess.id;
      socket.to(`session:${sess.id}`).emit('chat:command-approval', envelope);
    }
  });

  socket.on('chat:command-approval-settled', (envelope: MessageEnvelope<any>) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    const p = envelope?.payload;
    if (p?.approvalId) {
      sessionManager.settleApprovalFromExtension(sess.id, p.approvalId, p.decision, p.reason);
      logEvent('info', 'approval.settled', {
        sessionId: sess.id,
        approvalId: p.approvalId,
        decision: p.decision,
        reason: p.reason,
      });
    }

    if (sess.mobileSocketId) {
      envelope.id = envelope.id || uuidv4();
      envelope.sessionId = sess.id;
      socket.to(`session:${sess.id}`).emit('chat:command-approval-settled', envelope);
    }
  });

  // ─── Generic Relay events from extension → mobile ───────────

  const relayToMobile = (eventType: string) => {
    socket.on(eventType, (envelope: MessageEnvelope) => {
      const sess = getActiveSession();
      if (sess?.mobileSocketId) {
        envelope.id = envelope.id || uuidv4();
        envelope.sessionId = sess.id;
        socket.to(`session:${sess.id}`).emit(eventType, envelope);
      } else {
        logger.debug(`No mobile client paired for ${eventType}`, { sessionId: sess?.id });
      }
    });
  };

  relayToMobile('command:output');
  relayToMobile('command:suggest_fix');
  relayToMobile('command:status');
  relayToMobile('log:entry');

  // Chat events: extension → mobile
  relayToMobile('chat:message');
  relayToMobile('chat:stream');
  relayToMobile('chat:stream-end');
  relayToMobile('chat:command');
  relayToMobile('chat:models');
  relayToMobile('chat:tool-action');
  relayToMobile('chat:mode-change');
  relayToMobile('chat:cancel-current');

  // CLI session events: extension/CLI → mobile
  relayToMobile('cli:output');
  relayToMobile('cli:status');

  // Orchestration events: CLI → mobile
  socket.on('orchestration:state', (envelope: MessageEnvelope<any>) => {
    const sess = getActiveSession();
    if (!sess) { return; }
    const statePayload = envelope?.payload;
    if (statePayload) {
      sessionManager.setOrchestrationState(sess.id, statePayload);
    }
    if (sess.mobileSocketId) {
      envelope.id = envelope.id || uuidv4();
      envelope.sessionId = sess.id;
      socket.to(`session:${sess.id}`).emit('orchestration:state', envelope);
    }
  });

  relayToMobile('orchestration:activity');
  relayToMobile('orchestration:agent-update');
}

// ─── Mobile Connection Handler ──────────────────────────────────

function handleMobileConnection(
  socket: Socket,
  io: Server,
  sessionManager: SessionManager,
  agentStore: AgentSessionStore,
): void {
  // Auto-resume if mobile connected with sessionId + reconnectToken in handshake auth
  const resumeSessionId = socket.data.resumeSessionId as string | undefined;
  const reconnectToken = socket.data.reconnectToken as string | undefined;

  if (resumeSessionId && reconnectToken) {
    const res = sessionManager.resumeSession(resumeSessionId, reconnectToken, 'mobile', socket.id);
    if (res.ok && res.session) {
      socket.join(`session:${res.session.id}`);
      socket.emit('session:resumed', {
        sessionId: res.session.id,
        reconnectToken: res.session.mobileReconnectToken,
        extensionConnected: !!res.session.extensionSocketId,
        pairedAt: res.session.createdAt.toISOString(),
      });
      socket.emit('session:sync', buildSyncPayload(res.session, sessionManager));

      if (res.session.extensionSocketId) {
        io.to(res.session.extensionSocketId).emit('session:mobile-reconnected', {
          sessionId: res.session.id,
          timestamp: new Date().toISOString(),
        });
      }
    } else {
      socket.emit('session:resume-failed', { code: res.code, sessionId: resumeSessionId });
    }
  }

  // ─── Pairing ─────────────────────────────────────────────

  socket.on('session:pair', (data: { pairingCode: string }) => {
    const session = sessionManager.pairMobile(data?.pairingCode, socket.id);

    if (session) {
      socket.join(`session:${session.id}`);

      socket.emit('session:paired', {
        sessionId: session.id,
        reconnectToken: session.mobileReconnectToken,
        pairedAt: new Date().toISOString(),
      });

      socket.emit('session:sync', buildSyncPayload(session, sessionManager));

      if (session.extensionSocketId) {
        io.to(session.extensionSocketId).emit('session:paired', {
          sessionId: session.id,
          pairedAt: new Date().toISOString(),
        });
      }
    } else {
      socket.emit('error', {
        id: uuidv4(),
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

  // ─── Explicit Session Resume ──────────────────────────────

  socket.on('session:resume', (data: { sessionId: string; reconnectToken: string }, ack?: AckCallback) => {
    const res = sessionManager.resumeSession(data?.sessionId, data?.reconnectToken, 'mobile', socket.id);
    if (!res.ok || !res.session) {
      socket.emit('session:resume-failed', { code: res.code, sessionId: data?.sessionId });
      if (typeof ack === 'function') { ack({ ok: false, code: res.code }); }
      return;
    }

    socket.join(`session:${res.session.id}`);
    socket.emit('session:resumed', {
      sessionId: res.session.id,
      reconnectToken: res.session.mobileReconnectToken,
      extensionConnected: !!res.session.extensionSocketId,
    });
    socket.emit('session:sync', buildSyncPayload(res.session, sessionManager));

    if (res.session.extensionSocketId) {
      io.to(res.session.extensionSocketId).emit('session:mobile-reconnected', {
        sessionId: res.session.id,
        timestamp: new Date().toISOString(),
      });
    }

    if (typeof ack === 'function') { ack({ ok: true, sessionId: res.session.id }); }
  });

  socket.on('session:sync-request', () => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) { return; }
    socket.emit('session:sync', buildSyncPayload(sess, sessionManager));
  });

  // ─── Validated & Deduplicated Command Decisions ───────────

  const handleCommandDecision = (
    eventType: 'command:approve' | 'command:deny',
    envelope: MessageEnvelope<any>,
    ack?: AckCallback,
  ) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) {
      logEvent('warn', 'approval.unauthorized', {
        socketId: socket.id,
        clientType: 'mobile',
        eventType,
        reason: 'not_paired',
      });
      if (typeof ack === 'function') { ack({ ok: false, code: 'NOT_PAIRED' }); }
      return;
    }

    const idemKey = getIdempotencyKey(envelope);
    if (idemKey) {
      const cached = sessionManager.getIdempotencyEntry(sess.id, eventType, idemKey);
      if (cached) {
        logEvent('info', 'command.duplicate_suppressed', {
          sessionId: sess.id,
          idempotencyKey: idemKey,
          eventType,
          commandId: envelope?.payload?.commandId,
        });
        if (typeof ack === 'function') { ack({ ...cached, duplicate: true }); }
        return;
      }
    }

    if (!sess.extensionSocketId) {
      logEvent('warn', 'approval.delivery_failed', {
        sessionId: sess.id,
        commandId: envelope?.payload?.commandId,
        reason: 'extension_disconnected',
      });
      if (typeof ack === 'function') { ack({ ok: false, code: 'EXTENSION_DISCONNECTED' }); }
      return;
    }

    const p = envelope?.payload;
    if (!p?.commandId || typeof p.commandId !== 'string') {
      if (typeof ack === 'function') { ack({ ok: false, code: 'INVALID_PAYLOAD' }); }
      return;
    }

    const decision = eventType === 'command:approve' ? 'approve' : 'deny';
    const actor = decision === 'approve' ? (p.approvedBy || 'mobile-user') : (p.deniedBy || 'mobile-user');
    const result = sessionManager.decideCommand(
      sess.id,
      p.commandId,
      decision,
      actor,
      p.reason,
      p.modifications,
    );

    if (!result.ok) {
      logEvent('warn', 'approval.rejected', {
        sessionId: sess.id,
        commandId: p.commandId,
        eventType,
        reason: result.code,
      });
      if (typeof ack === 'function') { ack({ ok: false, code: result.code }); }
      return;
    }

    envelope.id = envelope.id || uuidv4();
    envelope.sessionId = sess.id;
    io.to(sess.extensionSocketId).emit(eventType, envelope);

    logEvent('info', decision === 'approve' ? 'approval.approved' : 'approval.denied', {
      sessionId: sess.id,
      commandId: p.commandId,
      actor,
      reason: p.reason,
      hasModifications: !!p.modifications,
    });

    const ackPayload = { ok: true, status: result.command?.status };
    if (idemKey) {
      sessionManager.recordIdempotencyEntry(sess.id, eventType, idemKey, ackPayload);
    }
    if (typeof ack === 'function') { ack(ackPayload); }
  };

  socket.on('command:approve', (envelope: MessageEnvelope, ack?: AckCallback) => {
    handleCommandDecision('command:approve', envelope, ack);
  });

  socket.on('command:deny', (envelope: MessageEnvelope, ack?: AckCallback) => {
    handleCommandDecision('command:deny', envelope, ack);
  });

  socket.on('command:custom', (envelope: MessageEnvelope<any>, ack?: AckCallback) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'NOT_PAIRED' }); }
      return;
    }

    const idemKey = getIdempotencyKey(envelope);
    if (idemKey) {
      const cached = sessionManager.getIdempotencyEntry(sess.id, 'command:custom', idemKey);
      if (cached) {
        logEvent('info', 'command.duplicate_suppressed', {
          sessionId: sess.id,
          idempotencyKey: idemKey,
          eventType: 'command:custom',
        });
        if (typeof ack === 'function') { ack({ ...cached, duplicate: true }); }
        return;
      }
    }

    if (!sess.extensionSocketId) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'EXTENSION_DISCONNECTED' }); }
      return;
    }

    const p = envelope?.payload;
    if (!p?.command || typeof p.command !== 'string' || !p.command.trim()) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'INVALID_PAYLOAD' }); }
      return;
    }

    envelope.id = envelope.id || uuidv4();
    envelope.sessionId = sess.id;
    envelope.payload = { ...p, idempotencyKey: idemKey ?? envelope.id };
    io.to(sess.extensionSocketId).emit('command:custom', envelope);

    logEvent('info', 'command.custom_relayed', {
      sessionId: sess.id,
      idempotencyKey: idemKey ?? envelope.id,
    });

    const ackPayload = { ok: true };
    if (idemKey) {
      sessionManager.recordIdempotencyEntry(sess.id, 'command:custom', idemKey, ackPayload);
    }
    if (typeof ack === 'function') { ack(ackPayload); }
  });

  socket.on('command:cancel', (envelope: MessageEnvelope<any>, ack?: AckCallback) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'NOT_PAIRED' }); }
      return;
    }

    const commandId = envelope?.payload?.commandId;
    if (!commandId) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'INVALID_PAYLOAD' }); }
      return;
    }

    sessionManager.markCommandCancelled(sess.id, commandId, envelope?.payload?.reason || 'mobile_cancel');
    if (sess.extensionSocketId) {
      envelope.id = envelope.id || uuidv4();
      envelope.sessionId = sess.id;
      io.to(sess.extensionSocketId).emit('command:cancel', envelope);
      logEvent('info', 'command.cancel_relayed', { sessionId: sess.id, commandId });
      if (typeof ack === 'function') { ack({ ok: true }); }
    } else {
      if (typeof ack === 'function') { ack({ ok: false, code: 'EXTENSION_DISCONNECTED' }); }
    }
  });

  // ─── Deduplicated Chat Message Relay ─────────────────────

  socket.on('chat:mobile-message', (envelope: MessageEnvelope<any>, ack?: AckCallback) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'NOT_PAIRED' }); }
      return;
    }

    const idemKey = getIdempotencyKey(envelope);
    if (idemKey) {
      const cached = sessionManager.getIdempotencyEntry(sess.id, 'chat:mobile-message', idemKey);
      if (cached) {
        logEvent('info', 'chat.duplicate_suppressed', {
          sessionId: sess.id,
          idempotencyKey: idemKey,
        });
        if (typeof ack === 'function') { ack({ ...cached, duplicate: true }); }
        return;
      }
    }

    if (!sess.extensionSocketId) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'EXTENSION_DISCONNECTED' }); }
      return;
    }

    envelope.id = envelope.id || uuidv4();
    envelope.sessionId = sess.id;
    io.to(sess.extensionSocketId).emit('chat:mobile-message', envelope);

    const ackPayload = { ok: true };
    if (idemKey) {
      sessionManager.recordIdempotencyEntry(sess.id, 'chat:mobile-message', idemKey, ackPayload);
    }
    if (typeof ack === 'function') { ack(ackPayload); }
  });

  // ─── Other Relay events from mobile → extension ──────────

  const relayToExtension = (eventType: string) => {
    socket.on(eventType, (envelope: MessageEnvelope) => {
      const sess = sessionManager.getSessionBySocket(socket.id);
      if (sess?.extensionSocketId) {
        envelope.id = envelope.id || uuidv4();
        envelope.sessionId = sess.id;
        io.to(sess.extensionSocketId).emit(eventType, envelope);
      } else {
        logger.debug(`No extension connected for ${eventType}`, { sessionId: sess?.id });
      }
    });
  };

  relayToExtension('command:rollback');
  relayToExtension('command:rollback-to');

  // ─── Timeline Sync ───────────────────────────────────────

  socket.on('timeline:request', () => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) { return; }

    const timeline = agentStore.getFullTimeline(sess.id);
    socket.emit('timeline:sync', {
      sessionId: sess.id,
      events: timeline,
      timestamp: new Date().toISOString(),
    });
    logger.info(`Timeline synced for session ${sess.id} (${timeline.length} events)`);
  });

  relayToExtension('chat:select-model');
  relayToExtension('chat:request-models');
  relayToExtension('chat:mode-change');
  relayToExtension('chat:cancel-current');

  relayToExtension('cli:start');
  relayToExtension('cli:input');
  relayToExtension('cli:stop');

  // Multi-agent orchestration controls: mobile → CLI
  relayToExtension('orchestration:request-state');
  relayToExtension('agent:start');
  relayToExtension('agent:stop');
  relayToExtension('agent:focus');

  // ─── Command approval response: validated + deduplicated ack-based relay ─

  socket.on('chat:command-response', (envelope: MessageEnvelope<any>, ack?: AckCallback) => {
    const sess = sessionManager.getSessionBySocket(socket.id);
    if (!sess) {
      logEvent('warn', 'approval.unauthorized', {
        socketId: socket.id,
        clientType: 'mobile',
        eventType: 'chat:command-response',
        reason: 'not_paired',
      });
      if (typeof ack === 'function') { ack({ ok: false, code: 'NOT_PAIRED' }); }
      return;
    }

    const p = envelope?.payload;
    const approvalId = p?.approvalId;
    const decision = p?.decision;
    const idemKey = getIdempotencyKey(envelope) || (approvalId ? `approval:${approvalId}` : null);

    if (idemKey) {
      const cached = sessionManager.getIdempotencyEntry(sess.id, 'chat:command-response', idemKey);
      if (cached) {
        logEvent('info', 'command.duplicate_suppressed', {
          sessionId: sess.id,
          approvalId,
          idempotencyKey: idemKey,
          eventType: 'chat:command-response',
        });
        if (typeof ack === 'function') { ack({ ...cached, duplicate: true }); }
        return;
      }
    }

    if (!sess.extensionSocketId) {
      logEvent('warn', 'approval.delivery_failed', {
        sessionId: sess.id,
        approvalId,
        reason: 'extension_disconnected',
      });
      if (typeof ack === 'function') { ack({ ok: false, code: 'EXTENSION_DISCONNECTED' }); }
      return;
    }

    const extSocket = io.sockets.sockets.get(sess.extensionSocketId);
    if (!extSocket) {
      logEvent('warn', 'approval.delivery_failed', {
        sessionId: sess.id,
        approvalId,
        reason: 'extension_socket_missing',
      });
      if (typeof ack === 'function') { ack({ ok: false, code: 'EXTENSION_DISCONNECTED' }); }
      return;
    }

    if (!approvalId || (decision !== 'allow' && decision !== 'deny')) {
      if (typeof ack === 'function') { ack({ ok: false, code: 'INVALID_PAYLOAD' }); }
      return;
    }

    const result = sessionManager.decideApproval(sess.id, approvalId, decision);
    if (!result.ok) {
      logEvent('warn', 'approval.rejected', {
        sessionId: sess.id,
        approvalId,
        reason: result.code,
      });
      if (typeof ack === 'function') { ack({ ok: false, code: result.code }); }
      return;
    }

    envelope.id = envelope.id || uuidv4();
    envelope.sessionId = sess.id;
    extSocket.emit('chat:command-response', envelope);

    logEvent('info', decision === 'allow' ? 'approval.approved' : 'approval.denied', {
      sessionId: sess.id,
      approvalId,
      decision,
    });

    const ackPayload = { ok: true, decision };
    if (idemKey) {
      sessionManager.recordIdempotencyEntry(sess.id, 'chat:command-response', idemKey, ackPayload);
    }
    if (typeof ack === 'function') { ack(ackPayload); }
  });
}
