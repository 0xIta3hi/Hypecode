/**
 * AI Command Bridge Mobile — Multi-Agent Orchestrator Screen
 *
 * Live view of everything happening on your laptop:
 * - Active managed & detected laptop agents (status, cwd, current task, PID)
 * - Launch / Focus / Stop agents remotely
 * - Real-time file-edit attribution with expandable unified diffs
 * - Inline command approvals and command results
 */

import { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService, ConnectionState } from '../services/bridge';
import { COLORS, RISK_COLORS, SPACING, RADIUS, FONT } from '../constants/theme';
import { HeaderBar } from './_layout';

const AGENT_STATUS_COLORS = {
  running: COLORS.success,
  starting: COLORS.warning,
  waiting_approval: COLORS.warning,
  idle: COLORS.primaryLight,
  stopped: COLORS.textMuted,
  error: COLORS.danger,
};

const QUICK_LAUNCH_AGENTS = [
  { id: 'agy', label: 'Antigravity' },
  { id: 'claude', label: 'Claude' },
  { id: 'copilot', label: 'Copilot' },
  { id: 'ollama-claude', label: 'Ollama' },
  { id: 'codex', label: 'Codex' },
];

export default function OrchestratorScreen() {
  const router = useRouter();
  const initialOrch = bridgeService.getOrchestrationState();
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const [agents, setAgents] = useState(() => initialOrch?.agents || []);
  const [activeAgentId, setActiveAgentId] = useState(() => initialOrch?.activeAgentId || null);
  const [activities, setActivities] = useState(() => initialOrch?.recentActivities || []);
  const [pendingCommands, setPendingCommands] = useState(() =>
    bridgeService.getCommands().filter((c) => c.status === 'pending')
  );
  const [expandedDiffs, setExpandedDiffs] = useState({});
  const [refreshing, setRefreshing] = useState(false);

  const isPaired = connectionState === ConnectionState.PAIRED;

  const refreshState = useCallback(() => {
    if (bridgeService.state === ConnectionState.PAIRED) {
      setRefreshing(true);
      bridgeService.requestOrchestrationState();
      setTimeout(() => setRefreshing(false), 1200);
    }
  }, []);

  useEffect(() => {
    const unsubState = bridgeService.onStateChange(setConnectionState);

    const unsubOrchState = bridgeService.on('orchestration:state', (state) => {
      if (!state) return;
      setAgents(Array.isArray(state.agents) ? state.agents : []);
      setActiveAgentId(state.activeAgentId || null);
      if (Array.isArray(state.recentActivities)) {
        setActivities(state.recentActivities);
      }
      setRefreshing(false);
    });

    const unsubAgentUpdate = bridgeService.on('orchestration:agent-update', (agent) => {
      if (!agent?.agentId) return;
      setAgents((prev) => {
        const idx = prev.findIndex((a) => a.agentId === agent.agentId);
        if (idx === -1) return [agent, ...prev];
        const copy = [...prev];
        copy[idx] = agent;
        return copy;
      });
    });

    const unsubActivity = bridgeService.on('orchestration:activity', (act) => {
      if (!act?.id) return;
      setActivities((prev) => {
        if (prev.some((a) => a.id === act.id)) return prev;
        return [act, ...prev].slice(0, 100);
      });
    });

    const unsubPending = bridgeService.on('command:pending', (cmd) => {
      setPendingCommands((prev) => {
        if (prev.some((c) => c.commandId === cmd.commandId)) return prev;
        return [{ ...cmd, status: 'pending' }, ...prev];
      });
    });

    const unsubStatus = bridgeService.on('command:status', (payload) => {
      setPendingCommands((prev) =>
        prev.filter((c) => !(c.commandId === payload.commandId && payload.status !== 'pending'))
      );
    });

    const unsubComplete = bridgeService.on('command:complete', (payload) => {
      setPendingCommands((prev) => prev.filter((c) => c.commandId !== payload.commandId));
    });

    const unsubSync = bridgeService.on('session:sync', (sync) => {
      if (Array.isArray(sync?.pendingCommands)) {
        setPendingCommands(sync.pendingCommands);
      }
      if (sync?.orchestrationState) {
        setAgents(sync.orchestrationState.agents || []);
        setActiveAgentId(sync.orchestrationState.activeAgentId || null);
        setActivities(sync.orchestrationState.recentActivities || []);
      }
    });

    refreshState();

    return () => {
      unsubState();
      unsubOrchState();
      unsubAgentUpdate();
      unsubActivity();
      unsubPending();
      unsubStatus();
      unsubComplete();
      unsubSync();
    };
  }, [refreshState]);

  const toggleDiff = (id) => {
    setExpandedDiffs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleLaunchAgent = (agentType) => {
    if (!isPaired) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    bridgeService.startAgent(agentType);
  };

  const handleApprove = (commandId) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    bridgeService.approveCommand(commandId);
    setPendingCommands((prev) => prev.filter((c) => c.commandId !== commandId));
  };

  const handleDeny = (commandId) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    bridgeService.denyCommand(commandId, 'Denied from Orchestrator');
    setPendingCommands((prev) => prev.filter((c) => c.commandId !== commandId));
  };

  const renderActivity = ({ item }) => {
    const isFile = item.kind === 'file_change';
    const isError = item.kind === 'error';
    const isCmd = item.kind === 'command_submitted' || item.kind === 'command_completed' || item.kind === 'command_decided';
    const expanded = !!expandedDiffs[item.id];
    const time = new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    const accent = isError
      ? COLORS.danger
      : isFile
        ? COLORS.success
        : isCmd
          ? COLORS.primaryLight
          : COLORS.textSecondary;

    return (
      <View style={s.activityCard}>
        <View style={s.activityHeader}>
          <View style={[s.agentTag, { borderColor: accent + '60', backgroundColor: accent + '18' }]}>
            <Text style={[s.agentTagText, { color: accent }]} numberOfLines={1}>
              {item.agentName}
            </Text>
          </View>
          <Text style={s.activityTime}>{time}</Text>
        </View>

        <Text style={s.activityTitle}>{item.title}</Text>
        {item.detail ? <Text style={s.activityDetail} numberOfLines={3}>{item.detail}</Text> : null}

        {isFile && item.diff ? (
          <View style={s.diffWrap}>
            <TouchableOpacity style={s.diffToggle} onPress={() => toggleDiff(item.id)}>
              <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={14} color={COLORS.primaryLight} />
              <Text style={s.diffToggleText}>{expanded ? 'Hide diff' : `View diff (${item.path})`}</Text>
            </TouchableOpacity>
            {expanded && (
              <ScrollView horizontal style={s.diffBox}>
                <Text style={s.diffText} selectable>{item.diff}</Text>
              </ScrollView>
            )}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <HeaderBar
        title="Orchestrator"
        rightComponent={
          <TouchableOpacity style={s.refreshBtn} onPress={refreshState}>
            <Ionicons name="refresh" size={20} color={COLORS.text} />
          </TouchableOpacity>
        }
      />

      {/* Quick Launch Row */}
      <View style={s.launchBar}>
        <Text style={s.launchLabel}>Launch:</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.launchChips}>
          {QUICK_LAUNCH_AGENTS.map((a) => (
            <TouchableOpacity
              key={a.id}
              style={[s.launchChip, !isPaired && { opacity: 0.4 }]}
              disabled={!isPaired}
              onPress={() => handleLaunchAgent(a.id)}
            >
              <Ionicons name="add" size={14} color={COLORS.success} />
              <Text style={s.launchChipText}>{a.label}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      {/* Active Agents Strip */}
      <View style={s.agentsSection}>
        <Text style={s.sectionHeader}>
          ACTIVE AGENTS ({agents.filter((a) => a.status !== 'stopped').length})
        </Text>
        {agents.length === 0 ? (
          <Text style={s.emptyAgents}>
            {isPaired ? 'No agents running on laptop yet — launch one above.' : 'Connect & pair in Settings first.'}
          </Text>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.agentRow}>
            {agents.map((agent) => {
              const color = AGENT_STATUS_COLORS[agent.status] || COLORS.textMuted;
              const isActive = agent.agentId === activeAgentId;
              return (
                <View key={agent.agentId} style={[s.agentCard, isActive && s.agentCardActive]}>
                  <View style={s.agentCardTop}>
                    <View style={[s.statusDot, { backgroundColor: color }]} />
                    <Text style={s.agentName} numberOfLines={1}>{agent.name}</Text>
                    <Text style={s.managedBadge}>{agent.managed ? 'CLI' : 'PC'}</Text>
                  </View>
                  <Text style={s.agentStatusText}>{agent.status.replace('_', ' ')}</Text>
                  <Text style={s.agentTask} numberOfLines={2}>
                    {agent.currentTask || agent.cwd}
                  </Text>
                  <Text style={s.agentFiles}>
                    {agent.editedFiles?.length || 0} file(s) edited
                  </Text>
                  <View style={s.agentActions}>
                    <TouchableOpacity
                      style={s.miniBtn}
                      onPress={() => bridgeService.focusAgent(agent.agentId)}
                    >
                      <Text style={s.miniBtnText}>{isActive ? 'Focused' : 'Focus'}</Text>
                    </TouchableOpacity>
                    {agent.managed && agent.status !== 'stopped' && (
                      <>
                        <TouchableOpacity
                          style={s.miniBtn}
                          onPress={() => router.push('/chat')}
                        >
                          <Text style={s.miniBtnText}>Terminal</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[s.miniBtn, s.stopMiniBtn]}
                          onPress={() => bridgeService.stopAgent(agent.agentId)}
                        >
                          <Text style={[s.miniBtnText, { color: COLORS.danger }]}>Stop</Text>
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>

      {/* Inline Pending Approvals */}
      {pendingCommands.length > 0 && (
        <View style={s.approvalsWrap}>
          {pendingCommands.map((cmd) => {
            const rc = RISK_COLORS[cmd.riskLevel] || COLORS.warning;
            return (
              <View key={cmd.commandId} style={s.approvalCard}>
                <View style={s.approvalTop}>
                  <Text style={[s.approvalRisk, { color: rc }]}>{cmd.riskLevel?.toUpperCase()} RISK</Text>
                  <Text style={s.approvalSource}>{cmd.agentName || cmd.source}</Text>
                </View>
                <Text style={s.approvalCmd} numberOfLines={2}>$ {cmd.command}</Text>
                <View style={s.approvalBtns}>
                  <TouchableOpacity style={[s.appBtn, s.denyBtn]} onPress={() => handleDeny(cmd.commandId)}>
                    <Text style={[s.appBtnText, { color: COLORS.danger }]}>Deny</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[s.appBtn, s.allowBtn]} onPress={() => handleApprove(cmd.commandId)}>
                    <Text style={[s.appBtnText, { color: COLORS.success }]}>Allow</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}
        </View>
      )}

      {/* Live Orchestration Activity Stream */}
      <FlatList
        data={activities}
        keyExtractor={(item) => item.id}
        renderItem={renderActivity}
        contentContainerStyle={s.feed}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refreshState} tintColor={COLORS.primaryLight} />
        }
        ListEmptyComponent={
          <View style={s.emptyFeed}>
            <Ionicons name="pulse-outline" size={40} color={COLORS.textMuted} />
            <Text style={s.emptyFeedTitle}>Waiting for laptop activity</Text>
            <Text style={s.emptyFeedSub}>
              Agent runs, file diffs, and command executions will stream here live.
            </Text>
          </View>
        }
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },
  refreshBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  launchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  launchLabel: { color: COLORS.textSecondary, fontSize: 12, fontWeight: '600' },
  launchChips: { flexDirection: 'row', gap: 6 },
  launchChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.successFaded,
    borderWidth: 1,
    borderColor: COLORS.success + '55',
  },
  launchChipText: { color: COLORS.success, fontSize: 12, fontWeight: '600' },

  agentsSection: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  sectionHeader: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  emptyAgents: { color: COLORS.textMuted, fontSize: 12, paddingHorizontal: 12 },
  agentRow: { paddingHorizontal: 12, gap: 10 },
  agentCard: {
    width: 220,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
  },
  agentCardActive: { borderColor: COLORS.primaryLight },
  agentCardTop: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  agentName: { flex: 1, color: COLORS.text, fontSize: 13, fontWeight: '700' },
  managedBadge: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    backgroundColor: COLORS.surfaceLight,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  agentStatusText: { color: COLORS.textSecondary, fontSize: 11, textTransform: 'uppercase', marginBottom: 4 },
  agentTask: { color: COLORS.text, fontSize: 12, minHeight: 32, marginBottom: 4 },
  agentFiles: { color: COLORS.textMuted, fontSize: 11, marginBottom: 8 },
  agentActions: { flexDirection: 'row', gap: 6 },
  miniBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  stopMiniBtn: { borderColor: COLORS.danger + '60', backgroundColor: COLORS.dangerFaded },
  miniBtnText: { color: COLORS.text, fontSize: 11, fontWeight: '600' },

  approvalsWrap: { padding: 10, gap: 8, backgroundColor: COLORS.surface },
  approvalCard: {
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.warning,
    borderRadius: RADIUS.md,
    padding: 10,
  },
  approvalTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  approvalRisk: { fontSize: 10, fontWeight: '700' },
  approvalSource: { color: COLORS.textSecondary, fontSize: 11 },
  approvalCmd: { color: COLORS.codeFg, fontFamily: FONT.mono, fontSize: 12, marginBottom: 8 },
  approvalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  appBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: RADIUS.sm, borderWidth: 1 },
  denyBtn: { backgroundColor: COLORS.dangerFaded, borderColor: COLORS.danger + '60' },
  allowBtn: { backgroundColor: COLORS.successFaded, borderColor: COLORS.success + '60' },
  appBtnText: { fontSize: 12, fontWeight: '700' },

  feed: { padding: 12, gap: 8, paddingBottom: 32 },
  activityCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
    marginBottom: 8,
  },
  activityHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  agentTag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, borderWidth: 1, maxWidth: '72%' },
  agentTagText: { fontSize: 11, fontWeight: '700' },
  activityTime: { color: COLORS.textMuted, fontSize: 11 },
  activityTitle: { color: COLORS.text, fontSize: 13, fontWeight: '600' },
  activityDetail: { color: COLORS.textSecondary, fontSize: 12, marginTop: 4 },
  diffWrap: { marginTop: 6 },
  diffToggle: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  diffToggleText: { color: COLORS.primaryLight, fontSize: 12, fontWeight: '600' },
  diffBox: {
    marginTop: 6,
    backgroundColor: COLORS.codeBg,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.codeBorder,
    padding: 8,
    maxHeight: 200,
  },
  diffText: { color: COLORS.codeFg, fontFamily: FONT.mono, fontSize: 11, lineHeight: 16 },

  emptyFeed: { alignItems: 'center', justifyContent: 'center', paddingTop: 72 },
  emptyFeedTitle: { color: COLORS.textSecondary, fontSize: 15, fontWeight: '600', marginTop: 10 },
  emptyFeedSub: { color: COLORS.textMuted, fontSize: 12, textAlign: 'center', paddingHorizontal: 36, marginTop: 4 },
});
