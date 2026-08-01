/**
 * AI Command Bridge — Logger
 *
 * Centralized logging via VS Code OutputChannel with level filtering.
 */

import * as vscode from 'vscode';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export class Logger {
  private channel: vscode.OutputChannel;
  private minLevel: LogLevel;

  constructor(channelName: string, minLevel: LogLevel = 'info') {
    this.channel = vscode.window.createOutputChannel(channelName);
    this.minLevel = minLevel;
  }

  setLevel(level: LogLevel): void {
    this.minLevel = level;
  }

  debug(message: string, ...args: unknown[]): void {
    this.log('debug', message, ...args);
  }

  info(message: string, ...args: unknown[]): void {
    this.log('info', message, ...args);
  }

  warn(message: string, ...args: unknown[]): void {
    this.log('warn', message, ...args);
  }

  error(message: string, ...args: unknown[]): void {
    this.log('error', message, ...args);
  }

  show(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }

  private log(level: LogLevel, message: string, ...args: unknown[]): void {
    if (LOG_PRIORITY[level] < LOG_PRIORITY[this.minLevel]) {
      return;
    }

    const timestamp = new Date().toISOString();
    const prefix = `[${timestamp}] [${level.toUpperCase()}]`;
    const suffix = args.length > 0 ? ' ' + args.map(a => JSON.stringify(a)).join(' ') : '';
    this.channel.appendLine(`${prefix} ${message}${suffix}`);
  }
}

// Singleton logger instance
export const logger = new Logger('AI Command Bridge');
