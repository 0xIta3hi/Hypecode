/**
 * AI Command Bridge — Multi-Agent CLI Session Manager
 *
 * Manages multiple concurrent PTY agent sessions (claude, copilot, ollama-claude,
 * codex, aider, or custom commands), tagging output, status, and errors with
 * explicit agentId / agentType / agentName metadata.
 */

import { spawn as spawnChild, type ChildProcess } from 'child_process';
import { createRequire } from 'module';
import * as os from 'os';
import { EventEmitter } from 'events';
import { logger } from '../shared/logger.js';
import type { CLISessionConfig } from '../shared/types.js';

const require = createRequire(import.meta.url);

interface PtyLike {
  pid: number;
  write(data: string): void;
  kill(): void;
}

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
  'y': 'y',
  'n': 'n',
};

export interface CLISessionSummary {
  agentId: string;
  agentType: string;
  name: string;
  cwd: string;
  running: boolean;
  pid?: number;
}

class CLISession extends EventEmitter {
  readonly id: string;
  readonly agentType: string;
  readonly name: string;
  readonly cwd: string;
  readonly config: CLISessionConfig;

  private ptyProcess: PtyLike | null = null;
  private rawChild: ChildProcess | null = null;
  private isRunning = false;
  private outputBuffer = '';
  private echoStdout: boolean;

  constructor(
    id: string,
    config: CLISessionConfig,
    echoStdout = true,
  ) {
    super();
    this.id = id;
    this.agentType = config.agent;
    this.name = config.name || id;
    this.cwd = config.cwd || process.cwd();
    this.config = config;
    this.echoStdout = echoStdout;
  }

  get pid(): number | undefined {
    return this.ptyProcess?.pid;
  }

  get running(): boolean {
    return this.isRunning;
  }

