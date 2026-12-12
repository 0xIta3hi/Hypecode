/**
 * AI Command Bridge Mobile — Visual Timeline & Time-Travel
 *
 * Displays a chronological history of workspace events (commands, file edits).
 * Allows rolling back state to pre-command snapshots.
 */

import { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  Alert,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService, ConnectionState } from '../services/bridge';
import { COLORS, SPACING, RADIUS, FONT } from '../constants/theme';
import { HeaderBar } from './_layout';

export default function TimelineScreen() {
  const [events, setEvents] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [connectionState, setConnectionState] = useState(bridgeService.state);

  // ─── Fetch Timeline ──────────────────────────────────────────

  const fetchTimeline = useCallback(() => {
    if (bridgeService.state === ConnectionState.PAIRED) {
      setRefreshing(true);
      bridgeService.requestTimeline();
      // Safety timeout for refreshing state
      setTimeout(() => setRefreshing(false), 2000);
    }
  }, []);

  useEffect(() => {
    const unsubState = bridgeService.onStateChange(setConnectionState);
    
    // Initial fetch
    fetchTimeline();

    // Listen for sync response
    const unsubSync = bridgeService.on('timeline:sync', (data) => {
      // Sort events newest first
      const sorted = [...(data.events || [])].sort((a, b) => b.timestamp - a.timestamp);
      setEvents(sorted);
      setRefreshing(false);
    });

    // Listen for live updates
    const unsubFile = bridgeService.on('agent:file-change', (payload) => {
      setEvents(prev => [{
        id: `live-file-${Date.now()}`,
        type: 'file_change',
        timestamp: Date.now(),
        payload
      }, ...prev]);
    });

    const unsubCommand = bridgeService.on('agent:command-run', (payload) => {
      setEvents(prev => [{
        id: `live-cmd-${Date.now()}`,
        type: 'command_run',
        timestamp: Date.now(),
        payload
      }, ...prev]);
    });

    return () => {
      unsubState();
      unsubSync();
      unsubFile();
      unsubCommand();
    };
  }, [fetchTimeline]);

  // ─── Rollback Logic ─────────────────────────────────────────

  const handleRollback = (hash, command) => {
    Alert.alert(
      'Time Travel Rollback',
      `Are you sure you want to revert the workspace to the state before executing:\n\n"${command}"?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { 
          text: 'Revert', 
          style: 'destructive',
          onPress: () => {
            bridgeService.rollbackTo(hash);
            Alert.alert('Rollback Triggered', 'Request sent to VS Code.');
          }
        },
      ]
    );
  };

  // ─── Rendering ──────────────────────────────────────────────

  const renderEvent = ({ item }) => {
    const isCommand = item.type === 'command_run';
    const isFile = item.type === 'file_change';
    const isError = item.type === 'error';
    const isAgentSwitch = item.type === 'agent_switch';

    const time = new Date(item.timestamp).toLocaleTimeString([], { 
      hour: '2-digit', minute: '2-digit', second: '2-digit' 
    });

    // Extract snapshot hash if present (in command_run payload)
    const snapshotHash = isCommand ? item.payload?.snapshot_hash : null;

    return (
      <View style={s.eventCard}>
        {/* Timeline track */}
        <View style={s.trackContainer}>
          <View style={s.trackLine} />
          <View style={[s.trackDot, { 
            backgroundColor: isCommand ? COLORS.primary : isFile ? COLORS.success : isError ? COLORS.danger : COLORS.textMuted 
          }]} />
        </View>

        <View style={s.eventContent}>
          <View style={s.eventHeader}>
            <View style={s.typeLabel}>
              <Ionicons 
                name={isCommand ? 'terminal-outline' : isFile ? 'document-outline' : 'alert-circle-outline'} 
                size={12} 
                color={COLORS.textSecondary} 
              />
              <Text style={s.typeText}>{item.type.replace('_', ' ').toUpperCase()}</Text>
            </View>
            <Text style={s.eventTime}>{time}</Text>
          </View>

          {isCommand && (
            <View style={s.cmdBody}>
              <Text style={s.cmdText} numberOfLines={2}>{item.payload.command}</Text>
              <View style={s.cmdMeta}>
                <Text style={[s.exitCode, { color: item.payload.exit_code === 0 ? COLORS.success : COLORS.danger }]}>
                  exit {item.payload.exit_code}
                </Text>
              </View>
              {snapshotHash && (
                <TouchableOpacity 
                  style={s.revertBtn}
                  onPress={() => handleRollback(snapshotHash, item.payload.command)}
                >
                  <Ionicons name="arrow-undo-outline" size={14} color={COLORS.primaryLight} />
                  <Text style={s.revertBtnText}>Revert to Before</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {isFile && (
            <View style={s.fileBody}>
              <Text style={s.filePath} numberOfLines={1}>{item.payload.path}</Text>
              <Text style={s.fileAction}>
                Modified by {item.payload.agentName || item.agent || 'agent'}
              </Text>
            </View>
          )}

          {isError && (
            <View style={s.errorBody}>
              <Text style={s.errorText} numberOfLines={3}>{item.payload.raw || item.payload.code}</Text>
            </View>
          )}

          {isAgentSwitch && (
            <View style={s.switchBody}>
              <Text style={s.switchText}>Switched to {item.payload.to_agent}</Text>
            </View>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <HeaderBar 
        title="Visual Timeline" 
        rightComponent={
          <TouchableOpacity style={s.refreshBtn} onPress={fetchTimeline}>
            <Ionicons name="refresh" size={20} color={COLORS.text} />
          </TouchableOpacity>
        }
      />

      {connectionState !== ConnectionState.PAIRED && (
        <View style={s.warningBanner}>
          <Ionicons name="information-circle" size={16} color="#FFF" />
          <Text style={s.warningText}>Connect to PC to view session timeline</Text>
        </View>
      )}

      <FlatList
        data={events}
        keyExtractor={(item) => item.id}
        renderItem={renderEvent}
        contentContainerStyle={s.list}
        refreshControl={
          <RefreshControl 
            refreshing={refreshing} 
            onRefresh={fetchTimeline}
            tintColor={COLORS.primary}
            colors={[COLORS.primary]}
          />
        }
        ListEmptyComponent={
          <View style={s.empty}>
            <Ionicons name="time-outline" size={48} color={COLORS.textMuted} />
            <Text style={s.emptyTitle}>Timeline is empty</Text>
            <Text style={s.emptySub}>
              Events like command executions and file edits will appear here chronologically.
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

  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.warning,
    paddingVertical: 8,
    paddingHorizontal: SPACING.md,
    gap: 8,
  },
  warningText: {
    color: '#FFF',
    fontSize: FONT.xs,
    fontWeight: '600',
  },

  list: {
    padding: SPACING.md,
    paddingBottom: 40,
  },

  // Event Card
  eventCard: {
    flexDirection: 'row',
    marginBottom: 0,
  },
  trackContainer: {
    width: 30,
    alignItems: 'center',
    position: 'relative',
  },
  trackLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: COLORS.border,
  },
  trackDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    marginTop: 18,
    borderWidth: 2,
    borderColor: COLORS.background,
    zIndex: 1,
  },

  eventContent: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    marginBottom: SPACING.lg,
    marginLeft: SPACING.sm,
    borderWidth: 1,
    borderBottomWidth: 3,
    borderColor: COLORS.border,
  },
  eventHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.sm,
  },
  typeLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  typeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.5,
  },
  eventTime: {
    fontSize: 10,
    color: COLORS.textMuted,
  },

  // Body Styles
  cmdBody: {
    gap: 6,
  },
  cmdText: {
    color: COLORS.text,
    fontSize: FONT.sm,
    fontFamily: 'monospace',
    backgroundColor: COLORS.surfaceLight,
    padding: 6,
    borderRadius: RADIUS.sm,
  },
  cmdMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  exitCode: {
    fontSize: 10,
    fontWeight: '600',
  },
  revertBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(14,99,156,0.1)',
    alignSelf: 'flex-start',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: RADIUS.sm,
    marginTop: 4,
  },
  revertBtnText: {
    color: COLORS.primaryLight,
    fontSize: 11,
    fontWeight: '700',
  },

  fileBody: {
    gap: 4,
  },
  filePath: {
    color: COLORS.text,
    fontSize: FONT.sm,
    fontWeight: '600',
  },
  fileAction: {
    color: COLORS.textMuted,
    fontSize: 11,
  },

  errorBody: {
    backgroundColor: 'rgba(235, 87, 87, 0.05)',
    padding: 8,
    borderRadius: RADIUS.sm,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.danger,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 11,
    fontFamily: 'monospace',
  },

  switchBody: {
    paddingVertical: 4,
  },
  switchText: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: '600',
    fontStyle: 'italic',
  },

  // Empty
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 80,
  },
  emptyTitle: {
    color: COLORS.textSecondary,
    fontSize: FONT.md,
    fontWeight: '700',
    marginTop: 16,
    marginBottom: 8,
  },
  emptySub: {
    color: COLORS.textMuted,
    fontSize: FONT.sm,
    textAlign: 'center',
    paddingHorizontal: 40,
    lineHeight: 20,
  },
});
