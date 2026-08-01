/**
 * AI Command Bridge — CLI Session Manager v2
 *
 * Uses VS Code's Terminal API to run CLI sessions (e.g., GitHub Copilot CLI).
 * The terminal is visible on PC while output is streamed to mobile.
 * Supports session persistence for resume after mobile disconnect.
 */

import * as vscode from 'vscode';
import { EventEmitter } from 'events';
import { logger } from './logger';

// ─── ANSI/TUI Cleaner ────────────────────────────────────────────

// Comprehensive ANSI escape sequence removal
const ANSI_REGEX = new RegExp([
  '\\x1b\\[[0-9;]*[A-Za-z]',       // CSI sequences (colors, cursor, etc.)
  '\\x1b\\][^\\x07]*\\x07',        // OSC sequences (title, etc.)
  '\\x1b[()].',                    // Character set selection
  '\\x1b[78]',                     // Save/restore cursor
  '\\x1b=|\\x1b>',                 // Keypad mode
  '\\x1b\\[\\?[0-9;]*[hlms]',      // Private mode set/reset
  '\\x1b\\[[0-9]*[JKL]',           // Erase commands
  '\\r',                           // Carriage return
].join('|'), 'g');

// Lines to completely filter out
const FILTER_PATTERNS = [
  /^\s*$/,                          // Empty/whitespace only
  /^[─━═]+$/,                       // Horizontal lines
  /^[│┃|]+$/,                       // Vertical lines only
  /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/,                // Spinner starts
  /^[┌┐└┘├┤┬┴┼]/,                   // Box drawing starts
];

// ─── Control Key Mappings ────────────────────────────────────────

const CONTROL_KEYS: Record<string, string> = {
  'enter': '\r',
  'tab': '\t',
  'escape': '\x1b',
  'esc': '\x1b',
  'backspace': '\x7f',
  'delete': '\x1b[3~',
  'up': '\x1b[A',
  'down': '\x1b[B',
  'right': '\x1b[C',
  'left': '\x1b[D',
  'home': '\x1b[H',
  'end': '\x1b[F',
  'pageup': '\x1b[5~',
  'pagedown': '\x1b[6~',
  'ctrl+c': '\x03',
  'ctrl+d': '\x04',
  'ctrl+z': '\x1a',
  'ctrl+l': '\x0c',
  'ctrl+a': '\x01',
  'ctrl+e': '\x05',
  'ctrl+k': '\x0b',
  'ctrl+u': '\x15',
  'ctrl+w': '\x17',
  'y': 'y',
  'n': 'n',
};

// ─── Types ───────────────────────────────────────────────────────

export interface CLISessionConfig {
  agent: string;
  args?: string[];
  cwd?: string;
}

export interface CLIOutputEvent {
  sessionId: string;
  data: string;
  timestamp: string;
}

export interface CLIStatusEvent {
  sessionId: string;
  running: boolean;
  exitCode?: number;
  error?: string;
}

// ─── Session State (for persistence) ─────────────────────────────

interface SessionState {
  id: string;
  config: CLISessionConfig;
  outputHistory: string[];
  startedAt: string;
  running: boolean;
}

// ─── CLI Session (using VS Code Terminal) ────────────────────────

class CLISession {
  readonly id: string;
  readonly config: CLISessionConfig;
  private terminal: vscode.Terminal | null = null;
  private writeEmitter: vscode.EventEmitter<string>;
  private closeEmitter: vscode.EventEmitter<number | void>;
  private outputBuffer = '';
  private lastLines: string[] = [];
  private outputHistory: string[] = [];
  private isRunning = false;
  private disposables: vscode.Disposable[] = [];

  constructor(
    id: string,
    config: CLISessionConfig,
    private onOutput: (event: CLIOutputEvent) => void,
    private onStatus: (event: CLIStatusEvent) => void,
  ) {
    this.id = id;
    this.config = config;
    this.writeEmitter = new vscode.EventEmitter<string>();
    this.closeEmitter = new vscode.EventEmitter<number | void>();
  }

