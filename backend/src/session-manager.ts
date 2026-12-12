/**
 * AI Command Bridge — Session Manager
 *
 * In-memory session store that maps VS Code extensions to mobile clients
 * via 6-digit pairing codes, supports grace-period reconnection with tokens,
 * tracks command/approval states, and deduplicates retried messages.
 */

import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { config } from './config.js';
import { logEvent } from './logger.js';
import type {
  CommandRecord,
  CommandStatus,
  OrchestrationState,
  PendingApprovalRecord,
  Session,
} from './types.js';

export interface SessionManagerOptions {
  sessionExpirySec?: number;
  reconnectGraceMs?: number;
  approvalTimeoutMs?: number;
  idempotencyTtlMs?: number;
  cleanupIntervalMs?: number;
}

export interface DecisionResult {
  ok: boolean;
  code: 'OK' | 'NOT_FOUND' | 'ALREADY_SETTLED' | 'EXPIRED' | 'INVALID_DECISION';
  command?: CommandRecord;
}

export interface ApprovalDecisionResult {
  ok: boolean;
  code: 'OK' | 'NOT_FOUND' | 'ALREADY_SETTLED' | 'EXPIRED' | 'INVALID_DECISION';
  approval?: PendingApprovalRecord;
}

export interface ResumeResult {
  ok: boolean;
  code: 'OK' | 'NOT_FOUND' | 'EXPIRED' | 'INVALID_TOKEN';
  session?: Session;
}

interface IdempotencyEntry {
  expiresAt: number;
  ack: Record<string, unknown>;
}

const VALID_COMMAND_TRANSITIONS: Record<CommandStatus, CommandStatus[]> = {
  pending: ['approved', 'denied', 'timed_out', 'cancelled'],
  approved: ['executing', 'cancelled'],
  denied: [],
  timed_out: [],
  cancelled: [],
  executing: ['completed', 'failed', 'timed_out', 'cancelled'],
  completed: [],
  failed: [],
};

