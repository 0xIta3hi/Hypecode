/**
 * AI Command Bridge Mobile — Copilot CLI Chat Screen
 *
 * Terminal-style interface for GitHub Copilot CLI with live streaming output.
 * Maintains a virtual terminal buffer for proper TUI rendering on mobile.
 *
 * Features:
 * - Live streaming terminal output in a dark terminal view
 * - Virtual terminal buffer that handles cursor movement, screen clearing
 * - Control keys for terminal navigation (arrows, enter, esc, etc.)
 * - Clean, readable output without ANSI artifacts
 * - Chat-style input bar at the bottom
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService, ConnectionState } from '../services/bridge';
import { HeaderBar } from './_layout';
import { COLORS } from '../constants/theme';

// ─── Control Keys for CLI ─────────────────────────────────────

const CONTROL_KEYS = [
  { key: 'up', label: '↑' },
  { key: 'down', label: '↓' },
  { key: 'left', label: '←' },
  { key: 'right', label: '→' },
  { key: 'enter', label: '⏎' },
  { key: 'tab', label: 'Tab' },
  { key: 'shift+tab', label: '⇧Tab' },
  { key: 'escape', label: 'Esc' },
  { key: 'ctrl+c', label: '^C' },
  { key: 'y', label: 'Y' },
  { key: 'n', label: 'N' },
];

// ─── Terminal Color Palette ──────────────────────────────────
const TERM = {
  bg: '#0d1117',
  fg: '#e6edf3',
  dimFg: '#8b949e',
  cursorBg: '#58a6ff',
  selectionBg: 'rgba(88,166,255,0.15)',
  scrollbarBg: 'rgba(255,255,255,0.08)',
  inputBg: '#161b22',
  inputBorder: '#30363d',
  inputFg: '#e6edf3',
  placeholderFg: '#484f58',
  buttonBg: '#238636',
  buttonFg: '#ffffff',
  statusBarBg: '#010409',
  headerBg: '#161b22',
  controlKeyBg: '#21262d',
  controlKeyBorder: '#30363d',
  controlKeyFg: '#c9d1d9',
  accentBlue: '#58a6ff',
  accentGreen: '#3fb950',
  errorRed: '#f85149',
  warningYellow: '#d29922',
};

// ─── Virtual Terminal Buffer ─────────────────────────────────
// Simulates a terminal screen buffer to properly handle TUI output

class TerminalBuffer {
  constructor(cols = 120, rows = 50) {
    this.cols = cols;
    this.rows = rows;
    this.lines = [];
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.scrollback = [];
    this.maxScrollback = 1000;
  }

  /**
   * Process raw terminal data and update the buffer
   */
  write(data) {
    let i = 0;
    while (i < data.length) {
      const ch = data[i];

      // ESC sequence
      if (ch === '\x1b') {
        i = this._handleEscape(data, i);
        continue;
      }

      // OSC sequences that start without ESC (terminal responses)
      if (ch === ']' && i + 1 < data.length && /\d/.test(data[i + 1])) {
        // Skip until BEL, ST, or backslash
        let j = i + 1;
        while (j < data.length && data[j] !== '\x07' && data[j] !== '\\' && data[j] !== '\n') {
          j++;
        }
        i = j + 1;
        continue;
      }

      // Carriage return
      if (ch === '\r') {
        this.cursorCol = 0;
        i++;
        continue;
      }

      // Newline
      if (ch === '\n') {
        this._newline();
        i++;
        continue;
      }

      // Backspace
      if (ch === '\x08') {
        if (this.cursorCol > 0) this.cursorCol--;
        i++;
        continue;
      }

      // Bell
      if (ch === '\x07') {
        i++;
        continue;
      }

      // Tab
      if (ch === '\t') {
        const nextTab = Math.min(this.cursorCol + (8 - (this.cursorCol % 8)), this.cols - 1);
        while (this.cursorCol < nextTab) {
          this._ensureLine(this.cursorRow);
          this._setChar(this.cursorRow, this.cursorCol, ' ');
          this.cursorCol++;
        }
        i++;
        continue;
      }

      // Other control characters - skip
      if (ch.charCodeAt(0) < 32) {
        i++;
        continue;
      }

      // Regular character
      this._ensureLine(this.cursorRow);
      this._setChar(this.cursorRow, this.cursorCol, ch);
      this.cursorCol++;

      // Line wrap
      if (this.cursorCol >= this.cols) {
        this.cursorCol = 0;
        this._newline();
      }

      i++;
    }
  }

  _handleEscape(data, i) {
    if (i + 1 >= data.length) return i + 1;

    const next = data[i + 1];

    // CSI sequence: ESC [
    if (next === '[') {
      return this._handleCSI(data, i + 2);
    }

    // OSC sequence: ESC ]
    if (next === ']') {
      let j = i + 2;
      while (j < data.length && data[j] !== '\x07' && !(data[j] === '\x1b' && j + 1 < data.length && data[j + 1] === '\\')) {
        j++;
      }
      if (j < data.length && data[j] === '\x07') return j + 1;
      if (j + 1 < data.length && data[j] === '\x1b' && data[j + 1] === '\\') return j + 2;
      return j + 1;
    }

    // DCS sequence: ESC P
    if (next === 'P') {
      let j = i + 2;
      while (j < data.length && !(data[j] === '\x1b' && j + 1 < data.length && data[j + 1] === '\\')) {
        j++;
      }
      return Math.min(j + 2, data.length);
    }

    // Character set: ESC ( or ESC )
    if (next === '(' || next === ')') {
      return i + 3; // ESC ( X
    }

    // Simple escape sequences
    if ('78DMEHc=<>'.includes(next)) {
      if (next === 'D') {
        // Index - move down one line
        this._newline();
      } else if (next === 'M') {
        // Reverse index - move up one line
        if (this.cursorRow > 0) this.cursorRow--;
      } else if (next === 'E') {
        // Next line
        this.cursorCol = 0;
        this._newline();
      }
      return i + 2;
    }

    return i + 2;
  }

  _handleCSI(data, start) {
    let params = '';
    let i = start;

    // Check for private mode marker
    let isPrivate = false;
    if (i < data.length && data[i] === '?') {
      isPrivate = true;
      i++;
    }

    // Collect params
    while (i < data.length && ((data[i] >= '0' && data[i] <= '9') || data[i] === ';' || data[i] === ' ')) {
      params += data[i];
      i++;
    }

    if (i >= data.length) return i;

    const cmd = data[i];
    const parts = params.split(';').map(p => parseInt(p) || 0);

    switch (cmd) {
      case 'A': // Cursor Up
        this.cursorRow = Math.max(0, this.cursorRow - (parts[0] || 1));
        break;
      case 'B': // Cursor Down
        this.cursorRow += (parts[0] || 1);
        this._ensureLine(this.cursorRow);
        break;
      case 'C': // Cursor Forward
        this.cursorCol = Math.min(this.cols - 1, this.cursorCol + (parts[0] || 1));
        break;
      case 'D': // Cursor Back
        this.cursorCol = Math.max(0, this.cursorCol - (parts[0] || 1));
        break;
      case 'E': // Cursor Next Line
        this.cursorCol = 0;
        this.cursorRow += (parts[0] || 1);
        break;
      case 'F': // Cursor Previous Line
        this.cursorCol = 0;
        this.cursorRow = Math.max(0, this.cursorRow - (parts[0] || 1));
        break;
      case 'G': // Cursor Horizontal Absolute
        this.cursorCol = Math.max(0, (parts[0] || 1) - 1);
        break;
      case 'H': // Cursor Position
      case 'f':
        this.cursorRow = Math.max(0, (parts[0] || 1) - 1);
        this.cursorCol = Math.max(0, (parts[1] || 1) - 1);
        this._ensureLine(this.cursorRow);
        break;
      case 'J': // Erase in Display
        this._eraseDisplay(parts[0] || 0);
        break;
      case 'K': // Erase in Line
        this._eraseLine(parts[0] || 0);
        break;
      case 'L': // Insert Lines
        {
          const count = parts[0] || 1;
          for (let c = 0; c < count; c++) {
            this.lines.splice(this.cursorRow, 0, '');
          }
        }
        break;
      case 'M': // Delete Lines
        {
          const count = parts[0] || 1;
          this.lines.splice(this.cursorRow, count);
        }
        break;
      case 'S': // Scroll Up
        {
          const count = parts[0] || 1;
          for (let c = 0; c < count; c++) {
            if (this.lines.length > 0) {
              this.scrollback.push(this.lines.shift());
              if (this.scrollback.length > this.maxScrollback) {
                this.scrollback.shift();
              }
            }
          }
        }
        break;
      case 'T': // Scroll Down
        {
          const count = parts[0] || 1;
          for (let c = 0; c < count; c++) {
            this.lines.unshift('');
          }
        }
        break;
      case 'm': // SGR - Select Graphic Rendition (colors, etc.) - ignore for mobile
        break;
      case 'h': // Set Mode - ignore
      case 'l': // Reset Mode - ignore
      case 's': // Save cursor position
      case 'u': // Restore cursor position
      case 'r': // Set scrolling region
      case 'n': // Device Status Report
      case 'c': // Device Attributes
      case 't': // Window manipulation
      case 'p': // Various private modes
      case 'q': // Set cursor style
        break;
      case 'X': // Erase Characters
        {
          const count = parts[0] || 1;
          this._ensureLine(this.cursorRow);
          for (let c = 0; c < count && this.cursorCol + c < this.cols; c++) {
            this._setChar(this.cursorRow, this.cursorCol + c, ' ');
          }
        }
        break;
      case '@': // Insert Characters
      case 'P': // Delete Characters
        break;
    }

    return i + 1;
  }

  _newline() {
    this.cursorRow++;
    this._ensureLine(this.cursorRow);
  }

  _ensureLine(row) {
    while (this.lines.length <= row) {
      this.lines.push('');
    }
  }

  _setChar(row, col, ch) {
    this._ensureLine(row);
    let line = this.lines[row];
    // Pad line to cursor position
    while (line.length <= col) {
      line += ' ';
    }
    this.lines[row] = line.substring(0, col) + ch + line.substring(col + 1);
  }

  _eraseDisplay(mode) {
    if (mode === 0) {
      // Erase from cursor to end
      this._eraseLine(0);
      for (let r = this.cursorRow + 1; r < this.lines.length; r++) {
        this.lines[r] = '';
      }
    } else if (mode === 1) {
      // Erase from start to cursor
      for (let r = 0; r < this.cursorRow; r++) {
        this.lines[r] = '';
      }
      this._ensureLine(this.cursorRow);
      this.lines[this.cursorRow] = ' '.repeat(this.cursorCol + 1) + 
        this.lines[this.cursorRow].substring(this.cursorCol + 1);
    } else if (mode === 2 || mode === 3) {
      // Erase entire display
      // Push existing content to scrollback
      for (const line of this.lines) {
        if (line.trim()) {
          this.scrollback.push(line);
        }
      }
      while (this.scrollback.length > this.maxScrollback) {
        this.scrollback.shift();
      }
      this.lines = [];
      this.cursorRow = 0;
      this.cursorCol = 0;
    }
  }

  _eraseLine(mode) {
    this._ensureLine(this.cursorRow);
    const line = this.lines[this.cursorRow];
    if (mode === 0) {
      // Erase from cursor to end of line
      this.lines[this.cursorRow] = line.substring(0, this.cursorCol);
    } else if (mode === 1) {
      // Erase from start to cursor
      this.lines[this.cursorRow] = ' '.repeat(this.cursorCol) + line.substring(this.cursorCol);
    } else if (mode === 2) {
      // Erase entire line
      this.lines[this.cursorRow] = '';
    }
  }

  /**
   * Get the current display content as an array of strings
   */
  getDisplay() {
    // Combine scrollback and current screen
    const allLines = [...this.scrollback, ...this.lines];
    
    // Trim trailing empty lines
    while (allLines.length > 0 && !allLines[allLines.length - 1].trim()) {
      allLines.pop();
    }

    return allLines;
  }

  /**
   * Get display as a single string
   */
  getDisplayText() {
    return this.getDisplay().join('\n');
  }

  /**
   * Reset the buffer
   */
  reset() {
    this.lines = [];
    this.scrollback = [];
    this.cursorRow = 0;
    this.cursorCol = 0;
  }
}

