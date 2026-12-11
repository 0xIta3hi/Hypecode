/**
 * Simple logger for CLI output
 */

import chalk from 'chalk';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

let currentLevel: LogLevel = 'info';
let quietMode = false;

const levels: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

export function setQuietMode(quiet: boolean): void {
  quietMode = quiet;
}

function shouldLog(level: LogLevel): boolean {
  if (quietMode && level !== 'error') return false;
  return levels[level] >= levels[currentLevel];
}

function timestamp(): string {
  return new Date().toISOString().slice(11, 19);
}

export const logger = {
  debug(message: string, ...args: unknown[]): void {
    if (shouldLog('debug')) {
      console.log(chalk.gray(`[${timestamp()}] DEBUG: ${message}`), ...args);
    }
  },

  info(message: string, ...args: unknown[]): void {
    if (shouldLog('info')) {
      console.log(chalk.blue(`[${timestamp()}]`), message, ...args);
    }
  },

  success(message: string, ...args: unknown[]): void {
    if (shouldLog('info')) {
      console.log(chalk.green(`[${timestamp()}] ✓`), message, ...args);
    }
  },

  warn(message: string, ...args: unknown[]): void {
    if (shouldLog('warn')) {
      console.log(chalk.yellow(`[${timestamp()}] ⚠`), message, ...args);
    }
  },

  error(message: string, ...args: unknown[]): void {
    if (shouldLog('error')) {
      console.error(chalk.red(`[${timestamp()}] ✗`), message, ...args);
    }
  },

  raw(message: string): void {
    if (!quietMode) {
      process.stdout.write(message);
    }
  },

  box(title: string, content: string): void {
    if (!quietMode) {
      console.log(chalk.cyan(`\n  ┌─ ${title} ${'─'.repeat(Math.max(0, 50 - title.length))}┐`));
      content.split('\n').forEach(line => {
        console.log(chalk.cyan('  │ ') + line);
      });
      console.log(chalk.cyan(`  └${'─'.repeat(53)}┘\n`));
    }
  },
};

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

export function logEvent(
  level: LogLevel,
  event: string,
  fields: StructuredLogFields = {},
): void {
  if (!shouldLog(level)) {
    return;
  }

  const record = {
    timestamp: new Date().toISOString(),
    level,
    component: 'cli',
    event,
    ...fields,
  };

  if (process.env.HYPECODE_JSON_LOGS === '1') {
    const out = JSON.stringify(record);
    if (level === 'error') {
      console.error(out);
    } else {
      console.log(out);
    }
    return;
  }

  const line = `[${record.event}] ${JSON.stringify(fields)}`;
  if (level === 'error') {
    logger.error(line);
  } else if (level === 'warn') {
    logger.warn(line);
  } else if (level === 'debug') {
    logger.debug(line);
  } else {
    logger.info(line);
  }
}
