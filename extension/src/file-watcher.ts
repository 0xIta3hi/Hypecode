/**
 * AI Command Bridge — File Watcher Manager
 *
 * Watches for file saves in the workspace and captures:
 * - Unified diffs (before → after)
 * - SHA256 hashes (before & after)
 *
 * Emits 'file:change' events for the Bridge Client to relay to the backend.
 */

import * as vscode from 'vscode';
import { EventEmitter } from 'events';
import * as crypto from 'crypto';
import { logger } from './logger';

interface FileState {
  path: string;
  hash: string;
  content: string;
}

export interface FileChangeEvent {
  path: string;
  diff: string;
  before_hash: string;
  after_hash: string;
  projectRoot?: string;
}

export class FileWatcherManager extends EventEmitter<{ 'file:change': [FileChangeEvent] }> {
  private fileStates = new Map<string, FileState>();
  private projectRoot: string = '';
  private disposables: vscode.Disposable[] = [];
  private maxCachedFiles = 100;

  // Patterns to exclude from watching (avoid noise from generated/deps)
  private excludePatterns = [
    /\.git[/\\]/,
    /node_modules[/\\]/,
    /dist[/\\]/,
    /build[/\\]/,
    /\.hypecode[/\\]/,
    /\.vscode[/\\]/,
    /\.DS_Store/,
    /\.next[/\\]/,
    /\.nuxt[/\\]/,
    /\.git$/,
  ];

  constructor() {
    super();
    this.setupWatchers();
  }

  /**
   * Set the project root path.
   * This is used to help the backend locate where to persist events.
   */
  setProjectRoot(projectRoot: string): void {
    this.projectRoot = projectRoot;
  }

  /**
   * Hook into workspace save events.
   */
  private setupWatchers(): void {
    const disposable = vscode.workspace.onDidSaveTextDocument((doc) => {
      this.handleSaveEvent(doc);
    });
    this.disposables.push(disposable);
    logger.info('FileWatcherManager initialized');
  }

  /**
   * Check if file should be ignored based on path patterns.
   */
  private shouldIgnore(filePath: string): boolean {
    return this.excludePatterns.some((pattern) => pattern.test(filePath));
  }

  /**
   * Calculate SHA256 hash of content.
   */
  private calculateHash(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  /**
   * Handle a file save event: capture diff and emit if changed.
   */
  private handleSaveEvent(doc: vscode.TextDocument): void {
    const filePath = doc.uri.fsPath;

    // Skip ignored files
    if (this.shouldIgnore(filePath)) {
      return;
    }

    const newContent = doc.getText();
    const afterHash = this.calculateHash(newContent);

    // Get old state or assume empty file
    const oldState = this.fileStates.get(filePath);
    const beforeHash = oldState?.hash || this.calculateHash('');
    const beforeContent = oldState?.content || '';

    // Only emit if content actually changed
    if (beforeHash === afterHash) {
      return;
    }

    // Calculate unified diff
    const diff = this.generateUnifiedDiff(filePath, beforeContent, newContent);

    // Update state
    this.fileStates.set(filePath, {
      path: filePath,
      hash: afterHash,
      content: newContent,
    });

    // Cleanup: keep only most recent files to avoid memory bloat
    if (this.fileStates.size > this.maxCachedFiles) {
      const entries = Array.from(this.fileStates.entries());
      for (let i = 0; i < entries.length - this.maxCachedFiles; i++) {
        this.fileStates.delete(entries[i][0]);
      }
    }

    // Emit event for Bridge Client to relay
    const event: FileChangeEvent = {
      path: filePath,
      diff,
      before_hash: beforeHash,
      after_hash: afterHash,
      projectRoot: this.projectRoot || undefined,
    };

    logger.debug(`File changed: ${filePath}`, { hash_before: beforeHash.slice(0, 8), hash_after: afterHash.slice(0, 8) });
    this.emit('file:change', event);
  }

  /**
   * Generate a unified diff string from before/after content.
   *
   * Format example:
   *   --- a/path/to/file.ts
   *   +++ b/path/to/file.ts
   *    context line
   *   -removed line
   *   +added line
   *    context line
   */
  private generateUnifiedDiff(filePath: string, before: string, after: string): string {
    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');

    const header = `--- a/${filePath}\n+++ b/${filePath}\n`;

    // Compute line-level diff
    const diffLines = this.computeLineDiff(beforeLines, afterLines);

    // Format as unified diff
    const body = diffLines
      .map((line) => {
        switch (line.type) {
          case 'context':
            return ` ${line.content}`;
          case 'remove':
            return `-${line.content}`;
          case 'add':
            return `+${line.content}`;
        }
      })
      .join('\n');

    return header + body;
  }

  /**
   * Compute minimal line-level diff using simple algorithm.
   * Returns list of changes with their types.
   */
  private computeLineDiff(
    before: string[],
    after: string[]
  ): Array<{ type: 'context' | 'add' | 'remove'; content: string }> {
    const changes: Array<{ type: 'context' | 'add' | 'remove'; content: string }> = [];

    // Simple approach: use LCS to find longest common subsequence
    // For now, use a simpler greedy approach that's fast and reasonable
    const lcs = this.findLCS(before, after);

    let beforeIdx = 0;
    let afterIdx = 0;
    let lcsIdx = 0;

    while (lcsIdx < lcs.length) {
      const target = lcs[lcsIdx];

      // Add removed lines (before content not in LCS)
      while (beforeIdx < before.length && before[beforeIdx] !== target) {
        changes.push({ type: 'remove', content: before[beforeIdx] });
        beforeIdx++;
      }

      // Add added lines (after content not in LCS)
      while (afterIdx < after.length && after[afterIdx] !== target) {
        changes.push({ type: 'add', content: after[afterIdx] });
        afterIdx++;
      }

      // Add context line (part of LCS)
      if (beforeIdx < before.length && afterIdx < after.length) {
        changes.push({ type: 'context', content: before[beforeIdx] });
        beforeIdx++;
        afterIdx++;
      }

      lcsIdx++;
    }

    // Add remaining removed lines
    while (beforeIdx < before.length) {
      changes.push({ type: 'remove', content: before[beforeIdx] });
      beforeIdx++;
    }

    // Add remaining added lines
    while (afterIdx < after.length) {
      changes.push({ type: 'add', content: after[afterIdx] });
      afterIdx++;
    }

    return changes;
  }

  /**
   * Find longest common subsequence between two arrays.
   * Simple O(nm) dynamic programming approach.
   */
  private findLCS(before: string[], after: string[]): string[] {
    const m = before.length;
    const n = after.length;

    // DP table: dp[i][j] = length of LCS of before[0..i-1] and after[0..j-1]
    const dp: number[][] = Array(m + 1)
      .fill(null)
      .map(() => Array(n + 1).fill(0));

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (before[i - 1] === after[j - 1]) {
          dp[i][j] = dp[i - 1][j - 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
        }
      }
    }

    // Reconstruct LCS
    const lcs: string[] = [];
    let i = m;
    let j = n;

    while (i > 0 && j > 0) {
      if (before[i - 1] === after[j - 1]) {
        lcs.unshift(before[i - 1]);
        i--;
        j--;
      } else if (dp[i - 1][j] > dp[i][j - 1]) {
        i--;
      } else {
        j--;
      }
    }

    return lcs;
  }

  /**
   * Cleanup and dispose watchers.
   */
  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.fileStates.clear();
    logger.info('FileWatcherManager disposed');
  }
}
