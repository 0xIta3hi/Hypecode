/**
 * AI Command Bridge — Session Manager
 *
 * In-memory session store that maps VS Code extensions to mobile clients
 * via 6-digit pairing codes.
 */

import { v4 as uuidv4 } from 'uuid';
import { config } from './config.js';
import { logger } from './logger.js';
import type { Session } from './types.js';

export class SessionManager {
  private sessions = new Map<string, Session>();
  private pairingIndex = new Map<string, string>(); // pairingCode → sessionId
  private socketIndex = new Map<string, string>();   // socketId → sessionId
  private cleanupInterval: ReturnType<typeof setInterval>;

  constructor() {
    // Periodic cleanup of expired sessions
    this.cleanupInterval = setInterval(() => this.cleanup(), 60_000);
  }

  /**
   * Create a new session for an extension client.
   */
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
      expiresAt: new Date(now.getTime() + config.sessionExpiry * 1000),
      metadata: {},
    };

    this.sessions.set(id, session);
    this.pairingIndex.set(pairingCode, id);
    this.socketIndex.set(extensionSocketId, id);

    logger.info(`Session created: ${id}, pairing code: ${pairingCode}`);
    return session;
  }

  /**
   * Pair a mobile client to a session via pairing code.
   */
  pairMobile(pairingCode: string, mobileSocketId: string): Session | null {
    const sessionId = this.pairingIndex.get(pairingCode);
    if (!sessionId) {
      logger.warn(`Invalid pairing code: ${pairingCode}`);
      return null;
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    // Remove old mobile socket index if re-pairing
    if (session.mobileSocketId) {
      this.socketIndex.delete(session.mobileSocketId);
    }

    session.mobileSocketId = mobileSocketId;
    this.socketIndex.set(mobileSocketId, sessionId);

    // Remove pairing code after successful pairing (one-time use)
    this.pairingIndex.delete(pairingCode);

    logger.info(`Mobile paired to session ${sessionId}`);
    return session;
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
   * Handle socket disconnection — remove reference but keep session.
   */
  handleDisconnect(socketId: string): { session: Session | null; clientType: 'extension' | 'mobile' | null } {
    const sessionId = this.socketIndex.get(socketId);
    if (!sessionId) {
      return { session: null, clientType: null };
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      this.socketIndex.delete(socketId);
      return { session: null, clientType: null };
    }

    let clientType: 'extension' | 'mobile' | null = null;

    if (session.extensionSocketId === socketId) {
      session.extensionSocketId = null;
      clientType = 'extension';
      logger.info(`Extension disconnected from session ${sessionId}`);
    } else if (session.mobileSocketId === socketId) {
      session.mobileSocketId = null;
      clientType = 'mobile';
      logger.info(`Mobile disconnected from session ${sessionId}`);
    }

    this.socketIndex.delete(socketId);

    // Destroy session if both sides disconnected
    if (!session.extensionSocketId && !session.mobileSocketId) {
      this.destroySession(sessionId);
    }

    return { session, clientType };
  }

  /**
   * Destroy a session and clean up indexes.
   */
  destroySession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      if (session.extensionSocketId) {this.socketIndex.delete(session.extensionSocketId);}
      if (session.mobileSocketId) {this.socketIndex.delete(session.mobileSocketId);}
      this.pairingIndex.delete(session.pairingCode);
      this.sessions.delete(sessionId);
      logger.info(`Session destroyed: ${sessionId}`);
    }
  }

  /**
   * Clean up expired sessions.
   */
  private cleanup(): void {
    const now = new Date();
    let cleaned = 0;

    for (const [id, session] of this.sessions) {
      if (session.expiresAt < now) {
        this.destroySession(id);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      logger.info(`Cleaned up ${cleaned} expired session(s)`);
    }
  }

  /**
   * Generate a unique 6-digit pairing code.
   */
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
