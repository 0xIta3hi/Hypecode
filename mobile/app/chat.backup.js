/**
 * AI Command Bridge Mobile — Chat Screen (Unified)
 *
 * Unified chat interface for both VS Code Language Model chat and Copilot CLI.
 * Features:
 * - Copilot CLI mode: Launch and interact with `copilot` in VS Code terminal
 * - VS Code Chat mode: Chat with AI models through VS Code
 * - Control keys for CLI (arrows, enter, esc, etc.)
 * - Live terminal output with filtered TUI
 * - Code blocks with one-tap Execute button
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Modal,
  LayoutAnimation,
  UIManager,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService, ConnectionState } from '../services/bridge';
import { HeaderBar, useDrawer } from './_layout';
import { COLORS, SPACING, RADIUS, FONT } from '../constants/theme';

// Enable LayoutAnimation on Android
if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// ─── Control Keys for CLI ─────────────────────────────────────

const CONTROL_KEYS = [
  { key: 'up', label: '↑' },
  { key: 'down', label: '↓' },
  { key: 'left', label: '←' },
  { key: 'right', label: '→' },
  { key: 'enter', label: '⏎' },
  { key: 'tab', label: 'Tab' },
  { key: 'escape', label: 'Esc' },
  { key: 'ctrl+c', label: '^C' },
  { key: 'y', label: 'Y' },
  { key: 'n', label: 'N' },
];

// ─── Code Block Parser ───────────────────────────────────────

function parseContent(text) {
  // Split on code blocks: ```lang\n...\n```
  const parts = [];
  const regex = /```(\w*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;

  while ((match = regex.exec(text)) !== null) {
    // Text before code block
    if (match.index > lastIndex) {
      parts.push({ type: 'text', content: text.slice(lastIndex, match.index) });
    }
    parts.push({
      type: 'code',
      language: match[1] || 'shell',
      content: match[2].trim(),
    });
    lastIndex = match.index + match[0].length;
  }

  // Remaining text
  if (lastIndex < text.length) {
    parts.push({ type: 'text', content: text.slice(lastIndex) });
  }

  return parts.length > 0 ? parts : [{ type: 'text', content: text }];
}

// ─── Executable command languages ────────────────────────────

const EXECUTABLE_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', '']);

// ── Model Tier Detection (matches real Copilot billing 2026-03) ─────────
// Tiers: 0× free, 0.33× budget, 1× standard, 3× premium
// Pattern-matched by model ID keywords — synced with extension/src/copilot-prompts.ts

function getModelTier(model) {
  if (!model) return { multiplier: 1, cost: '~0.33%', tier: 'standard' };
  const id = (model.id || model.name || '').toLowerCase();
  const family = (model.family || '').toLowerCase();
  const combined = id + ' ' + family;

  // ── 0× Free / included ──
  if (
    combined.includes('gpt-4.1') ||
    (combined.includes('gpt-4o') && !combined.includes('gpt-4o-mini')) ||
    combined.includes('gpt-5-mini') ||
    combined.includes('raptor-mini')
  ) {
    return { multiplier: 0, cost: 'free', tier: 'free' };
  }

  // ── 0.33× Budget ──
  if (
    combined.includes('haiku') ||
    combined.includes('flash') ||
    combined.includes('codex-mini') ||
    combined.includes('grok-code-fast')
  ) {
    return { multiplier: 0.33, cost: '~0.11%', tier: 'budget' };
  }

  // ── 3× Premium ──
  if (combined.includes('opus')) {
    return { multiplier: 3, cost: '~1%', tier: 'premium' };
  }

  // ── 1× Standard (default for Sonnet, Gemini Pro, GPT-5.x, etc.) ──
  return { multiplier: 1, cost: '~0.33%', tier: 'standard' };
}

// ─── Tool Labels & Icons ─────────────────────────────────────

const TOOL_LABELS = {
  create_file: 'Created file',
  edit_file: 'Edited file',
  run_command: 'Ran command',
  read_file: 'Read file',
  list_directory: 'Listed directory',
  create_directory: 'Created directory',
  search_workspace: 'Searched workspace',
  grep_search: 'Searched for text',
};

const TOOL_LABELS_RUNNING = {
  create_file: 'Creating file',
  edit_file: 'Editing file',
  run_command: 'Running command',
  read_file: 'Reading file',
  list_directory: 'Listing directory',
  create_directory: 'Creating directory',
  search_workspace: 'Searching workspace',
  grep_search: 'Searching for text',
};

// ─── VS Code Dark Theme Palette ──────────────────────────────
// Matches --vscode-* CSS variables from the VS Code chat webview panel
const VS = {
  bg: '#1e1e1e',
  tabsBg: '#252526',
  inputBg: '#3c3c3c',
  inputBorder: '#555',
  inputFg: '#ccc',
  focusBorder: '#007fd4',
  buttonBg: '#0e639c',
  buttonFg: '#fff',
  widgetBorder: '#3e3e3e',
  fg: '#ccc',
  descFg: '#8b8b8b',
  inactiveSelBg: '#2a2d2e',
  textLinkFg: '#4ec9b0',
  progressBg: '#0e70c0',
  passedIcon: '#73c991',
  errorFg: '#f48771',
  warningFg: '#cca700',
  codeBg: '#0d1117',
  codeBorder: '#30363d',
  codeHeaderBg: '#161b22',
  codeFg: '#e6edf3',
};

const statusConfig = (status) => {
  switch (status) {
    case 'running': case 'start':
      return { icon: '●', color: VS.progressBg, bgColor: 'rgba(14,112,192,0.07)', borderColor: VS.progressBg };
    case 'done':
      return { icon: '✓', color: VS.passedIcon, bgColor: 'rgba(46,160,67,0.05)', borderColor: 'rgba(46,160,67,0.4)' };
    case 'error':
      return { icon: '✗', color: VS.errorFg, bgColor: 'rgba(248,81,73,0.05)', borderColor: 'rgba(248,81,73,0.4)' };
    default:
      return { icon: '•', color: VS.descFg, bgColor: 'transparent', borderColor: VS.widgetBorder };
  }
};

// ─── Expandable Tool Card (Copilot-style) ────────────────────
// Each card manages its own expanded state.
// Looks like VS Code Copilot's collapsible thinking sections:
//   ✓ Searched for sendChatMessage in bridge-client.ts  ▸
//     └ Searched for text sendChatMessage
//       (**/, extension/src/bridge-client.ts), 1 result
//     • The sendChatMessage type signature doesn't include toolActions...

