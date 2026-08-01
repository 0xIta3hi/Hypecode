#!/usr/bin/env node

import blessed from 'blessed';
import { createBridgeServer } from './server/server.js';
import { BridgeClient } from './client/bridge-client.js';
import { CLISessionManager } from './client/cli-session.js';
import { networkInterfaces } from 'os';

class HypecodeTUI {
  private screen: any;
  private header: any;
  private logs: any;
  private agents: any;
  private controls: any;
  private status: any;
  private footer: any;

  private server: any = null;
  private bridge: BridgeClient | null = null;
  private cliManager: CLISessionManager | null = null;

  constructor() {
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
      content: '{bold}{cyan-fg}Hypecode{/cyan-fg}{/bold}  AI Command Bridge',
      border: { type: 'line' },
    });

    this.logs = blessed.log({
      top: 3,
      left: 0,
      width: '68%',
      height: '70%-3',
      tags: true,
      label: ' Logs ',
      border: { type: 'line' },
      scrollbar: { ch: ' ' },
      mouse: true,
      keys: true,
      vi: true,
    });

    this.agents = blessed.list({
      top: 3,
      left: '68%',
      width: '32%',
      height: '35%-3',
      label: ' Agents ',
      border: { type: 'line' },
      keys: true,
      mouse: true,
      items: ['claude  idle', 'copilot  idle', 'ollama-claude  idle'],
      style: {
        selected: {
          bg: 'blue',
        },
      },
    });

    this.controls = blessed.box({
      top: '35%',
      left: '68%',
      width: '32%',
      height: '38%',
      label: ' Controls ',
      border: { type: 'line' },
      tags: true,
      content: [
        '{bold}Keys{/bold}',
        's  start server',
        'a  start claude',
        'x  stop sessions',
        'c  clear logs',
        'h  help',
        'q  quit',
      ].join('\n'),
    });

    this.status = blessed.box({
      top: '73%',
      left: 0,
      width: '100%',
      height: 4,
      tags: true,
      label: ' Status ',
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
      content: 'hypecode start --tui',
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
      await this.startServer();
    });
    this.screen.key(['a'], async () => {
      await this.startAgent('claude');
    });
    this.screen.key(['x'], () => this.stopSessions());
  }

  private setStatus(text: string): void {
    this.status.setContent(text);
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

  private async startServer(): Promise<void> {
    if (this.server) {
      this.log('server already running');
      return;
    }

    try {
      this.server = createBridgeServer({ port: 3500 });
      await this.server.start();
      const key = this.server.getApiKey();
      const ip = this.getLocalIP();
      this.setStatus(`Server: http://${ip}:3500  API Key: ${key}`);
      this.log('server started on port 3500');

      this.bridge = new BridgeClient();
      this.cliManager = new CLISessionManager();
      this.cliManager.on('cli:output', (event) => this.bridge?.sendCLIOutput(event));
      this.cliManager.on('cli:status', (event) => this.bridge?.sendCLIStatus(event));
      this.bridge.connect('http://localhost:3500', key);
      this.log('bridge client connected');
    } catch (err) {
      this.log(`server failed: ${err instanceof Error ? err.message : String(err)}`);
      this.setStatus('Server failed to start');
    }
  }

  private async startAgent(agent: string): Promise<void> {
    if (!this.cliManager) {
      this.log('start server first');
      return;
    }

    const sessionId = await this.cliManager.startSession({
      agent,
      cwd: process.cwd(),
    });

    if (sessionId) {
      this.log(`agent started: ${agent} (${sessionId})`);
    } else {
      this.log(`failed to start agent: ${agent}`);
    }
  }

  private stopSessions(): void {
    if (!this.cliManager) {
      return;
    }
    this.cliManager.dispose();
    this.cliManager = new CLISessionManager();
    this.log('sessions stopped');
  }

  private help(): void {
    const modal = blessed.message({
      parent: this.screen,
      border: 'line',
      width: '60%',
      height: '60%',
      top: 'center',
      left: 'center',
      label: ' Help ',
      tags: true,
    });

    modal.display([
      '{bold}Hypecode TUI{/bold}',
      '',
      's: start server',
      'a: start claude agent',
      'x: stop sessions',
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
    this.log('TUI started');
    this.log('Press h for help');
  }
}

export { HypecodeTUI };
