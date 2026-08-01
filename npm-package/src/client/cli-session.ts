/**
 * AI Command Bridge — CLI Session Manager
 */

import * as pty from 'node-pty';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { logger } from '../shared/logger.js';
import { FileWatcherManager } from './file-watcher.js';
import { ErrorParser } from '../shared/error-parser.js';
import type { CLISessionConfig, CLIOutputEvent, CLIStatusEvent, FileChangePayload } from '../shared/types.js';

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
  'y': 'y',
  'n': 'n',
};

class CLISession extends EventEmitter {
  readonly id: string;
  readonly config: CLISessionConfig;
  
  private ptyProcess: pty.IPty | null = null;
  private isRunning = false;
  private fileWatcher: FileWatcherManager | null = null;
  private outputBuffer = '';

  constructor(
    id: string,
    config: CLISessionConfig,
  ) {
    super();
    this.id = id;
    this.config = config;
  }

  async start(): Promise<boolean> {
    try {
      const cwd = this.config.cwd || process.cwd();
      const agentType = this.config.agent;
      let cliCommand: string;
      let startupMsg: string;

      if (agentType === 'claude') {
        const args = this.config.args ?? [];
        cliCommand = args.length ? `claude ${args.join(' ')}` : 'claude';
        startupMsg = `🤖 Claude Code CLI started\n📍 ${cwd}\n`;
      } else if (agentType === 'ollama-claude') {
        const extraArgs = this.config.args ?? [];
        cliCommand = extraArgs.length 
          ? `ollama launch claude ${extraArgs.join(' ')}` 
          : 'ollama launch claude';
        startupMsg = `🦙 Ollama Claude started\n📍 ${cwd}\n`;
      } else if (agentType === 'copilot') {
        const args = this.config.args ?? ['--allow-all-tools'];
        cliCommand = `copilot ${args.join(' ')}`;
        startupMsg = `🚀 Copilot CLI started\n📍 ${cwd}\n`;
      } else {
        const args = this.config.args ?? [];
        cliCommand = args.length ? `${agentType} ${args.join(' ')}` : agentType;
        startupMsg = `🤖 ${agentType} started\n📍 ${cwd}\n`;
      }

      logger.info(`Starting: ${cliCommand}`);

      const shell = os.platform() === 'win32' ? 'cmd.exe' : process.env.SHELL || '/bin/bash';
      
      this.ptyProcess = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: process.stdout.columns || 120,
        rows: process.stdout.rows || 30,
        cwd,
        env: { ...process.env } as { [key: string]: string },
      });

      // Start file watcher
      this.fileWatcher = new FileWatcherManager(cwd);
      this.fileWatcher.on('file:change', (payload: FileChangePayload) => {
        this.emit('agent:file-change', payload);
      });
      this.fileWatcher.start();

      this.ptyProcess.onData((data: string) => {
        process.stdout.write(data);
        this.outputBuffer += data;
        if (this.outputBuffer.length > 10000) this.outputBuffer = this.outputBuffer.slice(-5000);

        this.emit('cli:output', {
          sessionId: this.id,
          data,
          timestamp: new Date().toISOString(),
        });

        // Simple error detection
        if (data.toLowerCase().includes('error') || data.toLowerCase().includes('fail')) {
          this.emit('agent:error', {
            agent: this.config.agent,
            errorText: data,
          });
        }

        // Simple command run detection (heuristical)
        // Detect patterns like "$ command" or "> command" in output if possible
        // This is hard to do perfectly with PTY data, but we can look for exit codes or common shell prompts
      });

      this.ptyProcess.onExit(({ exitCode }) => {
        this.isRunning = false;
        this.fileWatcher?.stop();
        this.emit('cli:status', {
          sessionId: this.id,
          running: false,
          exitCode,
        });
      });

      this.isRunning = true;
      this.emit('cli:status', { sessionId: this.id, running: true });

      this.emit('cli:output', {
        sessionId: this.id,
        data: startupMsg,
        timestamp: new Date().toISOString(),
      });

      setTimeout(() => {
        this.ptyProcess?.write(`${cliCommand}\r`);
      }, 100);

      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to start: ${msg}`);
      this.emit('cli:status', { sessionId: this.id, running: false, error: msg });
      return false;
    }
  }

  sendInput(input: string): void {
    if (!this.ptyProcess) return;

    const lower = input.toLowerCase();
    const mapped = CONTROL_KEYS[lower];
    
    // Log input as a command run if it looks like one
    if (input.trim().length > 0 && !mapped) {
        this.emit('agent:command-run', {
            command: input,
            timestamp: new Date().toISOString(),
        });
    }

    if (mapped) {
      this.ptyProcess.write(mapped);
    } else {
      this.ptyProcess.write(input + '\r');
    }
  }

  sendRawInput(input: string): void {
    this.ptyProcess?.write(input);
  }

  stop(): void {
    if (this.ptyProcess) {
      this.ptyProcess.write('\x03');
      setTimeout(() => {
        this.ptyProcess?.kill();
        this.ptyProcess = null;
      }, 300);
    }
    this.fileWatcher?.stop();
    this.isRunning = false;
  }

  get running(): boolean {
    return this.isRunning;
  }

  dispose(): void {
    this.stop();
  }
}

export class CLISessionManager extends EventEmitter {
  private sessions = new Map<string, CLISession>();
  private sessionCounter = 0;

  async startSession(config: CLISessionConfig): Promise<string> {
    const sessionId = `cli-${++this.sessionCounter}-${Date.now()}`;

    const session = new CLISession(sessionId, config);

    session.on('cli:output', (event) => this.emit('cli:output', event));
    session.on('cli:status', (event) => {
        this.emit('cli:status', event);
        if (!event.running) {
            this.sessions.delete(sessionId);
        }
    });
    session.on('agent:file-change', (payload) => this.emit('agent:file-change', payload));
    session.on('agent:command-run', (payload) => this.emit('agent:command-run', payload));
    session.on('agent:error', (payload) => this.emit('agent:error', payload));

    if (await session.start()) {
      this.sessions.set(sessionId, session);
      return sessionId;
    }

    return '';
  }

  sendInput(sessionId: string, input: string): void {
    let session = this.sessions.get(sessionId);
    if (!session && this.sessions.size > 0) {
      session = this.sessions.values().next().value;
    }
    session?.sendInput(input);
  }

  sendRawInput(sessionId: string, input: string): void {
    let session = this.sessions.get(sessionId);
    if (!session && this.sessions.size > 0) {
      session = this.sessions.values().next().value;
    }
    session?.sendRawInput(input);
  }

  stopSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.stop();
      this.sessions.delete(sessionId);
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
  }
}
