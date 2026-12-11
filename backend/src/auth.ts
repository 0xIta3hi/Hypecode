/**
 * AI Command Bridge — Auth Middleware
 *
 * JWT + API key authentication for Socket.IO and HTTP routes.
 */

import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { logger } from './logger.js';

export interface TokenPayload {
  clientType: 'extension' | 'mobile';
  sessionId?: string;
  iat?: number;
  exp?: number;
}

/**
 * Generate a JWT token for a client.
 */
export function generateToken(payload: Omit<TokenPayload, 'iat' | 'exp'>): string {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: `${config.sessionExpiry}s` });
}

/**
 * Verify and decode a JWT token.
 */
export function verifyToken(token: string): TokenPayload | null {
  try {
    return jwt.verify(token, config.jwtSecret) as TokenPayload;
  } catch (err) {
    logger.warn('JWT verification failed', { error: (err as Error).message });
    return null;
  }
}

/**
 * Validate an API key.
 */
export function validateApiKey(apiKey: string): boolean {
  return apiKey === config.apiKey;
}

/**
 * Socket.IO authentication middleware.
 * Accepts either an API key (for extension) or JWT (for mobile).
 */
export function socketAuthMiddleware(
  socket: { handshake: { auth: Record<string, string> }; data: Record<string, unknown> },
  next: (err?: Error) => void,
): void {
  const { apiKey, token, sessionId, reconnectToken } = socket.handshake.auth ?? {};

  // API key auth (extension client)
  if (apiKey && validateApiKey(apiKey)) {
    socket.data.clientType = 'extension';
    socket.data.authenticated = true;
    if (sessionId) { socket.data.resumeSessionId = sessionId; }
    if (reconnectToken) { socket.data.reconnectToken = reconnectToken; }
    logger.info('Extension authenticated via API key');
    return next();
  }

  // JWT auth (mobile client)
  if (token) {
    const payload = verifyToken(token);
    if (payload) {
      socket.data.clientType = payload.clientType;
      socket.data.sessionId = payload.sessionId;
      socket.data.authenticated = true;
      if (sessionId) { socket.data.resumeSessionId = sessionId; }
      if (reconnectToken) { socket.data.reconnectToken = reconnectToken; }
      logger.info('Mobile client authenticated via JWT');
      return next();
    }
  }

  logger.warn('Authentication failed — no valid API key or token');
  return next(new Error('Authentication failed'));
}
