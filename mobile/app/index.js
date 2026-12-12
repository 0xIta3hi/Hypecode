/**
 * AI Command Bridge Mobile — Commands Screen
 *
 * Pending commands with approve/deny controls + custom command input.
 * Compact, modular dark UI — no big headings.
 */

import { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  Alert,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService, ConnectionState } from '../services/bridge';
import { COLORS, RISK_COLORS, STATUS_LABELS, CONNECTION_LABELS } from '../constants/theme';
import { HeaderBar } from './_layout';

// ─── Status dot color helper ────────────────────────────────
const dotColor = (state) => {
  if (state === ConnectionState.PAIRED) return COLORS.success;
  if (state === ConnectionState.CONNECTED) return COLORS.warning;
  if (state === ConnectionState.CONNECTING) return COLORS.warning;
  return COLORS.danger;
};

export default function CommandsScreen() {
  const [commands, setCommands] = useState(() => bridgeService.getCommands().reverse());
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const [customCommand, setCustomCommand] = useState('');

  useEffect(() => {
    const unsubState = bridgeService.onStateChange((state) => {
      setConnectionState(state);
    });

    const unsubPending = bridgeService.on('command:pending', (payload) => {
      setCommands((prev) => {
        if (prev.some((c) => c.commandId === payload.commandId)) {
          return prev;
        }
        return [
          { ...payload, status: 'pending', output: '', receivedAt: new Date().toISOString() },
          ...prev,
        ];
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    });

    const unsubOutput = bridgeService.on('command:output', (payload) => {
      if (!payload?.commandId || !payload?.data) return;
      setCommands((prev) =>
        prev.map((cmd) =>
          cmd.commandId === payload.commandId
            ? { ...cmd, output: ((cmd.output || '') + payload.data).slice(-8000) }
            : cmd
        )
      );
    });

    const unsubStatus = bridgeService.on('command:status', (payload) => {
      setCommands((prev) =>
        prev.map((cmd) =>
          cmd.commandId === payload.commandId
            ? { ...cmd, status: payload.status, decisionReason: payload.reason }
            : cmd
        )
      );
    });

    const unsubComplete = bridgeService.on('command:complete', (payload) => {
      const nextStatus = payload.cancelled
        ? 'cancelled'
        : payload.timedOut
          ? 'timed_out'
          : payload.exitCode === 0
            ? 'completed'
            : 'failed';
      setCommands((prev) =>
        prev.map((cmd) =>
          cmd.commandId === payload.commandId
            ? { ...cmd, status: nextStatus, exitCode: payload.exitCode }
            : cmd
        )
      );
    });

    const unsubSync = bridgeService.on('session:sync', (sync) => {
      if (!Array.isArray(sync?.pendingCommands)) return;
      setCommands((prev) => {
        const existingIds = new Set(prev.map((c) => c.commandId));
        const incoming = sync.pendingCommands
          .filter((c) => !existingIds.has(c.commandId))
          .map((c) => ({ ...c, output: '', receivedAt: c.createdAt || new Date().toISOString() }));
        return [...incoming, ...prev];
      });
    });

    return () => {
      unsubState();
      unsubPending();
      unsubOutput();
      unsubStatus();
      unsubComplete();
      unsubSync();
    };
  }, []);

  const handleApprove = useCallback((commandId) => {
    bridgeService.approveCommand(commandId);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCommands((prev) =>
      prev.map((cmd) =>
        cmd.commandId === commandId ? { ...cmd, status: 'approved' } : cmd
      )
    );
  }, []);

  const handleDeny = useCallback((commandId) => {
    Alert.alert(
      'Deny Command',
      'Are you sure you want to deny this command?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Deny',
          style: 'destructive',
          onPress: () => {
            bridgeService.denyCommand(commandId, 'Denied from mobile');
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
            setCommands((prev) =>
              prev.map((cmd) =>
                cmd.commandId === commandId ? { ...cmd, status: 'denied' } : cmd
              )
            );
          },
        },
      ]
    );
  }, []);

  const isPaired = connectionState === ConnectionState.PAIRED;

  const handleSendCustom = useCallback(() => {
    if (!customCommand.trim()) return;
    if (!isPaired) {
      Alert.alert('Not Connected', 'Go to Settings tab to connect and pair with your PC first.');
      return;
    }
    bridgeService.sendCustomCommand(customCommand.trim());
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setCustomCommand('');
  }, [customCommand, isPaired]);

  const renderCommand = ({ item }) => {
    const isPending = item.status === 'pending';
    const riskColor = RISK_COLORS[item.riskLevel] || COLORS.textSecondary;

    return (
      <View style={s.card}>
        {/* Top row — risk + source + status */}
        <View style={s.cardHeader}>
          <View style={[s.riskBadge, { backgroundColor: riskColor + '18', borderColor: riskColor + '60' }]}>
            <Text style={[s.riskText, { color: riskColor }]}>
              {item.riskLevel?.toUpperCase()}
            </Text>
          </View>
          <Text style={s.sourceText} numberOfLines={1}>{item.agentName || item.source}</Text>
          <Text style={s.statusChip}>
            {STATUS_LABELS[item.status] || item.status}
          </Text>
        </View>

        {/* Command body */}
        <View style={s.cmdBody}>
          <Text style={s.cmdText} selectable>$ {item.command}</Text>
          {item.description ? <Text style={s.descText}>{item.description}</Text> : null}
          {item.workingDirectory ? <Text style={s.cwdText}>{item.workingDirectory}</Text> : null}
          {item.output ? (
            <View style={{
              marginTop: 8,
              backgroundColor: COLORS.codeBg,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: COLORS.codeBorder,
              padding: 8,
            }}>
              <Text style={{
                color: COLORS.stdout,
                fontFamily: 'monospace',
                fontSize: 11,
                lineHeight: 16,
              }} selectable numberOfLines={12}>
                {item.output.trimEnd()}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Approve / Deny */}
        {isPending && (
          <View style={s.actions}>
            <TouchableOpacity
              style={[s.actionBtn, s.approveBtn]}
              onPress={() => handleApprove(item.commandId)}
              activeOpacity={0.7}
            >
              <Ionicons name="checkmark" size={14} color={COLORS.success} />
              <Text style={[s.actionLabel, { color: COLORS.success }]}>Allow</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.actionBtn, s.denyBtn]}
              onPress={() => handleDeny(item.commandId)}
              activeOpacity={0.7}
            >
              <Ionicons name="close" size={14} color={COLORS.danger} />
              <Text style={[s.actionLabel, { color: COLORS.danger }]}>Deny</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      {/* ─ Hamburger Header ─ */}
      <HeaderBar title="Commands" />
      
      {/* ─ Status bar ─ */}
      <View style={s.toolbar}>
        <View style={[s.dot, { backgroundColor: dotColor(connectionState) }]} />
        <Text style={s.toolbarLabel} numberOfLines={1}>
          {CONNECTION_LABELS[connectionState] || connectionState}
        </Text>
        <Text style={s.toolbarCount}>
          {commands.filter((c) => c.status === 'pending').length || ''}
          {commands.filter((c) => c.status === 'pending').length ? ' pending' : ''}
        </Text>
      </View>

      {/* Command list */}
      <FlatList
        data={commands}
        keyExtractor={(item) => item.commandId}
        renderItem={renderCommand}
        contentContainerStyle={s.list}
        ListEmptyComponent={
          <View style={s.empty}>
            <Ionicons
              name={isPaired ? 'terminal-outline' : 'unlink-outline'}
              size={40}
              color={COLORS.textMuted}
            />
            <Text style={s.emptyTitle}>
              {isPaired ? 'No commands yet' : 'Not connected'}
            </Text>
            <Text style={s.emptySub}>
              {isPaired
                ? 'Commands from your PC CLI will appear here for approval'
                : 'Go to Settings to connect and pair with your PC session'}
            </Text>
          </View>
        }
      />

      {/* Custom command input */}
      <View style={s.inputRow}>
        <TextInput
          style={[s.input, !isPaired && { opacity: 0.35 }]}
          value={customCommand}
          onChangeText={setCustomCommand}
          placeholder={isPaired ? 'Run a command…' : 'Connect first'}
          placeholderTextColor={COLORS.textMuted}
          returnKeyType="send"
          onSubmitEditing={handleSendCustom}
          autoCapitalize="none"
          autoCorrect={false}
          editable={isPaired}
        />
        <TouchableOpacity
          style={[s.sendBtn, (!customCommand.trim() || !isPaired) && { opacity: 0.25 }]}
          onPress={handleSendCustom}
          disabled={!customCommand.trim() || !isPaired}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-up" size={18} color="#fff" />
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

// ─── Styles ─────────────────────────────────────────────────────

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
  toolbarCount: { fontSize: 11, color: COLORS.textSecondary, fontWeight: '600' },

  // List
  list: { padding: 12, paddingBottom: 80 },

  // Card
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    gap: 8,
  },
  riskBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  riskText: { fontSize: 9, fontWeight: '700', letterSpacing: 0.6 },
  sourceText: { color: COLORS.textSecondary, fontSize: 11, flex: 1 },
  statusChip: { color: COLORS.textSecondary, fontSize: 11 },

  cmdBody: { marginBottom: 10 },
  cmdText: {
    fontFamily: 'monospace',
    fontSize: 13,
    color: COLORS.stdout,
    backgroundColor: COLORS.surfaceLight,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    overflow: 'hidden',
  },
  descText: { color: COLORS.textSecondary, fontSize: 12, marginTop: 6 },
  cwdText: { color: COLORS.textMuted, fontSize: 10, marginTop: 3 },

  // Actions
  actions: { flexDirection: 'row', gap: 8 },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  approveBtn: {
    backgroundColor: COLORS.successFaded,
    borderColor: COLORS.success + '40',
  },
  denyBtn: {
    backgroundColor: COLORS.dangerFaded,
    borderColor: COLORS.danger + '40',
  },
  actionLabel: { fontSize: 13, fontWeight: '600' },

  // Empty
  empty: { alignItems: 'center', justifyContent: 'center', paddingTop: 100 },
  emptyTitle: { color: COLORS.textSecondary, fontSize: 15, fontWeight: '600', marginTop: 14, marginBottom: 6 },
  emptySub: { color: COLORS.textMuted, fontSize: 12, textAlign: 'center', paddingHorizontal: 48, lineHeight: 18 },

  // Input bar
  inputRow: {
    flexDirection: 'row',
    padding: 10,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.surfaceLight,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: COLORS.text,
    fontFamily: 'monospace',
    fontSize: 13,
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