function ExpandableToolCard({ action, isLive }) {
  const [expanded, setExpanded] = useState(false);
  
  if (action.tool === 'manage_todo_list') {
    const tasks = action.subItems || [];
    return (
      <View style={styles.todoList}>
        <Text style={styles.todoListHeader}>{action.title || 'Tasks'}</Text>
        {tasks.map((t, i) => {
          const isDone = t.detail === 'done';
          const isRunning = t.detail === 'running';
          return (
            <View key={i} style={styles.todoItem}>
              <View style={[styles.todoIcon, isDone && styles.todoIconDone, isRunning && styles.todoIconRunning]}>
                {isDone && <Text style={styles.todoIconCheck}>✓</Text>}
              </View>
              <Text style={[styles.todoLabel, isDone && styles.todoLabelDone]}>
                {t.label}
              </Text>
            </View>
          );
        })}
      </View>
    );
  }

  const isThink = action.tool === 'think';
  const cfg = statusConfig(action.status);
  if (isThink) {
    cfg.icon = '✓';
    cfg.color = VS.descFg;
  }
  const isRunning = action.status === 'running' || action.status === 'start';
  const hasDetail = !!(action.detail || (action.subItems && action.subItems.length > 0));
  const label = isRunning
    ? (TOOL_LABELS_RUNNING[action.tool] || action.tool?.replace(/_/g, ' '))
    : (TOOL_LABELS[action.tool] || action.tool?.replace(/_/g, ' '));

  const toggle = () => {
    if (!hasDetail) return;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded(!expanded);
  };

  return (
    <TouchableOpacity
      activeOpacity={hasDetail ? 0.7 : 1}
      onPress={toggle}
      style={[styles.copilotCard, isThink && styles.thinkCard, { borderColor: isThink ? 'transparent' : cfg.borderColor, backgroundColor: isThink ? VS.bg : cfg.bgColor }]}
    >
      {/* Header row: icon + label + title + chevron */}
      <View style={styles.copilotCardHeader}>
        <Text style={[styles.copilotCardIcon, isThink && {fontSize:12}, { color: cfg.color }]}>
          {cfg.icon}
        </Text>
        <View style={styles.copilotCardTitleWrap}>
          <Text style={[styles.copilotCardTitle, isThink && {fontStyle:'italic', fontSize:12, color:VS.descFg}]} numberOfLines={expanded ? 5 : 1}>
            {!isThink && <Text style={styles.copilotCardLabel}>{label}</Text>}
            {action.title ? (isThink ? action.title : '  ' + action.title) : ''}
          </Text>
          {action.detail && !expanded && !isThink && (
            <Text style={styles.copilotCardMeta} numberOfLines={1}>
              {action.detail}
            </Text>
          )}
        </View>
        {hasDetail && (
          <Text style={styles.copilotChevron}>
            {expanded ? '▾' : '▸'}
          </Text>
        )}
      </View>

      {/* Expanded content — sub-items and detail */}
      {expanded && (
        <View style={styles.copilotExpanded}>
          {/* Sub-items (search results, file matches) */}
          {action.subItems && action.subItems.map((sub, i) => (
            <View key={i} style={styles.copilotSubItem}>
              <Text style={styles.copilotSubIcon}>◦</Text>
              <View style={styles.copilotSubBody}>
                <Text style={styles.copilotSubLabel} numberOfLines={2}>
                  {sub.label}
                </Text>
                {sub.detail ? (
                  <Text style={styles.copilotSubDetail}>{sub.detail}</Text>
                ) : null}
              </View>
            </View>
          ))}
          {/* Detail text */}
          {action.detail ? (
            <Text style={styles.copilotDetailText}>
              {action.detail}
            </Text>
          ) : null}
        </View>
      )}
    </TouchableOpacity>
  );
}

