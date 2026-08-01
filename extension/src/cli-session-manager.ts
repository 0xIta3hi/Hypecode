/**
 * AI Command Bridge — CLI Session Manager v6
 *
 * Uses node-pty for full PTY control:
 * - Real terminal with full TUI support
 * - Instant output streaming to mobile
 * - Proper control key handling (arrows, tab, etc.)
 * - PC terminal shows full TUI via VS Code pseudoterminal
 *
 * This is the "vibe coding from anywhere" experience.
 */

import * as vscode from 'vscode';
import * as pty from 'node-pty';
import * as os from 'os';
import { EventEmitter } from 'events';
import { logger } from './logger';

// ─── ANSI Cleaner (for mobile chat display) ──────────────────────

/**
 * Comprehensive ANSI escape code cleaner for mobile display.
 * Removes:
 * - CSI sequences (colors, cursor movement, etc.)
 * - OSC sequences (window titles, colors, terminal queries)
 * - DCS sequences
 * - Simple escape sequences
 * - Terminal query responses
 * - Box drawing characters (converted to ASCII or removed)
 * - TUI artifacts (cursor repositioning, clearing, etc.)
 */
function cleanAnsiForMobile(text: string): string {
  let cleaned = text
    // CSI sequences: ESC [ ... letter (colors, cursor, etc.)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    // CSI private modes: ESC [ ? ... h/l/s/r
    .replace(/\x1b\[\?[0-9;]*[hlmsr]/g, '')
    // OSC sequences: ESC ] ... (terminated by BEL or ST)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    // DCS sequences: ESC P ... ST
    .replace(/\x1bP[^\x1b]*\x1b\\/g, '')
    // Character set selections: ESC ( or ESC )
    .replace(/\x1b[()][AB012]/g, '')
    // Simple escape sequences: ESC followed by single char
    .replace(/\x1b[78DMEHc=<>]/g, '')
    // Carriage returns (avoid duplicate newlines)
    .replace(/\r\n?/g, '\n')
    // Remaining escape characters
    .replace(/\x1b/g, '')
    // Bell characters
    .replace(/\x07/g, '')
    // Backspaces used for overwriting (remove char + backspace)
    .replace(/.\x08/g, '')
    // Remove any remaining backspaces
    .replace(/\x08/g, '');

  // Convert box drawing characters to ASCII equivalents for better mobile readability
  cleaned = cleaned
    // Single line box drawing
    .replace(/─/g, '—')  // Horizontal
    .replace(/│/g, '|')  // Vertical
    .replace(/┌/g, '+')  // Top-left
    .replace(/┐/g, '+')  // Top-right
    .replace(/└/g, '+')  // Bottom-left
    .replace(/┘/g, '+')  // Bottom-right
    .replace(/├/g, '+')  // Left T
    .replace(/┤/g, '+')  // Right T
    .replace(/┬/g, '+')  // Top T
    .replace(/┴/g, '+')  // Bottom T
    .replace(/┼/g, '+')  // Cross
    // Double line box drawing
    .replace(/═/g, '=')
    .replace(/║/g, '|')
    .replace(/╔/g, '+')
    .replace(/╗/g, '+')
    .replace(/╚/g, '+')
    .replace(/╝/g, '+')
    .replace(/╠/g, '+')
    .replace(/╣/g, '+')
    .replace(/╦/g, '+')
    .replace(/╩/g, '+')
    .replace(/╬/g, '+')
    // Selection indicators
    .replace(/》/g, '> ')  // Selection arrow
    .replace(/〉/g, '> ')
    // Checkmarks and status
    .replace(/✓/g, '[✓]')
    .replace(/✗/g, '[✗]')
    // Bullets
    .replace(/•/g, '•')
    .replace(/◦/g, '◦')
    // Arrows
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/↑/g, '^')
    .replace(/↓/g, 'v')
    // Other TUI symbols
    .replace(/…/g, '...')
    .replace(/·/g, '.')
    .replace(/●/g, '●')
    .replace(/○/g, '○')
    .replace(/★/g, '★')
    .replace(/☆/g, '☆')
    .replace(/⚡/g, '⚡')
    .replace(/⏎/g, '⏎')
    .replace(/⇧/g, '⇧')
    .replace(/\^/g, '^');

  // Clean up lines that are now just box drawing remnants
  cleaned = cleaned.split('\n').map(line => {
    // Remove lines that are only box drawing characters and spaces
    if (/^[+\-=|]*\s*$/.test(line)) {
      return '';
    }
    return line;
  }).join('\n');

  return cleaned;
}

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

// ─── Control Key Mappings ────────────────────────────────────────

const CONTROL_KEYS: Record<string, string> = {
  'enter': '\r',
  'tab': '\t',
  'escape': '\x1b',
  'up': '\x1b[A',
  'down': '\x1b[B',
  'right': '\x1b[C',
  'left': '\x1b[D',
  'backspace': '\x7f',
  'delete': '\x1b[3~',
  'ctrl+c': '\x03',
  'ctrl+d': '\x04',
  'ctrl+z': '\x1a',
  'ctrl+l': '\x0c',
  'shift+tab': '\x1b[Z',
  'home': '\x1b[H',
  'end': '\x1b[F',
  'pageup': '\x1b[5~',
  'pagedown': '\x1b[6~',
  'y': 'y',
  'n': 'n',
};

// ─── CLI Session with node-pty ───────────────────────────────────

class CLISession {
  readonly id: string;
  readonly config: CLISessionConfig;
  
  private ptyProcess: pty.IPty | null = null;
  private terminal: vscode.Terminal | null = null;
  private writeEmitter = new vscode.EventEmitter<string>();
  private closeEmitter = new vscode.EventEmitter<number | void>();
  private isRunning = false;