// ─── Format terminal lines for display ───────────────────────
// Cleans up remaining artifacts for mobile readability

function cleanDisplayLine(line) {
  if (!line) return '';
  
  return line
    // Remove any remaining escape sequences that slipped through
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/\x1b[()][AB012]/g, '')
    .replace(/\x1b/g, '')
    .replace(/\x07/g, '')
    // Remove OSC response fragments: ]4;8;?\ patterns
    .replace(/\]\d+;\d*;?\?\\/g, '')
    .replace(/\]\d+;[^\\\n]*\\/g, '')
    // Clean trailing whitespace
    .replace(/\s+$/, '');
}

// ─── NOISE FILTER ────────────────────────────────────────────
// Lines to suppress from display (repeated banners, etc.)

const NOISE_PATTERNS = [
  // Pure box drawing remnants
  /^[+\-=|—│┌┐└┘├┤┬┴┼─═╔╗╚╝╠╣╦╩╬\s]+$/,
  // GitHub Copilot repeated boot banner
  /GitHub Copilot v[\d.]+/,
  /Copilot uses AI\. Check for mistakes/,
  // Navigation hints that repeat
  /Type @ to mention/,
  /# for issues\/PRs/,
  /for commands, or \? for shortcuts/,
  /to navigate.*Tab switch/,
  /Enter to select.*Esc to cancel/,
  // Loading messages
  /^Loading environment:/,
  /^Environment loaded:/,
  /No copilot instructions found/,
  /Run \/init to generate/,
  // Empty brackets/pipes
  /^[|\[\]]+$/,
];

function isNoiseLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return false; // Keep empty lines for spacing
  for (const pattern of NOISE_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }
  return false;
}

const AGENT_OPTIONS = [
  { id: 'agy', label: 'Antigravity', args: [] },
  { id: 'copilot', label: 'Copilot', args: ['--allow-all-tools'] },
  { id: 'claude', label: 'Claude', args: [] },
  { id: 'ollama-claude', label: 'Ollama', args: [] },
  { id: 'codex', label: 'Codex', args: [] },
];

export default function ChatScreen() {
  // ─── State ───
  const [inputText, setInputText] = useState('');
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const [selectedAgent, setSelectedAgent] = useState('agy');
  const [cliSessionId, setCliSessionId] = useState(null);
  const [cliRunning, setCliRunning] = useState(false);
  const [isLaunchingCli, setIsLaunchingCli] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState([]);
  
  // Terminal display state - live streaming
  const [terminalLines, setTerminalLines] = useState([]);
  const [displayVersion, setDisplayVersion] = useState(0);
  
  const terminalBufferRef = useRef(new TerminalBuffer(120, 50));
  const scrollViewRef = useRef(null);

  const isPaired = connectionState === ConnectionState.PAIRED;

  useEffect(() => {
    const unsubState = bridgeService.onStateChange((state) => {
      setConnectionState(state);
    });

    // ─── CLI Output Events — Live Stream ───
    const unsubCliOutput = bridgeService.on('cli:output', (payload) => {
      const { data } = payload;
      if (!data) return;
      
      // Feed raw data into terminal buffer
      terminalBufferRef.current.write(data);
      
      // Get the current display and update state
      const display = terminalBufferRef.current.getDisplay();
      const cleanedLines = display
        .map(cleanDisplayLine)
        .filter(line => !isNoiseLine(line));
      
      setTerminalLines(cleanedLines);
      setDisplayVersion(v => v + 1);
    });

    // ─── CLI Status Events ───
    const unsubCliStatus = bridgeService.on('cli:status', (payload) => {
      const { sessionId, running, exitCode, error } = payload;
      console.log(`[CLI] Status update: sessionId=${sessionId}, running=${running}`);
      setCliRunning(running);
      setIsLaunchingCli(false);
      if (sessionId) {
        setCliSessionId(running ? sessionId : null);
      }
      if (!running && exitCode !== undefined) {
        setTerminalLines(prev => [...prev, '', `── Session ended (exit code: ${exitCode}) ──`]);
      }
      if (error) {
        Alert.alert('CLI Error', error);
      }
    });

    // ─── Command Approval Events ───
    const unsubApproval = bridgeService.on('chat:command-approval', (payload) => {
      setPendingApprovals((prev) => {
        if (prev.some((a) => a.approvalId === payload.approvalId)) return prev;
        return [...prev, {
          approvalId: payload.approvalId,
          command: payload.command,
          description: payload.description || '',
          timestamp: payload.timestamp,
          status: 'pending',
        }];
      });
    });

    const unsubApprovalSettled = bridgeService.on('chat:command-approval-settled', (payload) => {
      setPendingApprovals((prev) => prev.filter((a) => a.approvalId !== payload.approvalId));
    });

    const unsubApprovalDelivered = bridgeService.on('approval:delivered', (payload) => {
      setPendingApprovals((prev) =>
        prev.map((a) => a.approvalId === payload.approvalId ? { ...a, status: 'delivered' } : a)
      );
      setTimeout(() => {
        setPendingApprovals((prev) => prev.filter((a) => a.approvalId !== payload.approvalId));
      }, 3000);
    });

    const unsubApprovalFailed = bridgeService.on('approval:failed', (payload) => {
      setPendingApprovals((prev) => {
        if (payload.reason === 'ALREADY_SETTLED' || payload.reason === 'EXPIRED' || payload.reason === 'NOT_FOUND') {
          return prev.filter((a) => a.approvalId !== payload.approvalId);
        }
        return prev.map((a) => a.approvalId === payload.approvalId ? { ...a, status: 'pending' } : a);
      });
    });

    const unsubSync = bridgeService.on('session:sync', (sync) => {
      if (!Array.isArray(sync?.pendingApprovals)) return;
      setPendingApprovals((prev) => {
        const existing = new Set(prev.map((a) => a.approvalId));
        const added = sync.pendingApprovals
          .filter((a) => !existing.has(a.approvalId))
          .map((a) => ({
            approvalId: a.approvalId,
            command: a.command,
            description: a.description || '',
            timestamp: new Date(a.createdAt || Date.now()).toISOString(),
            status: 'pending',
          }));
        return [...prev, ...added];
      });
    });

    return () => {
      unsubState();
      unsubCliOutput();
      unsubCliStatus();
      unsubApproval();
      unsubApprovalSettled();
      unsubApprovalDelivered();
      unsubApprovalFailed();
      unsubSync();
    };
  }, []);

  // Auto-scroll terminal
  useEffect(() => {
    if (scrollViewRef.current && terminalLines.length > 0) {
      setTimeout(() => scrollViewRef.current?.scrollToEnd({ animated: false }), 50);
    }
  }, [displayVersion]);

  // ─── CLI Handlers ────────────────────────────────────────

  const handleLaunchCopilot = useCallback(() => {
    if (!isPaired) {
      Alert.alert('Not Connected', 'Go to Settings to connect and pair first.');
      return;
    }
    const chosen = AGENT_OPTIONS.find((a) => a.id === selectedAgent) || AGENT_OPTIONS[0];
    terminalBufferRef.current.reset();
    setIsLaunchingCli(true);
    setTerminalLines([`Starting ${chosen.label} CLI...`]);
    bridgeService.startCLI(chosen.id, chosen.args, '');
  }, [isPaired, selectedAgent]);

  const handleStopCLI = useCallback(() => {
    if (cliSessionId) {
      bridgeService.stopCLI(cliSessionId);
    }
  }, [cliSessionId]);

  const handleSendMessage = useCallback(() => {
    if (!cliSessionId || !inputText.trim()) return;
    bridgeService.sendCLIInput(cliSessionId, inputText);
    setInputText('');
  }, [cliSessionId, inputText]);

  const handleControlKey = useCallback((key) => {
    const sessionId = cliSessionId || '';
    if (!cliRunning) return;
    console.log(`[CLI] Sending control key: ${key} to session: ${sessionId}`);
    bridgeService.sendCLIInput(sessionId, key);
  }, [cliSessionId, cliRunning]);

  // ─── Approval Handlers ───────────────────────────────────

  const handleApprovalResponse = useCallback((approvalId, decision) => {
    setPendingApprovals((prev) =>
      prev.map((a) => a.approvalId === approvalId ? { ...a, status: 'sending' } : a)
    );
    bridgeService.respondCommandApproval(approvalId, decision);
  }, []);

  // ─── Main Render ─────────────────────────────────────────

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <HeaderBar title="Agent CLI" />

      <KeyboardAvoidingView
        style={styles.container}
        behavior="padding"
        keyboardVerticalOffset={Platform.OS === 'ios' ? 44 : 0}
      >
        {/* Status Bar */}
        <View style={styles.toolbar}>
          <View style={[styles.statusDot,
            isPaired && styles.statusDotPaired,
            connectionState === ConnectionState.CONNECTED && styles.statusDotConnected]} />
          <Text style={styles.statusText} numberOfLines={1}>
            {isPaired ? 'Connected to PC' :
             connectionState === ConnectionState.CONNECTED ? 'Waiting for pairing…' :
             connectionState === ConnectionState.CONNECTING ? 'Connecting…' : 'Disconnected'}
          </Text>
          {cliRunning && (
            <View style={styles.runningBadge}>
              <View style={styles.runningDot} />
              <Text style={styles.runningText}>CLI Running</Text>
            </View>
          )}
        </View>

        {/* Pending Approval Cards */}
        {pendingApprovals.map((approval) => (
          <View key={approval.approvalId} style={styles.approvalCard}>
            <View style={styles.approvalHeader}>
              <Text style={styles.approvalTitle}>⚡ Copilot wants to run a command</Text>
              {approval.status === 'sending' && (
                <Text style={styles.approvalSending}>Sending…</Text>
              )}
              {approval.status === 'delivered' && (
                <Text style={styles.approvalDelivered}>✓ Delivered</Text>
              )}
            </View>
            <Text style={styles.approvalCommand} numberOfLines={3}>{approval.command}</Text>
            {approval.description ? (
              <Text style={styles.approvalDesc}>{approval.description}</Text>
            ) : null}
            <View style={styles.approvalActions}>
              <TouchableOpacity
                style={[styles.approvalBtn, styles.approvalDenyBtn]}
                onPress={() => handleApprovalResponse(approval.approvalId, 'deny')}
                disabled={approval.status === 'delivered'}
                activeOpacity={0.7}
              >
                <Text style={styles.approvalDenyText}>✗ Deny</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.approvalBtn, styles.approvalAllowBtn,
                  approval.status === 'sending' && styles.approvalBtnSending]}
                onPress={() => handleApprovalResponse(approval.approvalId, 'allow')}
                disabled={approval.status === 'delivered'}
                activeOpacity={0.7}
              >
                <Text style={styles.approvalAllowText}>
                  {approval.status === 'sending' ? '↻ Sending…' : '✓ Allow'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        ))}

        {/* Main Content */}
        {!cliRunning && !isLaunchingCli ? (
          /* ─── Launch Screen ─── */
          <View style={styles.launchContainer}>
            <View style={styles.launchCard}>
              <View style={styles.launchIconWrap}>
                <Ionicons name="terminal" size={32} color={TERM.accentGreen} />
              </View>
              <Text style={styles.launchTitle}>PC Agent CLI</Text>
              <Text style={styles.launchDesc}>
                Choose an AI coding agent to run on your laptop and stream live terminal output here.
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginBottom: 16 }}>
                {AGENT_OPTIONS.map((opt) => {
                  const active = selectedAgent === opt.id;
                  return (
                    <TouchableOpacity
                      key={opt.id}
                      onPress={() => setSelectedAgent(opt.id)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: active ? TERM.accentGreen : TERM.inputBorder,
                        backgroundColor: active ? 'rgba(63,185,80,0.16)' : TERM.bg,
                      }}
                    >
                      <Text style={{ color: active ? TERM.accentGreen : TERM.dimFg, fontSize: 12, fontWeight: '600' }}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <TouchableOpacity
                style={[styles.launchBtn, !isPaired && { opacity: 0.4 }]}
                onPress={handleLaunchCopilot}
                disabled={!isPaired || isLaunchingCli}
                activeOpacity={0.7}
              >
                <Ionicons name="play" size={18} color="#fff" />
                <Text style={styles.launchBtnText}>
                  Launch {AGENT_OPTIONS.find((a) => a.id === selectedAgent)?.label || 'Agent'} CLI
                </Text>
              </TouchableOpacity>
              {!isPaired && (
                <Text style={styles.launchHint}>Connect & pair in Settings first</Text>
              )}
            </View>
          </View>
        ) : (
          /* ─── Terminal View (Live Streaming) ─── */
          <>
            {/* Terminal Output */}
            <View style={styles.terminalContainer}>
              <ScrollView
                ref={scrollViewRef}
                style={styles.terminalScroll}
                contentContainerStyle={styles.terminalContent}
                showsVerticalScrollIndicator={true}
                indicatorStyle="white"
              >
                {terminalLines.length === 0 && isLaunchingCli ? (
                  <Text style={styles.terminalText}>Starting Copilot CLI...</Text>
                ) : (
                  terminalLines.map((line, index) => (
                    <Text
                      key={`${index}-${displayVersion}`}
                      style={styles.terminalText}
                      selectable
                    >
                      {line || ' '}
                    </Text>
                  ))
                )}
              </ScrollView>
            </View>

            {/* Control Keys Bar */}
            <View style={styles.controlBar}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.controlKeys}>
                {CONTROL_KEYS.map((ctrl) => (
                  <TouchableOpacity
                    key={ctrl.key}
                    style={[styles.controlKey, !cliRunning && { opacity: 0.3 }]}
                    onPress={() => handleControlKey(ctrl.key)}
                    disabled={!cliRunning}
                    activeOpacity={0.6}
                  >
                    <Text style={styles.controlKeyText}>{ctrl.label}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>

            {/* Input Bar */}
            <View style={styles.inputContainer}>
              <View style={styles.inputRow}>
                {cliRunning && (
                  <TouchableOpacity
                    style={styles.stopBtn}
                    onPress={handleStopCLI}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="stop" size={16} color={TERM.errorRed} />
                  </TouchableOpacity>
                )}
                <View style={styles.inputBox}>
                  <TextInput
                    style={[styles.input, !cliRunning && styles.inputDisabled]}
                    value={inputText}
                    onChangeText={setInputText}
                    placeholder={cliRunning ? 'Ask Copilot anything...' : 'Launch CLI first'}
                    placeholderTextColor={TERM.placeholderFg}
                    returnKeyType="send"
                    onSubmitEditing={handleSendMessage}
                    editable={cliRunning}
                    autoCapitalize="none"
                    autoCorrect={false}
                    multiline
                    maxLength={4000}
                  />
                </View>
                <TouchableOpacity
                  style={[
                    styles.sendBtn,
                    (!cliRunning || !inputText.trim()) && styles.sendDisabled,
                  ]}
                  onPress={handleSendMessage}
                  disabled={!cliRunning || !inputText.trim()}
                  activeOpacity={0.7}
                >
                  <Ionicons name="arrow-up" size={18} color={TERM.buttonFg} />
                </TouchableOpacity>
              </View>
            </View>
          </>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ─── Styles ─────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: TERM.statusBarBg },
  container: { flex: 1, backgroundColor: TERM.bg },

  // ─── Toolbar ──────────────────────────────────────
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    backgroundColor: TERM.headerBg,
    borderBottomWidth: 1,
    borderBottomColor: TERM.inputBorder,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#f44',
  },
  statusDotPaired: { backgroundColor: TERM.accentGreen },
  statusDotConnected: { backgroundColor: TERM.warningYellow },
  statusText: {
    flex: 1,
    fontSize: 11,
    color: TERM.dimFg,
  },
  runningBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(63,185,80,0.12)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  runningDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: TERM.accentGreen,
  },
  runningText: { fontSize: 10, color: TERM.accentGreen, fontWeight: '600' },

  // ─── Approval Cards ───────────────────────────────
  approvalCard: {
    marginHorizontal: 8,
    marginTop: 6,
    marginBottom: 4,
    backgroundColor: 'rgba(210,153,34,0.08)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: TERM.warningYellow,
    padding: 10,
  },
  approvalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  approvalTitle: { fontSize: 12, fontWeight: '600', color: TERM.warningYellow },
  approvalSending: { fontSize: 11, color: TERM.accentBlue, fontWeight: '600' },
  approvalDelivered: { fontSize: 11, color: TERM.accentGreen, fontWeight: '600' },
  approvalCommand: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    color: TERM.fg,
    backgroundColor: TERM.bg,
    borderRadius: 4,
    padding: 6,
    overflow: 'hidden',
    marginBottom: 6,
  },
  approvalDesc: { fontSize: 11, color: TERM.dimFg, marginBottom: 8 },
  approvalActions: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  approvalBtn: {
    paddingVertical: 5,
    paddingHorizontal: 16,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  approvalDenyBtn: {
    backgroundColor: 'rgba(248,81,73,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(248,81,73,0.4)',
  },
  approvalAllowBtn: {
    backgroundColor: TERM.buttonBg,
  },
  approvalBtnSending: { opacity: 0.6 },
  approvalDenyText: { color: TERM.errorRed, fontSize: 12, fontWeight: '600' },
  approvalAllowText: { color: TERM.buttonFg, fontSize: 12, fontWeight: '600' },

  // ─── Launch Screen ────────────────────────────────
  launchContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
    backgroundColor: TERM.bg,
  },
  launchCard: {
    backgroundColor: TERM.headerBg,
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: TERM.inputBorder,
    width: '100%',
    maxWidth: 320,
  },
  launchIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(63,185,80,0.12)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  launchTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: TERM.fg,
    marginBottom: 8,
  },
  launchDesc: {
    fontSize: 13,
    color: TERM.dimFg,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 16,
  },
  launchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: TERM.buttonBg,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 8,
    width: '100%',
  },
  launchBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  launchHint: {
    marginTop: 12,
    fontSize: 11,
    color: TERM.dimFg,
  },

  // ─── Terminal View ────────────────────────────────
  terminalContainer: {
    flex: 1,
    backgroundColor: TERM.bg,
  },
  terminalScroll: {
    flex: 1,
  },
  terminalContent: {
    padding: 10,
    paddingBottom: 20,
  },
  terminalText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    lineHeight: 18,
    color: TERM.fg,
  },

  // ─── Control Keys ─────────────────────────────────
  controlBar: {
    backgroundColor: TERM.statusBarBg,
    borderTopWidth: 1,
    borderTopColor: TERM.inputBorder,
    paddingVertical: 6,
  },
  controlKeys: {
    paddingHorizontal: 8,
    gap: 6,
    flexDirection: 'row',
  },
  controlKey: {
    backgroundColor: TERM.controlKeyBg,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: TERM.controlKeyBorder,
    minWidth: 44,
    alignItems: 'center',
  },
  controlKeyText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    color: TERM.controlKeyFg,
    fontWeight: '600',
  },

  // ─── Input Bar ────────────────────────────────────
  inputContainer: {
    paddingHorizontal: 8,
    paddingVertical: 8,
    paddingBottom: 10,
    backgroundColor: TERM.statusBarBg,
    borderTopWidth: 1,
    borderTopColor: TERM.inputBorder,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  inputBox: {
    flex: 1,
    backgroundColor: TERM.inputBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: TERM.inputBorder,
    overflow: 'hidden',
  },
  input: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: TERM.inputFg,
    fontSize: 14,
    maxHeight: 96,
  },
  inputDisabled: { opacity: 0.4 },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: TERM.buttonBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { opacity: 0.3 },
  stopBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(248,81,73,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(248,81,73,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
