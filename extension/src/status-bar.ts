/**
 * AI Command Bridge — Status Bar
 *
 * Manages a VS Code status bar item showing connection state and pairing info.
 */

import * as vscode from 'vscode';
import type { ConnectionState } from './types';

const STATE_ICONS: Record<ConnectionState, string> = {
  disconnected: '$(debug-disconnect)',
  connecting: '$(loading~spin)',
  connected: '$(plug)',
  paired: '$(check)',
};

const STATE_LABELS: Record<ConnectionState, string> = {
  disconnected: 'AI Bridge: Disconnected',
  connecting: 'AI Bridge: Connecting...',
  connected: 'AI Bridge: Connected',
  paired: 'AI Bridge: Paired',
};

export class StatusBarManager {
  private item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100,
    );
    this.item.command = 'ai-bridge.connect';
    this.update('disconnected');
    this.item.show();
  }

  update(state: ConnectionState, pairingCode?: string): void {
    this.item.text = `${STATE_ICONS[state]} ${STATE_LABELS[state]}`;

    if (state === 'connected' && pairingCode) {
      this.item.tooltip = `Pairing code: ${pairingCode}\nClick to manage connection`;
    } else {
      this.item.tooltip = STATE_LABELS[state];
    }

    // Change command based on state
    this.item.command = state === 'disconnected'
      ? 'ai-bridge.connect'
      : 'ai-bridge.disconnect';
  }

  dispose(): void {
    this.item.dispose();
  }
}
