/**
 * AI Command Bridge — Server
 */

import express from 'express';
import { createServer, Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import crypto from 'crypto';
import { SessionManager } from './session-manager.js';
import { AgentSessionStore } from '../shared/agent-session-store.js';
import { setupSocketHandlers } from './socket-handler.js';
import { logger } from '../shared/logger.js';
import type { ServerConfig } from '../shared/types.js';

export interface BridgeServer {
  start(): Promise<void>;
  stop(): Promise<void>;
  getPort(): number;
  getApiKey(): string;
}

export function createBridgeServer(config: Partial<ServerConfig> = {}): BridgeServer {
  const port = config.port ?? parseInt(process.env.PORT ?? '3500', 10);
  const host = config.host ?? process.env.HOST ?? '0.0.0.0';
  const corsOrigins = config.corsOrigins ?? process.env.CORS_ORIGINS?.split(',') ?? '*';
  const sessionExpiry = config.sessionExpiry ?? 3600;
  // Generate random API key if not provided
  const apiKey = config.apiKey ?? process.env.API_KEY ?? crypto.randomBytes(32).toString('base64url');

  const app = express();
  app.use(express.json());
  app.use(cors({
    origin: corsOrigins,
    credentials: true,
  }));

  const sessionManager = new SessionManager(sessionExpiry);
  const agentStore = new AgentSessionStore();

  // Health check
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Info endpoint
  app.get('/', (_req, res) => {
    res.json({
      name: 'AI Command Bridge Server',
      version: '1.0.0',
    });
  });

  // Mobile token endpoint (for mobile app auth)
  // Support both old path and new path for compatibility
  app.post('/api/auth/mobile-token', (req, res) => {
    const providedKey = req.body?.apiKey || req.headers['x-api-key'];
    if (providedKey !== apiKey) {
      return res.status(401).json({ error: 'Invalid API key' });
    }
    // Return same key as token (simple auth)
    res.json({ token: apiKey });
  });
  
  app.post('/api/mobile/token', (req, res) => {
    const providedKey = req.body?.apiKey || req.headers['x-api-key'];
    if (providedKey !== apiKey) {
      return res.status(401).json({ error: 'Invalid API key' });
    }
    // Return same key as token (simple auth)
    res.json({ token: apiKey });
  });

  app.get('/api/sessions/:sessionId', (req, res) => {
    const session = sessionManager.getSession(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ error: 'Session not found' });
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

  let httpServer: HttpServer | null = null;
  let io: SocketIOServer | null = null;

  return {
    async start(): Promise<void> {
      return new Promise((resolve, reject) => {
        httpServer = createServer(app);

        io = new SocketIOServer(httpServer, {
          cors: {
            origin: corsOrigins,
            credentials: true,
          },
          transports: ['websocket', 'polling'],
          pingInterval: 25000,
          pingTimeout: 20000,
        });

        // Auth middleware
        io.use((socket, next) => {
          // Accept 'apiKey' or 'token' for flexibility
          const clientApiKey = socket.handshake.auth?.apiKey || socket.handshake.auth?.token;
          const clientType = socket.handshake.auth?.clientType ?? 'mobile';
          const sessionId = socket.handshake.auth?.sessionId;
          const reconnectToken = socket.handshake.auth?.reconnectToken;

          if (clientApiKey !== apiKey) {
            logger.warn(`Auth failed for ${socket.id}`);
            return next(new Error('Invalid API key'));
          }

          socket.data.clientType = clientType;
          if (sessionId) { socket.data.resumeSessionId = sessionId; }
          if (reconnectToken) { socket.data.reconnectToken = reconnectToken; }
          next();
        });

        setupSocketHandlers(io, sessionManager, agentStore);

        httpServer.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE') {
            reject(new Error(`Port ${port} is already in use`));
          } else {
            reject(err);
          }
        });

        httpServer.listen(port, host, () => {
          logger.success(`Server running at http://${host}:${port}`);
          resolve();
        });
      });
    },

    async stop(): Promise<void> {
      return new Promise((resolve) => {
        sessionManager.dispose();
        if (io) {
          io.close();
          io = null;
        }
        if (httpServer) {
          httpServer.close(() => {
            logger.info('Server stopped');
            resolve();
          });
        } else {
          resolve();
        }
      });
    },

    getPort(): number {
      const addr = httpServer?.address();
      if (addr && typeof addr === 'object') {
        return addr.port;
      }
      return port;
    },

    getApiKey(): string {
      return apiKey;
    },
  };
}
