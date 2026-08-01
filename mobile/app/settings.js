/**
 * AI Command Bridge Mobile — Settings Screen
 *
 * Connection management: server URL, API key, pairing, status.
 * Clean modular dark design — no big headings.
 */

import { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  NativeModules,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { bridgeService, ConnectionState } from '../services/bridge';
import { fetchMobileToken } from '../services/api';
import { COLORS, CONNECTION_LABELS } from '../constants/theme';
import { HeaderBar } from './_layout';

function extractHostFromCandidate(candidate) {
  if (!candidate || typeof candidate !== 'string') {
    return '';
  }

  const trimmed = candidate.trim();
  if (!trimmed) {
    return '';
  }

  try {
    if (/^(?:https?|exp):\/\//i.test(trimmed)) {
      const url = new URL(trimmed);
      return url.hostname || '';
    }
  } catch {
    // ignore URL parse failures and continue with fallback parsing
  }

  const plainHost = trimmed
    .replace(/^.*?:\/\//, '')
    .split('/')[0]
    .split('?')[0]
    .split('#')[0]
    .replace(/^\[/, '')
    .replace(/\]$/, '');

  if (!plainHost) {
    return '';
  }

  return plainHost.includes(':') ? plainHost.split(':')[0] : plainHost;
}

function isLoopbackHost(host) {
  if (!host) {
    return true;
  }
  const normalized = host.toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function detectExpoHost() {
  // Try multiple sources for the dev server host
  const sourceCodeUrl = NativeModules?.SourceCode?.scriptURL;
  const expoConstants = NativeModules?.ExponentConstants || NativeModules?.ExpoConstants || {};
  
  // Also try expo-constants if available
  let expoConstantsModule = null;
  try {
    expoConstantsModule = require('expo-constants').default;
  } catch {
    // expo-constants not available
  }
  
  const candidates = [
    sourceCodeUrl,
    expoConstants?.manifest?.debuggerHost,
    expoConstants?.manifest2?.extra?.expoClient?.hostUri,
    expoConstants?.expoConfig?.hostUri,
    expoConstants?.linkingUri,
    expoConstantsModule?.expoConfig?.hostUri,
    expoConstantsModule?.manifest?.debuggerHost,
    expoConstantsModule?.manifest2?.extra?.expoClient?.hostUri,
  ];

  for (const candidate of candidates) {
    const host = extractHostFromCandidate(candidate);
    if (!host || isLoopbackHost(host)) {
      continue;
    }
    return host;
  }

  return '';
}

// Get bridge server URL from expo extra config (passed via BRIDGE_SERVER_URL env var)
function getBridgeConfigFromEnv() {
  try {
    const Constants = require('expo-constants').default;
    const extra = Constants?.expoConfig?.extra || {};
    return {
      serverUrl: extra.bridgeServerUrl || null,
      apiKey: extra.bridgeApiKey || null,
    };
  } catch {
    return { serverUrl: null, apiKey: null };
  }
}

function inferDefaultServerUrl() {
  try {
    // First, check if the npm package passed us a server URL via environment
    const envConfig = getBridgeConfigFromEnv();
    if (envConfig.serverUrl) {
      return envConfig.serverUrl;
    }
    
    // Otherwise, try to detect from Expo's host
    const host = detectExpoHost();

    if (!host) {
      return 'http://localhost:3500';
    }

    return `http://${host}:3500`;
  } catch {
    return 'http://localhost:3500';
  }
}

// Get default API key from environment if available
function getDefaultApiKey() {
  const envConfig = getBridgeConfigFromEnv();
  return envConfig.apiKey || '';
}

// ─── Reusable section card ──────────────────────────────────
function Section({ icon, title, children }) {
  return (
    <View style={s.section}>
      <View style={s.sectionHeader}>
        <Ionicons name={icon} size={14} color={COLORS.textSecondary} />
        <Text style={s.sectionTitle}>{title}</Text>
      </View>
      <View style={s.sectionBody}>{children}</View>
    </View>
  );
}

export default function SettingsScreen() {
  const [serverUrl, setServerUrl] = useState(() => inferDefaultServerUrl());
  const [apiKey, setApiKey] = useState(() => getDefaultApiKey());
  const [pairingCode, setPairingCode] = useState('');
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const [isConnecting, setIsConnecting] = useState(false);

  useEffect(() => {
    const detected = inferDefaultServerUrl();
    const detectedApiKey = getDefaultApiKey();
    
    setServerUrl((current) => {
      const currentHost = extractHostFromCandidate(current);
      const detectedHost = extractHostFromCandidate(detected);

      if (!detectedHost || isLoopbackHost(detectedHost)) {
        return current;
      }

      if (!current || isLoopbackHost(currentHost)) {
        return detected;
      }

      return current;
    });
    
    // If we have an API key from env and current is empty, use it
    setApiKey((current) => {
      if (!current && detectedApiKey) {
        return detectedApiKey;
      }
      return current;
    });

    const unsub = bridgeService.onStateChange((state) => {
      setConnectionState(state);
      setIsConnecting(false);
    });
    const unsubError = bridgeService.on('error', (payload) => {
      Alert.alert('Error', payload.message || 'Unknown error');
    });
    return () => { unsub(); unsubError(); };
  }, []);

  const handleConnect = async () => {
    if (!serverUrl.trim() || !apiKey.trim()) {
      Alert.alert('Missing Fields', 'Please enter server URL and API key');
      return;
    }
    setIsConnecting(true);
    try {
      const token = await fetchMobileToken(serverUrl.trim(), apiKey.trim());
      bridgeService.connect(serverUrl.trim(), token);
    } catch (error) {
      setIsConnecting(false);
      Alert.alert('Connection Failed', error.message || 'Could not connect to server');
    }
  };

  const handleDisconnect = () => bridgeService.disconnect();

  const handlePair = () => {
    const code = pairingCode.trim();
    if (code.length !== 6) {
      Alert.alert('Invalid Code', 'Pairing code must be 6 digits');
      return;
    }
    bridgeService.pair(code);
    setPairingCode('');
  };

  const isConnected =
    connectionState === ConnectionState.CONNECTED ||
    connectionState === ConnectionState.PAIRED;

  const dotColor =
    connectionState === ConnectionState.PAIRED ? COLORS.success :
    connectionState === ConnectionState.CONNECTED ? COLORS.warning :
    connectionState === ConnectionState.CONNECTING ? COLORS.warning :
    COLORS.danger;

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={s.scroll}>

          {/* ─ Connection Status ─ */}
          <Section icon="wifi" title="Connection">
            <View style={[s.statusRow, isConnected && s.statusRowOk]}>
              <View style={[s.dot, { backgroundColor: dotColor }]} />
              <View style={{ flex: 1 }}>
                <Text style={s.statusLabel}>
                  {CONNECTION_LABELS[connectionState] || connectionState}
                </Text>
                {bridgeService.sessionId && (
                  <Text style={s.sessionId}>
                    {bridgeService.sessionId.slice(0, 8)}…
                  </Text>
                )}
              </View>
              {isConnected && (
                <TouchableOpacity style={s.disconnectBtn} onPress={handleDisconnect} activeOpacity={0.7}>
                  <Text style={s.disconnectText}>Disconnect</Text>
                </TouchableOpacity>
              )}
            </View>
          </Section>

          {/* ─ Server Config ─ */}
          {!isConnected && (
            <Section icon="server" title="Server">
              {isLoopbackHost(extractHostFromCandidate(serverUrl)) && (
                <View style={s.warningBox}>
                  <Ionicons name="warning" size={14} color={COLORS.warning} />
                  <Text style={s.warningText}>
                    Replace "localhost" with your PC's IP address (e.g., http://192.168.1.x:3500)
                  </Text>
                </View>
              )}
              <Text style={s.label}>URL</Text>
              <TextInput
                style={s.input}
                value={serverUrl}
                onChangeText={setServerUrl}
                placeholder="http://192.168.x.x:3500"
                placeholderTextColor={COLORS.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />

              <Text style={s.label}>API Key</Text>
              <TextInput
                style={s.input}
                value={apiKey}
                onChangeText={setApiKey}
                placeholder="Your API key"
                placeholderTextColor={COLORS.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
              />

              <TouchableOpacity
                style={[s.primaryBtn, isConnecting && { opacity: 0.4 }]}
                onPress={handleConnect}
                disabled={isConnecting}
                activeOpacity={0.7}
              >
                <Text style={s.primaryBtnText}>
                  {isConnecting ? 'Connecting…' : 'Connect'}
                </Text>
              </TouchableOpacity>
            </Section>
          )}

          {/* ─ Pairing ─ */}
          {connectionState === ConnectionState.CONNECTED && (
            <Section icon="link" title="Pair with VS Code">
              <Text style={s.helpText}>
                Enter the 6-digit code shown in your VS Code extension
              </Text>
              <TextInput
                style={[s.input, s.pairingInput]}
                value={pairingCode}
                onChangeText={(t) => setPairingCode(t.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                placeholderTextColor={COLORS.textMuted}
                keyboardType="number-pad"
                maxLength={6}
                textAlign="center"
              />
              <TouchableOpacity
                style={[s.primaryBtn, pairingCode.length !== 6 && { opacity: 0.35 }]}
                onPress={handlePair}
                disabled={pairingCode.length !== 6}
                activeOpacity={0.7}
              >
                <Text style={s.primaryBtnText}>Pair</Text>
              </TouchableOpacity>
            </Section>
          )}

          {/* ─ About ─ */}
          <Section icon="information-circle" title="About">
            <Text style={s.infoText}>AI Command Bridge v0.1.0</Text>
            <Text style={s.infoSub}>
              Remotely approve AI-suggested commands in VS Code
            </Text>
          </Section>

        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ─── Styles ─────────────────────────────────────────────────────

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },
  scroll: { padding: 14, paddingBottom: 40, paddingTop: 12 },

  // Section
  section: { marginBottom: 16 },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
    paddingHorizontal: 2,
  },
  sectionTitle: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  sectionBody: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },

  // Status
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  statusRowOk: {},
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusLabel: { color: COLORS.text, fontSize: 14, fontWeight: '600' },
  sessionId: { color: COLORS.textMuted, fontSize: 10, fontFamily: 'monospace', marginTop: 2 },
  disconnectBtn: {
    backgroundColor: COLORS.dangerFaded,
    borderWidth: 1,
    borderColor: COLORS.danger + '40',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  disconnectText: { color: COLORS.danger, fontSize: 12, fontWeight: '600' },

  // Form
  label: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 5,
    marginTop: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  helpText: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginBottom: 10,
    lineHeight: 17,
  },
  input: {
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: COLORS.text,
    fontSize: 14,
  },
  pairingInput: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: 10,
    fontFamily: 'monospace',
    paddingVertical: 14,
    textAlign: 'center',
  },

  primaryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 14,
  },
  primaryBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  // Warning box for localhost
  warningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.warning + '15',
    borderWidth: 1,
    borderColor: COLORS.warning + '40',
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
  },
  warningText: {
    flex: 1,
    color: COLORS.warning,
    fontSize: 12,
    lineHeight: 18,
  },

  // About
  infoText: { color: COLORS.text, fontSize: 13, fontWeight: '500' },
  infoSub: { color: COLORS.textMuted, fontSize: 12, marginTop: 4 },
});
