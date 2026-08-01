/**
 * AI Command Bridge — Chat Webview Panel
 *
 * VS Code sidebar webview synced with mobile.
 * Features: model selector, markdown rendering, tool action display,
 * streaming with cursor, code blocks with copy button.
 */

import * as vscode from 'vscode';
import { BridgeClient } from './bridge-client';
import type { ProxyApi } from './chat-participant';

export class ChatWebviewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'ai-bridge.chat';

  private _view?: vscode.WebviewView;
  private readonly _bridge: BridgeClient;
  private readonly _proxy: ProxyApi;
  /** Tracks the current chat mode so we can re-sync it when the webview is rebuilt */
  private _currentMode: 'agent' | 'ask' | 'plan' = 'agent';

  constructor(bridge: BridgeClient, proxy: ProxyApi) {
    this._bridge = bridge;
    this._proxy = proxy;
    this._bindBridgeEvents();
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this._buildHtml();

    // Sync tracked mode when webview is first resolved
    setTimeout(() => this._post({ type: 'mode-sync', mode: this._currentMode }), 100);

    // Re-sync mode when the panel becomes visible again
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this._post({ type: 'mode-sync', mode: this._currentMode });
      }
    });

    // Clear reference when the view is disposed
    webviewView.onDidDispose(() => {
      this._view = undefined;
    });

    webviewView.webview.onDidReceiveMessage((msg) => {
      switch (msg.type) {
        case 'send':
          if (msg.text?.trim()) this._bridge.triggerVSCodeMessage(msg.text.trim(), msg.mode || 'agent');
          break;
        case 'selectModel':
          if (msg.modelId) {
            // Direct function call — bypasses EventEmitter entirely
            this._proxy.setPreferredModel(msg.modelId);
          }
          break;
        case 'requestModels':
          this._bridge.requestModelList();
          break;
        case 'modeChange':
          // Webview user switched mode — sync to mobile and track locally
          if (msg.mode) {
            if (['agent', 'ask', 'plan'].includes(msg.mode)) {
              this._currentMode = msg.mode as 'agent' | 'ask' | 'plan';
            }
            this._bridge.sendModeChange(msg.mode);
          }
          break;
        case 'command-response':
          // User clicked Allow/Deny in the webview
          if (msg.approvalId && msg.decision) {
            this._bridge.emit('local:command-response', {
              approvalId: msg.approvalId,
              decision: msg.decision,
            });
          }
          break;
        case 'cancel-current':
          this._bridge.cancelCurrentTask();
          break;
      }
    });

    // Immediately request model list
    this._bridge.requestModelList();
  }

  private _bindBridgeEvents(): void {
    this._bridge.on('local:chat:message', (payload: {
      id: string; role: string; content: string; timestamp: string; source: string; toolActions?: unknown[];
    }) => { this._post({ type: 'message', payload }); });

    this._bridge.on('local:chat:stream', (payload: { chunk: string; timestamp: string }) => {
      this._post({ type: 'stream', payload });
    });

    this._bridge.on('local:chat:stream-end', () => {
      this._post({ type: 'stream-end' });
    });

    this._bridge.on('local:chat:tool-action', (payload: { tool: string; status: string; title: string; detail?: string; subItems?: Array<{label:string, detail?:string}>; timestamp: string }) => {
      this._post({ type: 'tool-action', payload });
    });

    this._bridge.on('local:chat:command-approval', (payload: { approvalId: string; command: string; description?: string; retry?: boolean }) => {
      this._post({ type: 'command-approval', payload });
    });

    this._bridge.on('local:chat:command-approval-settled', (payload: { approvalId: string; decision: string }) => {
      this._post({ type: 'command-approval-settled', payload });
    });

    this._bridge.on('local:models', (data: { models: Array<{ id: string; name: string; family: string }>; active: string }) => {
      this._post({ type: 'models', data });
    });

    this._bridge.on('state:changed', ({ to }: { from: string; to: string }) => {
      this._post({ type: 'state', state: to });
    });

    this._bridge.on('session:paired', () => {
      this._post({ type: 'state', state: 'paired' });
    });

    this._bridge.on('local:mode-change', (data: { mode: string }) => {
      // Track mode on the TypeScript side so we can re-sync after webview rebuild
      if (['agent', 'ask', 'plan'].includes(data.mode)) {
        this._currentMode = data.mode as 'agent' | 'ask' | 'plan';
      }
      this._post({ type: 'mode-sync', mode: data.mode });
    });

    this._bridge.on('local:cancel-current', () => {
      this._post({ type: 'cancel-current' });
    });
  }

  private _post(data: unknown): void {
    this._view?.webview.postMessage(data);
  }

  private _buildHtml(): string {
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>AI Bridge Chat</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{
  font-family:var(--vscode-font-family,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif);
  font-size:13px;
  background:var(--vscode-sideBar-background,#1e1e1e);
  color:var(--vscode-foreground,#ccc);
  display:flex;flex-direction:column;height:100vh;overflow:hidden
}

/* ── Toolbar ── */
#toolbar{
  display:flex;align-items:center;gap:6px;
  padding:5px 8px;flex-shrink:0;
  border-bottom:1px solid var(--vscode-widget-border,#444);
  background:var(--vscode-editorGroupHeader-tabsBackground,#252526)
}
#statusDot{width:7px;height:7px;border-radius:50%;background:#f44;flex-shrink:0;transition:background .3s}
#statusDot.paired{background:#4caf50}
#statusDot.connected{background:#ffb300}
#statusText{flex:1;font-size:11px;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#modelSelect{
  font-size:11px;padding:2px 4px;
  background:var(--vscode-input-background,#3c3c3c);
  color:var(--vscode-input-foreground,#ccc);
  border:1px solid var(--vscode-input-border,#555);
  border-radius:4px;max-width:130px;cursor:pointer;outline:none
}
#modelSelect:focus{border-color:var(--vscode-focusBorder,#007fd4)}

/* ── Messages ── */
#msgs{flex:1;overflow-y:auto;padding:10px 8px;display:flex;flex-direction:column;gap:10px}
#msgs::-webkit-scrollbar{width:3px}
#msgs::-webkit-scrollbar-thumb{background:#555;border-radius:2px}

.bubble{max-width:95%;border-radius:10px;padding:8px 10px;line-height:1.6;word-break:break-word;font-size:13px}
.bubble.user{
  align-self:flex-end;
  background:var(--vscode-button-background,#0e639c);
  color:var(--vscode-button-foreground,#fff)
}
.bubble.assistant{
  align-self:flex-start;
  background:var(--vscode-editor-inactiveSelectionBackground,#2a2d2e);
  border:1px solid var(--vscode-widget-border,#3e3e3e)
}
.bm{font-size:10px;opacity:.6;margin-bottom:5px;display:flex;justify-content:space-between;gap:8px}

/* markdown */
.md-content p{margin:4px 0}
.md-content p:first-child{margin-top:0}
.md-content p:last-child{margin-bottom:0}
.md-content strong{font-weight:600}
.md-content em{font-style:italic}
.md-content h1,.md-content h2,.md-content h3{font-weight:600;margin:8px 0 4px;line-height:1.3}
.md-content h1{font-size:15px}.md-content h2{font-size:14px}.md-content h3{font-size:13px}
.md-content ul,.md-content ol{padding-left:18px;margin:4px 0}
.md-content li{margin:2px 0}
.md-content a{color:var(--vscode-textLink-foreground,#4ec9b0)}
.md-content code{
  font-family:var(--vscode-editor-font-family,'Courier New',monospace);
  font-size:12px;
  background:rgba(0,0,0,.35);
  padding:1px 5px;border-radius:3px
}
.md-content blockquote{
  border-left:3px solid var(--vscode-widget-border,#555);
  margin:4px 0;padding:2px 8px;opacity:.8
}

/* code blocks */
.code-block{position:relative;margin:6px 0}
.code-block pre{
  background:#0d1117;border:1px solid #30363d;border-radius:6px;
  padding:10px 10px 10px 12px;overflow-x:auto;
  font-family:var(--vscode-editor-font-family,'Courier New',monospace);
  font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all
}
.code-lang{
  position:absolute;top:6px;right:8px;
  font-size:10px;opacity:.5;text-transform:uppercase;letter-spacing:.5px;
  font-family:inherit;pointer-events:none
}

/* ── Tool Action Cards (VS Code-like) ── */
.tool-card{
  display:flex;align-items:flex-start;gap:6px;
  padding:5px 8px;margin:4px 0;
  border-radius:6px;font-size:12px;
  border:1px solid var(--vscode-widget-border,#3e3e3e);
  background:var(--vscode-editor-background,#1e1e1e);
  transition:all .2s
}
.tool-card.running{
  border-color:var(--vscode-progressBar-background,#0e70c0);
  background:rgba(14,112,192,0.07)
}
.tool-card.done{
  border-color:rgba(46,160,67,0.4);background:rgba(46,160,67,0.05);cursor:pointer
}
.tool-card.error{
  border-color:rgba(248,81,73,0.4);background:rgba(248,81,73,0.05);cursor:pointer
}
.tc-icon{flex-shrink:0;font-size:13px;line-height:1.4}
.tc-body{flex:1;min-width:0;overflow:hidden}
.tc-label{
  font-weight:600;color:var(--vscode-descriptionForeground,#8b8b8b);
  font-size:10px;text-transform:uppercase;letter-spacing:.3px;display:block
}
.tc-title{display:block;word-break:break-all;margin-top:1px;font-size:12px}
.tc-status{flex-shrink:0;font-size:12px;line-height:1.4;opacity:.8}
.tc-detail{
  display:none;font-size:11px;margin-top:4px;padding-top:4px;
  border-top:1px solid var(--vscode-widget-border,#333);
  white-space:pre-wrap;max-height:100px;overflow-y:auto;
  opacity:.7;font-family:var(--vscode-editor-font-family,'Courier New',monospace)
}
.tool-card.expanded .tc-detail{display:block}

/* tool actions container in message bubbles */
.tool-actions{margin-bottom:6px}

/* ── Thinking Indicator ── */
.thinking{
  font-size:12px;padding:6px 0;opacity:.6;
  display:flex;align-items:center;gap:6px
}
.thinking-dots{display:flex;gap:3px;align-items:center}
.thinking-dots span{
  display:inline-block;width:5px;height:5px;border-radius:50%;
  background:var(--vscode-foreground,#ccc);
  animation:pulse 1.4s infinite
}
.thinking-dots span:nth-child(2){animation-delay:.2s}
.thinking-dots span:nth-child(3){animation-delay:.4s}
@keyframes pulse{0%,80%,100%{opacity:.25;transform:scale(.8)}40%{opacity:1;transform:scale(1)}}

/* ── Streaming Area ── */
#streaming{
  align-self:flex-start;
  background:var(--vscode-editor-inactiveSelectionBackground,#2a2d2e);
  border:1px solid var(--vscode-widget-border,#3e3e3e);
  border-radius:10px;padding:8px 10px;max-width:95%;
  line-height:1.6;word-break:break-word;display:none
}
#streaming.on{display:block}
.s-seg{white-space:pre-wrap;font-size:13px}
.cur{display:inline-block;width:7px;height:13px;background:var(--vscode-foreground,#ccc);
  vertical-align:bottom;margin-left:1px;animation:bl .7s step-end infinite}
@keyframes bl{50%{opacity:0}}

/* empty */
#empty{display:flex;flex-direction:column;align-items:center;justify-content:center;
  text-align:center;padding:24px;opacity:.45;flex:1}
#empty .ic{font-size:36px;margin-bottom:12px}
#empty p{font-size:12px;line-height:1.7}

/* tool cards tweaks */
.think-card{
  border-left: 3px solid var(--vscode-descriptionForeground,#8b8b8b);
  background: var(--vscode-editor-background,#1e1e1e);
  opacity: 0.85;
}
.think-card .tc-icon{ font-size: 11px; }
.think-card .tc-title{ font-size: 11px; font-style: italic; }

/* input */
#inp{
  padding:8px;flex-shrink:0;
  border-top:1px solid var(--vscode-widget-border,#444);
  background:var(--vscode-sideBar-background,#1e1e1e);
  display:flex;flex-direction:column;gap:6px
}
.inp-box{
  display:flex;flex-direction:column;
  border-radius:12px;
  border:1px solid var(--vscode-input-border,#555);
  background:var(--vscode-input-background,#3c3c3c);
  padding:2px;
}
.inp-box:focus-within{border-color:var(--vscode-focusBorder,#007fd4)}
#txt{
  flex:1;padding:8px 10px;border:none;background:transparent;
  color:var(--vscode-input-foreground,#ccc);
  font-size:13px;font-family:inherit;outline:none;
  resize:none;line-height:1.4;max-height:96px;overflow-y:auto
}
#txt::placeholder{opacity:.45}
.inp-footer{
  display:flex;justify-content:space-between;align-items:center;
  padding:4px 6px;
}
#sendBtn{
  width:28px;height:28px;border-radius:6px;border:none;
  background:transparent;
  color:var(--vscode-foreground,#ccc);
  font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;
  transition:opacity .2s;opacity:0.8;
}
#sendBtn:disabled{opacity:.3;cursor:default}
#sendBtn:not(:disabled):hover{opacity:1;background:var(--vscode-toolbar-hoverBackground,rgba(90,93,94,0.31))}
#stopBtn{
  width:28px;height:28px;border-radius:50%;border:2px solid var(--vscode-button-foreground,#fff);
  background:transparent;
  display:none;align-items:center;justify-content:center;
  cursor:pointer;transition:opacity .2s;opacity:0.95;
}
#stopBtn .stop-square {
  width:10px;height:10px;background:var(--vscode-button-foreground,#fff);border-radius:1px;
}
#stopBtn:disabled{opacity:.4;cursor:default}
#stopBtn:not(:disabled):hover{opacity:1;background:rgba(255,255,255,.08)}

/* ── Mode Selector Pills ── */
.mode-row{
  display:flex;gap:4px;padding:2px 2px 6px;
}
.mode-pill{
  padding:3px 10px;border-radius:10px;border:1px solid var(--vscode-widget-border,#3e3e3e);
  background:var(--vscode-editor-background,#1e1e1e);color:var(--vscode-descriptionForeground,#8b8b8b);
  font-size:11px;cursor:pointer;transition:all .15s;font-family:inherit;
  display:flex;align-items:center;gap:3px;outline:none;
}
.mode-pill:hover{background:var(--vscode-toolbar-hoverBackground,rgba(90,93,94,0.31))}
.mode-pill.active{
  background:var(--vscode-button-background,#0e639c);
  color:var(--vscode-button-foreground,#fff);
  border-color:var(--vscode-button-background,#0e639c);
  font-weight:600;
  box-shadow:0 0 0 1px var(--vscode-button-background,#0e639c);
}

/* ── Todo List (Claude UI Style) ── */
.todo-list{
  margin:10px 0;background:var(--vscode-editor-background,#1e1e1e);
  border:1px solid var(--vscode-widget-border,#3e3e3e);
  border-radius:8px;padding:8px 12px;
}
.todo-list-header{
  font-weight:600;font-size:13px;margin-bottom:8px;color:var(--vscode-foreground,#ccc);
}
.todo-item{
  display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px;
}
.todo-icon{
  width:16px;height:16px;border-radius:50%;border:2px solid var(--vscode-descriptionForeground,#8b8b8b);
  display:flex;align-items:center;justify-content:center;flex-shrink:0;
}
.todo-item.done .todo-icon{
  background:var(--vscode-testing-iconPassed,#73c991);
  border-color:var(--vscode-testing-iconPassed,#73c991);
}
.todo-item.done .todo-icon::after{
  content:'✓';color:#fff;font-size:10px;font-weight:bold;
}
.todo-item.running .todo-icon{
  border-color:var(--vscode-progressBar-background,#0e70c0);
  border-left-color:transparent;
  animation:spin 1s linear infinite;
}
@keyframes spin { 100% { transform:rotate(360deg); } }
.todo-label{color:var(--vscode-foreground,#ccc);}
.todo-item.done .todo-label{color:var(--vscode-descriptionForeground,#8b8b8b);text-decoration:line-through;}

/* ── Command Approval Banner ── */
.approval-banner{
  background:var(--vscode-editorWarning-foreground,#cca700)10;
  border:1px solid var(--vscode-editorWarning-foreground,#cca700);
  border-radius:8px;padding:10px 12px;margin:6px 0;
  animation:fadeIn .3s ease-out
}
.approval-banner .ab-title{
  font-size:12px;font-weight:600;color:var(--vscode-editorWarning-foreground,#cca700);
  margin-bottom:6px;display:flex;align-items:center;gap:6px
}
.approval-banner .ab-cmd{
  font-family:var(--vscode-editor-font-family,monospace);
  font-size:12px;background:var(--vscode-textCodeBlock-background,#1e1e1e);
  padding:6px 8px;border-radius:4px;margin-bottom:8px;word-break:break-all;
  color:var(--vscode-foreground,#ccc)
}
.approval-banner .ab-desc{
  font-size:11px;color:var(--vscode-descriptionForeground,#999);margin-bottom:8px
}
.approval-banner .ab-btns{display:flex;gap:8px}
.approval-banner .ab-btn{
  padding:5px 16px;border-radius:4px;border:none;font-size:12px;font-weight:600;
  cursor:pointer;transition:opacity .2s
}
.approval-banner .ab-btn:hover{opacity:.85}
.ab-allow{
  background:var(--vscode-button-background,#0e639c);
  color:var(--vscode-button-foreground,#fff)
}
.ab-deny{
  background:var(--vscode-button-secondaryBackground,#3a3d41);
  color:var(--vscode-button-secondaryForeground,#ccc)
}
@keyframes fadeIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}
</style>
</head>
<body>

<div id="toolbar">
  <span id="statusDot"></span>
  <span id="statusText">Disconnected</span>
</div>

<div id="msgs">
  <div id="empty">
    <div class="ic">AI</div>
    <p>Ask anything. I can create files,<br>run commands, and browse your workspace.<br>Messages sync to your phone.</p>
  </div>
</div>
<div id="streaming">
  <div class="bm"><span>🤖 AI</span><span id="s-time"></span></div>
  <div id="s-body"></div><span class="cur"></span>
</div>

<div id="inp">
  <div class="mode-row">
    <button class="mode-pill active" data-mode="agent">Agent</button>
    <button class="mode-pill" data-mode="ask">Ask</button>
    <button class="mode-pill" data-mode="plan">Plan</button>
  </div>
  <div class="inp-box">
    <textarea id="txt" rows="1" placeholder="Ask the AI…" disabled></textarea>
    <div class="inp-footer">
      <select id="modelSelect" title="Select AI model" style="background:transparent; border:none; color:var(--vscode-input-foreground); font-size:11px; cursor:pointer;">
        <option value="">Loading models…</option>
      </select>
      <button id="sendBtn" disabled title="Send Message">↑</button>
      <button id="stopBtn" disabled title="Stop Current Task">
        <div class="stop-square"></div>
      </button>
    </div>
  </div>
</div>

<script>
const vsc = acquireVsCodeApi();
const msgsEl = document.getElementById('msgs');
const emptyEl = document.getElementById('empty');
const streamEl = document.getElementById('streaming');
const sBody = document.getElementById('s-body');
const sTime = document.getElementById('s-time');
const txtEl = document.getElementById('txt');
const sendBtn = document.getElementById('sendBtn');
const stopBtn = document.getElementById('stopBtn');
const sDot = document.getElementById('statusDot');
const sTxt = document.getElementById('statusText');
const modelSel = document.getElementById('modelSelect');
let streamBuf = '';
let sLive = null;
let thinkingEl = null;
let streamToolCards = [];
let currentMode = 'agent';
let isGenerating = false;
let isPaired = false;

function updateComposerState() {
  const text = txtEl.value.trim();
  sendBtn.style.display = isGenerating ? 'none' : 'flex';
  stopBtn.style.display = isGenerating ? 'flex' : 'none';
  sendBtn.disabled = !isPaired || !text;
  stopBtn.disabled = !isPaired;
}

function setGenerating(next) {
  isGenerating = !!next;
  if (isPaired) {
    txtEl.placeholder = isGenerating ? 'AI is working…' : (modeHints[currentMode] || 'Ask the AI…');
  }
  updateComposerState();
}

// ── Mode Selector ───────────────────────────────────────────
const modePills = document.querySelectorAll('.mode-pill');
const modeHints = { agent: 'Ask the AI…', ask: 'Ask a question (read-only)…', plan: 'Describe what to plan…' };
function switchMode(newMode, broadcast) {
  if (newMode === currentMode) return;
  currentMode = newMode;
  modePills.forEach(b => b.classList.toggle('active', b.dataset.mode === newMode));
  if (!txtEl.disabled) {
    txtEl.placeholder = isGenerating ? 'AI is working…' : (modeHints[currentMode] || 'Ask the AI…');
  }
  if (broadcast) { vsc.postMessage({ type: 'modeChange', mode: newMode }); }
}
modePills.forEach(btn => {
  btn.addEventListener('click', () => switchMode(btn.dataset.mode, true));
});

// ── Tool card helpers ───────────────────────────────────────
const TOOL_ICONS = {create_file:'FILE',edit_file:'EDIT',run_command:'RUN',read_file:'READ',list_directory:'LIST',create_directory:'DIR',think:'✓',manage_todo_list:'📝'};
function esc(s) { return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function renderToolCard(ta, inMessage) {
  if (ta.tool === 'manage_todo_list' && ta.status === 'done') {
    let itemsHtml = '';
    const tasks = ta.subItems || [];
    for (const t of tasks) {
      const isDone = t.detail === 'done';
      const isRunning = t.detail === 'running';
      const cls = isDone ? 'done' : (isRunning ? 'running' : 'pending');
      itemsHtml += '<div class="todo-item ' + cls + '"><div class="todo-icon"></div><div class="todo-label">' + esc(t.label) + '</div></div>';
    }
    return '<div class="todo-list"><div class="todo-list-header">' + esc(ta.title || 'Tasks') + '</div>' + itemsHtml + '</div>';
  }

  const icon = TOOL_ICONS[ta.tool] || '🔧';
  const stsCls = ta.status === 'done' ? 'done' : (ta.status === 'error' ? 'error' : 'running');
  const stsIcon = ta.status === 'done' ? '✓' : (ta.status === 'error' ? '✗' : '⏳');
  const detailHtml = ta.detail ? '<div class="tc-detail">' + esc(ta.detail) + '</div>' : '';
  const isThink = ta.tool === 'think';
  const labelText = isThink ? '' : '<span class="tc-label">' + esc(ta.tool.replace(/_/g,' ')) + '</span>';
  
  return '<div class="tool-card ' + stsCls + (isThink ? ' think-card' : '') + '">' +
    '<span class="tc-icon">' + icon + '</span>' +
    '<div class="tc-body">' + labelText +
    '<span class="tc-title">' + esc(ta.title) + '</span>' +
    detailHtml + '</div>' +
    '<span class="tc-status">' + stsIcon + '</span></div>';
}

// ── Simple Markdown renderer ────────────────────────────────
function mdToHtml(text) {
  const blocks = [];
  let t = text.replace(/\\\`\\\`\\\`(\\w*)\\n?([\\s\\S]*?)\\\`\\\`\\\`/g, (_, lang, code) => {
    const idx = blocks.length;
    blocks.push({ lang: lang || '', code: code.trim() });
    return '\\x00CODE' + idx + '\\x00';
  });

  function processInline(s) {
    return esc(s)
      .replace(/\\*\\*(.+?)\\*\\*/g, '<strong>$1</strong>')
      .replace(/\\*(.+?)\\*/g, '<em>$1</em>')
      .replace(/\\\`([^\\\`]+)\\\`/g, '<code>$1</code>')
      .replace(/\\[(.+?)\\]\\((.+?)\\)/g, '<a href="$2">$1</a>');
  }

  const lines = t.split('\\n');
  const out = [];
  let inList = false;
  let listType = '';

  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];

    if (l.includes('\\x00CODE')) {
      if (inList) { out.push(listType === 'ul' ? '</ul>' : '</ol>'); inList = false; }
      l = l.replace(/\\x00CODE(\\d+)\\x00/g, (_, idx) => {
        const b = blocks[parseInt(idx)];
        return '<div class="code-block"><span class="code-lang">' + esc(b.lang) + '</span><pre><code>' + esc(b.code) + '</code></pre></div>';
      });
      out.push(l);
      continue;
    }

    const h3 = l.match(/^###\\s+(.*)/); if (h3) { out.push('<h3>' + processInline(h3[1]) + '</h3>'); continue; }
    const h2 = l.match(/^##\\s+(.*)/);  if (h2) { out.push('<h2>' + processInline(h2[1]) + '</h2>'); continue; }
    const h1 = l.match(/^#\\s+(.*)/);   if (h1) { out.push('<h1>' + processInline(h1[1]) + '</h1>'); continue; }

    const bq = l.match(/^>\\s?(.*)/);
    if (bq) { out.push('<blockquote>' + processInline(bq[1]) + '</blockquote>'); continue; }

    const ul = l.match(/^[-*+]\\s+(.*)/);
    if (ul) {
      if (!inList || listType !== 'ul') { if (inList) out.push('</ol>'); out.push('<ul>'); inList = true; listType = 'ul'; }
      out.push('<li>' + processInline(ul[1]) + '</li>');
      continue;
    }

    const ol = l.match(/^\\d+\\.\\s+(.*)/);
    if (ol) {
      if (!inList || listType !== 'ol') { if (inList) out.push('</ul>'); out.push('<ol>'); inList = true; listType = 'ol'; }
      out.push('<li>' + processInline(ol[1]) + '</li>');
      continue;
    }

    if (inList) { out.push(listType === 'ul' ? '</ul>' : '</ol>'); inList = false; }
    if (l.trim() === '') { out.push('<p></p>'); continue; }
    out.push('<p>' + processInline(l) + '</p>');
  }

  if (inList) out.push(listType === 'ul' ? '</ul>' : '</ol>');
  return out.join('');
}

function timeStr(iso) {
  try { return new Date(iso).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}); } catch { return ''; }
}

// ── Status ──────────────────────────────────────────────────
function setStatus(state) {
  sDot.className = state;
  const map = {
    paired: '📱 Mobile paired — synced',
    connected: '⏳ Waiting for mobile to pair…',
    connecting: '🔄 Connecting…',
  };
  sTxt.textContent = map[state] || 'Disconnected — connect via Command Palette';
  isPaired = state === 'paired';
  txtEl.disabled = !isPaired;
  txtEl.placeholder = isPaired
    ? (isGenerating ? 'AI is working…' : (modeHints[currentMode] || 'Ask the AI…'))
    : 'Pair mobile to chat…';
  updateComposerState();
}

// ── Models ──────────────────────────────────────────────────
// ── Model Tier Detection (matches real Copilot billing 2026-03) ──
function getModelTierLabel(id, family) {
  const combined = ((id||'') + ' ' + (family||'')).toLowerCase();
  if (combined.includes('gpt-4.1') || (combined.includes('gpt-4o') && !combined.includes('mini')) ||
      combined.includes('gpt-5-mini') || combined.includes('raptor-mini'))
    return { mult: '0×', label: 'free', cls: 'tier-free' };
  if (combined.includes('haiku') || combined.includes('flash') ||
      combined.includes('codex-mini') || combined.includes('grok-code-fast'))
    return { mult: '0.33×', label: 'budget', cls: 'tier-budget' };
  if (combined.includes('opus'))
    return { mult: '3×', label: 'premium', cls: 'tier-premium' };
  return { mult: '1×', label: 'standard', cls: 'tier-standard' };
}

function populateModels(models, active) {
  modelSel.innerHTML = '';
  if (!models.length) {
    modelSel.innerHTML = '<option value="">No models</option>';
    return;
  }
  models.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m.id;
    const tier = getModelTierLabel(m.id, m.family);
    opt.textContent = m.name + ' [' + tier.mult + ']';
    if (m.id === active) opt.selected = true;
    modelSel.appendChild(opt);
  });
}
modelSel.addEventListener('change', () => {
  if (modelSel.value) vsc.postMessage({ type: 'selectModel', modelId: modelSel.value });
});

// ── Streaming (VS Code-like with thinking + tool cards) ─────
function startStreamIfNeeded() {
  if (!streamEl.classList.contains('on')) {
    streamEl.classList.add('on');
    sBody.innerHTML = '';
    streamBuf = '';
    sLive = null;
    streamToolCards = [];
    sTime.textContent = timeStr(new Date().toISOString());
    // Show thinking indicator
    thinkingEl = document.createElement('div');
    thinkingEl.className = 'thinking';
    thinkingEl.innerHTML = '<div class="thinking-dots"><span></span><span></span><span></span></div> AI is thinking...';
    sBody.appendChild(thinkingEl);
  }
}

function hideThinking() {
  if (thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
}

function ensureLive() {
  if (!sLive || !sBody.contains(sLive)) {
    sLive = document.createElement('div');
    sLive.className = 's-seg md-content';
    sBody.appendChild(sLive);
  }
}

function onStream(chunk) {
  setGenerating(true);
  startStreamIfNeeded();
  hideThinking();
  ensureLive();
  streamBuf += chunk;
  sLive.innerHTML = mdToHtml(streamBuf);
  scrollBot();
}

function onToolAction(data) {
  setGenerating(true);
  startStreamIfNeeded();
  hideThinking();

  if (data.status === 'start') {
    // Freeze current live text segment, start fresh after this card
    if (sLive && streamBuf.trim()) {
      sLive = null;
      streamBuf = '';
    }
    const card = document.createElement('div');
    if (data.tool === 'manage_todo_list') {
      const wrapper = document.createElement('div');
      wrapper.innerHTML = renderToolCard(data, false);
      card.replaceWith(wrapper.firstElementChild);
      sBody.appendChild(wrapper.firstElementChild);
      streamToolCards.push(wrapper.firstElementChild);
    } else {
      card.className = 'tool-card running' + (data.tool === 'think' ? ' think-card' : '');
      const labelText = data.tool === 'think' ? '' : '<span class="tc-label">' + esc(data.tool.replace(/_/g,' ')) + '</span>';
      card.innerHTML =
        '<span class="tc-icon">' + (TOOL_ICONS[data.tool] || 'TOOL') + '</span>' +
        '<div class="tc-body">' + labelText +
        '<span class="tc-title">' + esc(data.title || '') + '</span>' +
        '</div>' +
        '<span class="tc-status">•</span>';
      sBody.appendChild(card);
      streamToolCards.push(card);
    }
  } else {
    // Update the last running card
    const card = streamToolCards[streamToolCards.length - 1];
    if (card && (card.classList.contains('running') || data.tool === 'manage_todo_list')) {
      if (data.tool === 'manage_todo_list') {
         const wrapper = document.createElement('div');
         wrapper.innerHTML = renderToolCard(data, false);
         card.replaceWith(wrapper.firstElementChild);
         streamToolCards[streamToolCards.length - 1] = wrapper.firstElementChild;
      } else {
        card.className = 'tool-card ' + (data.status === 'done' ? 'done' : 'error') + (data.tool === 'think' ? ' think-card' : '');
        card.querySelector('.tc-status').textContent = data.status === 'done' ? '✓' : '✗';
        if (data.detail) {
          const d = document.createElement('div');
          d.className = 'tc-detail';
          d.textContent = data.detail;
          card.querySelector('.tc-body').appendChild(d);
          card.onclick = () => card.classList.toggle('expanded');
        }
      }
    }
  }
  scrollBot();
}

function onCommandApproval(data) {
  startStreamIfNeeded();
  hideThinking();

  // If this is a retry, don't create a duplicate banner — just keep existing one
  const existing = sBody.querySelector('.approval-banner[data-approval="' + data.approvalId + '"]');
  if (existing) return;

  // Remove any previous approval banner (different command)
  const old = sBody.querySelector('.approval-banner');
  if (old) old.remove();

  const banner = document.createElement('div');
  banner.className = 'approval-banner';
  banner.dataset.approval = data.approvalId;
  banner.innerHTML =
    '<div class="ab-title">⚠ AI wants to run a command</div>' +
    '<div class="ab-cmd">' + esc(data.command) + '</div>' +
    (data.description ? '<div class="ab-desc">' + esc(data.description) + '</div>' : '') +
    '<div class="ab-btns">' +
    '<button class="ab-btn ab-allow" data-id="' + esc(data.approvalId) + '">Allow</button>' +
    '<button class="ab-btn ab-deny" data-id="' + esc(data.approvalId) + '">Deny</button>' +
    '</div>';

  banner.querySelector('.ab-allow').onclick = () => {
    vsc.postMessage({ type: 'command-response', approvalId: data.approvalId, decision: 'allow' });
    banner.innerHTML = '<div class="ab-title" style="color:var(--vscode-testing-iconPassed,#73c991)">Command allowed</div><div class="ab-cmd">' + esc(data.command) + '</div>';
  };
  banner.querySelector('.ab-deny').onclick = () => {
    vsc.postMessage({ type: 'command-response', approvalId: data.approvalId, decision: 'deny' });
    banner.innerHTML = '<div class="ab-title" style="color:var(--vscode-errorForeground,#f48771)">Command denied</div><div class="ab-cmd">' + esc(data.command) + '</div>';
  };

  sBody.appendChild(banner);
  scrollBot();
}

function onApprovalSettled(data) {
  const banner = sBody.querySelector('.approval-banner[data-approval="' + data.approvalId + '"]');
  if (banner) {
    const color = data.decision === 'allow'
      ? 'var(--vscode-testing-iconPassed,#73c991)'
      : 'var(--vscode-errorForeground,#f48771)';
    const label = data.decision === 'allow' ? 'Command allowed (mobile)' : 'Command denied (mobile)';
    banner.innerHTML = '<div class="ab-title" style="color:' + color + '">' + label + '</div>';
    setTimeout(() => banner.remove(), 2000);
  }
}

function onStreamEnd() {
  setGenerating(false);
  streamEl.classList.remove('on');
  sBody.innerHTML = '';
  streamBuf = '';
  sLive = null;
  thinkingEl = null;
  streamToolCards = [];
}

// ── Add message ─────────────────────────────────────────────
function addMsg(payload) {
  emptyEl.style.display = 'none';
  const isUser = payload.role === 'user';
  const div = document.createElement('div');
  div.className = 'bubble ' + (isUser ? 'user' : 'assistant');
  div.dataset.id = payload.id;
  const src = payload.source === 'mobile' ? 'You' : (isUser ? 'You' : 'AI');

  let inner = '<div class="bm"><span>' + src + '</span><span>' + timeStr(payload.timestamp) + '</span></div>';

  if (isUser) {
    inner += '<span>' + esc(payload.content) + '</span>';
  } else {
    // Render tool action cards
    if (payload.toolActions && payload.toolActions.length) {
      inner += '<div class="tool-actions">';
      for (const ta of payload.toolActions) {
        inner += renderToolCard(ta, true);
      }
      inner += '</div>';
    }
    // Render text content
    if (payload.content && payload.content.trim()) {
      inner += '<div class="md-content">' + mdToHtml(payload.content) + '</div>';
    }
  }

  div.innerHTML = inner;

  // Make tool cards with detail expandable
  div.querySelectorAll('.tool-card').forEach(card => {
    const detail = card.querySelector('.tc-detail');
    if (detail) {
      card.style.cursor = 'pointer';
      card.onclick = () => card.classList.toggle('expanded');
    }
  });

  msgsEl.appendChild(div);
  scrollBot();
}

function scrollBot() {
  requestAnimationFrame(() => { msgsEl.scrollTop = msgsEl.scrollHeight; });
}

// ── Messages from extension ──────────────────────────────────
window.addEventListener('message', e => {
  const msg = e.data; if (!msg) return;
  if (msg.type === 'message') {
    onStreamEnd();
    addMsg(msg.payload);
    setGenerating(msg.payload?.role === 'user');
  }
  else if (msg.type === 'stream') { onStream(msg.payload.chunk); }
  else if (msg.type === 'stream-end') { onStreamEnd(); }
  else if (msg.type === 'tool-action') { onToolAction(msg.payload); }
  else if (msg.type === 'command-approval') { onCommandApproval(msg.payload); }
  else if (msg.type === 'command-approval-settled') { onApprovalSettled(msg.payload); }
  else if (msg.type === 'state') { setStatus(msg.state); }
  else if (msg.type === 'models') { populateModels(msg.data.models, msg.data.active); }
  else if (msg.type === 'mode-sync') { switchMode(msg.mode, false); }
  else if (msg.type === 'cancel-current') { onStreamEnd(); }
});

// ── Send ─────────────────────────────────────────────────────
function send() {
  if (isGenerating) return;
  const t = txtEl.value.trim();
  if (!t || txtEl.disabled) return;
  setGenerating(true);
  vsc.postMessage({ type: 'send', text: t, mode: currentMode });
  txtEl.value = '';
  resize();
  updateComposerState();
}
sendBtn.addEventListener('click', send);
stopBtn.addEventListener('click', () => {
  vsc.postMessage({ type: 'cancel-current' });
  onStreamEnd();
});
txtEl.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
function resize() {
  txtEl.style.height = 'auto';
  txtEl.style.height = Math.min(txtEl.scrollHeight, 96) + 'px';
}
txtEl.addEventListener('input', () => { resize(); updateComposerState(); });

// ── Init ─────────────────────────────────────────────────────
setStatus('disconnected');
vsc.postMessage({ type: 'requestModels' });
</script>
</body>
</html>`;
  }
}