  constructor(
    id: string,
    config: CLISessionConfig,
    private onOutput: (event: CLIOutputEvent) => void,
    private onStatus: (event: CLIStatusEvent) => void,
  ) {
    this.id = id;
    this.config = config;
  }

  async start(): Promise<boolean> {
    try {
      const cwd = this.config.cwd || 
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 
        process.cwd();

      const agent = this.config.agent === 'copilot' ? 'copilot' : this.config.agent;
      const args = this.config.args || ['--allow-all-tools'];
      
      logger.info(`Starting PTY: ${agent} ${args.join(' ')} in ${cwd}`);

      // Determine shell
      const shell = os.platform() === 'win32' ? 'cmd.exe' : process.env.SHELL || '/bin/bash';
      
      // Create PTY process
      this.ptyProcess = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: 120,
        rows: 30,
        cwd,
        env: { ...process.env } as { [key: string]: string },
      });

      // Create VS Code terminal with our pseudoterminal
      const pseudoTerminal: vscode.Pseudoterminal = {
        onDidWrite: this.writeEmitter.event,
        onDidClose: this.closeEmitter.event,
        open: () => {
          // Terminal opened - send the copilot command
          setTimeout(() => {
            this.ptyProcess?.write(`${agent} ${args.join(' ')}\r`);
          }, 100);
        },
        close: () => {
          this.stop();
        },
        handleInput: (data: string) => {
          // Forward VS Code terminal input to PTY
          this.ptyProcess?.write(data);
        },
        setDimensions: (dims: vscode.TerminalDimensions) => {
          this.ptyProcess?.resize(dims.columns, dims.rows);
        },
      };

      this.terminal = vscode.window.createTerminal({
        name: 'Copilot CLI',
        pty: pseudoTerminal,
      });
      this.terminal.show(false);

      // Handle PTY output - stream to BOTH VS Code terminal AND mobile
      this.ptyProcess.onData((data: string) => {
        // Send raw data to VS Code terminal (keeps full TUI)
        this.writeEmitter.fire(data);
        
        // Send cleaned data to mobile (instant!)
        this.streamToMobile(data);
      });

      // Handle PTY exit
      this.ptyProcess.onExit(({ exitCode }) => {
        this.isRunning = false;
        this.writeEmitter.fire(`\r\n[Process exited with code ${exitCode}]\r\n`);
        this.closeEmitter.fire(exitCode);
        this.onStatus({
          sessionId: this.id,
          running: false,
          exitCode,
        });
      });

      this.isRunning = true;
      this.onStatus({ sessionId: this.id, running: true });

      // Send startup message to mobile
      this.onOutput({
        sessionId: this.id,
        data: `🚀 Copilot CLI started\n📍 ${cwd}\n`,
        timestamp: new Date().toISOString(),
      });

      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to start CLI: ${msg}`);
      this.onStatus({ sessionId: this.id, running: false, error: msg });
      return false;
    }
  }

  private streamToMobile(rawData: string): void {
    // Send raw data to mobile — the mobile TerminalBuffer handles
    // all escape sequence processing for proper TUI rendering.
    // We only skip completely empty chunks.
    if (rawData && rawData.length > 0) {
      this.onOutput({
        sessionId: this.id,
        data: rawData,
        timestamp: new Date().toISOString(),
      });
    }
  }

  sendInput(input: string): void {
    if (!this.ptyProcess) {
      logger.warn('Cannot send input - PTY not available');
      return;
    }

    // Check if it's a control key
    const lower = input.toLowerCase();
    const mapped = CONTROL_KEYS[lower];
    
    if (mapped) {
      // Send control sequence directly to PTY
      this.ptyProcess.write(mapped);
      logger.debug(`Sent control key: ${lower} -> ${JSON.stringify(mapped)}`);
    } else {
      // Regular text - send with carriage return
      this.ptyProcess.write(input + '\r');
    }
  }

  stop(): void {
    if (this.ptyProcess) {
      // Send Ctrl+C first
      this.ptyProcess.write('\x03');
      setTimeout(() => {
        this.ptyProcess?.kill();
        this.ptyProcess = null;
      }, 300);
    }
    this.isRunning = false;
  }

  resize(cols: number, rows: number): void {
    this.ptyProcess?.resize(cols, rows);
  }

  get running(): boolean {
    return this.isRunning;
  }

  dispose(): void {
    this.stop();
    this.writeEmitter.dispose();
    this.closeEmitter.dispose();
    if (this.terminal) {
      this.terminal.dispose();
      this.terminal = null;
    }
  }
}

// ─── CLI Session Manager ─────────────────────────────────────────

export class CLISessionManager extends EventEmitter {
  private sessions = new Map<string, CLISession>();
  private sessionCounter = 0;

  async startSession(config: CLISessionConfig): Promise<string> {
    const sessionId = `cli-${++this.sessionCounter}-${Date.now()}`;

    const session = new CLISession(
      sessionId,
      config,
      (event) => this.emit('cli:output', event),
      (event) => {
        this.emit('cli:status', event);
        if (!event.running) {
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

  sendInput(sessionId: string, input: string): void {
    // If sessionId is empty/missing, use the first available session
    let session = this.sessions.get(sessionId);
    if (!session && this.sessions.size > 0) {
      session = this.sessions.values().next().value;
      logger.info(`Using first available session for input`);
    }
    
    if (session) {
      session.sendInput(input);
    } else {
      logger.warn(`No CLI session available for input`);
    }
  }

  stopSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.stop();
      this.sessions.delete(sessionId);
    }
  }

  getAllSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
  }
}
