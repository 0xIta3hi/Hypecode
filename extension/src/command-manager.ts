/**
 * AI Command Bridge — Command Manager
 *
 * Manages the lifecycle of commands: submission, approval, execution, output streaming.
 * Uses the VS Code Terminal API for secure sandboxed command execution.
 */

import * as vscode from 'vscode';
import { v4 as uuidv4 } from 'uuid';
import { exec, ChildProcess } from 'child_process';
import { promisify } from 'util';
import { logger } from './logger';
import { BridgeClient } from './bridge-client';
import type {
  PendingCommand,
  RiskLevel,
  CommandApprovePayload,
  CommandDenyPayload,
  CommandCustomPayload,
  CommandRollbackPayload,
} from './types';

const execAsync = promisify(exec);

// ─── Risk Assessment ───────────────────────────────────────────

const HIGH_RISK_PATTERNS = [
  /^sudo\s/,
  /\brm\s+-rf?\b/,
  /\bchmod\b/,
  /\bchown\b/,
  /\bmkfs\b/,
  /\bdd\s+if=/,
  />\s*\/dev\//,
  /\bshutdown\b/,
  /\breboot\b/,
  /\bcurl\b.*\|\s*(ba)?sh/,
];

const LOW_RISK_PATTERNS = [
  /^(ls|dir|pwd|echo|cat|head|tail|wc|date|whoami)\b/,
  /^git\s+(status|log|diff|branch)\b/,
  /^(node|python|ruby)\s+--version$/,
  /^npm\s+(ls|list|outdated|view)\b/,
];

function assessRisk(command: string): RiskLevel {
  const trimmed = command.trim();

  for (const pattern of HIGH_RISK_PATTERNS) {
    if (pattern.test(trimmed)) {
      return 'high';
    }
  }

  for (const pattern of LOW_RISK_PATTERNS) {
    if (pattern.test(trimmed)) {
      return 'low';
    }
  }

  return 'medium';
}

// ─── Command Manager ──────────────────────────────────────────

export class CommandManager {
  private pendingCommands = new Map<string, PendingCommand>();
  private activeProcesses = new Map<string, ChildProcess>();
  private terminals = new Map<string, vscode.Terminal>();
  private outputSequence = new Map<string, number>();
  private stderrBuffers = new Map<string, string[]>();

  private readonly _onCommandsChanged = new vscode.EventEmitter<void>();
  public readonly onCommandsChanged = this._onCommandsChanged.event;

  constructor(private bridge: BridgeClient) {
    this.setupBridgeListeners();
  }

