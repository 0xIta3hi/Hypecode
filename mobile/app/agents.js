/**
 * AI Command Bridge Mobile — CLI Agents Screen
 *
 * Launch and interact with CLI agents (e.g., GitHub Copilot CLI).
 * Features:
 * - Launch button for Copilot CLI
 * - Live terminal output with filtered TUI
 * - Chat input for prompts
 * - Control keys (arrows, enter, esc, ctrl+c)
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
import { COLORS, CONNECTION_LABELS, FONT, SPACING, RADIUS } from '../constants/theme';

// ─── ANSI Escape Code Stripping ──────────────────────────────

/**
 * Strip ANSI escape codes from text.
 */
function stripAnsi(text) {
  if (!text) return '';
  return text
    .replace(/\x1B\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)?/g, '')
    .replace(/\](?:\d+;)*\d*;?\?\\/g, '')
    .replace(/\]\d+;\d+;[^\\\n]*\\/g, '')
    .replace(/\]1[0-9];[^\\\n]*\\/g, '')
    .replace(/\]4;\d+;\?\\/g, '')
    .replace(/\x1B[DMEHc7-8]/g, '')
    .replace(/\x1B\][0-2];[^\x07]*\x07/g, '')
    .replace(/\x1B/g, '')
    .replace(/\[\?[\dhl;]*/g, '')
    .replace(/\]\d+[;:][^\s\]]*\\/g, '')
    .replace(/\]\d+;\d*;\?\\/g, '')
    .replace(/\]\d+;\?\\/g, '');
}

// ─── Repetitive Content Filter ───────────────────────────────

const FILTER_PATTERNS = [
  /^[│┌┐└┘├┤┬┴┼─═╔╗╚╝╠╣╦╩╬]+$/,
  /GitHub Copilot v[\d.]+/,
  /Copilot uses AI\. Check for mistakes/,
  /Type @ to mention files/,
  /# for issues\/PRs/,
  /for commands, or \? for shortcuts/,
  /shift\+tab/i,
  /switch mode/i,
  /Remaining reqs\.:/,
  /^[0-9.]+x$/,
  /^[》>]\s*$/,
  /to navigate.*Tab switch/,
  /Enter to select.*Esc to cancel/,
  /^[┌┐└┘│─]+\s*$/,
  /^[\s│]+$/,
  /^Loading environment:/,
  /^Environment loaded:/,
  /No copilot instructions found/,
  /Run \/init to generate/,
  /plan · shift\+tab/,
  /Describe a plan\./,
  /^[|\[\]]+$/,
];

let recentLines = [];
const MAX_RECENT = 20;

function shouldFilterLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.length < 3 && !/\w/.test(trimmed)) return true;
  for (const pattern of FILTER_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }
  if (recentLines.includes(trimmed)) return true;
  recentLines.push(trimmed);
  if (recentLines.length > MAX_RECENT) recentLines.shift();
  return false;
}

function cleanCliOutput(text) {
  let cleaned = stripAnsi(text);
  const lines = cleaned.split('\n');
  const cleanedLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!shouldFilterLine(trimmed)) {
      cleanedLines.push(trimmed);
    }
  }
  return cleanedLines;
}

function resetLineTracking() {
  recentLines = [];
}

// ─── Control Keys ────────────────────────────────────────────

const CONTROL_KEYS = [
  { key: 'up', icon: 'arrow-up', label: '↑' },
  { key: 'down', icon: 'arrow-down', label: '↓' },
  { key: 'left', icon: 'arrow-back', label: '←' },
  { key: 'right', icon: 'arrow-forward', label: '→' },
  { key: 'enter', icon: 'return-down-back', label: '⏎' },
  { key: 'tab', icon: 'tab-outline', label: 'Tab' },
  { key: 'escape', icon: 'close-circle-outline', label: 'Esc' },
  { key: 'ctrl+c', icon: 'stop-circle-outline', label: 'Ctrl+C' },
  { key: 'backspace', icon: 'backspace-outline', label: '⌫' },
];

// ─── Status Dot Color ────────────────────────────────────────

const dotColor = (state) => {
  if (state === ConnectionState.PAIRED) return COLORS.success;
  if (state === ConnectionState.CONNECTED) return COLORS.warning;
  if (state === ConnectionState.CONNECTING) return COLORS.warning;
  return COLORS.danger;
};

// ─── Main Component ──────────────────────────────────────────

