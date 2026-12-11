/**
 * AI Command Bridge — Logger (Backend)
 *
 * Winston-based structured logger with console + file transports.
 */

import winston from 'winston';
import { config } from './config.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogFields {
  sessionId?: string;
  commandId?: string;
  approvalId?: string;
  idempotencyKey?: string;
  clientType?: string;
  socketId?: string;
  riskLevel?: string;
  status?: string;
  durationMs?: number;
  exitCode?: number | null;
  reason?: string;
  error?: string;
  [key: string]: unknown;
}

export const logger = winston.createLogger({
  level: config.logLevel,
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  ),
  defaultMeta: { service: 'ai-command-bridge-backend', component: 'backend' },
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const metaStr = Object.keys(meta).length > 1
            ? ' ' + JSON.stringify(meta, null, 0)
            : '';
          return `${timestamp} [${level}] ${message}${metaStr}`;
        }),
      ),
    }),
  ],
});

/**
 * Emit a structured lifecycle / audit log event with consistent fields.
 */
export function logEvent(
  level: LogLevel,
  event: string,
  fields: StructuredLogFields = {},
): void {
  logger.log(level, event, {
    event,
    ...fields,
  });
}
