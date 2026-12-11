/**
 * AI Command Bridge — VS Code Extension Types
 *
 * Shared type definitions for messages, commands, and sessions.
 */

// ─── Risk Levels ───────────────────────────────────────────────

export type RiskLevel = 'low' | 'medium' | 'high';

// ─── Command Status ────────────────────────────────────────────

export type CommandStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'timed_out'
  | 'cancelled'
  | 'executing'
  | 'completed'
  | 'failed';

// ─── Pending Command ───────────────────────────────────────────

export interface PendingCommand {
  commandId: string;
  command: string;
  originalCommand?: string;
  source: string;
  description: string;
  workingDirectory: string;
  riskLevel: RiskLevel;
  status: CommandStatus;
  createdAt: string;
  decidedAt?: string;
  completedAt?: string;
  approvedBy?: string;
  deniedBy?: string;
  decisionReason?: string;
  exitCode?: number;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

// ─── Message Envelope ──────────────────────────────────────────

export interface MessageEnvelope<T = unknown> {
  id: string;
  type: string;
  sessionId: string;
  timestamp: string;
  idempotencyKey?: string;
  payload: T;
}

// ─── Payload Types ─────────────────────────────────────────────

export interface CommandPendingPayload {
  commandId: string;
  command: string;
  source: string;
  description: string;
  workingDirectory: string;
  riskLevel: RiskLevel;
  metadata?: Record<string, unknown>;
}

export interface CommandApprovePayload {
  commandId: string;
  approvedBy: string;
  modifications?: string | null;
}

export interface CommandDenyPayload {
  commandId: string;
  deniedBy: string;
  reason?: string;
}

export interface CommandOutputPayload {
  commandId: string;
  stream: 'stdout' | 'stderr';
  data: string;
  sequence: number;
}

export interface CommandCompletePayload {
  commandId: string;
  exitCode: number;
  duration: number;
  timedOut?: boolean;
  cancelled?: boolean;
  reason?: string;
}

export interface CommandCancelPayload {
  commandId: string;
  reason?: string;
}

export interface CommandStatusPayload {
  commandId: string;
  status: CommandStatus;
  reason?: string;
}

export interface CommandSuggestFixPayload {
  commandId: string;
  failedCommand: string;
  suggestedFix: string;
  reason: string;
}

export interface CommandRollbackPayload {
  commandId: string;
}

export interface CommandCustomPayload {
  command: string;
  description: string;
  idempotencyKey?: string;
}

export interface SessionPairPayload {
  pairingCode: string;
}

export interface SessionPairedPayload {
  sessionId: string;
  extensionName: string;
  pairedAt: string;
}

export interface LogEntryPayload {
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
  source: string;
}

export interface ErrorPayload {
  code: string;
  message: string;
  originalEvent?: string;
}

// ─── Connection State ──────────────────────────────────────────

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'paired';

// ─── Session Info ──────────────────────────────────────────────

export interface SessionInfo {
  sessionId: string;
  pairingCode: string;
  reconnectToken?: string;
  connectedAt: string;
  mobileConnected: boolean;
}

// ─── Config ────────────────────────────────────────────────────

export interface ExtensionConfig {
  serverUrl: string;
  apiKey: string;
  autoConnect: boolean;
  defaultShell: string;
  requireApproval: boolean;
}
