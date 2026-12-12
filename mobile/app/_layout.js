/**
 * AI Command Bridge Mobile — Root Layout
 *
 * ChatGPT-style layout with hamburger menu drawer.
 * Main screen is chat/CLI, sidebar contains navigation.
 */

import { useState, useEffect, createContext, useContext } from 'react';
import { Stack, useRouter, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  View,
  Text,
  TouchableOpacity,
  Modal,
  StyleSheet,
  Dimensions,
  Pressable,
  Animated,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, RADIUS, FONT } from '../constants/theme';
import { bridgeService, ConnectionState } from '../services/bridge';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const DRAWER_WIDTH = SCREEN_WIDTH * 0.78;

// ─── Drawer Context ──────────────────────────────────────────

const DrawerContext = createContext({
  isOpen: false,
  open: () => {},
  close: () => {},
  toggle: () => {},
});

export const useDrawer = () => useContext(DrawerContext);

// ─── Menu Items ──────────────────────────────────────────────

const MENU_ITEMS = [
  { route: '/orchestrator', label: 'Orchestrator', icon: 'git-network', description: 'Live agents, diffs & activity' },
  { route: '/chat', label: 'Agent CLI', icon: 'terminal', description: 'Interactive agent terminal' },
  { route: '/index', label: 'Commands', icon: 'code-slash', description: 'Approve & run commands' },
  { route: '/timeline', label: 'Timeline', icon: 'time', description: 'Visual history & time-travel' },
  { route: '/logs', label: 'Logs', icon: 'document-text', description: 'View command history' },
  { route: '/settings', label: 'Settings', icon: 'settings-sharp', description: 'Connection & preferences' },
];

// ─── Drawer Component ────────────────────────────────────────

function Drawer({ isOpen, onClose }) {
  const router = useRouter();
  const pathname = usePathname();
  const [connectionState, setConnectionState] = useState(bridgeService.state);
  const slideAnim = useState(new Animated.Value(-DRAWER_WIDTH))[0];

  useEffect(() => {
    const unsub = bridgeService.onStateChange(setConnectionState);
    return unsub;
  }, []);

  useEffect(() => {
    Animated.timing(slideAnim, {
      toValue: isOpen ? 0 : -DRAWER_WIDTH,
      duration: 250,
      useNativeDriver: true,
    }).start();
  }, [isOpen]);

  const dotColor = () => {
    if (connectionState === ConnectionState.PAIRED) return COLORS.success;
    if (connectionState === ConnectionState.CONNECTED) return COLORS.warning;
    if (connectionState === ConnectionState.CONNECTING) return COLORS.warning;
    return COLORS.danger;
  };

  const connectionLabel = () => {
    if (connectionState === ConnectionState.PAIRED) return 'Connected to PC';
    if (connectionState === ConnectionState.CONNECTED) return 'Connected (not paired)';
    if (connectionState === ConnectionState.CONNECTING) return 'Connecting...';
    return 'Disconnected';
  };

  const navigateTo = (route) => {
    onClose();
    setTimeout(() => router.push(route), 150);
  };

  return (
    <Modal
      visible={isOpen}
      transparent
      animationType="none"
      onRequestClose={onClose}
    >
      <View style={styles.drawerOverlay}>
        <Pressable style={styles.drawerBackdrop} onPress={onClose} />
        <Animated.View
          style={[
            styles.drawerContainer,
            { transform: [{ translateX: slideAnim }] }
          ]}
        >
          <SafeAreaView style={styles.drawerInner} edges={['top', 'left', 'bottom']}>
            {/* Header */}
            <View style={styles.drawerHeader}>
              <View style={styles.drawerLogoRow}>
                <View style={styles.drawerLogo}>
                  <Ionicons name="code-working" size={22} color={COLORS.primary} />
                </View>
                <View>
                  <Text style={styles.drawerTitle}>AI Command Bridge</Text>
                  <View style={styles.connectionRow}>
                    <View style={[styles.connectionDot, { backgroundColor: dotColor() }]} />
                    <Text style={styles.connectionText}>{connectionLabel()}</Text>
                  </View>
                </View>
              </View>
            </View>

            {/* Menu Items */}
            <View style={styles.menuContainer}>
              {MENU_ITEMS.map((item) => {
                const isActive = pathname === item.route || 
                  (item.route === '/index' && pathname === '/') ||
                  (item.route === '/chat' && pathname === '/agents');
                return (
                  <TouchableOpacity
                    key={item.route}
                    style={[styles.menuItem, isActive && styles.menuItemActive]}
                    onPress={() => navigateTo(item.route)}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.menuIcon, isActive && styles.menuIconActive]}>
                      <Ionicons 
                        name={item.icon} 
                        size={20} 
                        color={isActive ? COLORS.primary : COLORS.textSecondary} 
                      />
                    </View>
                    <View style={styles.menuTextContainer}>
                      <Text style={[styles.menuLabel, isActive && styles.menuLabelActive]}>
                        {item.label}
                      </Text>
                      <Text style={styles.menuDesc} numberOfLines={1}>
                        {item.description}
                      </Text>
                    </View>
                    {isActive && <View style={styles.menuActiveBar} />}
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Footer */}
            <View style={styles.drawerFooter}>
              <View style={styles.footerDivider} />
              <Text style={styles.footerText}>Mobile Copilot Controller</Text>
              <Text style={styles.footerVersion}>v1.0.0</Text>
            </View>
          </SafeAreaView>
        </Animated.View>
      </View>
    </Modal>
  );
}

// ─── Header Bar ──────────────────────────────────────────────

export function HeaderBar({ title, showMenu = true, rightComponent }) {
  const drawer = useDrawer();
  
  return (
    <View style={styles.headerBar}>
      {showMenu ? (
        <TouchableOpacity 
          style={styles.menuButton} 
          onPress={drawer.toggle}
          activeOpacity={0.7}
        >
          <Ionicons name="menu" size={24} color={COLORS.text} />
        </TouchableOpacity>
      ) : (
        <View style={styles.menuButton} />
      )}
      <Text style={styles.headerTitle} numberOfLines={1}>{title}</Text>
      {rightComponent || <View style={styles.menuButton} />}
    </View>
  );
}

// ─── Root Layout ─────────────────────────────────────────────

export default function RootLayout() {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const drawerValue = {
    isOpen: drawerOpen,
    open: () => setDrawerOpen(true),
    close: () => setDrawerOpen(false),
    toggle: () => setDrawerOpen((prev) => !prev),
  };

  return (
    <DrawerContext.Provider value={drawerValue}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerShown: false,
            animation: 'fade',
            contentStyle: { backgroundColor: COLORS.background },
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="orchestrator" />
          <Stack.Screen name="chat" />
          <Stack.Screen name="timeline" />
          <Stack.Screen name="logs" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="agents" />
        </Stack>
        <Drawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)} />
      </SafeAreaProvider>
    </DrawerContext.Provider>
  );
}

