#!/usr/bin/env node

import blessed from 'blessed';
import { networkInterfaces } from 'os';
import { createBridgeServer, type BridgeServer } from './server/server.js';
import { BridgeClient } from './client/bridge-client.js';
import { CLISessionManager } from './client/cli-session.js';
import { CommandManager } from './client/command-manager.js';
import { AgentOrchestrator } from './client/agent-orchestrator.js';
import type { OrchestrationActivity, OrchestrationState, PendingCommand } from './shared/types.js';

export interface TUIOptions {
  mode?: 'start' | 'connect';
  port?: number;
  serverUrl?: string;
  apiKey?: string;
  cwd?: string;
  agent?: string;
  requireApproval?: boolean;
  processScan?: boolean;
}

export class HypecodeTUI {
  private screen: any;
  private header: any;
  private logs: any;
  private agents: any;
  private controls: any;
  private status: any;
  private footer: any;

  private server: BridgeServer | null = null;
  private bridge: BridgeClient | null = null;
  private cliManager: CLISessionManager | null = null;
  private commandManager: CommandManager | null = null;
  private orchestrator: AgentOrchestrator | null = null;
  private options: TUIOptions;

  private pairingCode = '';
  private connectionState = 'disconnected';
  private serverUrl = '';
  private apiKey = '';

  constructor(options: TUIOptions = {}) {
    this.options = options;
    this.screen = blessed.screen({
      smartCSR: true,
      title: 'hypecode',
      dockBorders: true,
      autoPadding: true,
    });

    this.header = blessed.box({
      top: 0,
      left: 0,
      width: '100%',
      height: 3,
      tags: true,
      align: 'center',
      valign: 'middle',
      content: '{bold}{cyan-fg}Hypecode{/cyan-fg}{/bold}  Multi-Agent Command Bridge',
      border: { type: 'line' },
    });

    this.logs = blessed.log({
      top: 3,
      left: 0,
      width: '64%',
      height: '70%-3',
      tags: true,
      label: ' Orchestration & Command Logs ',
      border: { type: 'line' },
      scrollbar: { ch: ' ' },
      mouse: true,
      keys: true,
      vi: true,
    });

    this.agents = blessed.list({
      top: 3,
      left: '64%',
      width: '36%',
      height: '36%-3',
      label: ' Agents (Laptop + Managed) ',
      border: { type: 'line' },
      keys: true,
      mouse: true,
      items: ['(no agents active)'],
      style: {
        selected: {
          bg: 'blue',
        },
      },
    });

    this.controls = blessed.box({
      top: '36%',
      left: '64%',
      width: '36%',
      height: '37%',
      label: ' Controls ',
      border: { type: 'line' },
      tags: true,
      content: [
        '{bold}Keys{/bold}',
        's  start / connect',
        'a  start agent',
        'r  run command (approval)',
        'y  approve pending',
        'n  deny pending',
        'x  stop sessions',
        'c  clear logs',
        'h  help    q  quit',
      ].join('\n'),
    });

    this.status = blessed.box({
      top: '73%',
      left: 0,
      width: '100%',
      height: 5,
      tags: true,
      label: ' Session & Pairing Status ',
      border: { type: 'line' },
      content: 'Ready',
    });

    this.footer = blessed.box({
      bottom: 0,
      left: 0,
      width: '100%',
      height: 3,
      tags: true,
      align: 'center',
      valign: 'middle',
      border: { type: 'line' },
      content: `cwd: ${options.cwd || process.cwd()}`,
    });

    this.screen.append(this.header);
    this.screen.append(this.logs);
    this.screen.append(this.agents);
    this.screen.append(this.controls);
    this.screen.append(this.status);
    this.screen.append(this.footer);

    this.bindKeys();
    this.screen.render();
  }

  private bindKeys(): void {
    this.screen.key(['q', 'C-c'], () => this.quit());
    this.screen.key(['c'], () => {
      this.logs.setContent('');
      this.log('logs cleared');
    });
    this.screen.key(['h'], () => this.help());
    this.screen.key(['s'], async () => {
      await this.bootBridge();
    });
    this.screen.key(['a'], async () => {
      await this.startAgent(this.options.agent || 'claude');
    });
    this.screen.key(['r'], () => this.promptRunCommand());
    this.screen.key(['y'], () => this.decideOldestPending('approve'));
    this.screen.key(['n'], () => this.decideOldestPending('deny'));
    this.screen.key(['x'], () => this.stopSessions());
  }

