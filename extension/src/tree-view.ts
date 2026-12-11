/**
 * AI Command Bridge — Pending Commands TreeView
 *
 * Provides a tree view in the sidebar showing pending/active commands.
 */

import * as vscode from 'vscode';
import { CommandManager } from './command-manager';
import type { PendingCommand } from './types';

const STATUS_ICONS: Record<string, string> = {
  pending: '$(clock)',
  approved: '$(check)',
  denied: '$(x)',
  timed_out: '$(watch)',
  cancelled: '$(circle-slash)',
  executing: '$(loading~spin)',
  completed: '$(pass)',
  failed: '$(error)',
};

const RISK_COLORS: Record<string, vscode.ThemeColor> = {
  low: new vscode.ThemeColor('testing.iconPassed'),
  medium: new vscode.ThemeColor('editorWarning.foreground'),
  high: new vscode.ThemeColor('editorError.foreground'),
};

class CommandTreeItem extends vscode.TreeItem {
  constructor(public readonly cmd: PendingCommand) {
    super(cmd.command, vscode.TreeItemCollapsibleState.None);

    const icon = STATUS_ICONS[cmd.status] ?? '$(question)';
    this.description = `[${cmd.riskLevel}] ${cmd.status}`;
    this.tooltip = new vscode.MarkdownString(
      `**Command:** \`${cmd.command}\`\n\n` +
      `**Source:** ${cmd.source}\n\n` +
      `**Risk:** ${cmd.riskLevel}\n\n` +
      `**Status:** ${cmd.status}\n\n` +
      `**Directory:** ${cmd.workingDirectory}\n\n` +
      `**Created:** ${cmd.createdAt}`
    );

    this.iconPath = new vscode.ThemeIcon(
      icon.replace('$(', '').replace(')', ''),
      RISK_COLORS[cmd.riskLevel],
    );
  }
}

export class PendingCommandsProvider implements vscode.TreeDataProvider<CommandTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<CommandTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private commandManager: CommandManager) {
    commandManager.onCommandsChanged(() => this.refresh());
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: CommandTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): CommandTreeItem[] {
    return this.commandManager
      .getAllCommands()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(cmd => new CommandTreeItem(cmd));
  }
}
