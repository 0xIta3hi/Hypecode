/**
 * AI Command Bridge Mobile — Shared Design Tokens
 *
 * VS Code Dark+ inspired palette — no purple, pure dark neutral.
 * Every page imports from here for a single source of truth.
 */

import { Platform } from 'react-native';

// ─── Core palette (VS Code Dark+) ───────────────────────────
export const COLORS = {
  // Backgrounds
  background:    '#1e1e1e',
  surface:       '#252526',
  surfaceLight:  '#2d2d2d',
  surfaceHover:  '#2a2d2e',

  // Accent — VS Code blue (replaces old purple)
  primary:       '#0e639c',
  primaryLight:  '#1177bb',
  primaryFaded:  'rgba(14,99,156,0.15)',

  // Semantic
  success:       '#3fb950',
  successFaded:  'rgba(63,185,80,0.12)',
  warning:       '#d29922',
  warningFaded:  'rgba(210,153,34,0.12)',
  danger:        '#f85149',
  dangerFaded:   'rgba(248,81,73,0.12)',

  // Text
  text:          '#cccccc',
  textSecondary: '#8b8b8b',
  textMuted:     '#6a737d',

  // Borders
  border:        '#3e3e3e',
  borderLight:   '#484848',

  // Terminal / code
  stdout:        '#9cdcfe',
  stderr:        '#f48771',

  // Code block (GitHub-dark)
  codeBg:        '#0d1117',
  codeBorder:    '#30363d',
  codeHeaderBg:  '#161b22',
  codeFg:        '#e6edf3',
};

export const RISK_COLORS = {
  low:    COLORS.success,
  medium: COLORS.warning,
  high:   COLORS.danger,
};

export const STATUS_LABELS = {
  pending:    '⏳ Pending',
  approved:   '✓  Approved',
  denied:     '✗  Denied',
  timed_out:  '⏱  Timed Out',
  cancelled:  '⊘  Cancelled',
  executing:  '⚙  Executing',
  completed:  '✓  Completed',
  failed:     '✗  Failed',
};

export const CONNECTION_LABELS = {
  disconnected: 'Disconnected',
  connecting:   'Connecting…',
  connected:    'Connected',
  paired:       'Paired',
};

export const SPACING = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };
export const RADIUS  = { sm: 4, md: 8, lg: 12, xl: 16, full: 999 };
export const FONT    = { xs: 10, sm: 12, md: 13, lg: 15, xl: 16, mono: Platform.OS === 'ios' ? 'Menlo' : 'monospace' };