  async start(): Promise<boolean> {
    try {
      const cwd = this.cwd;
      const agentType = this.agentType;
      let cliCommand: string;
      let startupMsg: string;

      if (agentType === 'claude') {
        const args = this.config.args ?? [];
        cliCommand = args.length ? `claude ${args.join(' ')}` : 'claude';
        startupMsg = `🤖 Claude Code (${this.name}) started\n📍 ${cwd}\n`;
      } else if (agentType === 'ollama-claude') {
        const extraArgs = this.config.args ?? [];
        cliCommand = extraArgs.length
          ? `ollama launch claude ${extraArgs.join(' ')}`
          : 'ollama launch claude';
        startupMsg = `🦙 Ollama Claude (${this.name}) started\n📍 ${cwd}\n`;
      } else if (agentType === 'agy' || agentType === 'antigravity' || agentType === 'antigravity-cli') {
        const args = this.config.args ?? [];
        cliCommand = args.length ? `agy ${args.join(' ')}` : 'agy';
        startupMsg = `🚀 Antigravity CLI (${this.name}) started\n📍 ${cwd}\n`;
      } else if (agentType === 'copilot') {
        const args = this.config.args ?? ['--allow-all-tools'];
        cliCommand = `copilot ${args.join(' ')}`;
        startupMsg = `🚀 Copilot CLI (${this.name}) started\n📍 ${cwd}\n`;
      } else {
        const args = this.config.args ?? [];
        cliCommand = args.length ? `${agentType} ${args.join(' ')}` : agentType;
        startupMsg = `🤖 ${this.name} (${agentType}) started\n📍 ${cwd}\n`;
      }

      logger.info(`Starting [${this.name}]: ${cliCommand}`);

      const shell = os.platform() === 'win32' ? 'cmd.exe' : process.env.SHELL || '/bin/bash';

      const handleChunk = (data: string) => {
        if (this.echoStdout) {
          process.stdout.write(data);
        }
        this.outputBuffer += data;
        if (this.outputBuffer.length > 10_000) {
          this.outputBuffer = this.outputBuffer.slice(-5_000);
        }

        this.emit('cli:output', {
          sessionId: this.id,
          agentId: this.id,
          agentType: this.agentType,
          agentName: this.name,
          data,
          timestamp: new Date().toISOString(),
        });

        if (data.toLowerCase().includes('error') || data.toLowerCase().includes('fail')) {
          this.emit('agent:error', {
            agent: this.name,
            agentId: this.id,
            agentType: this.agentType,
            errorText: data,
          });
        }
      };

      const handleExit = (exitCode: number) => {
        this.isRunning = false;
        this.emit('cli:status', {
          sessionId: this.id,
          agentId: this.id,
          agentType: this.agentType,
          agentName: this.name,
          running: false,
          exitCode,
        });
      };

      let usingPty = false;
      try {
        const pty = require('node-pty');
        const ptyProc = pty.spawn(shell, [], {
          name: 'xterm-256color',
          cols: process.stdout.columns || 120,
          rows: process.stdout.rows || 30,
          cwd,
          env: { ...process.env } as { [key: string]: string },
        });
        ptyProc.onData(handleChunk);
        ptyProc.onExit(({ exitCode }: { exitCode: number }) => handleExit(exitCode));
        this.ptyProcess = ptyProc;
        usingPty = true;
      } catch (ptyErr) {
        logger.warn(`node-pty unavailable (${ptyErr instanceof Error ? ptyErr.message : String(ptyErr)}); falling back to pipe spawn`);
        const shellArgs = process.platform === 'win32' ? [] : [];
        const child = spawnChild(shell, shellArgs, {
          cwd,
          env: { ...process.env } as { [key: string]: string },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.rawChild = child;
        this.ptyProcess = {
          pid: child.pid ?? 0,
          write: (d: string) => { child.stdin?.write(d); },
          kill: () => { child.kill('SIGTERM'); },
        };
        child.stdout?.on('data', (buf: Buffer) => handleChunk(buf.toString()));
        child.stderr?.on('data', (buf: Buffer) => handleChunk(buf.toString()));
        child.on('close', (code) => handleExit(code ?? 0));
      }

      this.isRunning = true;
      this.emit('cli:status', {
        sessionId: this.id,
        agentId: this.id,
        agentType: this.agentType,
        agentName: this.name,
        running: true,
        pid: this.ptyProcess!.pid,
      });

      this.emit('cli:output', {
        sessionId: this.id,
        agentId: this.id,
        agentType: this.agentType,
        agentName: this.name,
        data: startupMsg,
        timestamp: new Date().toISOString(),
      });

      setTimeout(() => {
        const lineEnd = usingPty ? '\r' : '\n';
        this.ptyProcess?.write(`${cliCommand}${lineEnd}`);
      }, 100);

      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to start ${this.name}: ${msg}`);
      this.emit('cli:status', {
        sessionId: this.id,
        agentId: this.id,
        agentType: this.agentType,
        agentName: this.name,
        running: false,
        error: msg,
      });
      return false;
    }
  }

  sendInput(input: string): void {
    if (!this.ptyProcess) { return; }

    const lower = input.toLowerCase();
    const mapped = CONTROL_KEYS[lower];

    if (input.trim().length > 0 && !mapped) {
      this.emit('agent:command-run', {
        command: input,
        exit_code: 0,
        output: '',
        agentId: this.id,
        agentName: this.name,
        agentType: this.agentType,
        timestamp: new Date().toISOString(),
      });
    }

    if (mapped) {
      this.ptyProcess.write(mapped);
    } else {
      this.ptyProcess.write(input + (this.rawChild ? '\n' : '\r'));
    }
  }

  sendRawInput(input: string): void {
    this.ptyProcess?.write(input);
  }

  stop(): void {
    if (this.ptyProcess) {
      try {
        this.ptyProcess.write('\x03');
      } catch {
        // ignore
      }
      const ptyRef = this.ptyProcess;
      const rawRef = this.rawChild;
      setTimeout(() => {
        try { ptyRef.kill(); } catch { /* ignore */ }
        try { rawRef?.kill('SIGKILL'); } catch { /* ignore */ }
      }, 300).unref?.();
      this.ptyProcess = null;
      this.rawChild = null;
    }
    this.isRunning = false;
  }

  dispose(): void {
    this.stop();
  }
}

export class CLISessionManager extends EventEmitter {
  private sessions = new Map<string, CLISession>();
  private sessionCounter = 0;
  private echoStdout: boolean;

  constructor(options: { echoStdout?: boolean } = {}) {
    super();
    this.echoStdout = options.echoStdout ?? true;
  }

  setEchoStdout(enabled: boolean): void {
    this.echoStdout = enabled;
  }

  async startSession(config: CLISessionConfig): Promise<string> {
    const seq = ++this.sessionCounter;
    const safeType = (config.agent || 'agent').replace(/[^a-zA-Z0-9_-]/g, '-');
    const sessionId = config.agentId || `${safeType}-${seq}`;
    const session = new CLISession(sessionId, config, this.echoStdout);

    session.on('cli:output', (event) => this.emit('cli:output', event));
    session.on('cli:status', (event) => {
      this.emit('cli:status', event);
      if (!event.running) {
        this.sessions.delete(sessionId);
      }
    });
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

  getSessions(): CLISessionSummary[] {
    return Array.from(this.sessions.values()).map((s) => ({
      agentId: s.id,
      agentType: s.agentType,
      name: s.name,
      cwd: s.cwd,
      running: s.running,
      pid: s.pid,
    }));
  }

  stopSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.stop();
      this.sessions.delete(sessionId);
    }
  }

  stopAll(): void {
    for (const session of this.sessions.values()) {
      session.stop();
    }
    this.sessions.clear();
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
  }
}
