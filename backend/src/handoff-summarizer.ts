/**
 * AI Command Bridge — Handoff Summarizer
 *
 * Collapses an AgentSession's event log into a compact handoff summary.
 * Merges file diffs and extracts command history for context passing.
 */

import { logger } from './logger.js';
import type { AgentSession, AgentEvent, FileChangePayload } from './types.js';

interface FileSummary {
  path: string;
  diff: string;
  before_hash: string;
  after_hash: string;
  change_count: number; // how many times this file was edited
}

export class HandoffSummarizer {
  /**
   * Generate a handoff summary from an agent session.
   * Collapses all file changes into per-file summaries and includes command history.
   *
   * Returns a markdown-formatted string ready to embed in next agent's context.
   */
  static generateHandoffSummary(agentSession: AgentSession): string {
    const fileChanges = this.extractFileChanges(agentSession.events);
    const commands = this.extractCommands(agentSession.events);

    const summaryLines: string[] = [];

    // ─── Header ─────────────────────────────────────────

    summaryLines.push('# Agent Context Handoff Summary');
    summaryLines.push('');
    summaryLines.push(`**Previous Agent:** ${agentSession.active_agent}`);
    summaryLines.push(`**Session ID:** ${agentSession.id}`);
    summaryLines.push(`**Session Duration:** ${this.formatDuration(agentSession.created_at)}`);
    summaryLines.push('');

    // ─── File Changes ───────────────────────────────────

    if (fileChanges.size > 0) {
      summaryLines.push('## Modified Files');
      summaryLines.push('');
      summaryLines.push(
        `**Total files modified:** ${fileChanges.size}`,
      );
      summaryLines.push('');

      // List files
      for (const [filePath, summary] of fileChanges.entries()) {
        summaryLines.push(`- \`${filePath}\` (${summary.change_count} change${summary.change_count > 1 ? 's' : ''})`);
      }
      summaryLines.push('');

      // ─── Unified Diffs ──────────────────────────────

      summaryLines.push('## Unified Diff Summary');
      summaryLines.push('');
      summaryLines.push('Below is the complete diff of all modifications:');
      summaryLines.push('');
      summaryLines.push('```diff');

      for (const [, summary] of fileChanges.entries()) {
        summaryLines.push(summary.diff);
      }

      summaryLines.push('```');
      summaryLines.push('');
    } else {
      summaryLines.push('## Modified Files');
      summaryLines.push('');
      summaryLines.push('No files were modified during this agent session.');
      summaryLines.push('');
    }

    // ─── Commands Executed ──────────────────────────────

    if (commands.length > 0) {
      summaryLines.push('## Commands Executed');
      summaryLines.push('');
      summaryLines.push(`**Total commands:** ${commands.length}`);
      summaryLines.push('');

      for (const cmd of commands) {
        summaryLines.push(`### \`${cmd.command}\``);
        summaryLines.push(`**Exit Code:** ${cmd.exit_code}`);
        summaryLines.push('');

        if (cmd.output) {
          summaryLines.push('**Output:**');
          summaryLines.push('');
          summaryLines.push('```');
          summaryLines.push(cmd.output.slice(0, 500)); // Limit output to 500 chars
          if (cmd.output.length > 500) {
            summaryLines.push('... (output truncated)');
          }
          summaryLines.push('```');
          summaryLines.push('');
        }
      }
    } else {
      summaryLines.push('## Commands Executed');
      summaryLines.push('');
      summaryLines.push('No commands were executed during this agent session.');
      summaryLines.push('');
    }

    // ─── Hash References ────────────────────────────────

    if (fileChanges.size > 0) {
      summaryLines.push('## File Hashes (for verification)');
      summaryLines.push('');

      for (const [filePath, summary] of fileChanges.entries()) {
        summaryLines.push(`- \`${filePath}\``);
        summaryLines.push(`  - Before: \`${summary.before_hash}\``);
        summaryLines.push(`  - After: \`${summary.after_hash}\``);
      }
      summaryLines.push('');
    }

    // ─── Instructions for Next Agent ────────────────────

    summaryLines.push('## Next Steps');
    summaryLines.push('');
    summaryLines.push('The changes above represent the work completed by the previous agent.');
    summaryLines.push('Review the diffs to understand the current state of the codebase.');
    summaryLines.push('If additional work is needed, proceed from where the previous agent left off.');
    summaryLines.push('');

    return summaryLines.join('\n');
  }

  /**
   * Extract and merge file change events.
   * Returns a map of file path → accumulated diff summary.
   */
  private static extractFileChanges(events: AgentEvent[]): Map<string, FileSummary> {
    const fileMap = new Map<string, FileSummary>();

    for (const event of events) {
      if (event.type === 'file_change') {
        const payload = event.payload as FileChangePayload;
        const { path, diff, before_hash, after_hash } = payload;

        if (fileMap.has(path)) {
          // File was edited multiple times — merge the diffs
          const existing = fileMap.get(path)!;
          existing.change_count++;
          // For now, keep the latest diff (a more sophisticated merge could combine them)
          existing.diff = diff;
          existing.after_hash = after_hash;
        } else {
          // First edit of this file
          fileMap.set(path, {
            path,
            diff,
            before_hash,
            after_hash,
            change_count: 1,
          });
        }
      }
    }

    return fileMap;
  }

  /**
   * Extract command execution events.
   */
  private static extractCommands(
    events: AgentEvent[]
  ): Array<{ command: string; exit_code: number; output: string }> {
    const commands: Array<{ command: string; exit_code: number; output: string }> = [];

    for (const event of events) {
      if (event.type === 'command_run') {
        const payload = event.payload as any;
        commands.push({
          command: payload.command ?? 'unknown',
          exit_code: payload.exit_code ?? -1,
          output: payload.output ?? '',
        });
      }
    }

    return commands;
  }

  /**
   * Format session duration in human-readable form.
   */
  private static formatDuration(createdAt: number): string {
    const now = Date.now();
    const durationMs = now - createdAt;
    const seconds = Math.floor(durationMs / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  }

  /**
   * Get character count of summary (useful for checking token usage).
   */
  static getSummaryStats(summary: string): { chars: number; lines: number; files: number } {
    const lines = summary.split('\n').length;
    const fileMatches = summary.match(/^- `/gm) ?? [];
    return {
      chars: summary.length,
      lines,
      files: fileMatches.length,
    };
  }
}
