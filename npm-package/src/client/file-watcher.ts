/**
 * AI Command Bridge — File Watcher Manager (CLI)
 *
 * Watches for file changes in the workspace and captures:
 * - Unified diffs (before → after)
 * - SHA256 hashes (before & after)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import { logger } from '../shared/logger.js';
import type { FileChangePayload } from '../shared/types.js';

interface FileState {
  path: string;
  hash: string;
  content: string;
}

export class FileWatcherManager extends EventEmitter {
  private fileStates = new Map<string, FileState>();
  private projectRoot: string = '';
  private watcher: fs.FSWatcher | null = null;
  private maxCachedFiles = 100;
  private isWatching = false;

  // Patterns to exclude from watching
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
  ];

  constructor(projectRoot: string) {
    super();
    this.projectRoot = projectRoot;
  }

  /**
   * Start watching the project root.
   */
  start(): void {
    if (this.isWatching) return;
    
    try {
      this.watcher = fs.watch(this.projectRoot, { recursive: true }, (eventType, filename) => {
        if (!filename) return;
        const filePath = path.join(this.projectRoot, filename);
        if (eventType === 'change') {
          this.handleFileChange(filePath);
        }
      });
      
      this.isWatching = true;
      logger.info(`FileWatcher started for: ${this.projectRoot}`);
    } catch (error) {
      logger.error(`Failed to start FileWatcher: ${error}`);
    }
  }

  /**
   * Check if file should be ignored.
   */
  private shouldIgnore(filePath: string): boolean {
    return this.excludePatterns.some((pattern) => pattern.test(filePath));
  }

  /**
   * Calculate SHA256 hash.
   */
  private calculateHash(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  /**
   * Handle file change event.
   */
  private async handleFileChange(filePath: string): Promise<void> {
    if (this.shouldIgnore(filePath)) return;

    try {
      // Small delay to ensure file is fully written
      await new Promise(r => setTimeout(r, 100));
      
      if (!fs.existsSync(filePath)) return;
      const stats = fs.statSync(filePath);
      if (stats.isDirectory()) return;

      const newContent = fs.readFileSync(filePath, 'utf-8');
      const afterHash = this.calculateHash(newContent);

      const oldState = this.fileStates.get(filePath);
      const beforeHash = oldState?.hash || this.calculateHash('');
      const beforeContent = oldState?.content || '';

      if (beforeHash === afterHash) return;

      const diff = this.generateUnifiedDiff(filePath, beforeContent, newContent);

      this.fileStates.set(filePath, {
        path: filePath,
        hash: afterHash,
        content: newContent,
      });

      // Cleanup cache
      if (this.fileStates.size > this.maxCachedFiles) {
        const keys = Array.from(this.fileStates.keys());
        this.fileStates.delete(keys[0]);
      }

      const event: FileChangePayload = {
        path: path.relative(this.projectRoot, filePath),
        diff,
        before_hash: beforeHash,
        after_hash: afterHash,
        projectRoot: this.projectRoot,
      };

      this.emit('file:change', event);
      logger.debug(`File changed: ${event.path}`);
    } catch (error) {
      // Ignore errors (e.g. file busy)
    }
  }

  private generateUnifiedDiff(filePath: string, before: string, after: string): string {
    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');
    const header = `--- a/${filePath}\n+++ b/${filePath}\n`;

    const diffLines = this.computeLineDiff(beforeLines, afterLines);
    const body = diffLines
      .map((line) => {
        switch (line.type) {
          case 'context': return ` ${line.content}`;
          case 'remove': return `-${line.content}`;
          case 'add': return `+${line.content}`;
        }
      })
      .join('\n');

    return header + body;
  }

  private computeLineDiff(before: string[], after: string[]): Array<{ type: 'context' | 'add' | 'remove'; content: string }> {
    const changes: Array<{ type: 'context' | 'add' | 'remove'; content: string }> = [];
    const lcs = this.findLCS(before, after);

    let beforeIdx = 0, afterIdx = 0, lcsIdx = 0;
    while (lcsIdx < lcs.length) {
      const target = lcs[lcsIdx];
      while (beforeIdx < before.length && before[beforeIdx] !== target) {
        changes.push({ type: 'remove', content: before[beforeIdx] });
        beforeIdx++;
      }
      while (afterIdx < after.length && after[afterIdx] !== target) {
        changes.push({ type: 'add', content: after[afterIdx] });
        afterIdx++;
      }
      if (beforeIdx < before.length && afterIdx < after.length) {
        changes.push({ type: 'context', content: before[beforeIdx] });
        beforeIdx++;
        afterIdx++;
      }
      lcsIdx++;
    }
    while (beforeIdx < before.length) {
      changes.push({ type: 'remove', content: before[beforeIdx++] });
    }
    while (afterIdx < after.length) {
      changes.push({ type: 'add', content: after[afterIdx++] });
    }
    return changes;
  }

  private findLCS(before: string[], after: string[]): string[] {
    const m = before.length, n = after.length;
    const dp: number[][] = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (before[i - 1] === after[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;
        else dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }

    const lcs: string[] = [];
    let i = m, j = n;
    while (i > 0 && j > 0) {
      if (before[i - 1] === after[j - 1]) {
        lcs.unshift(before[i - 1]);
        i--; j--;
      } else if (dp[i - 1][j] > dp[i][j - 1]) i--;
      else j--;
    }
    return lcs;
  }

  stop(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    this.isWatching = false;
  }
}
