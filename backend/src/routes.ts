/**
 * AI Command Bridge — HTTP Routes
 *
 * REST API endpoints for health checks, session info, and token generation.
 */

import { Router, type Request, type Response } from 'express';
import { generateToken, validateApiKey } from './auth.js';
import { SessionManager } from './session-manager.js';
import { logger } from './logger.js';

export function createRouter(sessionManager: SessionManager): Router {
  const router = Router();

  // ─── Health Check ─────────────────────────────────────────

  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    });
  });

  // ─── Generate Mobile Token ────────────────────────────────
  // POST /api/auth/mobile-token
  // Body: { apiKey: string }
  // Returns a JWT for mobile client Socket.IO auth.

  router.post('/api/auth/mobile-token', (req: Request, res: Response) => {
    const { apiKey } = req.body as { apiKey?: string };

    if (!apiKey || !validateApiKey(apiKey)) {
      res.status(401).json({ error: 'Invalid API key' });
      return;
    }

    const token = generateToken({ clientType: 'mobile' });
    logger.info('Mobile token generated');
    res.json({ token });
  });

  // ─── Session Info ─────────────────────────────────────────
  // GET /api/sessions/:sessionId
  // Header: Authorization: Bearer <jwt>

  router.get('/api/sessions/:sessionId', (req: Request, res: Response) => {
    const session = sessionManager.getSession(req.params.sessionId);

    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    res.json({
      id: session.id,
      status: session.status,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      lastActivityAt: session.lastActivityAt,
      extensionConnected: !!session.extensionSocketId,
      mobileConnected: !!session.mobileSocketId,
      pendingCommandsCount: sessionManager.getPendingCommands(session.id).length,
      pendingApprovalsCount: sessionManager.getPendingApprovals(session.id).length,
    });
  });

  return router;
}
