/**
 * AI Command Bridge — Command Manager
 *
 * Manages the lifecycle of commands: submission, explicit approval/denial,
 * single-process execution with timeouts & cancellation, output streaming,
 * idempotent deduplication, and structured audit logging.
 */

import * as vscode from 'vscode';
import { v4 as uuidv4 } from 'uuid';
import { execFile, spawn, ChildProcess } from 'child_process';
import { promisify } from 'util';
import { logEvent, logger } from './logger';
import { BridgeClient } from './bridge-client';
import type {
  CommandStatus,
  PendingCommand,
  RiskLevel,
  CommandApprovePayload,
  CommandCancelPayload,
  CommandDenyPayload,
  CommandCustomPayload,
} from './types';

const execFileAsync = promisify(execFile);

export interface CommandManagerOptions {
  approvalTimeoutMs?: number;
  executionTimeoutMs?: number;
  killGraceMs?: number;
  idempotencyTtlMs?: number;
}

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

export function assessRisk(command: string): RiskLevel {
  const trimmed = command.trim();

  for (const pattern of HIGH_RISK_PATTERNS) {
    if (pattern.test(trimmed)) {
      return 'high';
    }
  }

  // Commands with shell chaining, redirection, or subshells are never low-risk
  if (/[|;&><`]|\$\(/.test(trimmed)) {
    return 'medium';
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
  private inFlightExecutions = new Set<string>();
  private approvalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private executionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private killTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private terminationReasons = new Map<string, { type: 'cancelled' | 'timed_out'; reason: string }>();
  private seenIdempotencyKeys = new Map<string, { commandId: string; expiresAt: number }>();

  private terminals = new Map<string, vscode.Terminal>();
  private terminalWriteEmitter: vscode.EventEmitter<string> | null = null;
  private outputSequence = new Map<string, number>();
  private stderrBuffers = new Map<string, string[]>();

  private readonly approvalTimeoutMs: number;
  private readonly executionTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly idempotencyTtlMs: number;

  private readonly _onCommandsChanged = new vscode.EventEmitter<void>();
  public readonly onCommandsChanged = this._onCommandsChanged.event;

  constructor(private bridge: BridgeClient, options: CommandManagerOptions = {}) {
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 120_000;
    this.executionTimeoutMs = options.executionTimeoutMs ?? 300_000;
    this.killGraceMs = options.killGraceMs ?? 5_000;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? 600_000;
    this.setupBridgeListeners();
  }

  /**
   * Submit a command for approval. Never executes without explicit approval transition.
   */
  submitCommand(
    command: string,
    source: string = 'user',
    description: string = '',
    workingDirectory?: string,
    idempotencyKey?: string,
  ): PendingCommand {
    if (idempotencyKey) {
      this.pruneIdempotencyKeys();
      const existing = this.seenIdempotencyKeys.get(idempotencyKey);
      if (existing) {
        const existingCmd = this.pendingCommands.get(existing.commandId);
        if (existingCmd) {
          logEvent('info', 'command.duplicate_suppressed', {
            commandId: existingCmd.commandId,
            idempotencyKey,
            source,
          });
          return existingCmd;
        }
      }
    }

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
      idempotencyKey,
    };

    this.pendingCommands.set(commandId, pending);
    if (idempotencyKey) {
      this.seenIdempotencyKeys.set(idempotencyKey, {
        commandId,
        expiresAt: Date.now() + this.idempotencyTtlMs,
      });
    }

    this.startApprovalTimer(commandId);
    this._onCommandsChanged.fire();

    this.bridge.sendPendingCommand({
      commandId: pending.commandId,
      command: pending.command,
      source: pending.source,
      description: pending.description,
      workingDirectory: pending.workingDirectory,
      riskLevel: pending.riskLevel,
    });

    logEvent('info', 'command.submitted', {
      sessionId: this.bridge.session?.sessionId,
      commandId: pending.commandId,
      riskLevel: pending.riskLevel,
      source,
      idempotencyKey,
    });

    // Auto-approve ONLY when requireApproval is disabled AND risk is not high
    const config = vscode.workspace.getConfiguration('ai-bridge');
    const requireApproval = config.get<boolean>('requireApproval', true);
    if (!requireApproval && pending.riskLevel !== 'high') {
      this.approveCommand(commandId, 'auto-policy');
    }

    return pending;
  }

  /**
   * Explicitly approve a pending command and start execution.
   */
  approveCommand(
    commandId: string,
    approvedBy: string = 'user',
    modifications?: string | null,
  ): boolean {
    const cmd = this.pendingCommands.get(commandId);
    if (!cmd) {
      logEvent('warn', 'approval.rejected', { commandId, reason: 'not_found' });
      return false;
    }

    if (cmd.status !== 'pending') {
      logEvent('warn', 'approval.rejected', {
        commandId,
        status: cmd.status,
        reason: 'not_pending',
      });
      return false;
    }

    this.clearApprovalTimer(commandId);

    if (modifications && modifications.trim() && modifications !== cmd.command) {
      cmd.originalCommand = cmd.command;
      cmd.command = modifications;
      cmd.riskLevel = assessRisk(cmd.command);
    }

    cmd.status = 'approved';
    cmd.approvedBy = approvedBy;
    cmd.decidedAt = new Date().toISOString();
    this._onCommandsChanged.fire();

    logEvent('info', 'approval.approved', {
      sessionId: this.bridge.session?.sessionId,
      commandId,
      approvedBy,
      riskLevel: cmd.riskLevel,
      modified: !!cmd.originalCommand,
    });

    this.bridge.sendCommandStatus({ commandId, status: 'approved' });
    void this.executeCommand(commandId);
    return true;
  }

  /**
   * Explicitly deny a pending command.
   */
  denyCommand(commandId: string, deniedBy: string = 'user', reason?: string): boolean {
    const cmd = this.pendingCommands.get(commandId);
    if (!cmd) {
      logEvent('warn', 'approval.rejected', { commandId, reason: 'not_found' });
      return false;
    }

    if (cmd.status !== 'pending') {
      logEvent('warn', 'approval.rejected', {
        commandId,
        status: cmd.status,
        reason: 'not_pending',
      });
      return false;
    }

    this.clearApprovalTimer(commandId);
    cmd.status = 'denied';
    cmd.deniedBy = deniedBy;
    cmd.decisionReason = reason;
    cmd.decidedAt = new Date().toISOString();
    this._onCommandsChanged.fire();

    logEvent('info', 'approval.denied', {
      sessionId: this.bridge.session?.sessionId,
      commandId,
      deniedBy,
      reason,
    });

    this.bridge.sendCommandStatus({ commandId, status: 'denied', reason });
    return true;
  }

  getPendingCommands(): PendingCommand[] {
    return Array.from(this.pendingCommands.values()).filter(c => c.status === 'pending');
  }

  getCommand(commandId: string): PendingCommand | undefined {
    return this.pendingCommands.get(commandId);
  }

  getAllCommands(): PendingCommand[] {
    return Array.from(this.pendingCommands.values());
  }

  /**
   * Execute an explicitly approved command once, streaming output via a single spawned process.
   */
  async executeCommand(commandId: string): Promise<void> {
    const cmd = this.pendingCommands.get(commandId);
    if (!cmd) {
      logEvent('error', 'command.execution_blocked', { commandId, reason: 'not_found' });
      return;
    }

    // Hard approval gate: unapproved or already-settled/executing commands CANNOT execute
    if (cmd.status !== 'approved') {
      logEvent('warn', 'command.execution_blocked', {
        sessionId: this.bridge.session?.sessionId,
        commandId,
        status: cmd.status,
        reason: `unapproved_status_${cmd.status}`,
      });
      return;
    }

    if (this.inFlightExecutions.has(commandId)) {
      logEvent('warn', 'command.duplicate_suppressed', {
        sessionId: this.bridge.session?.sessionId,
        commandId,
        reason: 'already_in_flight',
      });
      return;
    }

    this.inFlightExecutions.add(commandId);

    // ─── Snapshot & Rollback ───────────────────────────────────
    let snapshotHash: string | undefined;
    if (cmd.riskLevel === 'high') {
      try {
        snapshotHash = await this.takeSnapshot(cmd);
      } catch (err) {
        logger.warn(`Failed to take snapshot: ${(err as Error).message}`);
      }
    }

    // Re-check status in case command was cancelled while taking snapshot
    if ((cmd.status as CommandStatus) !== 'approved') {
      this.inFlightExecutions.delete(commandId);
      logEvent('info', 'command.execution_aborted', {
        sessionId: this.bridge.session?.sessionId,
        commandId,
        status: cmd.status,
        reason: 'cancelled_before_spawn',
      });
      return;
    }

    cmd.status = 'executing';
    this._onCommandsChanged.fire();

    const startTime = Date.now();
    this.outputSequence.set(commandId, 0);
    this.stderrBuffers.set(commandId, []);

    logEvent('info', 'command.execution_started', {
      sessionId: this.bridge.session?.sessionId,
      commandId,
      riskLevel: cmd.riskLevel,
      approvedBy: cmd.approvedBy,
    });

    this.writeToTerminal(`\r\n$ ${cmd.command}\r\n`, cmd.workingDirectory);

    const shell = this.getShell();
    const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', cmd.command] : ['-c', cmd.command];

    let childProcess: ChildProcess;
    try {
      childProcess = spawn(shell, shellArgs, {
        cwd: cmd.workingDirectory,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.inFlightExecutions.delete(commandId);
      cmd.status = 'failed';
      cmd.exitCode = -1;
      cmd.completedAt = new Date().toISOString();
      this._onCommandsChanged.fire();
      const duration = Date.now() - startTime;
      this.bridge.sendCommandComplete({ commandId, exitCode: -1, duration, reason: (err as Error).message });
      logEvent('error', 'command.failed', {
        sessionId: this.bridge.session?.sessionId,
        commandId,
        durationMs: duration,
        error: (err as Error).message,
      });
      return;
    }

    this.activeProcesses.set(commandId, childProcess);

    let finalized = false;
    const finalize = (exitCode: number | null, errMessage?: string) => {
      if (finalized) { return; }
      finalized = true;

      this.clearExecutionTimers(commandId);
      this.activeProcesses.delete(commandId);
      this.inFlightExecutions.delete(commandId);

      const duration = Date.now() - startTime;
      const term = this.terminationReasons.get(commandId);
      this.terminationReasons.delete(commandId);

      const code = exitCode ?? -1;
      const timedOut = term?.type === 'timed_out';
      const cancelled = term?.type === 'cancelled';

      if (cancelled) {
        cmd.status = 'cancelled';
        cmd.decisionReason = term.reason;
      } else if (timedOut) {
        cmd.status = 'timed_out';
        cmd.decisionReason = term.reason;
      } else {
        cmd.status = code === 0 ? 'completed' : 'failed';
      }

      cmd.exitCode = code;
      cmd.completedAt = new Date().toISOString();
      this._onCommandsChanged.fire();

      if (!cancelled && !timedOut && code !== 0) {
        this.proposeFix(cmd);
      }

      const stderrOutput = this.stderrBuffers.get(commandId)?.join('') || errMessage || '';
      this.bridge.sendAgentCommandRun({
        command: cmd.command,
        exit_code: code,
        output: stderrOutput,
        snapshot_hash: snapshotHash,
      });

      this.outputSequence.delete(commandId);
      this.stderrBuffers.delete(commandId);

      this.bridge.sendCommandComplete({
        commandId,
        exitCode: code,
        duration,
        timedOut,
        cancelled,
        reason: term?.reason || errMessage,
      });

      const eventName = cancelled
        ? 'command.cancelled'
        : timedOut
          ? 'command.timed_out'
          : code === 0
            ? 'command.completed'
            : 'command.failed';

      logEvent(code === 0 && !cancelled && !timedOut ? 'info' : 'warn', eventName, {
        sessionId: this.bridge.session?.sessionId,
        commandId,
        exitCode: code,
        durationMs: duration,
        reason: term?.reason,
        error: errMessage,
      });
    };

    // Execution watchdog timeout
    const execTimer = setTimeout(() => {
      if (finalized) { return; }
      this.terminationReasons.set(commandId, { type: 'timed_out', reason: 'execution_timeout' });
      this.writeToTerminal(`\r\n[Timed out after ${this.executionTimeoutMs}ms]\r\n`, cmd.workingDirectory);
      this.terminateProcess(commandId);
    }, this.executionTimeoutMs);
    execTimer.unref?.();
    this.executionTimers.set(commandId, execTimer);

    childProcess.stdout?.on('data', (data: Buffer | string) => {
      const text = data.toString();
      const seq = (this.outputSequence.get(commandId) ?? 0) + 1;
      this.outputSequence.set(commandId, seq);
      this.writeToTerminal(text.replace(/\r?\n/g, '\r\n'), cmd.workingDirectory);

      this.bridge.sendCommandOutput({
        commandId,
        stream: 'stdout',
        data: text,
        sequence: seq,
      });
    });

    childProcess.stderr?.on('data', (data: Buffer | string) => {
      const text = data.toString();
      const seq = (this.outputSequence.get(commandId) ?? 0) + 1;
      this.outputSequence.set(commandId, seq);
      this.writeToTerminal(text.replace(/\r?\n/g, '\r\n'), cmd.workingDirectory);

      const buffer = this.stderrBuffers.get(commandId) || [];
      buffer.push(text);
      if (buffer.length > 50) { buffer.shift(); }
      this.stderrBuffers.set(commandId, buffer);

      this.bridge.sendCommandOutput({
        commandId,
        stream: 'stderr',
        data: text,
        sequence: seq,
      });
    });

    childProcess.on('close', (exitCode) => {
      finalize(exitCode);
    });

    childProcess.on('error', (error) => {
      finalize(-1, error.message);
    });
  }

  /**
   * Cancel a pending, approved, or executing command.
   */
  cancelCommand(commandId: string, reason: string = 'user_cancelled'): boolean {
    const cmd = this.pendingCommands.get(commandId);
    if (!cmd) {
      return false;
    }

    this.clearApprovalTimer(commandId);

    if (cmd.status === 'pending' || cmd.status === 'approved') {
      cmd.status = 'cancelled';
      cmd.decisionReason = reason;
      cmd.completedAt = new Date().toISOString();
      this._onCommandsChanged.fire();

      this.bridge.sendCommandStatus({ commandId, status: 'cancelled', reason });
      this.bridge.sendCommandComplete({
        commandId,
        exitCode: -1,
        duration: 0,
        cancelled: true,
        reason,
      });

      logEvent('info', 'command.cancelled', {
        sessionId: this.bridge.session?.sessionId,
        commandId,
        reason,
      });
      return true;
    }

    if (cmd.status === 'executing') {
      this.terminationReasons.set(commandId, { type: 'cancelled', reason });
      this.terminateProcess(commandId);
      return true;
    }

    return false;
  }

  /**
   * Clean up all resources, timers, and child processes.
   */
  dispose(): void {
    for (const timer of this.approvalTimers.values()) { clearTimeout(timer); }
    this.approvalTimers.clear();

    for (const timer of this.executionTimers.values()) { clearTimeout(timer); }
    this.executionTimers.clear();

    for (const timer of this.killTimers.values()) { clearTimeout(timer); }
    this.killTimers.clear();

    for (const proc of this.activeProcesses.values()) {
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
    }
    this.activeProcesses.clear();
    this.inFlightExecutions.clear();

    for (const term of this.terminals.values()) {
      term.dispose();
    }
    this.terminals.clear();
    this.terminalWriteEmitter?.dispose();
    this.terminalWriteEmitter = null;

    this._onCommandsChanged.dispose();
  }

  // ─── Private Helpers ──────────────────────────────────────────

  private startApprovalTimer(commandId: string): void {
    this.clearApprovalTimer(commandId);
    const timer = setTimeout(() => {
      this.approvalTimers.delete(commandId);
      const cmd = this.pendingCommands.get(commandId);
      if (cmd && cmd.status === 'pending') {
        cmd.status = 'timed_out';
        cmd.decisionReason = 'approval_timeout';
        cmd.decidedAt = new Date().toISOString();
        this._onCommandsChanged.fire();

        this.bridge.sendCommandStatus({ commandId, status: 'timed_out', reason: 'approval_timeout' });
        logEvent('warn', 'approval.timed_out', {
          sessionId: this.bridge.session?.sessionId,
          commandId,
          timeoutMs: this.approvalTimeoutMs,
        });
      }
    }, this.approvalTimeoutMs);
    timer.unref?.();
    this.approvalTimers.set(commandId, timer);
  }

  private clearApprovalTimer(commandId: string): void {
    const timer = this.approvalTimers.get(commandId);
    if (timer) {
      clearTimeout(timer);
      this.approvalTimers.delete(commandId);
    }
  }

  private clearExecutionTimers(commandId: string): void {
    const execTimer = this.executionTimers.get(commandId);
    if (execTimer) {
      clearTimeout(execTimer);
      this.executionTimers.delete(commandId);
    }
    const killTimer = this.killTimers.get(commandId);
    if (killTimer) {
      clearTimeout(killTimer);
      this.killTimers.delete(commandId);
    }
  }

  private terminateProcess(commandId: string): void {
    const proc = this.activeProcesses.get(commandId);
    if (!proc) { return; }

    try {
      proc.kill('SIGTERM');
    } catch {
      return;
    }

    const killTimer = setTimeout(() => {
      this.killTimers.delete(commandId);
      const active = this.activeProcesses.get(commandId);
      if (active) {
        try {
          active.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, this.killGraceMs);
    killTimer.unref?.();
    this.killTimers.set(commandId, killTimer);
  }

  private pruneIdempotencyKeys(): void {
    const now = Date.now();
    for (const [k, v] of this.seenIdempotencyKeys) {
      if (v.expiresAt < now) {
        this.seenIdempotencyKeys.delete(k);
      }
    }
  }

  private setupBridgeListeners(): void {
    this.bridge.on('command:approve', (payload: CommandApprovePayload) => {
      const accepted = this.approveCommand(
        payload.commandId,
        payload.approvedBy || 'mobile-user',
        payload.modifications,
      );
      if (accepted) {
        const cmd = this.pendingCommands.get(payload.commandId);
        vscode.window.showInformationMessage(`✅ Command approved: ${cmd?.command ?? payload.commandId}`);
      }
    });

    this.bridge.on('command:deny', (payload: CommandDenyPayload) => {
      const accepted = this.denyCommand(
        payload.commandId,
        payload.deniedBy || 'mobile-user',
        payload.reason,
      );
      if (accepted) {
        const cmd = this.pendingCommands.get(payload.commandId);
        vscode.window.showWarningMessage(
          `❌ Command denied: ${cmd?.command ?? payload.commandId}${payload.reason ? ' — ' + payload.reason : ''}`,
        );
      }
    });

    this.bridge.on('command:cancel', (payload: CommandCancelPayload) => {
      if (payload?.commandId) {
        this.cancelCommand(payload.commandId, payload.reason || 'mobile_cancelled');
      }
    });

    this.bridge.on('command:custom', (payload: CommandCustomPayload) => {
      const pending = this.submitCommand(
        payload.command,
        'mobile',
        payload.description,
        undefined,
        payload.idempotencyKey,
      );

      // If still pending (requireApproval=true or high risk), prompt local user to approve/deny
      if (pending.status === 'pending') {
        vscode.window.showWarningMessage(
          `Remote command requested: ${pending.command}`,
          'Allow',
          'Deny',
        ).then((choice) => {
          if (choice === 'Allow') {
            this.approveCommand(pending.commandId, 'vscode-user');
          } else if (choice === 'Deny') {
            this.denyCommand(pending.commandId, 'vscode-user', 'Denied in VS Code');
          }
        });
      }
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
      await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: cmd.workingDirectory });

      const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd: cmd.workingDirectory });
      if (status.trim() === '') {
        logger.info('No changes to snapshot.');
        return undefined;
      }

      await execFileAsync('git', ['add', '.'], { cwd: cmd.workingDirectory });
      const commitMsg = `HypeCode Snapshot: Before "${cmd.command.slice(0, 30)}..."`;
      const { stdout: commitOutput } = await execFileAsync('git', ['commit', '-m', commitMsg], {
        cwd: cmd.workingDirectory,
      });

      const match = commitOutput.match(/\[.* (.*)\]/);
      if (match) {
        const hash = match[1];
        cmd.metadata = { ...cmd.metadata, snapshotHash: hash };
        logEvent('info', 'command.snapshot_taken', { commandId: cmd.commandId, hash });
        return hash;
      }
      return undefined;
    } catch (err) {
      throw new Error(`Git snapshot failed: ${(err as Error).message}`);
    }
  }

  private async performRollbackTo(hash: string): Promise<void> {
    if (!/^[0-9a-f]{7,40}$/i.test(hash)) {
      throw new Error(`Invalid git commit hash: ${hash}`);
    }
    await execFileAsync('git', ['reset', '--hard', hash], {
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(),
    });
  }

  private proposeFix(cmd: PendingCommand): void {
    const buffer = this.stderrBuffers.get(cmd.commandId) || [];
    const errorText = buffer.join('').slice(-1000);

    if (!errorText.trim()) { return; }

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

  private writeToTerminal(text: string, cwd: string): void {
    try {
      let terminal = this.terminals.get('ai-bridge');
      if (!terminal || terminal.exitStatus !== undefined) {
        this.terminalWriteEmitter?.dispose();
        this.terminalWriteEmitter = new vscode.EventEmitter<string>();
        const pty: vscode.Pseudoterminal = {
          onDidWrite: this.terminalWriteEmitter.event,
          open: () => {},
          close: () => {},
        };
        terminal = vscode.window.createTerminal({
          name: 'AI Command Bridge',
          pty,
        });
        this.terminals.set('ai-bridge', terminal);
      }
      terminal.show(true);
      this.terminalWriteEmitter?.fire(text);
    } catch {
      // Ignore terminal UI creation errors in headless/test environments
      void cwd;
    }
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