  private renderStatus(): void {
    const pendingCount = this.commandManager?.getPendingCommands().length ?? 0;
    const lines = [
      `State: {bold}${this.connectionState}{/bold}  |  Pairing Code: {bold}{green-fg}${this.pairingCode || '------'}{/green-fg}{/bold}  |  Pending Approvals: {yellow-fg}${pendingCount}{/yellow-fg}`,
      `Server: ${this.serverUrl || 'not started'}  |  API Key: ${this.apiKey || 'n/a'}`,
    ];
    this.status.setContent(lines.join('\n'));
    this.screen.render();
  }

  private log(text: string): void {
    const ts = new Date().toLocaleTimeString();
    this.logs.log(`[${ts}] ${text}`);
    this.screen.render();
  }

  private getLocalIP(): string {
    const nets = networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] ?? []) {
        if (net.family === 'IPv4' && !net.internal) {
          return net.address;
        }
      }
    }
    return 'localhost';
  }

  private async bootBridge(): Promise<void> {
    if (this.bridge) {
      this.log('bridge already initialized');
      return;
    }

    const mode = this.options.mode ?? 'start';
    const cwd = this.options.cwd || process.cwd();

    if (mode === 'start') {
      const port = this.options.port ?? 3500;
      try {
        this.server = createBridgeServer({ port });
        await this.server.start();
        this.apiKey = this.server.getApiKey();
        const ip = this.getLocalIP();
        this.serverUrl = `http://${ip}:${this.server.getPort()}`;
        this.log(`server listening on ${this.serverUrl}`);
      } catch (err) {
        this.log(`server failed: ${err instanceof Error ? err.message : String(err)}`);
        this.renderStatus();
        return;
      }
    } else {
      this.serverUrl = this.options.serverUrl || 'http://localhost:3500';
      this.apiKey = this.options.apiKey || '';
    }

    this.bridge = new BridgeClient();
    this.cliManager = new CLISessionManager({ echoStdout: false });
    this.commandManager = new CommandManager(this.bridge, {
      cwd,
      requireApproval: this.options.requireApproval ?? true,
    });
    this.orchestrator = new AgentOrchestrator(this.bridge, this.cliManager, this.commandManager, {
      cwd,
      enableProcessScan: this.options.processScan ?? true,
    });

    this.bridge.on('state:changed', ({ to }: { to: string }) => {
      this.connectionState = to;
      this.renderStatus();
    });

    this.bridge.on('session:created', (sess: { sessionId: string; pairingCode: string }) => {
      this.pairingCode = sess.pairingCode;
      this.log(`{green-fg}Session created. Pairing code: ${sess.pairingCode}{/green-fg}`);
      this.renderStatus();
    });

    this.bridge.on('session:resumed', (sess: { sessionId: string; pairingCode: string }) => {
      this.pairingCode = sess.pairingCode;
      this.log(`{cyan-fg}Session resumed: ${sess.sessionId}{/cyan-fg}`);
      this.renderStatus();
    });

    this.bridge.on('session:paired', async () => {
      this.log('{green-fg}Mobile paired!{/green-fg}');
      this.renderStatus();
      if (this.options.agent && this.cliManager?.getSessions().length === 0) {
        await this.startAgent(this.options.agent);
      }
    });

    this.bridge.on('cli:start', async (cfg: { agent: string; args?: string[]; cwd?: string }) => {
      await this.orchestrator?.startAgent({ agent: cfg.agent, args: cfg.args, cwd: cfg.cwd || cwd });
    });

    this.bridge.on('cli:input', (data: { sessionId: string; data: string }) => {
      this.cliManager?.sendInput(data.sessionId, data.data);
    });

    this.bridge.on('cli:stop', (data: { sessionId: string }) => {
      this.orchestrator?.stopAgent(data.sessionId);
    });

    this.commandManager.on('commands:changed', () => this.renderStatus());
    this.commandManager.on('command:custom-pending', (cmd: PendingCommand) => {
      this.log(`{yellow-fg}[APPROVAL NEEDED] ${cmd.command} (y=allow / n=deny){/yellow-fg}`);
    });
    this.commandManager.on('command:output', (out: { stream: string; data: string }) => {
      const trimmed = out.data.trimEnd();
      if (trimmed) {
        this.log(`[${out.stream}] ${trimmed}`);
      }
    });

    this.orchestrator.on('orchestration:state', (state: OrchestrationState) => {
      const items = state.agents.length
        ? state.agents.map((a) => {
          const mark = a.agentId === state.activeAgentId ? '*' : ' ';
          const task = a.currentTask ? ` — ${a.currentTask.slice(0, 28)}` : '';
          return `${mark}[${a.status}] ${a.name}${task}`;
        })
        : ['(no agents active)'];
      this.agents.setItems(items);
      this.screen.render();
    });

    this.orchestrator.on('orchestration:activity', (act: OrchestrationActivity) => {
      this.log(`{cyan-fg}[${act.agentName}]{/cyan-fg} ${act.title}`);
    });

    const connectUrl = mode === 'start' ? `http://localhost:${this.server!.getPort()}` : this.serverUrl;
    this.bridge.connect(connectUrl, this.apiKey);
    this.renderStatus();
  }

  private async startAgent(agent: string): Promise<void> {
    if (!this.orchestrator) {
      this.log('start/connect bridge first (press s)');
      return;
    }

    const agentId = await this.orchestrator.startAgent({
      agent,
      cwd: this.options.cwd || process.cwd(),
    });

    if (agentId) {
      this.log(`agent started: ${agent} (${agentId})`);
    } else {
      this.log(`failed to start agent: ${agent}`);
    }
  }

  private promptRunCommand(): void {
    if (!this.commandManager) {
      this.log('start/connect bridge first (press s)');
      return;
    }

    const prompt = blessed.prompt({
      parent: this.screen,
      border: 'line',
      height: 'shrink',
      width: '70%',
      top: 'center',
      left: 'center',
      label: ' Submit Command for Mobile Approval ',
      tags: true,
    });

    prompt.input('Enter shell command:', '', (_err: unknown, value: string) => {
      prompt.destroy();
      this.screen.render();
      if (value && value.trim()) {
        const pending = this.commandManager!.submitCommand(value.trim(), 'cli-tui');
        this.log(`submitted [${pending.riskLevel}]: ${pending.command}`);
      }
    });
  }

  private decideOldestPending(decision: 'approve' | 'deny'): void {
    if (!this.commandManager) { return; }
    const pending = this.commandManager.getPendingCommands()[0];
    if (!pending) {
      this.log('no pending commands');
      return;
    }
    if (decision === 'approve') {
      this.commandManager.approveCommand(pending.commandId, 'pc-tui');
    } else {
      this.commandManager.denyCommand(pending.commandId, 'pc-tui', 'Denied from PC TUI');
    }
  }

  private stopSessions(): void {
    if (!this.cliManager) { return; }
    this.cliManager.stopAll();
    this.log('managed agent sessions stopped');
  }

  private help(): void {
    const modal = blessed.message({
      parent: this.screen,
      border: 'line',
      width: '64%',
      height: '64%',
      top: 'center',
      left: 'center',
      label: ' Help ',
      tags: true,
    });

    modal.display([
      '{bold}Hypecode Multi-Agent TUI{/bold}',
      '',
      's: start server / connect bridge',
      'a: launch agent',
      'r: submit shell command for mobile approval',
      'y: approve oldest pending command',
      'n: deny oldest pending command',
      'x: stop managed agent sessions',
      'c: clear logs',
      'q: quit',
      '',
      'Press any key to close',
    ].join('\n'), 0, () => {
      this.screen.render();
    });
  }

  private async quit(): Promise<void> {
    try {
      this.orchestrator?.dispose();
      this.commandManager?.dispose();
      this.cliManager?.dispose();
      this.bridge?.disconnect();
      if (this.server) {
        await this.server.stop();
      }
    } finally {
      this.screen.destroy();
      process.exit(0);
    }
  }

  public run(): void {
    this.log('Hypecode Multi-Agent TUI ready');
    this.log('Press h for help');
    if (this.options.mode) {
      void this.bootBridge();
    }
  }
}
