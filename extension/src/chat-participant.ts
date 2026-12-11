/**
 * AI Command Bridge — Agentic AI Proxy
 *
 * Full agentic loop: mobile or VS Code panel sends a message,
 * extension calls the Language Model with real tools,
 * model can create files, run commands, read/list workspace,
 * results feed back into the model, final answer streamed to both devices.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { exec, spawn, ChildProcess } from 'child_process';
import { promisify } from 'util';
import { v4 as uuidv4 } from 'uuid';
import { BridgeClient } from './bridge-client';
import { logEvent, logger } from './logger';
import {
  buildSystemPrompt,
  getModelTierInfo,
  EDITING_REMINDER,
  SUMMARIZATION_SYSTEM_PROMPT,
  buildSummarizationPrompt,
  classifyRequestComplexity,
  ASK_AGENT_PROMPT,
  PLAN_AGENT_PROMPT,
  buildFullSystemPrompt,
  type ModelTierInfo,
} from './copilot-prompts';

const execAsync = promisify(exec);

// ─── Types ────────────────────────────────────────────────────

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  source: 'vscode' | 'mobile';
  toolActions?: ToolAction[];
}

interface ToolReport {
  start(title: string): void;
  done(title: string, detail?: string, subItems?: Array<{ label: string; detail?: string }>): void;
  error(title: string, detail?: string): void;
}

interface ToolAction {
  tool: string;
  title: string;
  status: string;
  detail?: string;
  /** Sub-items for expandable display (e.g. search results, file matches) */
  subItems?: Array<{ label: string; detail?: string }>;
}

// ─── Tool Definitions ─────────────────────────────────────────

const TOOLS: vscode.LanguageModelChatTool[] = [
  {
    name: 'create_file',
    description:
      'Create or overwrite a file at the given path relative to the workspace root. ' +
      'Creates parent directories automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root e.g. src/index.html' },
        content: { type: 'string', description: 'Full content to write to the file' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_command',
    description:
      'Execute a shell command in the workspace directory and return the output. ' +
      'Use for npm, git, building, installing packages, etc.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        description: { type: 'string', description: 'Short description of what this command does' },
      },
      required: ['command'],
    },
  },
  {
    name: 'read_file',
    description: 'Read the contents of an existing file in the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_directory',
    description: 'List files and folders in a directory in the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path relative to workspace root, or "." for root' },
      },
      required: ['path'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace a specific string in an existing file. ' +
      'Use for targeted edits without rewriting the whole file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root' },
        old_text: { type: 'string', description: 'Exact text to find and replace' },
        new_text: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'create_directory',
    description:
      'Create a directory (and all parent directories) in the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path relative to workspace root' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_workspace',
    description:
      'Search for a symbol, function name, class name or identifier across the entire workspace. ' +
      'Returns file paths and line numbers of matches. Use this FIRST when you need to find where something is defined or used.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symbol or text to search for' },
        filePattern: { type: 'string', description: 'Optional glob pattern to filter files, e.g. **/*.ts or src/**/*.js' },
      },
      required: ['query'],
    },
  },
  {
    name: 'grep_search',
    description:
      'Search for exact text or a regex pattern in files. Returns matching lines with context. ' +
      'More precise than search_workspace — use when you know the exact string to find.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Text or regex pattern to search for' },
        path: { type: 'string', description: 'File or directory path relative to workspace root to search in. Defaults to entire workspace.' },
        include: { type: 'string', description: 'Glob pattern for files to include, e.g. **/*.ts' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'think',
    description: 'Log an internal thought process or plan. Very useful for complex tasks to state what you considered.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Brief summary of the thought (e.g. "Considered 3x models and API calls")' },
        thought: { type: 'string', description: 'The detailed internal reasoning process' },
      },
      required: ['title', 'thought'],
    },
  },
  {
    name: 'manage_todo_list',
    description: 'Manage a structured todo list to track progress of a multi-step task. Use this to update progress on a goal.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Overall label for this group of tasks (e.g. "Validate or fix the approach")' },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Task description' },
              status: { type: 'string', enum: ['pending', 'running', 'done', 'error'], description: 'Current status' },
            },
            required: ['label', 'status'],
          },
        },
      },
      required: ['title', 'tasks'],
    },
  },
];

// ─── Workspace Helpers ────────────────────────────────────────

function workspaceRoot(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}

function toWorkspaceUri(relativePath: string): vscode.Uri {
  return vscode.Uri.file(path.join(workspaceRoot(), relativePath));
}

/** Wraps a string in backticks for markdown inline code */
function bt(s: string): string {
  return '\u0060' + s + '\u0060';
}

/** Refresh VS Code file explorer so newly created files/folders appear */
function refreshExplorer(): void {
  // Try multiple refresh strategies
  vscode.commands.executeCommand('workbench.files.action.refreshFilesExplorer');
  
  // Also try revealing the workspace root to force a refresh
  const wsFolder = vscode.workspace.workspaceFolders?.[0];
  if (wsFolder) {
    // Use a timeout to avoid blocking
    setTimeout(() => {
      vscode.commands.executeCommand('revealInExplorer', wsFolder.uri);
    }, 100);
  }
}

// ─── Tool Execution ───────────────────────────────────────────