export default function AgentsScreen() {
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const [cliSessionId, setCliSessionId] = useState(null);
  const [cliRunning, setCliRunning] = useState(false);
  const [output, setOutput] = useState([]);
  const [inputText, setInputText] = useState('');
  const [isLaunching, setIsLaunching] = useState(false);

  const scrollViewRef = useRef(null);
  const outputEndRef = useRef(null);

  const isPaired = connectionState === ConnectionState.PAIRED;

  // ─── Bridge Event Listeners ─────────────────────────────────

  useEffect(() => {
    const unsubState = bridgeService.onStateChange((state) => {
      setConnectionState(state);
    });

    const unsubOutput = bridgeService.on('cli:output', (payload) => {
      const { sessionId, data, timestamp } = payload;
      if (data && data.trim()) {
        // Clean and filter the CLI output
        const lines = cleanCliOutput(data);
        
        // Skip if nothing left after filtering
        if (lines.length === 0) return;
        
        setOutput((prev) => {
          const newEntries = [];
          for (const line of lines) {
            const lastEntry = prev[prev.length - 1];
            // Also deduplicate against last entry
            if (!lastEntry || lastEntry.text !== line) {
              newEntries.push({ id: `${timestamp}-${Math.random()}`, text: line, timestamp });
            }
          }
          // Keep last 500 lines
          return [...prev, ...newEntries].slice(-500);
        });
      }
    });

    const unsubStatus = bridgeService.on('cli:status', (payload) => {
      const { sessionId, running, exitCode, error } = payload;
      setCliRunning(running);
      setIsLaunching(false);
      if (sessionId) {
        setCliSessionId(running ? sessionId : null);
      }
      if (!running && exitCode !== undefined) {
        setOutput((prev) => [
          ...prev,
          {
            id: `exit-${Date.now()}`,
            text: `\n─── Session ended (exit code: ${exitCode}) ───`,
            timestamp: new Date().toISOString(),
            isSystem: true,
          },
        ]);
      }
      if (error) {
        Alert.alert('CLI Error', error);
      }
    });

    return () => {
      unsubState();
      unsubOutput();
      unsubStatus();
    };
  }, []);

  // Auto-scroll to bottom on new output
  useEffect(() => {
    if (scrollViewRef.current) {
      scrollViewRef.current.scrollToEnd({ animated: true });
    }
  }, [output]);

  // ─── Handlers ───────────────────────────────────────────────

  const handleLaunchCopilot = useCallback(() => {
    if (!isPaired) {
      Alert.alert('Not Connected', 'Go to Settings to connect and pair with VS Code first.');
      return;
    }
    // Reset line tracking for fresh session
    resetLineTracking();
    setIsLaunching(true);
    setOutput([
      {
        id: 'start',
        text: '─── Launching GitHub Copilot CLI ───',
        timestamp: new Date().toISOString(),
        isSystem: true,
      },
    ]);
    bridgeService.startCLI('copilot', ['--allow-all-tools'], '');
  }, [isPaired]);

  const handleStopCLI = useCallback(() => {
    if (cliSessionId) {
      bridgeService.stopCLI(cliSessionId);
    }
  }, [cliSessionId]);

  const handleSendInput = useCallback(() => {
    if (!cliSessionId || !inputText.trim()) return;
    bridgeService.sendCLIInput(cliSessionId, inputText + '\n');
    // Show what user sent
    setOutput((prev) => [
      ...prev,
      {
        id: `user-${Date.now()}`,
        text: `> ${inputText}`,
        timestamp: new Date().toISOString(),
        isUser: true,
      },
    ]);
    setInputText('');
  }, [cliSessionId, inputText]);

  const handleControlKey = useCallback(
    (key) => {
      if (!cliSessionId) return;
      bridgeService.sendCLIInput(cliSessionId, key);
    },
    [cliSessionId]
  );

  const handleClearOutput = useCallback(() => {
    setOutput([]);
  }, []);

  // ─── Render ─────────────────────────────────────────────────

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={90}
      >
        {/* ─ Toolbar ─ */}
        <View style={s.toolbar}>
          <View style={[s.dot, { backgroundColor: dotColor(connectionState) }]} />
          <Text style={s.toolbarLabel} numberOfLines={1}>
            {CONNECTION_LABELS[connectionState] || connectionState}
          </Text>
          {cliRunning && (
            <View style={s.runningBadge}>
              <View style={s.runningDot} />
              <Text style={s.runningText}>Running</Text>
            </View>
          )}
        </View>

        {/* ─ Main Content ─ */}
        {!cliRunning && !isLaunching ? (
          // Launch screen
          <View style={s.launchContainer}>
            <View style={s.agentCard}>
              <View style={s.agentIconWrap}>
                <Ionicons name="terminal" size={32} color={COLORS.primary} />
              </View>
              <Text style={s.agentTitle}>GitHub Copilot CLI</Text>
              <Text style={s.agentDesc}>
                Launch an AI coding assistant that can edit files, run commands, and help with your codebase
              </Text>
              <TouchableOpacity
                style={[s.launchBtn, !isPaired && { opacity: 0.4 }]}
                onPress={handleLaunchCopilot}
                disabled={!isPaired || isLaunching}
                activeOpacity={0.7}
              >
                <Ionicons name="play" size={18} color="#fff" />
                <Text style={s.launchBtnText}>Launch Copilot</Text>
              </TouchableOpacity>
              {!isPaired && (
                <Text style={s.pairHint}>Connect & pair in Settings first</Text>
              )}
            </View>
          </View>
        ) : (
          // Terminal view
          <View style={s.terminalContainer}>
            {/* Output area */}
            <ScrollView
              ref={scrollViewRef}
              style={s.outputScroll}
              contentContainerStyle={s.outputContent}
              showsVerticalScrollIndicator
            >
              {output.map((entry) => (
                <Text
                  key={entry.id}
                  style={[
                    s.outputLine,
                    entry.isSystem && s.outputSystem,
                    entry.isUser && s.outputUser,
                  ]}
                  selectable
                >
                  {entry.text}
                </Text>
              ))}
              {isLaunching && (
                <Text style={s.outputSystem}>Starting...</Text>
              )}
            </ScrollView>

            {/* Control keys */}
            <View style={s.controlBar}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.controlKeys}>
                {CONTROL_KEYS.map((ctrl) => (
                  <TouchableOpacity
                    key={ctrl.key}
                    style={[s.controlKey, !cliRunning && { opacity: 0.3 }]}
                    onPress={() => handleControlKey(ctrl.key)}
                    disabled={!cliRunning}
                    activeOpacity={0.6}
                  >
                    <Text style={s.controlKeyText}>{ctrl.label}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>

            {/* Input bar */}
            <View style={s.inputBar}>
              <TextInput
                style={[s.input, !cliRunning && { opacity: 0.4 }]}
                value={inputText}
                onChangeText={setInputText}
                placeholder={cliRunning ? 'Type a message...' : 'CLI not running'}
                placeholderTextColor={COLORS.textMuted}
                returnKeyType="send"
                onSubmitEditing={handleSendInput}
                autoCapitalize="none"
                autoCorrect={false}
                editable={cliRunning}
                multiline={false}
              />
              <TouchableOpacity
                style={[s.sendBtn, (!inputText.trim() || !cliRunning) && { opacity: 0.3 }]}
                onPress={handleSendInput}
                disabled={!inputText.trim() || !cliRunning}
                activeOpacity={0.7}
              >
                <Ionicons name="send" size={18} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity
                style={s.actionBtn}
                onPress={cliRunning ? handleStopCLI : handleClearOutput}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={cliRunning ? 'stop' : 'trash-outline'}
                  size={18}
                  color={cliRunning ? COLORS.danger : COLORS.textSecondary}
                />
              </TouchableOpacity>
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ─── Styles ──────────────────────────────────────────────────

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },

  // Toolbar
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 14,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  toolbarLabel: { flex: 1, fontSize: 12, color: COLORS.text, fontWeight: '500' },
  runningBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.successFaded,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADIUS.full,
  },
  runningDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.success,
  },
  runningText: { fontSize: 10, color: COLORS.success, fontWeight: '600' },

  // Launch screen
  launchContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.lg,
  },
  agentCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xl,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
    width: '100%',
    maxWidth: 320,
  },
  agentIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: COLORS.primaryFaded,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  agentTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: SPACING.sm,
  },
  agentDesc: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: SPACING.lg,
  },
  launchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: RADIUS.md,
    width: '100%',
  },
  launchBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  pairHint: {
    marginTop: SPACING.md,
    fontSize: 11,
    color: COLORS.textMuted,
  },

  // Terminal view
  terminalContainer: { flex: 1 },
  outputScroll: {
    flex: 1,
    backgroundColor: COLORS.codeBg,
  },
  outputContent: {
    padding: SPACING.sm,
    paddingBottom: SPACING.xl,
  },
  outputLine: {
    fontFamily: FONT.mono,
    fontSize: 12,
    color: COLORS.codeFg,
    lineHeight: 18,
    marginBottom: 2,
  },
  outputSystem: {
    color: COLORS.textMuted,
    fontStyle: 'italic',
  },
  outputUser: {
    color: COLORS.primary,
  },

  // Control keys
  controlBar: {
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingVertical: 6,
  },
  controlKeys: {
    paddingHorizontal: SPACING.sm,
    gap: 6,
    flexDirection: 'row',
  },
  controlKey: {
    backgroundColor: COLORS.surfaceLight,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    minWidth: 44,
    alignItems: 'center',
  },
  controlKeyText: {
    fontFamily: FONT.mono,
    fontSize: 12,
    color: COLORS.text,
    fontWeight: '600',
  },

  // Input bar
  inputBar: {
    flexDirection: 'row',
    padding: SPACING.sm,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.surfaceLight,
    borderRadius: RADIUS.md,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: COLORS.text,
    fontFamily: FONT.mono,
    fontSize: 14,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtn: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
});