/**
 * AI Command Bridge Mobile — Live Logs Screen
 *
 * Real-time terminal output viewer. Compact monospace log viewer.
 */

import { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService } from '../services/bridge';
import { COLORS } from '../constants/theme';
import { HeaderBar } from './_layout';

export default function LogsScreen() {
  const [logs, setLogs] = useState(() => bridgeService.getLogs());
  const [autoScroll, setAutoScroll] = useState(true);
  const flatListRef = useRef(null);

  useEffect(() => {
    setLogs(bridgeService.getLogs());

    const unsubOutput = bridgeService.on('command:output', (payload) => {
      setLogs((prev) => {
        const id = `${payload.commandId}-${payload.sequence}`;
        if (prev.some((e) => e.id === id)) return prev;
        return [
          ...prev,
          {
            id,
            type: 'output',
            stream: payload.stream,
            data: payload.data,
            commandId: payload.commandId,
            timestamp: new Date().toISOString(),
          },
        ];
      });
    });

    const unsubComplete = bridgeService.on('command:complete', (payload) => {
      setLogs((prev) => {
        const id = `complete-${payload.commandId}`;
        if (prev.some((e) => e.id === id)) return prev;
        return [
          ...prev,
          {
            id,
            type: 'complete',
            data: `exit ${payload.exitCode}  (${payload.duration}ms)`,
            commandId: payload.commandId,
            exitCode: payload.exitCode,
            timestamp: new Date().toISOString(),
          },
        ];
      });
    });

    const unsubLog = bridgeService.on('log:entry', (payload) => {
      setLogs((prev) => [
        ...prev,
        {
          id: `log-${Date.now()}-${Math.random()}`,
          type: 'log',
          level: payload.level,
          data: payload.message,
          source: payload.source,
          timestamp: new Date().toISOString(),
        },
      ]);
    });

    return () => { unsubOutput(); unsubComplete(); unsubLog(); };
  }, []);

  useEffect(() => {
    if (autoScroll && logs.length > 0 && flatListRef.current) {
      setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 80);
    }
  }, [logs, autoScroll]);

  const clearLogs = () => {
    bridgeService.clearLogs();
    setLogs([]);
  };

  const getLogColor = (item) => {
    if (item.type === 'output') return item.stream === 'stderr' ? COLORS.stderr : COLORS.stdout;
    if (item.type === 'complete') return item.exitCode === 0 ? COLORS.success : COLORS.danger;
    if (item.type === 'log') {
      if (item.level === 'error') return COLORS.danger;
      if (item.level === 'warn') return COLORS.warning;
      if (item.level === 'debug') return COLORS.textMuted;
      return COLORS.textSecondary;
    }
    return COLORS.text;
  };

  const getPrefix = (item) => {
    if (item.type === 'output') return item.stream === 'stderr' ? 'ERR' : 'OUT';
    if (item.type === 'complete') return '───';
    if (item.type === 'log') return (item.level || 'log').toUpperCase().slice(0, 3);
    return '???';
  };

  const renderLogEntry = ({ item }) => {
    const color = getLogColor(item);
    const prefix = getPrefix(item);
    const time = new Date(item.timestamp).toLocaleTimeString('en-US', {
      hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
    });

    return (
      <View style={s.logRow}>
        <Text style={s.logTime}>{time}</Text>
        <Text style={[s.logPrefix, { color }]}>{prefix}</Text>
        <Text style={[s.logData, { color }]} selectable>{item.data}</Text>
      </View>
    );
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      {/* Hamburger Header */}
      <HeaderBar title="Logs" />
      
      {/* Status toolbar */}
      <View style={s.toolbar}>
        <Text style={s.logCount}>{logs.length} entries</Text>
        <View style={s.toolbarRight}>
          <TouchableOpacity
            style={[s.chipBtn, autoScroll && s.chipBtnActive]}
            onPress={() => setAutoScroll(!autoScroll)}
          >
            <Ionicons
              name={autoScroll ? 'arrow-down' : 'pause'}
              size={11}
              color={autoScroll ? COLORS.primary : COLORS.textSecondary}
            />
            <Text style={[s.chipText, autoScroll && s.chipTextActive]}>
              {autoScroll ? 'Follow' : 'Paused'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.chipBtn} onPress={clearLogs}>
            <Ionicons name="trash-outline" size={11} color={COLORS.textSecondary} />
            <Text style={s.chipText}>Clear</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Log list */}
      <FlatList
        ref={flatListRef}
        data={logs}
        keyExtractor={(item) => item.id}
        renderItem={renderLogEntry}
        contentContainerStyle={s.list}
        ListEmptyComponent={
          <View style={s.empty}>
            <Ionicons name="terminal-outline" size={36} color={COLORS.textMuted} />
            <Text style={s.emptyTitle}>Waiting for output…</Text>
            <Text style={s.emptySub}>
              Terminal output and logs will stream here in real time
            </Text>
          </View>
        }
        onScrollBeginDrag={() => setAutoScroll(false)}
      />
    </SafeAreaView>
  );
}

// ─── Styles ─────────────────────────────────────────────────────

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },

  // Toolbar
  toolbar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  logCount: { color: COLORS.textMuted, fontSize: 11 },
  toolbarRight: { flexDirection: 'row', gap: 6 },
  chipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    backgroundColor: COLORS.surfaceLight,
  },
  chipBtnActive: {
    backgroundColor: COLORS.primaryFaded,
  },
  chipText: { color: COLORS.textSecondary, fontSize: 11, fontWeight: '600' },
  chipTextActive: { color: COLORS.primary },

  // List
  list: { padding: 6 },

  // Log row
  logRow: {
    flexDirection: 'row',
    paddingVertical: 1,
    paddingHorizontal: 8,
  },
  logTime: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontFamily: 'monospace',
    width: 56,
    marginRight: 4,
  },
  logPrefix: {
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
    width: 28,
    marginRight: 6,
  },
  logData: {
    flex: 1,
    fontSize: 11,
    fontFamily: 'monospace',
    lineHeight: 16,
  },

  // Empty
  empty: { alignItems: 'center', justifyContent: 'center', paddingTop: 100 },
  emptyTitle: { color: COLORS.textSecondary, fontSize: 14, fontWeight: '600', marginTop: 12, marginBottom: 6 },
  emptySub: { color: COLORS.textMuted, fontSize: 12, textAlign: 'center', paddingHorizontal: 48, lineHeight: 18 },
});