export default function ChatScreen() {
  // ─── UI Mode: 'vscode' for VS Code chat, 'cli' for Copilot CLI ───
  const [uiMode, setUiMode] = useState('vscode'); // 'vscode' | 'cli'
  
  // ─── VS Code Chat State ───
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [toolActions, setToolActions] = useState([]);
  const [models, setModels] = useState([]);
  const [activeModel, setActiveModel] = useState('');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState([]);
  const [chatMode, setChatMode] = useState('agent');
  const [lastCreditInfo, setLastCreditInfo] = useState(null);
  
  // ─── CLI State ───
  const [cliSessionId, setCliSessionId] = useState(null);
  const [cliRunning, setCliRunning] = useState(false);
  const [cliOutput, setCliOutput] = useState([]);
  const [isLaunchingCli, setIsLaunchingCli] = useState(false);
  
  const flatListRef = useRef(null);
  const cliScrollRef = useRef(null);

  const isPaired = connectionState === ConnectionState.PAIRED;

  useEffect(() => {
    const unsubState = bridgeService.onStateChange((state) => {
      setConnectionState(state);
      if (state === ConnectionState.PAIRED) {
        bridgeService.requestModels();
      }
    });

    // ─── CLI Events ───
    const unsubCliOutput = bridgeService.on('cli:output', (payload) => {
      const { sessionId, data, timestamp } = payload;
      if (data && data.trim()) {
        setCliOutput((prev) => {
          const lines = data.split('\n').filter((l) => l.trim());
          const newEntries = [];
          for (const line of lines) {
            const lastEntry = prev[prev.length - 1];
            if (!lastEntry || lastEntry.text !== line) {
              newEntries.push({ id: `${timestamp}-${Math.random()}`, text: line, timestamp });
            }
          }
          return [...prev, ...newEntries].slice(-500);
        });
      }
    });

    const unsubCliStatus = bridgeService.on('cli:status', (payload) => {
      const { sessionId, running, exitCode, error } = payload;
      setCliRunning(running);
      setIsLaunchingCli(false);
      if (sessionId) {
        setCliSessionId(running ? sessionId : null);
      }
      if (!running && exitCode !== undefined) {
        setCliOutput((prev) => [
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

    // ─── VS Code Chat Events ───
    const unsubMessage = bridgeService.on('chat:message', (payload) => {
      // When user message echoes back, clear any previous stream and start fresh
      if (payload.role === 'user') {
        setStreamingText('');
        setIsStreaming(true);
        setToolActions([]);
      }
      // When assistant message arrives, streaming is done — capture tool actions + credits
      if (payload.role === 'assistant') {
        setIsStreaming(false);
        setStreamingText('');
        // Merge: prefer toolActions from the payload (sent by extension),
        // fall back to locally accumulated tool actions from streaming
        setToolActions((currentActions) => {
          const finalActions = (payload.toolActions && payload.toolActions.length > 0)
            ? payload.toolActions
            : currentActions;
          // Capture credit info into the message
          setLastCreditInfo((creditInfo) => {
            setMessages((prev) => {
              if (prev.some((m) => m.id === payload.id)) return prev;
              return [...prev, {
                id: payload.id,
                role: payload.role,
                content: payload.content,
                timestamp: payload.timestamp,
                source: payload.source,
                toolActions: finalActions.length > 0 ? [...finalActions] : undefined,
                creditInfo: creditInfo || undefined,
              }];
            });
            return null; // clear after attaching to message
          });
          return [];  // clear streaming tool actions
        });
        return;  // skip the generic setMessages below
      }
      setMessages((prev) => {
        if (prev.some((m) => m.id === payload.id)) return prev;
        return [...prev, {
          id: payload.id,
          role: payload.role,
          content: payload.content,
          timestamp: payload.timestamp,
          source: payload.source,
        }];
      });
    });

    // Streaming chunks
    const unsubStream = bridgeService.on('chat:stream', (payload) => {
      setStreamingText((prev) => prev + payload.chunk);
    });

    // Tool actions (agentic progress) — mirrors VS Code webview behavior:
    // 'start' status adds a new card as 'running', 'done'/'error' updates the last running card
    const unsubToolAction = bridgeService.on('chat:tool-action', (payload) => {
      setToolActions((prev) => {
        if (payload.status === 'start') {
          // New tool invocation — add as running
          return [...prev, { ...payload, status: 'running' }];
        }
        // done/error — update the matching running card
        const idx = prev.findIndex(
          (a) => a.tool === payload.tool && a.title === payload.title && a.status === 'running'
        );
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = { ...payload };
          return updated;
        }
        // Fallback: update last running card of the same tool type
        const lastRunning = prev.map((a, i) => ({ a, i })).reverse()
          .find(({ a }) => a.tool === payload.tool && a.status === 'running');
        if (lastRunning) {
          const updated = [...prev];
          updated[lastRunning.i] = { ...payload };
          return updated;
        }
        return [...prev, payload];
      });
    });

    // Stream complete — capture credit info if present
    const unsubStreamEnd = bridgeService.on('chat:stream-end', (payload) => {
      setIsStreaming(false);
      setStreamingText('');
      // Store per-prompt credit info from the completed response
      if (payload?.modelMultiplier || payload?.creditCost) {
        setLastCreditInfo({
          modelId: payload.modelId || '',
          modelFamily: payload.modelFamily || '',
          modelMultiplier: payload.modelMultiplier || 1,
          creditCost: payload.creditCost || '~0.33%',
        });
      }
    });

    // Generation cancellation sync (e.g. user pressed Stop from VS Code webview)
    const unsubCancelCurrent = bridgeService.on('chat:cancel-current', () => {
      setIsStreaming(false);
      setStreamingText('');
      setToolActions([]);
    });

    // Command approval request from extension —
    // Instead of a dismissible Alert, add to persistent state so the user can re-tap
    // if the first attempt didn't get through.
    const unsubApproval = bridgeService.on('chat:command-approval', (payload) => {
      setPendingApprovals((prev) => {
        // Avoid duplicates from retries
        if (prev.some((a) => a.approvalId === payload.approvalId)) return prev;
        return [...prev, {
          approvalId: payload.approvalId,
          command: payload.command,
          description: payload.description || '',
          timestamp: payload.timestamp,
          status: 'pending', // 'pending' | 'sending' | 'delivered'
        }];
      });
    });

    // Approval settled (extension confirmed it received the response)
    const unsubApprovalSettled = bridgeService.on('chat:command-approval-settled', (payload) => {
      setPendingApprovals((prev) => prev.filter((a) => a.approvalId !== payload.approvalId));
    });

    // Approval locally delivered (ack received from backend)
    const unsubApprovalDelivered = bridgeService.on('approval:delivered', (payload) => {
      setPendingApprovals((prev) =>
        prev.map((a) => a.approvalId === payload.approvalId ? { ...a, status: 'delivered' } : a)
      );
      // Auto-remove after 3 seconds (extension will clear via settled, but as safety net)
      setTimeout(() => {
        setPendingApprovals((prev) => prev.filter((a) => a.approvalId !== payload.approvalId));
      }, 3000);
    });

    // Approval delivery failed after all retries
    const unsubApprovalFailed = bridgeService.on('approval:failed', (payload) => {
      setPendingApprovals((prev) =>
        prev.map((a) => a.approvalId === payload.approvalId ? { ...a, status: 'pending' } : a)
      );
    });

    // Model list from extension
    const unsubModels = bridgeService.on('chat:models', (payload) => {
      if (payload?.models) setModels(payload.models);
      if (payload?.active) setActiveModel(payload.active);
    });

    // Mode sync from extension
    const unsubModeChange = bridgeService.on('chat:mode-change', (payload) => {
      if (payload?.mode && ['agent', 'ask', 'plan'].includes(payload.mode)) {
        setChatMode(payload.mode);
      }
    });

    // Request model list on mount
    if (bridgeService.state === ConnectionState.PAIRED) {
      bridgeService.requestModels();
    }

    return () => {
      unsubState();
      unsubCliOutput();
      unsubCliStatus();
      unsubMessage();
      unsubStream();
      unsubStreamEnd();
      unsubCancelCurrent();
      unsubToolAction();
      unsubApproval();
      unsubApprovalSettled();
      unsubApprovalDelivered();
      unsubApprovalFailed();
      unsubModels();
      unsubModeChange();
    };
  }, []);

  // Auto-scroll for CLI output
  useEffect(() => {
    if (cliScrollRef.current && cliOutput.length > 0) {
      cliScrollRef.current.scrollToEnd({ animated: true });
    }
  }, [cliOutput]);

  // Auto-scroll for VS Code chat
  useEffect(() => {
    if (flatListRef.current && (messages.length > 0 || streamingText)) {
      setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 100);
    }
  }, [messages, streamingText]);

  // ─── CLI Handlers ────────────────────────────────────────

  const handleLaunchCopilot = useCallback(() => {
    if (!isPaired) {
      Alert.alert('Not Connected', 'Go to Settings to connect and pair first.');
      return;
    }
    setUiMode('cli');
    setIsLaunchingCli(true);
    setCliOutput([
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

  const handleCliInput = useCallback(() => {
    if (!cliSessionId || !inputText.trim()) return;
    bridgeService.sendCLIInput(cliSessionId, inputText + '\n');
    setCliOutput((prev) => [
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

  const handleControlKey = useCallback((key) => {
    if (!cliSessionId) return;
    bridgeService.sendCLIInput(cliSessionId, key);
  }, [cliSessionId]);

  // ─── VS Code Chat Handlers ───────────────────────────────

  const handleSend = useCallback(() => {
    // In CLI mode, send to CLI
    if (uiMode === 'cli') {
      handleCliInput();
      return;
    }

    // In VS Code mode, send to Language Model
    const text = inputText.trim();
    if (!text) return;

    if (!isPaired) {
      Alert.alert('Not Connected', 'Go to Settings to connect and pair first.');
      return;
    }

    setIsStreaming(true);
    setStreamingText('');
    bridgeService.sendChatMessage(text, chatMode);
    setInputText('');
  }, [inputText, isPaired, chatMode, uiMode, handleCliInput]);

  const handleStopGeneration = useCallback(() => {
    if (!isStreaming) return;
    bridgeService.cancelCurrentTask();
    setIsStreaming(false);
    setStreamingText('');
    setToolActions([]);
  }, [isStreaming]);

  // ─── Execute Command ─────────────────────────────────────

  const handleSelectModel = useCallback((modelId) => {
    setActiveModel(modelId);
    setModelPickerOpen(false);
    bridgeService.selectModel(modelId);
  }, []);

  // ─── Approval Handlers ───────────────────────────────────

  const handleApprovalResponse = useCallback((approvalId, decision) => {
    setPendingApprovals((prev) =>
      prev.map((a) => a.approvalId === approvalId ? { ...a, status: 'sending' } : a)
    );
    bridgeService.respondCommandApproval(approvalId, decision);
  }, []);

  const handleExecute = useCallback((command) => {
    if (!isPaired) {
      Alert.alert('Not Connected', 'Connect first to execute commands.');
      return;
    }

    Alert.alert(
      'Execute Command',
      command,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send for Approval',
          onPress: () => {
            bridgeService.sendCustomCommand(command, 'AI chat suggestion');
          },
        },
        {
          text: 'Execute Now',
          style: 'destructive',
          onPress: () => {
            bridgeService.sendCustomCommand(command, 'AI chat (direct)');
          },
        },
      ],
    );
  }, [isPaired]);

  // ─── Render Message ──────────────────────────────────────

  const renderMessage = useCallback(({ item }) => {
    const isUser = item.role === 'user';
    const parts = isUser ? [{ type: 'text', content: item.content }] : parseContent(item.content);

    return (
      <View style={[styles.bubble, isUser ? styles.userBubble : styles.aiBubble]}>
        {/* Header — VS Code style */}
        <View style={styles.msgHeader}>
          <Text style={[styles.roleLabel, isUser && { color: 'rgba(255,255,255,0.7)' }]}>
            {isUser ? 'You' : 'AI'}
          </Text>
          <Text style={[styles.timeLabel, isUser && { color: 'rgba(255,255,255,0.5)' }]}>
            {new Date(item.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </Text>
        </View>

        {/* Tool Actions — Copilot-style expandable cards */}
        {item.toolActions && item.toolActions.length > 0 && (
          <View style={styles.toolActionsContainer}>
            {item.toolActions.map((action, i) => (
              <ExpandableToolCard
                key={i}
                action={action}
                isLive={item.id === '__streaming__' || item.id === '__typing__'}
              />
            ))}
          </View>
        )}

        {/* Thinking indicator */}
        {item.isThinking && !item.toolActions?.length && (
          <View style={styles.thinkingRow}>
            <Text style={styles.thinkingDot}>●</Text>
            <Text style={styles.thinkingDot2}>●</Text>
            <Text style={styles.thinkingDot3}>●</Text>
            <Text style={styles.thinkingText}>  AI is thinking...</Text>
          </View>
        )}

        {/* Content parts */}
        {parts.map((part, i) => {
          if (part.type === 'code') {
            const isExecutable = EXECUTABLE_LANGS.has(part.language);
            return (
              <View key={i} style={styles.codeBlock}>
                <View style={styles.codeHeader}>
                  <Text style={styles.codeLang}>
                    {part.language || 'shell'}
                  </Text>
                  {isExecutable && isPaired && (
                    <TouchableOpacity
                      style={styles.execBtn}
                      onPress={() => handleExecute(part.content)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.execBtnText}>▶ Execute</Text>
                    </TouchableOpacity>
                  )}
                </View>
                <Text style={styles.codeText} selectable>
                  {part.content}
                </Text>
              </View>
            );
          }
          const trimmed = part.content.trim();
          if (!trimmed) return null;
          return (
            <Text key={i} style={[styles.msgText, isUser && styles.userMsgText]} selectable>
              {trimmed}
            </Text>
          );
        })}

        {/* Credit usage badge (Copilot-style) — shows per-prompt cost on AI messages */}
        {!isUser && item.creditInfo && (
          <View style={[
            styles.creditBadge,
            item.creditInfo.modelMultiplier >= 3 && { borderColor: '#d29922' },
            item.creditInfo.modelMultiplier === 0 && { borderColor: '#3fb950' },
            item.creditInfo.modelMultiplier === 0.33 && { borderColor: '#7ee787' },
          ]}>
            <Text style={[
              styles.creditText,
              item.creditInfo.modelMultiplier >= 3 && { color: '#d29922' },
              item.creditInfo.modelMultiplier === 0 && { color: '#3fb950' },
              item.creditInfo.modelMultiplier === 0.33 && { color: '#7ee787' },
            ]}>
              {item.creditInfo.modelMultiplier === 0 ? '0×' :
               item.creditInfo.modelMultiplier === 0.33 ? '0.33×' :
               item.creditInfo.modelMultiplier >= 3 ? '3×' : '1×'}
              {' · '}
              {item.creditInfo.creditCost}
              {item.creditInfo.modelFamily
                ? ` · ${item.creditInfo.modelFamily}`
                : ''}
            </Text>
          </View>
        )}
      </View>
    );
  }, [isPaired, handleExecute]);

  // ─── Build List Data ─────────────────────────────────────

  const listData = [...messages];
  if (isStreaming && streamingText) {
    listData.push({
      id: '__streaming__',
      role: 'assistant',
      content: streamingText,
      timestamp: new Date().toISOString(),
      source: 'vscode',
      toolActions: toolActions.length > 0 ? [...toolActions] : undefined,
    });
  } else if (isStreaming) {
    listData.push({
      id: '__typing__',
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      source: 'vscode',
      isThinking: true,
      toolActions: toolActions.length > 0 ? [...toolActions] : undefined,
    });
  }

  // ─── Right Header Action ───────────────────────────────────
  const headerRight = (
    <TouchableOpacity 
      style={styles.headerAction}
      onPress={() => setUiMode(uiMode === 'cli' ? 'vscode' : 'cli')}
      activeOpacity={0.7}
    >
      <Ionicons 
        name={uiMode === 'cli' ? 'chatbubbles' : 'terminal'} 
        size={20} 
        color={COLORS.text} 
      />
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {/* Hamburger Header */}
      <HeaderBar 
        title={uiMode === 'cli' ? 'Copilot CLI' : 'Chat'}
        rightComponent={headerRight}
      />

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
            {isPaired ? 'Connected to VS Code' :
             connectionState === ConnectionState.CONNECTED ? 'Waiting for pairing…' :
             connectionState === ConnectionState.CONNECTING ? 'Connecting…' : 'Disconnected'}
          </Text>
          {uiMode === 'cli' && cliRunning && (
            <View style={styles.runningBadge}>
              <View style={styles.runningDot} />
              <Text style={styles.runningText}>CLI Running</Text>
            </View>
          )}
        </View>

        {/* Model Picker Modal */}
        <Modal
          visible={modelPickerOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setModelPickerOpen(false)}
        >
          <TouchableOpacity
            style={styles.modalOverlay}
            activeOpacity={1}
            onPress={() => setModelPickerOpen(false)}
          >
            <View style={styles.modalContent}>
              <Text style={styles.modalTitle}>Select AI Model</Text>
              <FlatList
                data={models}
                keyExtractor={(item) => item.id}
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={[
                      styles.modelItem,
                      item.id === activeModel && styles.modelItemActive,
                    ]}
                    onPress={() => handleSelectModel(item.id)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.modelItemRow}>
                      <Text
                        style={[
                          styles.modelItemName,
                          item.id === activeModel && styles.modelItemNameActive,
                        ]}
                        numberOfLines={1}
                      >
                        {item.name}
                      </Text>
                      {(() => {
                        const tier = getModelTier(item);
                        const badgeColor = tier.tier === 'premium' ? '#d29922'
                          : tier.tier === 'free' ? '#3fb950'
                          : tier.tier === 'budget' ? '#7ee787'
                          : '#58a6ff';
                        return (
                          <Text style={[
                            styles.modelTierBadge,
                            { color: badgeColor, borderColor: badgeColor },
                          ]}>
                            {tier.multiplier}× · {tier.cost}/prompt
                          </Text>
                        );
                      })()}
                      {item.id === activeModel && (
                        <Text style={styles.modelCheck}>✓</Text>
                      )}
                    </View>
                    <Text style={styles.modelItemFamily}>{item.family}</Text>
                  </TouchableOpacity>
                )}
                style={styles.modelList}
              />
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setModelPickerOpen(false)}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </Modal>

        {/* Pending Approval Cards */}
        {pendingApprovals.map((approval) => (
          <View key={approval.approvalId} style={styles.approvalCard}>
            <View style={styles.approvalHeader}>
              <Text style={styles.approvalTitle}>⚡ AI wants to run a command</Text>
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

        {/* ═══════════════ CLI MODE ═══════════════ */}
        {uiMode === 'cli' ? (
          <>
            {/* CLI Launch or Terminal View */}
            {!cliRunning && !isLaunchingCli ? (
              // Launch screen
              <View style={styles.cliLaunchContainer}>
                <View style={styles.cliAgentCard}>
                  <View style={styles.cliIconWrap}>
                    <Ionicons name="terminal" size={32} color={COLORS.primary} />
                  </View>
                  <Text style={styles.cliTitle}>GitHub Copilot CLI</Text>
                  <Text style={styles.cliDesc}>
                    Launch an AI coding assistant that can edit files, run commands, and help with your codebase. Output appears on both mobile and PC terminal.
                  </Text>
                  <TouchableOpacity
                    style={[styles.cliLaunchBtn, !isPaired && { opacity: 0.4 }]}
                    onPress={handleLaunchCopilot}
                    disabled={!isPaired || isLaunchingCli}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="play" size={18} color="#fff" />
                    <Text style={styles.cliLaunchBtnText}>Launch Copilot CLI</Text>
                  </TouchableOpacity>
                  {!isPaired && (
                    <Text style={styles.cliPairHint}>Connect & pair in Settings first</Text>
                  )}
                </View>
              </View>
            ) : (
              // Terminal view
              <View style={styles.cliTerminalContainer}>
                <ScrollView
                  ref={cliScrollRef}
                  style={styles.cliOutputScroll}
                  contentContainerStyle={styles.cliOutputContent}
                  showsVerticalScrollIndicator
                >
                  {cliOutput.map((entry) => (
                    <Text
                      key={entry.id}
                      style={[
                        styles.cliOutputLine,
                        entry.isSystem && styles.cliOutputSystem,
                        entry.isUser && styles.cliOutputUser,
                      ]}
                      selectable
                    >
                      {entry.text}
                    </Text>
                  ))}
                  {isLaunchingCli && (
                    <Text style={styles.cliOutputSystem}>Starting Copilot CLI...</Text>
                  )}
                </ScrollView>

                {/* Control keys */}
                <View style={styles.cliControlBar}>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cliControlKeys}>
                    {CONTROL_KEYS.map((ctrl) => (
                      <TouchableOpacity
                        key={ctrl.key}
                        style={[styles.cliControlKey, !cliRunning && { opacity: 0.3 }]}
                        onPress={() => handleControlKey(ctrl.key)}
                        disabled={!cliRunning}
                        activeOpacity={0.6}
                      >
                        <Text style={styles.cliControlKeyText}>{ctrl.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              </View>
            )}

            {/* CLI Input Bar */}
            <View style={styles.inputContainer}>
              <View style={styles.inputBox}>
                <TextInput
                  style={[styles.input, !cliRunning && styles.inputOff]}
                  value={inputText}
                  onChangeText={setInputText}
                  placeholder={cliRunning ? 'Type message to CLI...' : 'Launch CLI first'}
                  placeholderTextColor={VS.descFg}
                  returnKeyType="send"
                  onSubmitEditing={handleSend}
                  editable={cliRunning}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <View style={styles.inputFooter}>
                  {cliRunning && (
                    <TouchableOpacity
                      style={styles.stopCliBtn}
                      onPress={handleStopCLI}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="stop" size={16} color={COLORS.danger} />
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={[
                      styles.sendBtn,
                      (!cliRunning || !inputText.trim()) && styles.sendOff,
                    ]}
                    onPress={handleSend}
                    disabled={!cliRunning || !inputText.trim()}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.sendText}>↑</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </>
        ) : (
          /* ═══════════════ VS CODE CHAT MODE ═══════════════ */
          <>
            {/* Messages */}
            <FlatList
              ref={flatListRef}
              data={listData}
              keyExtractor={(item) => item.id}
              renderItem={renderMessage}
              contentContainerStyle={styles.list}
              ListEmptyComponent={
                <View style={styles.empty}>
                  <View style={styles.emptyIconWrap}>
                    <Ionicons name="chatbubbles" size={32} color={COLORS.primary} />
                  </View>
                  <Text style={styles.emptyTitle}>AI Chat</Text>
                  <Text style={styles.emptySub}>
                    {isPaired
                      ? 'Ask anything. I can create files,\nrun commands, and browse your workspace.\nMessages sync with VS Code.'
                      : 'Go to Settings to connect\nand pair with VS Code.'}
                  </Text>
                  {isPaired && (
                    <TouchableOpacity
                      style={styles.switchToCliBtn}
                      onPress={handleLaunchCopilot}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="terminal" size={16} color={COLORS.primary} />
                      <Text style={styles.switchToCliText}>Or launch Copilot CLI</Text>
                    </TouchableOpacity>
                  )}
                </View>
              }
            />

            {/* Input */}
            <View style={styles.inputContainer}>
              {/* Mode Selector Pills */}
              <View style={styles.modeRow}>
                {[
                  { key: 'agent', label: 'Agent'},
                  { key: 'ask', label: 'Ask'},
                  { key: 'plan', label: 'Plan'},
                ].map((m) => (
                  <TouchableOpacity
                    key={m.key}
                    style={[styles.modePill, chatMode === m.key && styles.modePillActive]}
                    onPress={() => { setChatMode(m.key); bridgeService.sendModeChange(m.key); }}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.modePillText, chatMode === m.key && styles.modePillTextActive]}>
                      {m.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.inputBox}>
                <TextInput
                  style={[styles.input, (!isPaired || isStreaming) && styles.inputOff]}
                  value={inputText}
                  onChangeText={setInputText}
                  placeholder={isPaired && !isStreaming ? 'Ask the AI…' : isStreaming ? 'AI is working…' : 'Pair mobile to chat…'}
                  placeholderTextColor={VS.descFg}
                  returnKeyType="send"
                  onSubmitEditing={handleSend}
                  editable={isPaired && !isStreaming}
                  multiline
                  maxLength={4000}
                />
                <View style={styles.inputFooter}>
                  {isPaired && models.length > 0 ? (
                    <TouchableOpacity
                      style={styles.modelDropdownArea}
                      onPress={() => setModelPickerOpen(true)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.modelDropdownText} numberOfLines={1}>
                        {models.find(m => m.id === activeModel)?.name || 'Model…'}
                      </Text>
                      <Text style={styles.modelDropdownChevron}>▾</Text>
                    </TouchableOpacity>
                  ) : <View />}

                  <TouchableOpacity
                    style={[
                      styles.sendBtn,
                      isStreaming && styles.stopBtn,
                      (!isPaired || (!isStreaming && !inputText.trim())) && styles.sendOff,
                    ]}
                    onPress={isStreaming ? handleStopGeneration : handleSend}
                    disabled={!isPaired || (!isStreaming && !inputText.trim())}
                    activeOpacity={0.7}
                  >
                    {isStreaming ? (
                      <View style={styles.stopSquare} />
                    ) : (
                      <Text style={styles.sendText}>↑</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ─── Styles (VS Code Dark Theme) ─────────────────────────────

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: VS.bg },
  container: { flex: 1, backgroundColor: VS.bg },

  // ─── VS Code Toolbar ──────────────────────────────────────
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 8,
    backgroundColor: VS.tabsBg,
    borderBottomWidth: 1,
    borderBottomColor: VS.widgetBorder,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#f44',
  },
  statusDotPaired: { backgroundColor: '#4caf50' },
  statusDotConnected: { backgroundColor: '#ffb300' },
  statusText: {
    flex: 1,
    fontSize: 11,
    color: VS.fg,
    opacity: 0.8,
  },
  modelDropdown: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: VS.inputBg,
    borderWidth: 1,
    borderColor: VS.inputBorder,
    borderRadius: 4,
    paddingVertical: 2,
    paddingHorizontal: 6,
    maxWidth: 140,
    gap: 4,
  },
  modelDropdownText: { fontSize: 11, color: VS.inputFg, flex: 1 },
  modelDropdownChevron: { fontSize: 10, color: VS.descFg },
  modelDropdownArea: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 8,
    maxWidth: 180,
    gap: 4,
    backgroundColor: VS.inputBg,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: VS.inputBorder,
  },

  // ─── Approval Card ─────────────────────────────────────────
  approvalCard: {
    marginHorizontal: 8,
    marginTop: 6,
    marginBottom: 4,
    backgroundColor: VS.warningFg + '10',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: VS.warningFg,
    padding: 10,
  },
  approvalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  approvalTitle: { fontSize: 12, fontWeight: '600', color: VS.warningFg },
  approvalSending: { fontSize: 11, color: VS.progressBg, fontWeight: '600' },
  approvalDelivered: { fontSize: 11, color: VS.passedIcon, fontWeight: '600' },
  approvalCommand: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    color: VS.codeFg,
    backgroundColor: VS.codeBg,
    borderRadius: 4,
    padding: 6,
    overflow: 'hidden',
    marginBottom: 6,
  },
  approvalDesc: { fontSize: 11, color: VS.descFg, marginBottom: 8 },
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
    backgroundColor: VS.buttonBg,
  },
  approvalBtnSending: { opacity: 0.6 },
  approvalDenyText: { color: VS.errorFg, fontSize: 12, fontWeight: '600' },
  approvalAllowText: { color: VS.buttonFg, fontSize: 12, fontWeight: '600' },

  // ─── Model Picker Modal ───────────────────────────────────
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalContent: {
    backgroundColor: VS.tabsBg,
    borderRadius: 8,
    width: '100%',
    maxHeight: '70%',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: VS.widgetBorder,
  },
  modalTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: VS.fg,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: VS.widgetBorder,
  },
  modelList: { maxHeight: 350 },
  modelItem: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: VS.widgetBorder,
  },
  modelItemActive: { backgroundColor: 'rgba(14,99,156,0.2)' },
  modelItemRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modelItemName: { fontSize: 13, color: VS.fg, flex: 1 },
  modelItemNameActive: { color: '#4fc1ff', fontWeight: '600' },
  modelCheck: { fontSize: 14, color: '#4fc1ff', fontWeight: '700', marginLeft: 8 },
  modelTierBadge: {
    fontSize: 10,
    color: '#58a6ff',
    backgroundColor: 'rgba(88,166,255,0.08)',
    borderRadius: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#58a6ff',
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginLeft: 6,
    overflow: 'hidden',
  },
  modelItemFamily: { fontSize: 11, color: VS.descFg, marginTop: 2 },
  modalCancel: {
    padding: 12,
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: VS.widgetBorder,
  },
  modalCancelText: { fontSize: 13, fontWeight: '600', color: VS.descFg },

  list: { padding: 10, paddingBottom: 8 },

  // ─── Message Bubbles (VS Code-style) ───────────────────────
  bubble: { maxWidth: '95%', borderRadius: 10, padding: 8, paddingHorizontal: 10, marginBottom: 10 },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: VS.buttonBg,
  },
  aiBubble: {
    alignSelf: 'flex-start',
    backgroundColor: VS.inactiveSelBg,
    borderWidth: 1,
    borderColor: VS.widgetBorder,
  },

  msgHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 5, gap: 8 },
  roleLabel: { fontSize: 10, fontWeight: '600', color: VS.descFg, opacity: 0.6 },
  timeLabel: { fontSize: 10, color: VS.descFg, opacity: 0.6 },
  msgText: { fontSize: 13, lineHeight: 20, color: VS.fg },
  userMsgText: { color: VS.buttonFg },

  // ─── Thinking Indicator ────────────────────────────────────
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    opacity: 0.6,
  },
  thinkingDot: { fontSize: 5, color: VS.fg, marginRight: 3, opacity: 0.25 },
  thinkingDot2: { fontSize: 5, color: VS.fg, marginRight: 3, opacity: 0.6 },
  thinkingDot3: { fontSize: 5, color: VS.fg, marginRight: 3, opacity: 1 },
  thinkingText: { fontSize: 12, color: VS.descFg, marginLeft: 4 },

  // ─── Copilot-style Expandable Tool Cards ───────────────────
  toolActionsContainer: { marginBottom: 6, gap: 4 },
  copilotCard: {
    borderRadius: 6,
    borderWidth: 1,
    overflow: 'hidden',
  },
  thinkCard: {
    borderWidth: 0,
    borderLeftWidth: 3,
    borderLeftColor: VS.descFg,
    opacity: 0.85,
    borderRadius: 0,
    marginVertical: 4,
  },
  copilotCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 5,
    paddingHorizontal: 8,
    gap: 6,
  },
  copilotCardIcon: {
    fontSize: 13,
    fontWeight: '700',
    width: 18,
    textAlign: 'center',
    flexShrink: 0,
  },
  copilotCardTitleWrap: { flex: 1, minWidth: 0 },
  copilotCardTitle: { fontSize: 12, color: VS.fg, lineHeight: 17 },
  copilotCardLabel: {
    fontWeight: '600',
    color: VS.descFg,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  copilotCardMeta: { fontSize: 11, color: VS.descFg, marginTop: 1 },
  copilotChevron: {
    fontSize: 12,
    color: VS.descFg,
    flexShrink: 0,
    width: 16,
    textAlign: 'center',
  },

  // ─── Expanded Content ──────────────────────────────────────
  copilotExpanded: {
    paddingHorizontal: 8,
    paddingBottom: 8,
    paddingTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: VS.widgetBorder,
    marginHorizontal: 4,
  },
  copilotSubItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 3,
    paddingLeft: 18,
    gap: 6,
  },
  copilotSubIcon: { fontSize: 10, color: VS.descFg, lineHeight: 18, flexShrink: 0 },
  copilotSubBody: { flex: 1, minWidth: 0 },
  copilotSubLabel: {
    fontSize: 12,
    color: VS.fg,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 18,
  },
  copilotSubDetail: { fontSize: 11, color: VS.descFg, marginTop: 1 },
  copilotDetailText: {
    fontSize: 11,
    color: VS.descFg,
    marginTop: 4,
    paddingLeft: 18,
    lineHeight: 16,
  },

  // ─── Todo List Styles ─────────────────────────────────────
  todoList: {
    marginVertical: 6,
    backgroundColor: VS.inputBg,
    borderWidth: 1,
    borderColor: VS.widgetBorder,
    borderRadius: 8,
    padding: 8,
  },
  todoListHeader: {
    fontWeight: '600',
    fontSize: 13,
    marginBottom: 6,
    color: VS.fg,
  },
  todoItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  todoIcon: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: VS.descFg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todoIconDone: {
    backgroundColor: VS.passedIcon,
    borderColor: VS.passedIcon,
  },
  todoIconRunning: {
    borderColor: VS.progressBg,
    borderLeftColor: 'transparent',
  },
  todoIconCheck: {
    color: '#fff',
    fontSize: 10,
    fontWeight: 'bold',
  },
  todoLabel: {
    color: VS.fg,
    fontSize: 13,
  },
  todoLabelDone: {
    color: VS.descFg,
    textDecorationLine: 'line-through',
  },

  // ─── Code Blocks ──────────────────────────────────────────
  codeBlock: {
    backgroundColor: VS.codeBg,
    borderRadius: 6,
    marginVertical: 6,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: VS.codeBorder,
  },
  codeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: VS.codeHeaderBg,
    borderBottomWidth: 1,
    borderBottomColor: VS.codeBorder,
  },
  codeLang: { fontSize: 10, color: '#8b949e', fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  execBtn: {
    backgroundColor: 'rgba(46,160,67,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(46,160,67,0.4)',
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  execBtnText: { fontSize: 11, fontWeight: '600', color: VS.passedIcon },
  codeText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    lineHeight: 18,
    color: VS.codeFg,
    padding: 10,
  },

  // ─── Empty State ──────────────────────────────────────────
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 80,
    opacity: 0.45,
  },
  emptyIcon: { fontSize: 36, marginBottom: 12, color: VS.fg },
  emptySub: {
    color: VS.fg,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 20,
  },

  // ─── Input Bar ────────────────────────────────────────────
  inputContainer: {
    padding: 8,
    paddingBottom: 10,
    backgroundColor: VS.bg,
    borderTopWidth: 1,
    borderTopColor: VS.widgetBorder,
  },
  // ── Mode Selector Pills ──
  modeRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 6,
  },
  modePill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: VS.tabsBg,
    borderWidth: 1,
    borderColor: VS.widgetBorder,
  },
  modePillActive: {
    backgroundColor: VS.buttonBg,
    borderColor: VS.buttonBg,
  },
  modePillText: {
    fontSize: 11,
    color: VS.descFg,
    fontWeight: '500',
  },
  modePillTextActive: {
    color: VS.buttonFg,
    fontWeight: '600',
  },
  inputBox: {
    backgroundColor: VS.inputBg,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: VS.inputBorder,
    padding: 2,
    flexDirection: 'column',
  },
  input: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: VS.inputFg,
    fontSize: 13,
    maxHeight: 96,
  },
  inputFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  inputOff: { opacity: 0.4 },
  sendBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    backgroundColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {
    backgroundColor: 'transparent',
    borderWidth: 2,
    borderColor: VS.buttonFg,
    borderRadius: 14,
  },
  stopSquare: {
    width: 10,
    height: 10,
    backgroundColor: VS.buttonFg,
    borderRadius: 1,
  },
  sendOff: { opacity: 0.3 },
  sendText: { color: VS.fg, fontSize: 16, fontWeight: '700' },

  // ── Credit Usage Badge ────────────────────────────────────
  creditBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-end',
    marginTop: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: VS.widgetBorder,
  },
  creditText: {
    fontSize: 10,
    color: VS.descFg,
    letterSpacing: 0.2,
  },

  // ─── Header Action ────────────────────────────────────────
  headerAction: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ─── Running Badge ────────────────────────────────────────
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
    backgroundColor: '#3fb950',
  },
  runningText: { fontSize: 10, color: '#3fb950', fontWeight: '600' },

  // ─── CLI Mode Styles ──────────────────────────────────────
  cliLaunchContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  cliAgentCard: {
    backgroundColor: VS.tabsBg,
    borderRadius: 12,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: VS.widgetBorder,
    width: '100%',
    maxWidth: 320,
  },
  cliIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(14,99,156,0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  cliTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: VS.fg,
    marginBottom: 8,
  },
  cliDesc: {
    fontSize: 13,
    color: VS.descFg,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 16,
  },
  cliLaunchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: VS.buttonBg,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 8,
    width: '100%',
  },
  cliLaunchBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  cliPairHint: {
    marginTop: 12,
    fontSize: 11,
    color: VS.descFg,
  },

  // ─── CLI Terminal View ────────────────────────────────────
  cliTerminalContainer: { flex: 1 },
  cliOutputScroll: {
    flex: 1,
    backgroundColor: VS.codeBg,
  },
  cliOutputContent: {
    padding: 8,
    paddingBottom: 24,
  },
  cliOutputLine: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    color: VS.codeFg,
    lineHeight: 18,
    marginBottom: 2,
  },
  cliOutputSystem: {
    color: VS.descFg,
    fontStyle: 'italic',
  },
  cliOutputUser: {
    color: '#58a6ff',
  },

  // ─── CLI Control Keys ─────────────────────────────────────
  cliControlBar: {
    backgroundColor: VS.tabsBg,
    borderTopWidth: 1,
    borderTopColor: VS.widgetBorder,
    paddingVertical: 6,
  },
  cliControlKeys: {
    paddingHorizontal: 8,
    gap: 6,
    flexDirection: 'row',
  },
  cliControlKey: {
    backgroundColor: VS.inputBg,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: VS.inputBorder,
    minWidth: 44,
    alignItems: 'center',
  },
  cliControlKeyText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    color: VS.fg,
    fontWeight: '600',
  },

  // ─── CLI Stop Button ──────────────────────────────────────
  stopCliBtn: {
    width: 32,
    height: 32,
    borderRadius: 6,
    backgroundColor: 'rgba(248,81,73,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(248,81,73,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },

  // ─── Empty State Enhancements ─────────────────────────────
  emptyIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(14,99,156,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: VS.fg,
    marginBottom: 8,
    opacity: 1,
  },
  switchToCliBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: 'rgba(14,99,156,0.1)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(14,99,156,0.3)',
  },
  switchToCliText: {
    fontSize: 13,
    color: '#58a6ff',
    fontWeight: '500',
  },
});
