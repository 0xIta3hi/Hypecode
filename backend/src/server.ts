/**
 * AI Command Bridge — Server Entry Point
 *
 * Express + Socket.IO server that relays messages between
 * the VS Code extension and the mobile app.
 */

import express from 'express';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import { config } from './config.js';
import { logger } from './logger.js';
import { socketAuthMiddleware } from './auth.js';
import { SessionManager } from './session-manager.js';
import { AgentSessionStore } from './agent-session-store.js';
import { setupSocketHandlers } from './socket-handler.js';
import { createRouter } from './routes.js';

// ─── Express App ────────────────────────────────────────────────

const app = express();
app.use(express.json());
app.use(cors({
  origin: config.corsOrigins,
  credentials: true,
}));

// ─── Session Manager ────────────────────────────────────────────

const sessionManager = new SessionManager();

// ─── Agent Session Store ────────────────────────────────────────

const agentStore = new AgentSessionStore();

// ─── HTTP Routes ────────────────────────────────────────────────

app.use(createRouter(sessionManager));

// ─── HTTP Server + Socket.IO ────────────────────────────────────

const httpServer = createServer(app);

const io = new SocketIOServer(httpServer, {
  cors: {
    origin: config.corsOrigins,
    credentials: true,
  },
  transports: ['websocket', 'polling'],
  pingInterval: 25000,
  pingTimeout: 20000,
});

// ─── Socket.IO Auth Middleware ──────────────────────────────────

io.use((socket, next) => {
  socketAuthMiddleware(socket, next);
});

// ─── Socket.IO Event Handlers ──────────────────────────────────

setupSocketHandlers(io, sessionManager, agentStore);

// ─── Start Server ───────────────────────────────────────────────

httpServer.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(
      `Port ${config.port} is already in use. ` +
      `Kill the existing process with: lsof -ti:${config.port} | xargs kill -9`
    );
  } else {
    logger.error(`Server error: ${err.message}`);
  }
  process.exit(1);
});

httpServer.listen(config.port, config.host, () => {
  logger.info(`🚀 AI Command Bridge server running at http://${config.host}:${config.port}`);
  logger.info(`   Environment: ${process.env.NODE_ENV ?? 'development'}`);
  logger.info(`   CORS origins: ${Array.isArray(config.corsOrigins) ? config.corsOrigins.join(', ') : config.corsOrigins}`);
});

// ─── Graceful Shutdown ──────────────────────────────────────────

const shutdown = async () => {
  logger.info('Shutting down...');
  sessionManager.dispose();
  await agentStore.dispose();
  io.close();
  httpServer.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