async function execTool(
  name: string,
  input: Record<string, string>,
  report: ToolReport,
  bridge: BridgeClient,
  cancellationToken?: vscode.CancellationToken,
): Promise<string> {
  try {
    // ── create_file ──────────────────────────────────────────────
    if (name === 'create_file') {
      const { path: filePath, content } = input;
      report.start(filePath);
      const uri = toWorkspaceUri(filePath);
      const parentUri = vscode.Uri.file(path.dirname(uri.fsPath));
      try { await vscode.workspace.fs.createDirectory(parentUri); } catch { /* already exists */ }
      await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
      vscode.workspace.openTextDocument(uri).then(
        doc => vscode.window.showTextDocument(doc, { preview: false }),
      );
      refreshExplorer();
      const kb = (Buffer.byteLength(content, 'utf8') / 1024).toFixed(1);
      report.done(filePath, kb + ' KB written');
      return 'File created successfully: ' + filePath;
    }

    // ── edit_file ────────────────────────────────────────────────
    if (name === 'edit_file') {
      const { path: filePath, old_text, new_text } = input;
      report.start(filePath);
      const uri = toWorkspaceUri(filePath);
      const bytes = await vscode.workspace.fs.readFile(uri);
      const original = Buffer.from(bytes).toString('utf8');
      if (!original.includes(old_text)) {
        report.error(filePath, 'Text not found');
        return 'ERROR: Text not found in ' + filePath + '. Cannot edit.';
      }
      const updated = original.replace(old_text, new_text);
      await vscode.workspace.fs.writeFile(uri, Buffer.from(updated, 'utf8'));
      report.done(filePath);
      return 'File edited successfully: ' + filePath;
    }

    // ── run_command (requires approval) ──────────────────────────
    if (name === 'run_command') {
      const { command, description } = input;
      const desc = description || '';
      report.start(command + (desc ? ' — ' + desc : ''));

      if (cancellationToken?.isCancellationRequested) {
        report.error(command, 'Cancelled');
        return 'Command cancelled before approval.';
      }

      const abortController = new AbortController();
      const cancelSub = cancellationToken?.onCancellationRequested(() => {
        abortController.abort();
      });

      const approvalId = uuidv4();
      try {
        // Ask for user approval via BOTH mobile and VS Code webview
        const decision = await bridge.requestCommandApproval(approvalId, command, desc, {
          signal: abortController.signal,
        });
        if (cancellationToken?.isCancellationRequested || abortController.signal.aborted) {
          report.error(command, 'Cancelled');
          logEvent('info', 'command.cancelled', { approvalId, reason: 'chat_cancelled_during_approval' });
          return 'Command cancelled by user.';
        }
        if (decision !== 'allow') {
          report.error(command, 'Denied by user');
          logEvent('info', 'command.execution_blocked', { approvalId, reason: 'denied_or_timed_out' });
          return 'Command denied by user. Try a different approach or ask the user for guidance.';
        }

        const root = workspaceRoot();
        const startTime = Date.now();
        logEvent('info', 'command.execution_started', { approvalId, source: 'chat_tool' });
        try {
          const { stdout, stderr } = await execAsync(command, {
            cwd: root,
            timeout: 120_000,
            maxBuffer: 2 * 1024 * 1024,
            signal: abortController.signal,
          });
          const output = (stdout + stderr).trim();
          refreshExplorer();
          report.done(command, output.slice(0, 300) || '(no output)');
          logEvent('info', 'command.completed', {
            approvalId,
            durationMs: Date.now() - startTime,
            exitCode: 0,
          });
          return 'Command output:\n' + output;
        } catch (e: unknown) {
          const err = e as { stdout?: string; stderr?: string; message?: string; name?: string; killed?: boolean; code?: number };
          const durationMs = Date.now() - startTime;
          if (abortController.signal.aborted || err.name === 'AbortError') {
            report.error(command, 'Cancelled');
            logEvent('info', 'command.cancelled', { approvalId, durationMs });
            return 'Command cancelled by user.';
          }
          const out = ((err.stdout ?? '') + (err.stderr ?? '')).trim() || (err.message ?? 'unknown error');
          refreshExplorer();
          report.error(command, out.slice(0, 300));
          logEvent('warn', err.killed ? 'command.timed_out' : 'command.failed', {
            approvalId,
            durationMs,
            exitCode: err.code ?? -1,
            error: err.message,
          });
          return 'Command failed: ' + out;
        }
      } finally {
        cancelSub?.dispose();
      }
    }

    // ── read_file ────────────────────────────────────────────────
    if (name === 'read_file') {
      const { path: filePath } = input;
      report.start(filePath);
      const uri = toWorkspaceUri(filePath);
      const bytes = await vscode.workspace.fs.readFile(uri);
      const content = Buffer.from(bytes).toString('utf8');
      report.done(filePath, content.length + ' chars');
      // Limit to 4 KB to reduce token usage in agentic loop
      return content.length > 4000 ? content.slice(0, 4000) + '\n…(truncated at 4 KB to save tokens)' : content;
    }

    // ── list_directory ───────────────────────────────────────────
    if (name === 'list_directory') {
      const { path: dirPath } = input;
      report.start(dirPath);
      const uri = toWorkspaceUri(dirPath === '.' ? '' : dirPath);
      const entries = await vscode.workspace.fs.readDirectory(uri);
      const lines = entries
        .sort(([, a], [, b]) => a - b)
        .map(([n, t]) => (t === vscode.FileType.Directory ? '📁 ' + n + '/' : '📄 ' + n))
        .join('\n');
      report.done(dirPath, entries.length + ' items');
      return lines || '(empty)';
    }

    // ── create_directory ─────────────────────────────────────────
    if (name === 'create_directory') {
      const { path: dirPath } = input;
      report.start(dirPath);
      const uri = toWorkspaceUri(dirPath);
      await vscode.workspace.fs.createDirectory(uri);
      refreshExplorer();
      report.done(dirPath);
      return 'Directory created: ' + dirPath;
    }

    // ── search_workspace ─────────────────────────────────────────
    if (name === 'search_workspace') {
      const { query, filePattern } = input;
      const searchLabel = query + (filePattern ? ' in ' + filePattern : '');
      report.start('Searched for ' + searchLabel);

      const root = workspaceRoot();
      try {
        // Use ripgrep/grep for fast search
        const includeFlag = filePattern ? ` --include='${filePattern}'` : '';
        const cmd = process.platform === 'win32'
          ? `findstr /s /n /i "${query}" *`
          : `grep -rn --include='*.{ts,js,tsx,jsx,json,py,java,go,rs,md,yaml,yml,css,html,vue,svelte}'${includeFlag} -l "${query}" . 2>/dev/null | head -15`;
        const { stdout } = await execAsync(cmd, { cwd: root, timeout: 15_000, maxBuffer: 1024 * 1024 });
        const files = stdout.trim().split('\n').filter(Boolean).map(f => f.replace(/^\.\//, ''));

        if (files.length === 0) {
          report.done('Searched for ' + searchLabel, 'No results');
          return 'No matches found for: ' + query;
        }

        // Get line-level matches for top files
        const subItems: Array<{ label: string; detail?: string }> = [];
        const matchLines: string[] = [];

        for (const file of files.slice(0, 10)) {
          try {
            const lineCmd = process.platform === 'win32'
              ? `findstr /n /i "${query}" "${file}"`
              : `grep -n "${query}" "${file}" 2>/dev/null | head -5`;
            const { stdout: lineOut } = await execAsync(lineCmd, { cwd: root, timeout: 5000 });
            const lines = lineOut.trim().split('\n').filter(Boolean);
            subItems.push({
              label: file,
              detail: lines.length + ' match' + (lines.length === 1 ? '' : 'es'),
            });
            for (const line of lines.slice(0, 3)) {
              matchLines.push(file + ':' + line.trim());
            }
          } catch {
            subItems.push({ label: file });
          }
        }

        const resultDetail = files.length + ' file' + (files.length === 1 ? '' : 's');
        report.done('Searched for ' + searchLabel, resultDetail, subItems);
        return 'Found ' + files.length + ' files matching "' + query + '":\n' + matchLines.join('\n');
      } catch {
        report.done('Searched for ' + searchLabel, 'No results');
        return 'No matches found for: ' + query;
      }
    }

    // ── grep_search ──────────────────────────────────────────────
    if (name === 'grep_search') {
      const { pattern, path: searchPath, include } = input;
      const inLabel = searchPath || include || '';
      const searchLabel = pattern + (inLabel ? ' in ' + inLabel : '');
      report.start('Searched for text ' + searchLabel);

      const root = workspaceRoot();
      const target = searchPath ? path.join(root, searchPath) : root;
      try {
        const includeFlag = include ? ` --include='${include}'` : '';
        const cmd = `grep -rn${includeFlag} "${pattern}" "${target}" 2>/dev/null | head -25`;
        const { stdout } = await execAsync(cmd, { cwd: root, timeout: 15_000, maxBuffer: 1024 * 1024 });
        const lines = stdout.trim().split('\n').filter(Boolean);

        if (lines.length === 0) {
          report.done('Searched for text ' + searchLabel, 'No results');
          return 'No matches found for pattern: ' + pattern;
        }

        // Group by file for sub-items
        const byFile = new Map<string, number>();
        for (const line of lines) {
          const colonIdx = line.indexOf(':');
          if (colonIdx > 0) {
            const file = line.slice(0, colonIdx).replace(root + '/', '').replace(root + '\\', '');
            byFile.set(file, (byFile.get(file) || 0) + 1);
          }
        }

        const subItems = Array.from(byFile.entries()).slice(0, 10).map(([file, count]) => ({
          label: file,
          detail: count + ' match' + (count === 1 ? '' : 'es'),
        }));

        report.done(
          'Searched for text ' + searchLabel,
          lines.length + ' result' + (lines.length === 1 ? '' : 's'),
          subItems,
        );

        // Return results with file paths relative to workspace
        return lines.map(l => l.replace(root + '/', '').replace(root + '\\', '')).join('\n');
      } catch {
        report.done('Searched for text ' + searchLabel, 'No results');
        return 'No matches found for pattern: ' + pattern;
      }
    }

    if (name === 'think') {
      const { title, thought } = input;
      report.done(title || 'Thought process', thought);
      return 'Logged thought successfully.';
    }

    if (name === 'manage_todo_list') {
      const { title, tasks } = input;
      // We encode the structured payload into `detail` or subitems so the UI can render it.
      // But we must pass it cleanly. subItems maps well to tasks.
      const taskArr = Array.isArray(tasks) ? tasks : [];
      const subItems = taskArr.map((t: any) => ({
        label: t.label,
        detail: t.status,
      }));
      report.done((title as string) || 'Task Tracker', 'Updated to-do list', subItems);
      return 'Saved to-do list successfully.';
    }

    return 'Unknown tool: ' + name;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    report.error(msg);
    return 'Tool error: ' + msg;
  }
}

// ─── Main Setup ───────────────────────────────────────────────

/**
 * Returned by setupMobileProxy so other modules can directly set the
 * preferred model without relying on EventEmitter (which was unreliable).
 */
export interface ProxyApi {
  setPreferredModel(modelId: string): void;
}

export function setupMobileProxy(bridge: BridgeClient): ProxyApi {
  const history: ChatMessage[] = [];
  let counter = 0;

  // Store the selected model ID (e.g. 'copilot-claude-sonnet-4') not just family
  let preferredModelId: string = vscode.workspace
    .getConfiguration('ai-bridge')
    .get<string>('preferredModel', '');
  let activeTokenSrc: vscode.CancellationTokenSource | null = null;
  let activeRunId = 0;
  let preferredCliModelId = 'default';
  let activeCliTerminal: vscode.Terminal | null = null;
  let activeCliTailProcess: ChildProcess | null = null;
  let activeCliLogPath: string | null = null;
  let activeCliCloseListener: vscode.Disposable | null = null;
  let cliSnapshotTimer: NodeJS.Timeout | null = null;
  let lastCliSnapshot = '';

  /**
   * Direct setter — called from webview, command palette, and mobile relay.
   * Updates the in-memory variable, persists to config, and pushes
   * the updated model list to both webview and mobile.
   */
  function setPreferredModel(modelId: string): void {
    preferredModelId = modelId;
    logger.info('[setPreferredModel] switched to: ' + modelId);
    // Persist to config so it survives restarts
    vscode.workspace.getConfiguration('ai-bridge')
      .update('preferredModel', modelId, vscode.ConfigurationTarget.Global)
      .then(() => {}, () => {});
    // Push updated model list so webview + mobile reflect the change immediately
    listAvailableModels().then(models => {
      bridge.sendModelList(models, preferredModelId);
    }).catch(() => {});
  }

  // Also listen via EventEmitter for mobile relay (bridge-client socket → emit)
  bridge.on('chat:select-model', (payload: { modelId?: string; preset?: string } | string) => {
    const normalized = typeof payload === 'string' ? { modelId: payload } : payload;
    if (!normalized?.modelId) {
      return;
    }
    if (normalized.preset === 'copilot-cli') {
      preferredCliModelId = normalized.modelId;
      return;
    }
    setPreferredModel(normalized.modelId);
  });

  function newId(): string {
    return 'chat-' + Date.now() + '-' + (++counter);
  }

  function record(
    role: 'user' | 'assistant',
    text: string,
    source: 'vscode' | 'mobile',
  ): ChatMessage {
    const msg: ChatMessage = {
      id: newId(), role, content: text,
      timestamp: new Date().toISOString(), source,
    };
    history.push(msg);
    if (history.length > 60) { history.splice(0, history.length - 50); }
    return msg;
  }

  async function pickModel(): Promise<vscode.LanguageModelChat | null> {
    // Get ALL models first
    const allModels = await vscode.lm.selectChatModels();
    if (!allModels.length) {
      logger.warn('pickModel: no models available');
      return null;
    }

    // Also check config as fallback in case the variable didn't update
    if (!preferredModelId) {
      preferredModelId = vscode.workspace
        .getConfiguration('ai-bridge')
        .get<string>('preferredModel', '') ?? '';
    }

    logger.info(
      'pickModel: preferredModelId="' + preferredModelId +
      '", available=[' + allModels.map(m => m.id).join(', ') + ']',
    );

    // If user selected a specific model, find it by id
    if (preferredModelId) {
      const exact = allModels.find(m => m.id === preferredModelId);
      if (exact) {
        logger.info('pickModel: exact match → ' + exact.id);
        return exact;
      }
      // Try partial match (family or name contains the preference)
      const fuzzy = allModels.find(m =>
        m.id.includes(preferredModelId) ||
        m.family === preferredModelId ||
        m.name.toLowerCase().includes(preferredModelId.toLowerCase()),
      );
      if (fuzzy) {
        logger.info('pickModel: fuzzy match → ' + fuzzy.id);
        return fuzzy;
      }
      logger.warn('pickModel: no match for "' + preferredModelId + '", falling back');
    }

    // Fallback: first copilot model, then any model
    const copilot = allModels.find(m => m.vendor === 'copilot');
    const chosen = copilot ?? allModels[0];
    logger.info('pickModel: fallback → ' + chosen.id);
    return chosen;
  }

  async function listAvailableModels(): Promise<Array<{ id: string; name: string; family: string }>> {
    try {
      const all = await vscode.lm.selectChatModels();
      return all.map(m => ({ id: m.id, name: m.name, family: m.family }));
    } catch { return []; }
  }

  async function listCopilotCliModels(): Promise<Array<{ id: string; name: string; family: string }>> {
    try {
      const { stdout } = await execAsync('copilot --help', { timeout: 10_000, maxBuffer: 256 * 1024 });
      const candidates = new Set<string>();
      const regex = /\b(?:gpt|claude|gemini|o\d|sonnet|opus|haiku)[\w.:-]*/gi;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(stdout)) !== null) {
        candidates.add(match[0]);
      }
      const models = [...candidates].slice(0, 12).map(id => ({ id, name: id, family: 'copilot-cli' }));
      if (models.length === 0) {
        return [{ id: preferredCliModelId, name: preferredCliModelId, family: 'copilot-cli' }];
      }
      return models;
    } catch {
      return [{ id: preferredCliModelId, name: preferredCliModelId, family: 'copilot-cli' }];
    }
  }

  function sanitizeTerminalText(value: string): string {
    let text = value || '';
    text = text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
    text = text.replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '');
    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001a\u007f]/g, '');
    text = text.replace(/\r(?!\n)/g, '\n');

    const isLikelyCliUiNoise = (line: string): boolean => {
      if (!line) {
        return true;
      }

      if (/[╭╮╰╯│─┌┐└┘├┤┬┴┼█▔▘▝]/.test(line)) {
        return true;
      }

      if (/^\s*│.*│\s*$/.test(line)) {
        return true;
      }

      return (
        /^[-─]{6,}$/.test(line) ||
        /^(?:[◉◎○●]\s*)?Loading environment:/i.test(line) ||
        /^(?:[◉◎○●]\s*)?Environment loaded:/i.test(line) ||
        /Type @ to mention files.*\? for shortcuts/i.test(line) ||
        /^❯\s+Type @ to mention files/i.test(line) ||
        /shift\+tab\s+switch mode/i.test(line) ||
        /Remaining reqs\.:\s*\d+%/i.test(line) ||
        /GitHub\s+Copilot\s+v\d/i.test(line) ||
        /Copilot uses AI, so always check for mistakes\.?/i.test(line) ||
        /Tip:\s*\/feedback\s+Provide feedback about the CLI/i.test(line) ||
        /No\s+copilot\s+instructions\s+found\.?/i.test(line) ||
        /Run\s+\/init\s+to\s+generate\s+a\s+copilot-instructions\.md/i.test(line) ||
        /Describe a task to get started\.?/i.test(line) ||
        /^~\/.*\[[^\]]+\].*$/.test(line)
      );
    };

    const lines = text.split('\n');
    const filtered: string[] = [];
    let previousLine = '';

    for (const rawLine of lines) {
      const withoutZeroWidth = rawLine.replace(/[\u200b\u2060]/g, '');
      const trimmedEnd = withoutZeroWidth.replace(/[ \t]+$/g, '');
      const normalized = trimmedEnd.replace(/\s+/g, ' ').trim();

      if (!normalized) {
        if (filtered.length > 0 && filtered[filtered.length - 1] !== '') {
          filtered.push('');
        }
        continue;
      }

      const isUiChrome = isLikelyCliUiNoise(normalized);

      if (isUiChrome) {
        continue;
      }

      if (normalized === previousLine) {
        continue;
      }

      previousLine = normalized;
      filtered.push(trimmedEnd);
    }

    return filtered.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function scheduleCliSnapshotPush(reason: string): void {
    if (!activeCliLogPath) {
      return;
    }
    if (cliSnapshotTimer) {
      clearTimeout(cliSnapshotTimer);
    }
    cliSnapshotTimer = setTimeout(() => {
      cliSnapshotTimer = null;
      void pushCliSnapshot(reason);
    }, 120);
  }

  function streamChunk(chunk: string, options?: { replace?: boolean }): void {
    bridge.sendChatStream({
      chunk,
      timestamp: new Date().toISOString(),
      replace: options?.replace === true,
      streamKind: options?.replace ? 'replace' : 'append',
    });
  }

  function disposeCliTerminalListeners(): void {
    if (activeCliCloseListener) {
      activeCliCloseListener.dispose();
      activeCliCloseListener = null;
    }
  }

  function stopCliTailProcess(): void {
    if (cliSnapshotTimer) {
      clearTimeout(cliSnapshotTimer);
      cliSnapshotTimer = null;
    }
    if (activeCliTailProcess) {
      try {
        activeCliTailProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
      activeCliTailProcess = null;
    }
  }

  async function pushCliSnapshot(reason: string): Promise<void> {
    if (!activeCliLogPath) {
      return;
    }
    try {
      const raw = await fs.promises.readFile(activeCliLogPath, 'utf8');
      const cleaned = sanitizeTerminalText(raw).slice(-24_000);
      if (!cleaned || cleaned === lastCliSnapshot) {
        return;
      }
      lastCliSnapshot = cleaned;
      streamChunk(cleaned, { replace: true });
      logger.debug('CLI snapshot pushed: ' + reason);
    } catch {
      // ignore snapshot read failures
    }
  }

  async function resolveCopilotCliCommand(): Promise<string | null> {
    const commands = ['command -v copilot', 'which copilot'];
    for (const cmd of commands) {
      try {
        const { stdout } = await execAsync(cmd);
        const resolved = stdout.trim().split(/\r?\n/).pop()?.trim();
        if (resolved) {
          return resolved;
        }
      } catch {
        // try next strategy
      }
    }

    const home = os.homedir();
    const fallbackPaths = [
      path.join(home, '.config', 'Code', 'User', 'globalStorage', 'github.copilot-chat', 'copilotCli', 'copilot'),
      path.join(home, '.config', 'Code - Insiders', 'User', 'globalStorage', 'github.copilot-chat', 'copilotCli', 'copilot'),
    ];
    for (const fallback of fallbackPaths) {
      if (fs.existsSync(fallback)) {
        return fallback;
      }
    }
    return null;
  }

  function cancelCurrentGeneration(reason: string): boolean {
    let cancelled = false;

    if (activeCliTerminal && activeCliTerminal.exitStatus === undefined) {
      logger.info('Cancelling Copilot CLI terminal session: ' + reason);
      try {
        activeCliTerminal.sendText('\u0003', false);
        cancelled = true;
      } catch {
        // ignore
      }
    }

    if (!activeTokenSrc) {
      if (cancelled) {
        stopCliTailProcess();
        activeCliLogPath = null;
        lastCliSnapshot = '';
        bridge.sendChatStreamEnd({ timestamp: new Date().toISOString() });
      }
      return cancelled;
    }
    logger.info('Cancelling current generation: ' + reason);
    try {
      activeTokenSrc.cancel();
      bridge.sendChatStreamEnd({ timestamp: new Date().toISOString() });
    } catch {
      // ignore cancellation errors
    }
    return true;
  }

  async function startCopilotCliInteractiveSession(payload: {
    message: string;
    id: string;
    source?: string;
    mode?: string;
    preset?: string;
    action?: string;
    cliModel?: string;
  }): Promise<void> {
    const msgSource = payload.source === 'vscode' ? 'vscode' : 'mobile';
    const userMsg = record('user', '[Launch Copilot CLI interactive terminal]', msgSource);
    bridge.sendChatMessage(userMsg);

    const wsPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    const resolved = await resolveCopilotCliCommand();
    if (!resolved) {
      const warn = record('assistant', 'Copilot CLI binary not found. Install/sign in to GitHub Copilot CLI first.', 'vscode');
      bridge.sendChatMessage(warn);
      bridge.sendChatStreamEnd({ timestamp: new Date().toISOString() });
      return;
    }

    const command = `"${resolved.replace(/"/g, '\\"')}"`;
    const logPath = path.join(os.tmpdir(), `copilot-cli-${Date.now()}.log`);

    if (activeCliTerminal && activeCliTerminal.exitStatus === undefined) {
      try {
        activeCliTerminal.dispose();
      } catch {
        // ignore
      }
    }

    stopCliTailProcess();
    disposeCliTerminalListeners();
    activeCliLogPath = logPath;
    lastCliSnapshot = '';

    activeCliTerminal = vscode.window.createTerminal({
      name: 'Copilot CLI Session',
      cwd: wsPath,
    });
    activeCliTerminal.show(true);

    const trackedTerminal = activeCliTerminal;
    const tail = spawn('tail', ['-n', '+1', '-f', logPath], { cwd: wsPath, shell: '/bin/bash' });
    activeCliTailProcess = tail;

    tail.stdout?.on('data', () => {
      scheduleCliSnapshotPush('tail-data');
    });

    tail.stderr?.on('data', () => {
      // ignore
    });

    activeCliCloseListener = vscode.window.onDidCloseTerminal((terminal) => {
      if (terminal !== trackedTerminal) {
        return;
      }
      stopCliTailProcess();
      activeCliLogPath = null;
      lastCliSnapshot = '';
      bridge.sendChatStreamEnd({
        timestamp: new Date().toISOString(),
        modelId: payload.cliModel || preferredCliModelId || 'copilot-cli',
        modelFamily: 'copilot-cli',
        modelMultiplier: 1,
        creditCost: 'cli',
      });
      const aiMsg = record('assistant', 'Copilot CLI terminal session closed.', 'vscode');
      bridge.sendChatMessage(aiMsg);
      if (activeCliTerminal === trackedTerminal) {
        activeCliTerminal = null;
      }
      disposeCliTerminalListeners();
    });

    const quotedLogPath = `"${logPath.replace(/"/g, '\\"')}"`;
    trackedTerminal.sendText(`script -q -f ${quotedLogPath} -c ${command}`, true);
    const launchMsg = record('assistant', `Launching Copilot CLI in terminal: ${resolved}`, 'vscode');
    bridge.sendChatMessage(launchMsg);
    void pushCliSnapshot('launch');
  }

  function sendInputToCopilotCli(rawInput: string, appendNewline = true): boolean {
    if (!activeCliTerminal || activeCliTerminal.exitStatus !== undefined) {
      return false;
    }
    try {
      const text = rawInput ?? '';
      const data = appendNewline
        ? (text.endsWith('\n') ? text : `${text}\n`)
        : text;
      activeCliTerminal.sendText(data, false);
      return true;
    } catch {
      return false;
    }
  }

  function sendTerminalKeyToCopilotCli(key: string): boolean {
    const map: Record<string, string> = {
      enter: '\n',
      esc: '\u001b',
      tab: '\t',
      up: '\u001b[A',
      down: '\u001b[B',
      left: '\u001b[D',
      right: '\u001b[C',
      ctrlc: '\u0003',
    };
    const seq = map[key];
    if (!seq) {
      return false;
    }
    const ok = sendInputToCopilotCli(seq, false);
    if (ok) {
      void pushCliSnapshot(`key:${key}`);
    }
    return ok;
  }

  function sendError(text: string): void {
    const msg = record('assistant', '⚠️ ' + text, 'vscode');
    bridge.sendChatMessage(msg);
    bridge.sendChatStreamEnd({ timestamp: new Date().toISOString() });
  }

  // ── Credit model ──────────────────────────────────────────────
  // GitHub Copilot bills per USER PROMPT, not per sendRequest() call.
  // All tool rounds within one prompt are included in a single charge:
  //   - 1× models (e.g. GPT-4o-mini) ≈ 0.33% of monthly credits per prompt
  //   - 3× models (e.g. Claude Sonnet, Opus) ≈ 1% of monthly credits per prompt
  // Command executions and tool calls do NOT count as separate prompts.

  /**
   * Model tier detection — uses the comprehensive mapping from copilot-prompts
   * that matches real GitHub Copilot billing as of 2026-03.
   *
   * 0×  = Free / included (GPT-4.1, GPT-4o, GPT-5 mini, Raptor mini)
   * 0.33× = Budget (Haiku 4.5, Gemini 3 Flash, GPT-5.1-Codex-Mini, Grok Code Fast 1)
   * 1×  = Standard (Sonnet 4/4.5/4.6, Gemini 2.5/3/3.1 Pro, GPT-5.1–5.4)
   * 3×  = Premium (Opus 4.5, Opus 4.6)
   */
  function getModelMultiplier(model: vscode.LanguageModelChat): number {
    const tier = getModelTierInfo(model.id, model.family);
    return tier.multiplier;
  }

  function getCreditPercent(multiplier: number): string {
    if (multiplier >= 3) return '~1%';
    if (multiplier >= 1) return '~0.33%';
    if (multiplier > 0) return '~0.11%';
    return 'free';
  }

  function getModelTier(model: vscode.LanguageModelChat): ModelTierInfo {
    return getModelTierInfo(model.id, model.family);
  }

  // ── Agentic Loop ──────────────────────────────────────────────

  async function runAgentLoop(
    messages: vscode.LanguageModelChatMessage[],
    model: vscode.LanguageModelChat,
    tokenSrc: vscode.CancellationTokenSource,
    toolActionLog: ToolAction[],
    tools: vscode.LanguageModelChatTool[] = TOOLS,
  ): Promise<string> {
    let fullText = '';
    const MAX_ROUNDS = 15;
    let estimatedTokens = 0;
    const TOKEN_BUDGET = 8_000;

    // ── BILLING REALITY FOR vscode.lm API EXTENSIONS ──
    //
    // Every model.sendRequest() call is billed as a user-initiated request.
    //
    // The billing chain (verified from vscode-copilot-chat source):
    //   1. model.sendRequest() → VS Code core sets requestInitiator = our extensionId
    //   2. languageModelAccess.ts passes extensionId to _provideLanguageModelResponse
    //   3. _provideLanguageModelResponse calls:
    //        makeChatRequest(..., !!extensionId, ...)  
    //      !!extensionId is ALWAYS true for extensions
    //   4. chatMLFetcher.ts sets: X-Initiator: 'user' (= billed)
    //
    // VS Code Copilot Chat avoids this because it uses the direct API path
    // (its own fetcher) with X-Initiator: 'agent' for tool rounds.
    // Third-party extensions using vscode.lm CANNOT set this header.
    //
    // This means:
    //   - A 15-round agentic loop on a 3× model = 15 × 1% = 15% credits
    //   - Tool rounds ARE billed separately (no way around it via vscode.lm)
    //
    // MITIGATION: Keep rounds minimal. Batch tool calls. Stop early.
    // Lower MAX_ROUNDS for premium models to cap worst-case cost.
    const tier = getModelTier(model);
    const effectiveMaxRounds = tier.multiplier >= 3 ? 5 : tier.multiplier >= 1 ? 8 : MAX_ROUNDS;

    function estimateTokens(text: string): number { return Math.ceil(text.length / 4); }
    for (const m of messages) {
      if (typeof m === 'object' && 'content' in m) {
        const c = (m as unknown as { content: string }).content;
        if (typeof c === 'string') { estimatedTokens += estimateTokens(c); }
      }
    }

    for (let round = 0; round < effectiveMaxRounds; round++) {
      if (estimatedTokens > TOKEN_BUDGET) {
        logger.warn(`Token budget exceeded (~${estimatedTokens} est.), stopping at round ${round}`);
        if (!fullText) { fullText = 'I\'ve reached the context limit for this request. Please send a follow-up for more.'; }
        break;
      }

      const opts: vscode.LanguageModelChatRequestOptions = {
        tools: tools,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        toolMode: (vscode.LanguageModelChatToolMode as any)?.Auto,
      };

      const response = await model.sendRequest(messages, opts, tokenSrc.token);
      let roundText = '';
      const toolCalls: Array<{ callId: string; name: string; input: Record<string, string> }> = [];

      let buf = '';
      const iv = setInterval(() => {
        if (buf) { streamChunk(buf); buf = ''; }
      }, 120);

      try {
        for await (const part of response.stream) {
          if (tokenSrc.token.isCancellationRequested) { break; }
          if (part instanceof vscode.LanguageModelTextPart) {
            roundText += part.value;
            buf += part.value;
          } else if (part instanceof vscode.LanguageModelToolCallPart) {
            toolCalls.push({
              callId: part.callId,
              name: part.name,
              input: part.input as Record<string, string>,
            });
          }
        }
      } finally {
        clearInterval(iv);
        if (buf) { streamChunk(buf); }
      }

      fullText += roundText;
      estimatedTokens += estimateTokens(roundText);
      if (toolCalls.length === 0) { break; }

      // Add assistant turn with tool calls to conversation
      const assistantParts: (vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart)[] = [];
      if (roundText) { assistantParts.push(new vscode.LanguageModelTextPart(roundText)); }
      for (const tc of toolCalls) {
        assistantParts.push(new vscode.LanguageModelToolCallPart(tc.callId, tc.name, tc.input));
      }
      messages.push(vscode.LanguageModelChatMessage.Assistant(assistantParts));

      // Execute each tool with structured reporting
      const allowedToolNames = new Set(tools.map(t => t.name));
      const resultParts: vscode.LanguageModelToolResultPart[] = [];
      for (const tc of toolCalls) {
        // ── Defense-in-depth: reject tools not in the allowed set ──
        if (!allowedToolNames.has(tc.name)) {
          logger.warn(`Blocked tool "${tc.name}" — not allowed in current mode`);
          const blockedResult = `Tool "${tc.name}" is not available in this mode. Only these tools are allowed: ${[...allowedToolNames].join(', ')}.`;
          toolActionLog.push({ tool: tc.name, title: tc.name, status: 'error', detail: 'Blocked: not allowed in this mode' });
          bridge.sendToolAction({ tool: tc.name, status: 'error', title: 'Blocked — not allowed in this mode' });
          resultParts.push(
            new vscode.LanguageModelToolResultPart(
              tc.callId,
              [new vscode.LanguageModelTextPart(blockedResult)],
            ),
          );
          continue;
        }
        const report: ToolReport = {
          start: (title) => bridge.sendToolAction({ tool: tc.name, status: 'start', title }),
          done: (title, detail, subItems) => {
            bridge.sendToolAction({ tool: tc.name, status: 'done', title, detail, subItems });
            toolActionLog.push({ tool: tc.name, title, status: 'done', detail, subItems });
          },
          error: (title, detail) => {
            bridge.sendToolAction({ tool: tc.name, status: 'error', title, detail });
            toolActionLog.push({ tool: tc.name, title, status: 'error', detail });
          },
        };
        let result = await execTool(tc.name, tc.input, report, bridge, tokenSrc.token);
        if (result.length > 5000) {
          result = result.slice(0, 5000) + '\n…(truncated)';
        }
        estimatedTokens += estimateTokens(result);
        resultParts.push(
          new vscode.LanguageModelToolResultPart(
            tc.callId,
            [new vscode.LanguageModelTextPart(result)],
          ),
        );
      }
      messages.push(vscode.LanguageModelChatMessage.User(resultParts));
    }

    return fullText;
  }

  // ── Read-Only Tools Subset (for Ask and Plan modes) ──
  const READ_ONLY_TOOL_NAMES = new Set([
    'read_file', 'list_directory', 'search_workspace', 'grep_search', 'think',
  ]);
  const READ_ONLY_TOOLS = TOOLS.filter(t => READ_ONLY_TOOL_NAMES.has(t.name));

  // ── Message Handler ───────────────────────────────────────────

  type ChatMode = 'agent' | 'ask' | 'plan';

  const seenMessageIds = new Set<string>();
  const MAX_SEEN_IDS = 500;

  async function handleMessage(payload: {
    message: string;
    id: string;
    source?: string;
    mode?: string;
    preset?: string;
    action?: string;
    cliModel?: string;
    terminalKey?: string;
  }) {
    if (payload?.id) {
      if (seenMessageIds.has(payload.id)) {
        logEvent('info', 'chat.duplicate_suppressed', {
          messageId: payload.id,
          source: payload.source,
        });
        return;
      }
      seenMessageIds.add(payload.id);
      if (seenMessageIds.size > MAX_SEEN_IDS) {
        const oldest = seenMessageIds.values().next().value;
        if (oldest) { seenMessageIds.delete(oldest); }
      }
    }

    if (payload.preset === 'copilot-cli') {
      const action = payload.action || '';

      if (action === 'launch') {
        cancelCurrentGeneration('restart-copilot-cli-session');
        await startCopilotCliInteractiveSession(payload);
        return;
      }

      if (action === 'terminal-text') {
        const inputText = payload.message || '';
        if (!inputText) {
          return;
        }
        const userMsg = record('user', inputText, payload.source === 'vscode' ? 'vscode' : 'mobile');
        bridge.sendChatMessage(userMsg);
        const sent = sendInputToCopilotCli(inputText, true);
        if (sent) {
          void pushCliSnapshot('text');
        } else {
          const warn = record('assistant', 'Copilot CLI is not running. Launch Copilot CLI first.', 'vscode');
          bridge.sendChatMessage(warn);
        }
        return;
      }

      if (action === 'terminal-key') {
        const sent = sendTerminalKeyToCopilotCli(payload.terminalKey || '');
        if (!sent) {
          const warn = record('assistant', 'Copilot CLI is not running. Launch Copilot CLI first.', 'vscode');
          bridge.sendChatMessage(warn);
        }
        return;
      }

      const input = (payload.message || '').trim();
      if (!input) {
        return;
      }
      const userMsg = record('user', input, payload.source === 'vscode' ? 'vscode' : 'mobile');
      bridge.sendChatMessage(userMsg);
      const sent = sendInputToCopilotCli(input, true);
      if (sent) {
        void pushCliSnapshot('submit');
      } else {
        const warn = record('assistant', 'Copilot CLI is not running. Launch Copilot CLI first.', 'vscode');
        bridge.sendChatMessage(warn);
      }
      return;
    }

    // Keep only one active run at a time for normal chat mode
    cancelCurrentGeneration('superseded-by-new-prompt');

    const text = payload.message;
    const mode = (payload.mode as ChatMode) || 'agent';
    logger.info(`handleMessage: mode=${mode}, source=${payload.source}, text=${text.slice(0, 80)}`);
    const msgSource = payload.source === 'vscode' ? 'vscode' : 'mobile';
    const userMsg = record('user', text, msgSource);
    bridge.sendChatMessage(userMsg);
    vscode.window.setStatusBarMessage(
      '🤖 ' + text.slice(0, 60) + (text.length > 60 ? '…' : ''), 8000,
    );

    // Removed per-message model list push — only sent on explicit request

    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    const wsName = wsFolder?.name ?? 'workspace';
    const wsPath = wsFolder?.uri.fsPath ?? process.cwd();
    const runId = ++activeRunId;
    let tokenSrc: vscode.CancellationTokenSource | null = null;

    try {
      const model = await pickModel();
      if (runId !== activeRunId) {
        logEvent('info', 'chat.superseded', { runId, activeRunId });
        return;
      }
      if (!model) {
        sendError('No language model available. Sign in to GitHub Copilot.');
        return;
      }

      vscode.window.setStatusBarMessage('🤖 ' + model.name + ' (' + model.family + ') — ' + mode, 5000);

      // ── Select tools and prompt based on mode ─────────────────
      const modeTools = mode === 'agent' ? TOOLS : READ_ONLY_TOOLS;
      const modeToolNames = modeTools.map(t => t.name);

      let systemPrompt: string;
      if (mode === 'ask') {
        // Ask mode: read-only, answer questions, explain code
        systemPrompt = buildFullSystemPrompt({
          modelName: model.name,
          modelFamily: model.family,
          workspaceName: wsName,
          workspacePath: wsPath,
          availableTools: modeToolNames,
          agentMode: false,
        }) + '\n\n' + ASK_AGENT_PROMPT;
      } else if (mode === 'plan') {
        // Plan mode: read-only, create plans, never implement
        systemPrompt = buildFullSystemPrompt({
          modelName: model.name,
          modelFamily: model.family,
          workspaceName: wsName,
          workspacePath: wsPath,
          availableTools: modeToolNames,
          agentMode: false,
        }) + '\n\n' + PLAN_AGENT_PROMPT;
      } else {
        // Agent mode: full system prompt with all tools (default)
        systemPrompt = buildSystemPrompt({
          modelName: model.name,
          modelFamily: model.family,
          workspaceName: wsName,
          workspacePath: wsPath,
          availableTools: modeToolNames,
          agentMode: true,
        }, text);
      }

      const messages: vscode.LanguageModelChatMessage[] = [
        vscode.LanguageModelChatMessage.User(systemPrompt),
      ];

      // ── Conversation history with summarization ──
      // When history is too long, summarize older messages to preserve context
      // while staying within token budget. Modeled after vscode-copilot-chat's
      // SummarizedConversationHistory approach.
      const MAX_HISTORY = 10;
      const HISTORY_CHAR_BUDGET = 16_000; // ~4 K tokens
      const SUMMARIZE_THRESHOLD = 20; // summarize when > 20 history entries

      if (history.length > SUMMARIZE_THRESHOLD) {
        // Summarize older history, keep recent messages intact
        const olderHistory = history.slice(0, -MAX_HISTORY);
        const recentHistory = history.slice(-MAX_HISTORY);

        // Build a summary of the older conversation
        const summaryEntries = olderHistory.map(h => ({
          role: h.role as 'user' | 'assistant',
          content: h.content.slice(0, 500), // truncate each entry for summarization
        }));
        const summaryPromptText = buildSummarizationPrompt(summaryEntries);

        // Inject summary as context
        messages.push(
          vscode.LanguageModelChatMessage.User(
            '[Conversation Summary — earlier context]\n' + summaryPromptText,
          ),
        );

        // Add recent history within budget
        let historyChars = 0;
        const trimmedRecent: typeof recentHistory = [];
        for (let i = recentHistory.length - 1; i >= 0; i--) {
          const entry = recentHistory[i];
          if (historyChars + entry.content.length > HISTORY_CHAR_BUDGET) { break; }
          historyChars += entry.content.length;
          trimmedRecent.unshift(entry);
        }
        for (const h of trimmedRecent) {
          messages.push(
            h.role === 'user'
              ? vscode.LanguageModelChatMessage.User(h.content)
              : vscode.LanguageModelChatMessage.Assistant(h.content),
          );
        }
      } else {
        // Normal history — walk from most recent backwards
        const recent = history.slice(-MAX_HISTORY);
        let historyChars = 0;
        const trimmedRecent: typeof recent = [];
        for (let i = recent.length - 1; i >= 0; i--) {
          const entry = recent[i];
          if (historyChars + entry.content.length > HISTORY_CHAR_BUDGET) { break; }
          historyChars += entry.content.length;
          trimmedRecent.unshift(entry);
        }
        for (const h of trimmedRecent) {
          messages.push(
            h.role === 'user'
              ? vscode.LanguageModelChatMessage.User(h.content)
              : vscode.LanguageModelChatMessage.Assistant(h.content),
          );
        }
      }

      // ── Editing reminder injection (for agent mode complex requests only) ──
      if (mode === 'agent') {
        const requestComplexity = classifyRequestComplexity(text);
        if (requestComplexity === 'complex') {
          messages.push(
            vscode.LanguageModelChatMessage.User('[Editing Reminder]\n' + EDITING_REMINDER),
          );
        }
      }

      if (!messages.some(m => m.content.toString().includes(text))) {
        messages.push(vscode.LanguageModelChatMessage.User(text));
      }

      const toolActionLog: ToolAction[] = [];
      tokenSrc = new vscode.CancellationTokenSource();
      activeTokenSrc = tokenSrc;
      const fullResponse = await runAgentLoop(messages, model, tokenSrc, toolActionLog, modeTools);

      if (tokenSrc.token.isCancellationRequested) {
        logger.info('Prompt cancelled before completion');
        return;
      }

      // Compute per-prompt credit cost based on model tier
      const multiplier = getModelMultiplier(model);
      const creditCost = getCreditPercent(multiplier);

      // Send stream-end with credit info so mobile can display it
      bridge.sendChatStreamEnd({
        timestamp: new Date().toISOString(),
        modelId: model.id,
        modelFamily: model.family,
        modelMultiplier: multiplier,
        creditCost,
      });

      const aiMsg = record('assistant', fullResponse.trim() || '(completed)', 'vscode');
      aiMsg.toolActions = toolActionLog;
      bridge.sendChatMessage(aiMsg);

      logger.info(`Prompt completed: ${multiplier}× model (${creditCost}) using ${model.id}`);
    } catch (e: unknown) {
      if (tokenSrc?.token.isCancellationRequested) {
        logger.info('Prompt cancelled by user request');
        return;
      }
      const m = e instanceof Error ? e.message : String(e);
      logger.error('Agent error: ' + m);
      sendError(m);
    } finally {
      if (runId === activeRunId && activeTokenSrc === tokenSrc) {
        activeTokenSrc = null;
      }
      tokenSrc?.dispose();
    }
  }

  bridge.on('chat:mobile-message', handleMessage);

  bridge.on('local:cancel-current', (payload: { source?: string }) => {
    const cancelled = cancelCurrentGeneration(`requested-by-${payload?.source ?? 'unknown'}`);
    if (!cancelled) {
      logger.info('Cancel request ignored: no active generation');
    }
  });

  bridge.on('chat:request-models', (payload: { preset?: string }) => {
    if (payload?.preset === 'copilot-cli') {
      listCopilotCliModels().then(models => {
        bridge.sendModelList(models, preferredCliModelId);
      }).catch(() => {
        bridge.sendModelList([{ id: preferredCliModelId, name: preferredCliModelId, family: 'copilot-cli' }], preferredCliModelId);
      });
      return;
    }
    listAvailableModels().then(models => {
      bridge.sendModelList(models, preferredModelId);
    }).catch(() => { /* ignore */ });
  });

  logger.info('Agentic AI proxy initialized');
  return { setPreferredModel };
}
