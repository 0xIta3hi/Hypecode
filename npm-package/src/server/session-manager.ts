/**
 * AI Command Bridge — Session Manager
 */

import { v4 as uuidv4 } from 'uuid';
import type { Session } from '../shared/types.js';
import { logger } from '../shared/logger.js';

export class SessionManager {
  private sessions = new Map<string, Session>();
  private pairingIndex = new Map<string, string>();
  private socketIndex = new Map<string, string>();
  private cleanupInterval: ReturnType<typeof setInterval>;
  private sessionExpiry: number;

  constructor(sessionExpiry = 3600) {
    this.sessionExpiry = sessionExpiry;
    this.cleanupInterval = setInterval(() => this.cleanup(), 60_000);
  }

  createSession(extensionSocketId: string): Session {
    const id = uuidv4();
    const pairingCode = this.generatePairingCode();
    const now = new Date();

    const session: Session = {
      id,
      pairingCode,
      extensionSocketId,
      mobileSocketId: null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.sessionExpiry * 1000),
      metadata: {},
    };

    this.sessions.set(id, session);
    this.pairingIndex.set(pairingCode, id);
    this.socketIndex.set(extensionSocketId, id);

    logger.debug(`Session created: ${id}, pairing code: ${pairingCode}`);
    return session;
  }

  pairMobile(pairingCode: string, mobileSocketId: string): Session | null {
    const sessionId = this.pairingIndex.get(pairingCode);
    if (!sessionId) {
      logger.warn(`Invalid pairing code: ${pairingCode}`);
      return null;
    }

    const session = this.sessions.get(sessionId);
    if (!session) return null;

    if (session.mobileSocketId) {
      this.socketIndex.delete(session.mobileSocketId);
    }

    session.mobileSocketId = mobileSocketId;
    this.socketIndex.set(mobileSocketId, sessionId);
    this.pairingIndex.delete(pairingCode);

    logger.debug(`Mobile paired to session ${sessionId}`);
    return session;
  }

  getSession(sessionId: string): Session | null {
    return this.sessions.get(sessionId) ?? null;
  }

  getSessionBySocket(socketId: string): Session | null {
    const sessionId = this.socketIndex.get(socketId);
    return sessionId ? this.sessions.get(sessionId) ?? null : null;
  }

  handleDisconnect(socketId: string): { session: Session | null; clientType: 'extension' | 'mobile' | null } {
    const sessionId = this.socketIndex.get(socketId);
    if (!sessionId) return { session: null, clientType: null };

    const session = this.sessions.get(sessionId);
    if (!session) {
      this.socketIndex.delete(socketId);
      return { session: null, clientType: null };
    }

    let clientType: 'extension' | 'mobile' | null = null;

    if (session.extensionSocketId === socketId) {
      session.extensionSocketId = null;
      clientType = 'extension';
    } else if (session.mobileSocketId === socketId) {
      session.mobileSocketId = null;
      clientType = 'mobile';
    }

    this.socketIndex.delete(socketId);

    if (!session.extensionSocketId && !session.mobileSocketId) {
      this.destroySession(sessionId);
    }

    return { session, clientType };
  }

  destroySession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      if (session.extensionSocketId) this.socketIndex.delete(session.extensionSocketId);
      if (session.mobileSocketId) this.socketIndex.delete(session.mobileSocketId);
      this.pairingIndex.delete(session.pairingCode);
      this.sessions.delete(sessionId);
    }
  }

  private cleanup(): void {
    const now = new Date();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt < now) {
        this.destroySession(id);
      }
    }
  }

  private generatePairingCode(): string {
    let code: string;
    do {
      code = Math.floor(100000 + Math.random() * 900000).toString();
    } while (this.pairingIndex.has(code));
    return code;
  }

  dispose(): void {
    clearInterval(this.cleanupInterval);
    this.sessions.clear();
    this.pairingIndex.clear();
    this.socketIndex.clear();
  }
}