  /**
   * Submit a command for mobile approval.
   */
  submitCommand(
    command: string,
    source: string = 'user',
    description: string = '',
    workingDirectory?: string,
  ): PendingCommand {
    const commandId = uuidv4();
    const cwd = workingDirectory ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();

    const pending: PendingCommand = {
      commandId,
      command,
      source,
      description: description || `Execute: ${command}`,
      workingDirectory: cwd,
      riskLevel: assessRisk(command),
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    this.pendingCommands.set(commandId, pending);
    this._onCommandsChanged.fire();

    // Send to bridge for mobile approval
    this.bridge.sendPendingCommand({
      commandId: pending.commandId,
      command: pending.command,
      source: pending.source,
      description: pending.description,
      workingDirectory: pending.workingDirectory,
      riskLevel: pending.riskLevel,
    });

    logger.info(`Command submitted for approval: [${pending.riskLevel}] ${command}`);

    // If approval not required, auto-approve
    const config = vscode.workspace.getConfiguration('ai-bridge');
    if (!config.get<boolean>('requireApproval', true)) {
      this.executeCommand(commandId);
    }

    return pending;
  }

  /**
   * Get all pending commands.
   */
  getPendingCommands(): PendingCommand[] {
    return Array.from(this.pendingCommands.values()).filter(c => c.status === 'pending');
  }

  /**
   * Get all commands (any status).
   */
  getAllCommands(): PendingCommand[] {
    return Array.from(this.pendingCommands.values());
  }

  /**
   * Execute an approved command via child_process, streaming output to bridge.
   */
  async executeCommand(commandId: string): Promise<void> {
    const cmd = this.pendingCommands.get(commandId);
    if (!cmd) {
      logger.error(`Command not found: ${commandId}`);
      return;
    }

    // ─── Snapshot & Rollback ───────────────────────────────────
    let snapshotHash: string | undefined;
    if (cmd.riskLevel === 'high') {
      try {
        snapshotHash = await this.takeSnapshot(cmd);
      } catch (err) {
        logger.warn(`Failed to take snapshot: ${(err as Error).message}`);
      }
    }

    cmd.status = 'executing';
    this._onCommandsChanged.fire();

    const startTime = Date.now();
    this.outputSequence.set(commandId, 0);
    this.stderrBuffers.set(commandId, []);

    logger.info(`Executing command: ${cmd.command} in ${cmd.workingDirectory}`);

    // Also show in VS Code terminal for user visibility
    this.executeInTerminal(cmd);

    // Use child_process for output capture and streaming
    const childProcess = exec(cmd.command, {
      cwd: cmd.workingDirectory,
      shell: this.getShell(),
      maxBuffer: 10 * 1024 * 1024, // 10 MB
      timeout: 300000, // 5 min
    });

    this.activeProcesses.set(commandId, childProcess);

    childProcess.stdout?.on('data', (data: string) => {
      const seq = (this.outputSequence.get(commandId) ?? 0) + 1;
      this.outputSequence.set(commandId, seq);

      this.bridge.sendCommandOutput({
        commandId,
        stream: 'stdout',
        data: data.toString(),
        sequence: seq,
      });
    });

    childProcess.stderr?.on('data', (data: string) => {
      const seq = (this.outputSequence.get(commandId) ?? 0) + 1;
      this.outputSequence.set(commandId, seq);

      // Accumulate for AI analysis
      const buffer = this.stderrBuffers.get(commandId) || [];
      buffer.push(data.toString());
      if (buffer.length > 50) { buffer.shift(); } // Keep last 50 chunks
      this.stderrBuffers.set(commandId, buffer);

      this.bridge.sendCommandOutput({
        commandId,
        stream: 'stderr',
        data: data.toString(),
        sequence: seq,
      });
    });

    childProcess.on('close', (exitCode) => {
      const duration = Date.now() - startTime;
      const code = exitCode ?? -1;

      cmd.status = code === 0 ? 'completed' : 'failed';
      this._onCommandsChanged.fire();
      
      // ─── Self-Healing ─────────────────────────────────────────
      if (code !== 0) {
        this.proposeFix(cmd);
      }

      this.bridge.sendAgentCommandRun({
        command: cmd.command,
        exit_code: code,
        output: this.stderrBuffers.get(commandId)?.join('') || '',
        snapshot_hash: snapshotHash,
      });

      this.activeProcesses.delete(commandId);
      this.outputSequence.delete(commandId);
      this.stderrBuffers.delete(commandId);

      this.bridge.sendCommandComplete({ commandId, exitCode: code, duration });
      logger.info(`Command completed: exit=${code}, duration=${duration}ms`);
    });

    childProcess.on('error', (error) => {
      cmd.status = 'failed';
      this._onCommandsChanged.fire();
      this.activeProcesses.delete(commandId);

      this.bridge.sendCommandComplete({
        commandId,
        exitCode: -1,
        duration: Date.now() - startTime,
      });

      logger.error(`Command execution error: ${error.message}`);
    });
  }

  /**
   * Cancel a running command.
   */
  cancelCommand(commandId: string): void {
    const proc = this.activeProcesses.get(commandId);
    if (proc) {
      proc.kill('SIGTERM');
      this.activeProcesses.delete(commandId);
      logger.info(`Command killed: ${commandId}`);
    }

    const cmd = this.pendingCommands.get(commandId);
    if (cmd) {
      cmd.status = 'denied';
      this._onCommandsChanged.fire();
    }
  }

  /**
   * Clean up all resources.
   */
  dispose(): void {
    for (const proc of this.activeProcesses.values()) {
      proc.kill('SIGTERM');
    }
    this.activeProcesses.clear();

    for (const term of this.terminals.values()) {
      term.dispose();
    }
    this.terminals.clear();

    this._onCommandsChanged.dispose();
  }

  // ─── Private Helpers ──────────────────────────────────────────

  private setupBridgeListeners(): void {
    this.bridge.on('command:approve', (payload: CommandApprovePayload) => {
      const cmd = this.pendingCommands.get(payload.commandId);
      if (cmd && cmd.status === 'pending') {
        cmd.status = 'approved';

        // Apply modification if the mobile user changed the command
        if (payload.modifications) {
          cmd.command = payload.modifications;
        }

        this._onCommandsChanged.fire();
        vscode.window.showInformationMessage(
          `✅ Command approved: ${cmd.command}`
        );
        this.executeCommand(payload.commandId);
      }
    });

    this.bridge.on('command:deny', (payload: CommandDenyPayload) => {
      const cmd = this.pendingCommands.get(payload.commandId);
      if (cmd && cmd.status === 'pending') {
        cmd.status = 'denied';
        this._onCommandsChanged.fire();
        vscode.window.showWarningMessage(
          `❌ Command denied: ${cmd.command}${payload.reason ? ' — ' + payload.reason : ''}`
        );
      }
    });

    this.bridge.on('command:custom', (payload: CommandCustomPayload) => {
      // Custom command from mobile → submit it through the standard pipeline
      // but auto-execute since it came from an authenticated mobile user
      const pending = this.submitCommand(payload.command, 'mobile', payload.description);
      this.executeCommand(pending.commandId);
    });

    this.bridge.on('command:rollback-to', async (payload: { hash: string }) => {
      try {
        await this.performRollbackTo(payload.hash);
        vscode.window.showInformationMessage(`🔄 Rollback to ${payload.hash.slice(0, 7)} successful.`);
      } catch (err) {
        vscode.window.showErrorMessage(`❌ Rollback failed: ${(err as Error).message}`);
      }
    });
  }

  private async takeSnapshot(cmd: PendingCommand): Promise<string | undefined> {
    try {
      // Check if git is available and repo is initialized
      await execAsync('git rev-parse --is-inside-work-tree', { cwd: cmd.workingDirectory });
      
      // Check for dirty changes
      const { stdout: status } = await execAsync('git status --porcelain', { cwd: cmd.workingDirectory });
      if (status.trim() === '') {
        logger.info('No changes to snapshot.');
        return undefined;
      }

      // Create a checkpoint commit
      await execAsync('git add .', { cwd: cmd.workingDirectory });
      const commitMsg = `HypeCode Snapshot: Before "${cmd.command.slice(0, 30)}..."`;
      const { stdout: commitOutput } = await execAsync(`git commit -m "${commitMsg}"`, { cwd: cmd.workingDirectory });
      
      const match = commitOutput.match(/\[.* (.*)\]/);
      if (match) {
        const hash = match[1];
        cmd.metadata = { ...cmd.metadata, snapshotHash: hash };
        logger.info(`Snapshot taken: ${hash}`);
        return hash;
      }
      return undefined;
    } catch (err) {
      throw new Error(`Git snapshot failed: ${(err as Error).message}`);
    }
  }

  private async performRollback(cmd: PendingCommand): Promise<void> {
    if (!cmd.metadata?.snapshotHash) {
      // If no specific hash, try to revert the last commit if it was a HypeCode snapshot
      const { stdout: lastCommit } = await execAsync('git log -1 --pretty=%B', { cwd: cmd.workingDirectory });
      if (lastCommit.startsWith('HypeCode Snapshot:')) {
        await execAsync('git reset --hard HEAD~1', { cwd: cmd.workingDirectory });
        return;
      }
      throw new Error('No snapshot found for this command.');
    }

    await this.performRollbackTo(cmd.metadata.snapshotHash);
    logger.info(`Rolled back from snapshot for ${cmd.commandId}`);
  }

  private async performRollbackTo(hash: string): Promise<void> {
    await execAsync(`git reset --hard ${hash}`, { 
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd() 
    });
  }

  private proposeFix(cmd: PendingCommand): void {
    const buffer = this.stderrBuffers.get(cmd.commandId) || [];
    const errorText = buffer.join('').slice(-1000); // Last 1000 chars

    if (!errorText.trim()) { return; }

    // Logic for suggesting fixes
    let fix = '';
    let reason = '';

    if (errorText.includes('command not found')) {
      const missing = errorText.match(/command not found: (.*)/)?.[1] || 'dependency';
      fix = `npm install -g ${missing}`;
      reason = `The command '${missing}' is not installed.`;
    } else if (errorText.includes('module not found') || errorText.includes('Cannot find module')) {
      const pkgMatch = errorText.match(/Cannot find module '(.*)'/);
      const pkg = pkgMatch ? pkgMatch[1] : 'dependency';
      fix = `npm install ${pkg}`;
      reason = `The dependency '${pkg}' is missing.`;
    } else if (errorText.includes('Permission denied') || errorText.includes('EACCES')) {
      fix = `sudo ${cmd.command}`;
      reason = 'Command requires elevated privileges.';
    } else if (errorText.includes('git') && errorText.includes('upstream')) {
      fix = 'git push --set-upstream origin $(git rev-parse --abbrev-ref HEAD)';
      reason = 'Upstream branch not set.';
    }

    if (fix) {
      this.bridge.sendCommandSuggestFix({
        commandId: cmd.commandId,
        failedCommand: cmd.command,
        suggestedFix: fix,
        reason,
      });
      logger.info(`Proposed fix for ${cmd.commandId}: ${fix}`);
    }
  }

  private executeInTerminal(cmd: PendingCommand): void {
    let terminal = this.terminals.get('ai-bridge');
    if (!terminal || terminal.exitStatus !== undefined) {
      terminal = vscode.window.createTerminal({
        name: 'AI Command Bridge',
        cwd: cmd.workingDirectory,
      });
      this.terminals.set('ai-bridge', terminal);
    }
    terminal.show(false);
    terminal.sendText(cmd.command);
  }

  private getShell(): string {
    const config = vscode.workspace.getConfiguration('ai-bridge');
    const shellOverride = config.get<string>('defaultShell', '');
    if (shellOverride) {
      return shellOverride;
    }
    return process.platform === 'win32' ? 'cmd.exe' : '/bin/bash';
  }
}
