/**
 * AI Command Bridge — Extension Entry Point
 *
 * Activates the extension, registers commands, connects the bridge client,
 * and wires up the command manager, status bar, and tree views.
 */

import * as vscode from 'vscode';
import { BridgeClient } from './bridge-client';
import { CommandManager } from './command-manager';
import { CLISessionManager } from './cli-session-manager';
import { StatusBarManager } from './status-bar';
import { PendingCommandsProvider } from './tree-view';
import { setupMobileProxy } from './chat-participant';
import type { ProxyApi } from './chat-participant';
import { ChatWebviewProvider } from './chat-webview';
import { FileWatcherManager } from './file-watcher';
import { logger } from './logger';
import type { ConnectionState, SessionInfo } from './types';

let bridge: BridgeClient;
let commandManager: CommandManager;
let cliSessionManager: CLISessionManager;
let statusBar: StatusBarManager;
let proxyApi: ProxyApi;
let fileWatcher: FileWatcherManager;

export function activate(context: vscode.ExtensionContext): void {
  logger.info('AI Command Bridge activating...');

  // ─── Initialize Components ──────────────────────────────────

  bridge = new BridgeClient();
  commandManager = new CommandManager(bridge);
  cliSessionManager = new CLISessionManager();
  statusBar = new StatusBarManager();
  fileWatcher = new FileWatcherManager();
  proxyApi = setupMobileProxy(bridge);

  // ─── Set Project Root for File Watcher ──────────────────────

  const projectRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
  fileWatcher.setProjectRoot(projectRoot);

  // ─── File Watcher Event Handlers ───────────────────────────

  fileWatcher.on('file:change', (event) => {
    bridge.sendFileChange(event);
  });

  // ─── CLI Session Manager Event Handlers ─────────────────────

  cliSessionManager.on('cli:output', (event) => {
    bridge.sendCLIOutput(event);
  });

  cliSessionManager.on('cli:status', (event) => {
    bridge.sendCLIStatus(event);
  });

  // ─── CLI Events from Mobile ─────────────────────────────────

  bridge.on('cli:start', async (config: { agent: string; agentType?: string; args?: string[]; cwd?: string; ollamaModel?: string }) => {
    const cwd = config.cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
    const sessionId = await cliSessionManager.startSession({
      agent: config.agent,
      args: config.args,
      cwd,
    });
    if (sessionId) {
      logger.info(`CLI session started: ${sessionId}`);
    } else {
      logger.error('Failed to start CLI session');
      bridge.sendCLIStatus({ sessionId: '', running: false, error: 'Failed to start CLI' });
    }
  });

  bridge.on('cli:input', (data: { sessionId: string; data: string }) => {
    cliSessionManager.sendInput(data.sessionId, data.data);
  });

  bridge.on('cli:stop', (data: { sessionId: string }) => {
    cliSessionManager.stopSession(data.sessionId);
  });

  // ─── Chat Webview (synced with mobile) ──────────────────────

  const chatProvider = new ChatWebviewProvider(bridge, proxyApi);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatWebviewProvider.viewId, chatProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  // ─── Tree Views ─────────────────────────────────────────────

  const pendingProvider = new PendingCommandsProvider(commandManager);
  vscode.window.registerTreeDataProvider('ai-bridge.pendingCommands', pendingProvider);

  // ─── Bridge Event Handlers ──────────────────────────────────

  bridge.on('state:changed', ({ to }: { from: ConnectionState; to: ConnectionState }) => {
    statusBar.update(to, bridge.session?.pairingCode);
  });

  bridge.on('session:created', (session: SessionInfo) => {
    statusBar.update('connected', session.pairingCode);
    
    // Initialize agent session for context switching
    const projectRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
    bridge.initializeAgentSession(projectRoot, 'unknown');
    
    vscode.window.showInformationMessage(
      `AI Bridge connected! Pairing code: ${session.pairingCode}`,
      'Copy Code',
    ).then(action => {
      if (action === 'Copy Code') {
        vscode.env.clipboard.writeText(session.pairingCode);
        vscode.window.showInformationMessage('Pairing code copied to clipboard');
      }
    });
  });

  bridge.on('session:paired', () => {
    vscode.window.showInformationMessage('📱 Mobile device paired successfully!');
  });

  bridge.on('session:resumed', (session: SessionInfo) => {
    statusBar.update(session.mobileConnected ? 'paired' : 'connected', session.pairingCode);
    logger.info(`Session resumed: ${session.sessionId}`);
  });

  bridge.on('session:mobile-reconnected', () => {
    vscode.window.showInformationMessage('📱 Mobile device reconnected');
  });

  bridge.on('session:mobile-disconnected', () => {
    vscode.window.showWarningMessage('📱 Mobile device disconnected');
  });

  bridge.on('connection:failed', (message: string) => {
    vscode.window.showErrorMessage(`AI Bridge connection failed: ${message}`);
  });

  bridge.on('bridge:error', (err: { code: string; message: string }) => {
    vscode.window.showErrorMessage(`AI Bridge error [${err.code}]: ${err.message}`);
  });

  // ─── Register Commands ──────────────────────────────────────

  context.subscriptions.push(
    vscode.commands.registerCommand('ai-bridge.connect', async () => {
      const config = vscode.workspace.getConfiguration('ai-bridge');
      const serverUrl = config.get<string>('serverUrl', 'http://localhost:3500');
      let apiKey = config.get<string>('apiKey', '');

      if (!apiKey) {
        apiKey = await vscode.window.showInputBox({
          prompt: 'Enter your AI Bridge API key',
          password: true,
          placeHolder: 'API key from the backend server',
        }) ?? '';

        if (!apiKey) {
          vscode.window.showWarningMessage('Connection cancelled: no API key provided');
          return;
        }
      }

      bridge.connect(serverUrl, apiKey);
    }),

    vscode.commands.registerCommand('ai-bridge.disconnect', () => {
      bridge.disconnect();
      vscode.window.showInformationMessage('AI Bridge disconnected');
    }),

    vscode.commands.registerCommand('ai-bridge.showPairingCode', () => {
      const session = bridge.session;
      if (session) {
        vscode.window.showInformationMessage(
          `Pairing code: ${session.pairingCode}`,
          'Copy',
        ).then(action => {
          if (action === 'Copy') {
            vscode.env.clipboard.writeText(session.pairingCode);
          }
        });
      } else {
        vscode.window.showWarningMessage('Not connected. Use "AI Bridge: Connect" first.');
      }
    }),

    vscode.commands.registerCommand('ai-bridge.submitCommand', async () => {
      const command = await vscode.window.showInputBox({
        prompt: 'Enter a shell command to submit for approval',
        placeHolder: 'npm run build',
      });

      if (command) {
        const description = await vscode.window.showInputBox({
          prompt: 'Describe what this command does (optional)',
          placeHolder: 'Build the project',
        });

        commandManager.submitCommand(command, 'user', description ?? '');
        vscode.window.showInformationMessage(`Command submitted: ${command}`);
      }
    }),

    vscode.commands.registerCommand('ai-bridge.showPendingCommands', () => {
      const pending = commandManager.getPendingCommands();
      if (pending.length === 0) {
        vscode.window.showInformationMessage('No pending commands');
        return;
      }

      const items = pending.map(cmd => ({
        label: cmd.command,
        description: `[${cmd.riskLevel}] ${cmd.source}`,
        detail: cmd.description,
      }));

      vscode.window.showQuickPick(items, {
        placeHolder: 'Pending commands awaiting approval',
      });
    }),

    vscode.commands.registerCommand('ai-bridge.openChat', () => {
      vscode.commands.executeCommand('ai-bridge.chat.focus');
    }),

    vscode.commands.registerCommand('ai-bridge.selectModel', async () => {
      const models = await vscode.lm.selectChatModels();
      if (!models.length) {
        vscode.window.showWarningMessage('No language models available. Make sure GitHub Copilot is signed in.');
        return;
      }
      const items = models.map(m => ({
        label: m.name,
        description: `${m.vendor} • ${m.family} • ${m.id}`,
        modelId: m.id,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select AI model for Bridge Chat',
        title: 'AI Bridge: Select Model',
      });
      if (picked) {
        proxyApi.setPreferredModel(picked.modelId);
        vscode.window.showInformationMessage(`AI Bridge: Using ${picked.label}`);
      }
    }),

    // ─── Launch Claude Code CLI ──────────────────────────────
    vscode.commands.registerCommand('ai-bridge.launchClaudeCLI', async () => {
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
      const sessionId = await cliSessionManager.startSession({
        agent: 'claude',
        cwd,
      });
      if (sessionId) {
        vscode.window.showInformationMessage('🤖 Claude Code CLI launched!');
      } else {
        vscode.window.showErrorMessage(
          'Failed to launch Claude Code CLI. Make sure `claude` is installed (npm i -g @anthropic-ai/claude-code).',
        );
      }
    }),

    // ─── Launch Ollama Claude Code CLI ───────────────────────
    vscode.commands.registerCommand('ai-bridge.launchOllamaCLI', async () => {
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
      const sessionId = await cliSessionManager.startSession({
        agent: 'ollama-claude',
        cwd,
      });
      if (sessionId) {
        vscode.window.showInformationMessage('🦙 Ollama launch claude started!');
      } else {
        vscode.window.showErrorMessage(
          'Failed to launch Ollama Claude. Make sure the command exists.',
        );
      }
    }),
  );

  // ─── Auto Connect ───────────────────────────────────────────

  const config = vscode.workspace.getConfiguration('ai-bridge');
  if (config.get<boolean>('autoConnect', false)) {
    const serverUrl = config.get<string>('serverUrl', 'http://localhost:3500');
    const apiKey = config.get<string>('apiKey', '');
    if (apiKey) {
      bridge.connect(serverUrl, apiKey);
    }
  }

  // ─── Disposables ────────────────────────────────────────────

  context.subscriptions.push({
    dispose: () => {
      bridge.disconnect();
      commandManager.dispose();
      fileWatcher.dispose();
      cliSessionManager.dispose();
      statusBar.dispose();
      logger.dispose();
    },
  });

  logger.info('AI Command Bridge activated');
}

export function deactivate(): void {
  bridge?.disconnect();
  commandManager?.dispose();
  fileWatcher?.dispose();
  cliSessionManager?.dispose();
  statusBar?.dispose();
  logger.info('AI Command Bridge deactivated');
  logger.dispose();
}