  async start(): Promise<boolean> {
    try {
      const cwd = this.config.cwd || 
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 
        process.cwd();

      const command = this.buildCommand();
      logger.info(`Starting CLI session in terminal: ${command}`);

      // Create terminal with the CLI command
      this.terminal = vscode.window.createTerminal({
        name: `Copilot CLI`,
        cwd,
        shellPath: process.platform === 'win32' ? 'cmd.exe' : '/bin/bash',
        shellArgs: process.platform === 'win32' ? ['/c', command] : ['-c', command],
        isTransient: false, // Keep terminal on VS Code restart
      });

      // Show the terminal so user can see it
      this.terminal.show(false);

      // Listen for terminal close
      const closeDisposable = vscode.window.onDidCloseTerminal((closedTerminal) => {
        if (closedTerminal === this.terminal) {
          this.handleClose();
        }
      });
      this.disposables.push(closeDisposable);

      // Use shell integration if available for better output capture
      this.setupOutputCapture();

      this.isRunning = true;
      this.onStatus({
        sessionId: this.id,
        running: true,
      });

      // Send initial message
      setTimeout(() => {
        this.onOutput({
          sessionId: this.id,
          data: `🚀 Copilot CLI started in VS Code terminal\n📍 Working directory: ${cwd}\n─────────────────────────────────\n`,
          timestamp: new Date().toISOString(),
        });
      }, 500);

      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to start CLI session: ${msg}`);
      this.onStatus({
        sessionId: this.id,
        running: false,
        error: msg,
      });
      return false;
    }
  }

  private buildCommand(): string {
    const agent = this.config.agent === 'copilot' ? 'copilot' : this.config.agent;
    const args = this.config.args || ['--allow-all-tools'];
    return `${agent} ${args.join(' ')}`;
  }

  private setupOutputCapture(): void {
    // VS Code's onDidWriteTerminalData is the best way to capture output
    // Note: This is a proposed API that may not be available in all VS Code versions
    const windowAny = vscode.window as any;
    if (typeof windowAny.onDidWriteTerminalData === 'function') {
      const dataDisposable = windowAny.onDidWriteTerminalData((event: { terminal: vscode.Terminal; data: string }) => {
        if (event.terminal === this.terminal) {
          this.handleTerminalData(event.data);
        }
      });
      this.disposables.push(dataDisposable);
      logger.info('Using onDidWriteTerminalData for output capture');
    } else {
      logger.warn('onDidWriteTerminalData not available - output capture limited');
    }
  }

  private handleTerminalData(data: string): void {
    // Buffer the data
    this.outputBuffer += data;

    // Process in batches for efficiency
    clearTimeout(this._flushTimer);
    this._flushTimer = setTimeout(() => this.flushOutput(), 100);
  }

  private _flushTimer: ReturnType<typeof setTimeout> | undefined;

  private flushOutput(): void {
    if (!this.outputBuffer) return;

    const cleaned = this.cleanOutput(this.outputBuffer);
    this.outputBuffer = '';

    if (cleaned) {
      // Store in history for resume
      this.outputHistory.push(cleaned);
      if (this.outputHistory.length > 1000) {
        this.outputHistory = this.outputHistory.slice(-500);
      }

      this.onOutput({
        sessionId: this.id,
        data: cleaned,
        timestamp: new Date().toISOString(),
      });
    }
  }

  private cleanOutput(raw: string): string {
    // Remove ANSI codes
    let cleaned = raw.replace(ANSI_REGEX, '');
    
    // Process line by line
    const lines = cleaned.split('\n');
    const resultLines: string[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      
      // Skip filtered patterns
      if (FILTER_PATTERNS.some(p => p.test(trimmed))) {
        continue;
      }

      // Skip if identical to recent lines (deduplication)
      if (this.lastLines.includes(trimmed) && trimmed.length < 80) {
        continue;
      }

      // Skip common TUI noise
      if (trimmed.length === 0) continue;
      if (trimmed.match(/^[\s│┃|─━═]+$/)) continue;

      resultLines.push(line);
      
      // Track last few lines for dedup
      this.lastLines.push(trimmed);
      if (this.lastLines.length > 5) {
        this.lastLines.shift();
      }
    }

    return resultLines.join('\n');
  }

  sendInput(input: string): void {
    if (!this.terminal || !this.isRunning) {
      logger.warn(`Cannot send input: CLI session ${this.id} not running`);
      return;
    }

    // Check if it's a control key
    const controlKey = CONTROL_KEYS[input.toLowerCase()];
    const toSend = controlKey || input;

    logger.debug(`CLI input: ${JSON.stringify(toSend)}`);
    this.terminal.sendText(toSend, false); // false = don't add newline
  }

  stop(): void {
    if (this.terminal) {
      logger.info(`Stopping CLI session ${this.id}`);
      // Send Ctrl+C first to gracefully stop
      this.terminal.sendText('\x03', false);
      
      // Then dispose after a short delay
      setTimeout(() => {
        this.terminal?.dispose();
      }, 500);
    }
  }

  private handleClose(): void {
    this.isRunning = false;
    this.dispose();
    this.onStatus({
      sessionId: this.id,
      running: false,
      exitCode: 0,
    });
  }

  get running(): boolean {
    return this.isRunning;
  }

  getState(): SessionState {
    return {
      id: this.id,
      config: this.config,
      outputHistory: this.outputHistory.slice(-100),
      startedAt: new Date().toISOString(),
      running: this.isRunning,
    };
  }

  getOutputHistory(): string[] {
    return this.outputHistory;
  }

  dispose(): void {
    clearTimeout(this._flushTimer);
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
    this.writeEmitter.dispose();
    this.closeEmitter.dispose();
  }
}

// ─── CLI Session Manager ─────────────────────────────────────────

export class CLISessionManager extends EventEmitter {
  private sessions = new Map<string, CLISession>();
  private sessionCounter = 0;
  private persistedStates = new Map<string, SessionState>();

  /**
   * Start a new CLI session in VS Code terminal.
   */
  async startSession(config: CLISessionConfig): Promise<string> {
    const sessionId = `cli-${++this.sessionCounter}-${Date.now()}`;

    const session = new CLISession(
      sessionId,
      config,
      (event) => this.emit('cli:output', event),
      (event) => {
        this.emit('cli:status', event);
        if (!event.running) {
          // Persist state before removing
          const state = this.sessions.get(sessionId)?.getState();
          if (state) {
            this.persistedStates.set(sessionId, state);
          }
          this.sessions.delete(sessionId);
        }
      },
    );

    if (await session.start()) {
      this.sessions.set(sessionId, session);
      return sessionId;
    }

    return '';
  }

  /**
   * Send input to a CLI session.
   */
  sendInput(sessionId: string, input: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.sendInput(input);
    } else {
      logger.warn(`CLI session not found: ${sessionId}`);
    }
  }

  /**
   * Stop a CLI session.
   */
  stopSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.stop();
    }
  }

  /**
   * Get output history for a session (active or persisted).
   */
  getSessionHistory(sessionId: string): string[] {
    const active = this.sessions.get(sessionId);
    if (active) {
      return active.getOutputHistory();
    }
    const persisted = this.persistedStates.get(sessionId);
    return persisted?.outputHistory || [];
  }

  /**
   * Get all active session IDs.
   */
  getActiveSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  /**
   * Get first active session (for mobile reconnect).
   */
  getActiveSession(): { id: string; running: boolean } | null {
    for (const [id, session] of this.sessions) {
      if (session.running) {
        return { id, running: true };
      }
    }
    return null;
  }

  /**
   * Check if a session is running.
   */
  isSessionRunning(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.running ?? false;
  }

  /**
   * Dispose all resources.
   */
  dispose(): void {
    for (const session of this.sessions.values()) {
      session.stop();
      session.dispose();
    }
    this.sessions.clear();
    this.removeAllListeners();
  }
}