// ─── Styles ──────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Drawer
  drawerOverlay: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  drawerBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  drawerContainer: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: DRAWER_WIDTH,
    backgroundColor: COLORS.surface,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    shadowColor: '#000',
    shadowOffset: { width: 4, height: 0 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 10,
  },
  drawerInner: {
    flex: 1,
  },
  
  // Drawer Header
  drawerHeader: {
    padding: SPACING.lg,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  drawerLogoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
  },
  drawerLogo: {
    width: 42,
    height: 42,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primaryFaded,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerTitle: {
    fontSize: FONT.lg,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: 2,
  },
  connectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  connectionDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  connectionText: {
    fontSize: FONT.xs,
    color: COLORS.textSecondary,
  },

  // Menu
  menuContainer: {
    flex: 1,
    paddingTop: SPACING.md,
    paddingHorizontal: SPACING.sm,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.md,
    marginBottom: SPACING.xs,
    position: 'relative',
  },
  menuItemActive: {
    backgroundColor: COLORS.primaryFaded,
  },
  menuIcon: {
    width: 36,
    height: 36,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: SPACING.md,
  },
  menuIconActive: {
    backgroundColor: 'rgba(14,99,156,0.25)',
  },
  menuTextContainer: {
    flex: 1,
  },
  menuLabel: {
    fontSize: FONT.md,
    fontWeight: '600',
    color: COLORS.text,
    marginBottom: 2,
  },
  menuLabelActive: {
    color: COLORS.primaryLight,
  },
  menuDesc: {
    fontSize: FONT.xs,
    color: COLORS.textMuted,
  },
  menuActiveBar: {
    position: 'absolute',
    left: 0,
    top: 8,
    bottom: 8,
    width: 3,
    backgroundColor: COLORS.primary,
    borderRadius: 2,
  },

  // Footer
  drawerFooter: {
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.lg,
  },
  footerDivider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginBottom: SPACING.md,
  },
  footerText: {
    fontSize: FONT.xs,
    color: COLORS.textMuted,
    marginBottom: 2,
  },
  footerVersion: {
    fontSize: FONT.xs,
    color: COLORS.textMuted,
    opacity: 0.6,
  },

  // Header Bar
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  menuButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    fontSize: FONT.lg,
    fontWeight: '600',
    color: COLORS.text,
    textAlign: 'center',
  },
});
