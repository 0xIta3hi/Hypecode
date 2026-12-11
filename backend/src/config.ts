/**
 * AI Command Bridge — Configuration
 *
 * Loads and validates environment variables using dotenv.
 */

import 'dotenv/config';

function requireEnv(key: string, fallback?: string): string {
  const value = process.env[key] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

export const config = {
  port: parseInt(process.env.PORT ?? '3500', 10),
  host: process.env.HOST ?? '0.0.0.0',
  jwtSecret: requireEnv('JWT_SECRET', 'dev-secret-change-in-production'),
  apiKey: requireEnv('API_KEY', 'dev-api-key'),
  corsOrigins: process.env.CORS_ORIGINS === '*'
    ? '*'
    : (process.env.CORS_ORIGINS ?? 'http://localhost:3000,http://localhost:8081,http://localhost:19006').split(','),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  sessionExpiry: parseInt(process.env.SESSION_EXPIRY || '86400', 10) || 86400,
  reconnectGraceMs: parseInt(process.env.RECONNECT_GRACE_MS || '300000', 10) || 300_000,
  approvalTimeoutMs: parseInt(process.env.APPROVAL_TIMEOUT_MS || '120000', 10) || 120_000,
  idempotencyTtlMs: parseInt(process.env.IDEMPOTENCY_TTL_MS || '600000', 10) || 600_000,
} as const;