function safeTokenEquals(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private pairingIndex = new Map<string, string>(); // pairingCode → sessionId
  private socketIndex = new Map<string, string>();   // socketId → sessionId
  private sessionCommands = new Map<string, Map<string, CommandRecord>>();
  private sessionApprovals = new Map<string, Map<string, PendingApprovalRecord>>();
  private sessionOrchestration = new Map<string, OrchestrationState>();
  private idempotencyCache = new Map<string, IdempotencyEntry>();
  private cleanupInterval: ReturnType<typeof setInterval>;

  private readonly sessionExpirySec: number;
  private readonly reconnectGraceMs: number;
  private readonly approvalTimeoutMs: number;
  private readonly idempotencyTtlMs: number;
  private readonly maxIdempotencyEntries = 2000;

  constructor(options: SessionManagerOptions = {}) {
    this.sessionExpirySec = options.sessionExpirySec ?? config.sessionExpiry;
    this.reconnectGraceMs = options.reconnectGraceMs ?? config.reconnectGraceMs;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? config.approvalTimeoutMs;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? config.idempotencyTtlMs;

    const intervalMs = options.cleanupIntervalMs ?? 30_000;
    this.cleanupInterval = setInterval(() => this.cleanup(), intervalMs);
    this.cleanupInterval.unref?.();
  }

  /**
   * Create a new session for an extension client.
   */
  createSession(extensionSocketId: string): Session {
    const id = uuidv4();
    const pairingCode = this.generatePairingCode();
    const extensionReconnectToken = crypto.randomBytes(24).toString('base64url');
    const now = new Date();

    const session: Session = {
      id,
      pairingCode,
      extensionSocketId,
      mobileSocketId: null,
      extensionReconnectToken,
      mobileReconnectToken: null,
      status: 'created',
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.sessionExpirySec * 1000),
      lastActivityAt: now,
      metadata: {},
    };

    this.sessions.set(id, session);
    this.pairingIndex.set(pairingCode, id);
    this.socketIndex.set(extensionSocketId, id);
    this.sessionCommands.set(id, new Map());
    this.sessionApprovals.set(id, new Map());

    logEvent('info', 'session.created', {
      sessionId: id,
      socketId: extensionSocketId,
      clientType: 'extension',
      pairingCode,
    });
    return session;
  }

  /**
   * Pair a mobile client to a session via one-time pairing code.
   */
  pairMobile(pairingCode: string, mobileSocketId: string): Session | null {
    const sessionId = this.pairingIndex.get(pairingCode);
    if (!sessionId) {
      logEvent('warn', 'session.pairing_failed', {
        socketId: mobileSocketId,
        clientType: 'mobile',
        reason: 'invalid_or_used_pairing_code',
      });
      return null;
    }

    const session = this.sessions.get(sessionId);
    if (!session || session.expiresAt < new Date() || session.status === 'expired' || session.status === 'closed') {
      this.pairingIndex.delete(pairingCode);
      logEvent('warn', 'session.pairing_failed', {
        sessionId,
        socketId: mobileSocketId,
        clientType: 'mobile',
        reason: 'session_expired_or_closed',
      });
      return null;
    }

    // Remove old mobile socket index if re-pairing
    if (session.mobileSocketId) {
      this.socketIndex.delete(session.mobileSocketId);
    }

    session.mobileSocketId = mobileSocketId;
    session.mobileReconnectToken = crypto.randomBytes(24).toString('base64url');
    session.mobileDisconnectedAt = undefined;
    session.status = 'paired';
    session.lastActivityAt = new Date();
    this.socketIndex.set(mobileSocketId, sessionId);

    // One-time pairing code consumed on successful pairing
    this.pairingIndex.delete(pairingCode);

    logEvent('info', 'session.paired', {
      sessionId,
      socketId: mobileSocketId,
      clientType: 'mobile',
    });
    return session;
  }

  /**
   * Resume an existing session after a transient disconnect using a reconnect token.
   */
  resumeSession(
    sessionId: string,
    reconnectToken: string,
    role: 'extension' | 'mobile',
    newSocketId: string,
  ): ResumeResult {
    const session = this.sessions.get(sessionId);
    if (!session) {
      logEvent('warn', 'session.resume_rejected', {
        sessionId,
        socketId: newSocketId,
        clientType: role,
        reason: 'not_found',
      });
      return { ok: false, code: 'NOT_FOUND' };
    }

    const now = new Date();
    if (session.expiresAt < now || session.status === 'expired' || session.status === 'closed') {
      logEvent('warn', 'session.resume_rejected', {
        sessionId,
        socketId: newSocketId,
        clientType: role,
        reason: 'expired',
      });
      return { ok: false, code: 'EXPIRED' };
    }

    const expectedToken = role === 'extension'
      ? session.extensionReconnectToken
      : session.mobileReconnectToken;

    if (!safeTokenEquals(expectedToken, reconnectToken)) {
      logEvent('warn', 'session.resume_rejected', {
        sessionId,
        socketId: newSocketId,
        clientType: role,
        reason: 'invalid_token',
      });
      return { ok: false, code: 'INVALID_TOKEN' };
    }

    if (role === 'extension') {
      if (session.extensionSocketId && session.extensionSocketId !== newSocketId) {
        this.socketIndex.delete(session.extensionSocketId);
      }
      session.extensionSocketId = newSocketId;
      session.extensionDisconnectedAt = undefined;
    } else {
      if (session.mobileSocketId && session.mobileSocketId !== newSocketId) {
        this.socketIndex.delete(session.mobileSocketId);
      }
      session.mobileSocketId = newSocketId;
      session.mobileDisconnectedAt = undefined;
    }

    this.socketIndex.set(newSocketId, sessionId);
    session.lastActivityAt = now;
    session.status = session.mobileReconnectToken ? 'paired' : 'created';

    logEvent('info', 'session.resumed', {
      sessionId,
      socketId: newSocketId,
      clientType: role,
      status: session.status,
    });
    return { ok: true, code: 'OK', session };
  }

  /**
   * Get session by ID.
   */
  getSession(sessionId: string): Session | null {
    return this.sessions.get(sessionId) ?? null;
  }

  /**
   * Get session by any connected socket ID.
   */
  getSessionBySocket(socketId: string): Session | null {
    const sessionId = this.socketIndex.get(socketId);
    return sessionId ? this.sessions.get(sessionId) ?? null : null;
  }

  /**
   * Handle socket disconnection — enter grace period rather than destroying immediately.
   */
  handleDisconnect(
    socketId: string,
    reason?: string,
  ): { session: Session | null; clientType: 'extension' | 'mobile' | null } {
    const sessionId = this.socketIndex.get(socketId);
    if (!sessionId) {
      return { session: null, clientType: null };
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      this.socketIndex.delete(socketId);
      return { session: null, clientType: null };
    }

    const now = new Date();
    let clientType: 'extension' | 'mobile' | null = null;

    if (session.extensionSocketId === socketId) {
      session.extensionSocketId = null;
      session.extensionDisconnectedAt = now;
      clientType = 'extension';
    } else if (session.mobileSocketId === socketId) {
      session.mobileSocketId = null;
      session.mobileDisconnectedAt = now;
      clientType = 'mobile';
    }

    this.socketIndex.delete(socketId);

    if (!session.extensionSocketId && !session.mobileSocketId) {
      session.status = 'disconnected';
    }

    logEvent('info', 'session.disconnected', {
      sessionId,
      socketId,
      clientType: clientType ?? undefined,
      status: session.status,
      reason: reason ?? 'disconnect',
    });

    return { session, clientType };
  }

  /**
   * Destroy a session and clean up all associated indexes and state.
   */
  destroySession(sessionId: string, reason = 'destroyed'): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = reason === 'expired' ? 'expired' : 'closed';
      if (session.extensionSocketId) { this.socketIndex.delete(session.extensionSocketId); }
      if (session.mobileSocketId) { this.socketIndex.delete(session.mobileSocketId); }
      this.pairingIndex.delete(session.pairingCode);
      this.sessions.delete(sessionId);
      this.sessionCommands.delete(sessionId);
      this.sessionApprovals.delete(sessionId);
      this.sessionOrchestration.delete(sessionId);

      logEvent('info', reason === 'expired' ? 'session.expired' : 'session.destroyed', {
        sessionId,
        reason,
      });
    }
  }

  // ─── Command & Approval State Registry ──────────────────────

  registerPendingCommand(
    sessionId: string,
    payload: {
      commandId: string;
      command: string;
      source: string;
      description?: string;
      workingDirectory?: string;
      riskLevel: string;
      idempotencyKey?: string;
    },
  ): CommandRecord | null {
    const session = this.sessions.get(sessionId);
    if (!session) { return null; }

    let cmds = this.sessionCommands.get(sessionId);
    if (!cmds) {
      cmds = new Map();
      this.sessionCommands.set(sessionId, cmds);
    }

    const existing = cmds.get(payload.commandId);
    if (existing) {
      return existing;
    }

    const record: CommandRecord = {
      commandId: payload.commandId,
      sessionId,
      command: payload.command,
      source: payload.source,
      description: payload.description,
      workingDirectory: payload.workingDirectory,
      riskLevel: payload.riskLevel,
      status: 'pending',
      createdAt: new Date(),
      idempotencyKey: payload.idempotencyKey,
    };

    cmds.set(payload.commandId, record);
    session.lastActivityAt = new Date();
    return record;
  }

  decideCommand(
    sessionId: string,
    commandId: string,
    decision: 'approve' | 'deny',
    actor: string,
    reason?: string,
    modifications?: string | null,
  ): DecisionResult {
    if (decision !== 'approve' && decision !== 'deny') {
      return { ok: false, code: 'INVALID_DECISION' };
    }

    const cmds = this.sessionCommands.get(sessionId);
    const cmd = cmds?.get(commandId);
    if (!cmd) {
      return { ok: false, code: 'NOT_FOUND' };
    }

    const now = new Date();
    if (
      cmd.status === 'pending' &&
      now.getTime() - cmd.createdAt.getTime() > this.approvalTimeoutMs
    ) {
      cmd.status = 'timed_out';
      cmd.decidedAt = now;
      cmd.decisionReason = 'approval_timeout';
      return { ok: false, code: 'EXPIRED', command: cmd };
    }

    if (cmd.status !== 'pending') {
      return { ok: false, code: 'ALREADY_SETTLED', command: cmd };
    }

    const nextStatus: CommandStatus = decision === 'approve' ? 'approved' : 'denied';
    if (!VALID_COMMAND_TRANSITIONS[cmd.status].includes(nextStatus)) {
      return { ok: false, code: 'ALREADY_SETTLED', command: cmd };
    }

    cmd.status = nextStatus;
    cmd.decidedAt = now;
    if (decision === 'approve') {
      cmd.approvedBy = actor;
      if (modifications && modifications.trim() && modifications !== cmd.command) {
        cmd.originalCommand = cmd.command;
        cmd.command = modifications;
      }
    } else {
      cmd.deniedBy = actor;
      cmd.decisionReason = reason;
    }

    const session = this.sessions.get(sessionId);
    if (session) { session.lastActivityAt = now; }

    return { ok: true, code: 'OK', command: cmd };
  }

  markCommandCancelled(sessionId: string, commandId: string, reason = 'cancelled'): CommandRecord | null {
    const cmd = this.sessionCommands.get(sessionId)?.get(commandId);
    if (!cmd) { return null; }

    if (VALID_COMMAND_TRANSITIONS[cmd.status].includes('cancelled')) {
      cmd.status = 'cancelled';
      cmd.cancelled = true;
      cmd.completedAt = new Date();
      cmd.decisionReason = reason;
    }
    return cmd;
  }

  completeCommand(
    sessionId: string,
    commandId: string,
    exitCode: number,
    meta?: { timedOut?: boolean; cancelled?: boolean },
  ): CommandRecord | null {
    const cmd = this.sessionCommands.get(sessionId)?.get(commandId);
    if (!cmd) { return null; }

    cmd.exitCode = exitCode;
    cmd.completedAt = new Date();
    if (meta?.cancelled) {
      cmd.status = 'cancelled';
      cmd.cancelled = true;
    } else if (meta?.timedOut) {
      cmd.status = 'timed_out';
      cmd.timedOut = true;
    } else {
      cmd.status = exitCode === 0 ? 'completed' : 'failed';
    }
    return cmd;
  }

  getCommand(sessionId: string, commandId: string): CommandRecord | null {
    return this.sessionCommands.get(sessionId)?.get(commandId) ?? null;
  }

  getPendingCommands(sessionId: string): CommandRecord[] {
    this.expireTimedOutItems(sessionId);
    const cmds = this.sessionCommands.get(sessionId);
    if (!cmds) { return []; }
    return Array.from(cmds.values()).filter((c) => c.status === 'pending');
  }

  registerPendingApproval(
    sessionId: string,
    payload: { approvalId: string; command: string; description?: string; timeoutMs?: number },
  ): PendingApprovalRecord | null {
    const session = this.sessions.get(sessionId);
    if (!session) { return null; }

    let approvals = this.sessionApprovals.get(sessionId);
    if (!approvals) {
      approvals = new Map();
      this.sessionApprovals.set(sessionId, approvals);
    }

    const existing = approvals.get(payload.approvalId);
    if (existing) { return existing; }

    const now = Date.now();
    const record: PendingApprovalRecord = {
      approvalId: payload.approvalId,
      sessionId,
      command: payload.command,
      description: payload.description,
      status: 'pending',
      createdAt: now,
      expiresAt: now + (payload.timeoutMs ?? this.approvalTimeoutMs),
    };
    approvals.set(payload.approvalId, record);
    session.lastActivityAt = new Date();
    return record;
  }

  decideApproval(
    sessionId: string,
    approvalId: string,
    decision: string,
    reason?: string,
  ): ApprovalDecisionResult {
    if (decision !== 'allow' && decision !== 'deny') {
      return { ok: false, code: 'INVALID_DECISION' };
    }

    const approvals = this.sessionApprovals.get(sessionId);
    const approval = approvals?.get(approvalId);
    if (!approval) {
      // Allow forwarding when approval wasn't pre-registered (e.g. direct tests) ONLY if not previously settled,
      // Wait: if we register every chat:command-approval on relay, missing means unknown/unauthorized.
      return { ok: false, code: 'NOT_FOUND' };
    }

    const now = Date.now();
    if (approval.status === 'pending' && now > approval.expiresAt) {
      approval.status = 'timed_out';
      approval.decidedAt = now;
      approval.reason = 'approval_timeout';
      return { ok: false, code: 'EXPIRED', approval };
    }

    if (approval.status !== 'pending') {
      return { ok: false, code: 'ALREADY_SETTLED', approval };
    }

    approval.status = decision;
    approval.decidedAt = now;
    approval.reason = reason;
    return { ok: true, code: 'OK', approval };
  }

  settleApprovalFromExtension(sessionId: string, approvalId: string, decision: string, reason?: string): void {
    const approval = this.sessionApprovals.get(sessionId)?.get(approvalId);
    if (!approval || approval.status !== 'pending') {
      return;
    }
    if (reason === 'timeout') {
      approval.status = 'timed_out';
    } else if (reason === 'cancelled') {
      approval.status = 'cancelled';
    } else {
      approval.status = decision === 'allow' ? 'allow' : 'deny';
    }
    approval.decidedAt = Date.now();
    approval.reason = reason;
  }

  getPendingApprovals(sessionId: string): PendingApprovalRecord[] {
    this.expireTimedOutItems(sessionId);
    const approvals = this.sessionApprovals.get(sessionId);
    if (!approvals) { return []; }
    return Array.from(approvals.values()).filter((a) => a.status === 'pending');
  }

  // ─── Idempotency Deduplication ──────────────────────────────

  getIdempotencyEntry(
    sessionId: string,
    eventType: string,
    idempotencyKey: string,
  ): Record<string, unknown> | null {
    const key = `${sessionId}:${eventType}:${idempotencyKey}`;
    const entry = this.idempotencyCache.get(key);
    if (!entry) { return null; }
    if (entry.expiresAt < Date.now()) {
      this.idempotencyCache.delete(key);
      return null;
    }
    return entry.ack;
  }

  recordIdempotencyEntry(
    sessionId: string,
    eventType: string,
    idempotencyKey: string,
    ack: Record<string, unknown>,
  ): void {
    const key = `${sessionId}:${eventType}:${idempotencyKey}`;
    if (this.idempotencyCache.size >= this.maxIdempotencyEntries) {
      const oldestKey = this.idempotencyCache.keys().next().value;
      if (oldestKey) { this.idempotencyCache.delete(oldestKey); }
    }
    this.idempotencyCache.set(key, {
      expiresAt: Date.now() + this.idempotencyTtlMs,
      ack,
    });
  }

  // ─── Cleanup ────────────────────────────────────────────────

  private expireTimedOutItems(sessionId: string): void {
    const now = Date.now();
    const cmds = this.sessionCommands.get(sessionId);
    if (cmds) {
      for (const cmd of cmds.values()) {
        if (cmd.status === 'pending' && now - cmd.createdAt.getTime() > this.approvalTimeoutMs) {
          cmd.status = 'timed_out';
          cmd.decidedAt = new Date(now);
          cmd.decisionReason = 'approval_timeout';
        }
      }
    }
    const approvals = this.sessionApprovals.get(sessionId);
    if (approvals) {
      for (const approval of approvals.values()) {
        if (approval.status === 'pending' && now > approval.expiresAt) {
          approval.status = 'timed_out';
          approval.decidedAt = now;
          approval.reason = 'approval_timeout';
        }
      }
    }
  }

  cleanup(): void {
    const now = Date.now();
    let cleaned = 0;

    for (const [id, session] of this.sessions) {
      this.expireTimedOutItems(id);

      const isExpired = session.expiresAt.getTime() < now;
      const bothDisconnected = !session.extensionSocketId && !session.mobileSocketId;
      const lastDisconnectMs = Math.max(
        session.extensionDisconnectedAt?.getTime() ?? 0,
        session.mobileDisconnectedAt?.getTime() ?? 0,
      );
      const graceExceeded = bothDisconnected && lastDisconnectMs > 0 && (now - lastDisconnectMs > this.reconnectGraceMs);

      if (isExpired || graceExceeded) {
        this.destroySession(id, isExpired ? 'expired' : 'grace_timeout');
        cleaned++;
      }
    }

    for (const [key, entry] of this.idempotencyCache) {
      if (entry.expiresAt < now) {
        this.idempotencyCache.delete(key);
      }
    }

    if (cleaned > 0) {
      logEvent('info', 'session.cleanup_completed', { cleaned });
    }
  }

  private generatePairingCode(): string {
    let code: string;
    do {
      code = Math.floor(100000 + Math.random() * 900000).toString();
    } while (this.pairingIndex.has(code));
    return code;
  }

  setOrchestrationState(sessionId: string, state: OrchestrationState): void {
    if (!this.sessions.has(sessionId)) { return; }
    this.sessionOrchestration.set(sessionId, state);
  }

  getOrchestrationState(sessionId: string): OrchestrationState | null {
    return this.sessionOrchestration.get(sessionId) ?? null;
  }

  dispose(): void {
    clearInterval(this.cleanupInterval);
    this.sessions.clear();
    this.pairingIndex.clear();
    this.socketIndex.clear();
    this.sessionCommands.clear();
    this.sessionApprovals.clear();
    this.sessionOrchestration.clear();
    this.idempotencyCache.clear();
  }
}
