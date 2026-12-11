/**
 * Shared types for Hypecode
 */

export type CommandStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'timed_out'
  | 'cancelled'
  | 'executing'
  | 'completed'
  | 'failed';

export type SessionStatus =
  | 'created'
  | 'paired'
  | 'disconnected'
  | 'expired'
  | 'closed';

export interface MessageEnvelope<T = unknown> {
  id: string;
  type: string;
  sessionId: string;
  timestamp: string;
  idempotencyKey?: string;
  payload: T;
}

export interface Session {
  id: string;
  pairingCode: string;
  extensionSocketId: string | null;
  mobileSocketId: string | null;
  extensionReconnectToken: string;
  mobileReconnectToken: string | null;
  status: SessionStatus;
  createdAt: Date;
  expiresAt: Date;
  lastActivityAt: Date;
  extensionDisconnectedAt?: Date;
  mobileDisconnectedAt?: Date;
  metadata: Record<string, unknown>;
}

export interface SessionInfo {
  sessionId: string;
  pairingCode: string;
  reconnectToken?: string;
  connectedAt: string;
  mobileConnected: boolean;
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'paired';

export interface CLISessionConfig {
  agent: 'copilot' | 'claude' | 'ollama-claude' | string;
  args?: string[];
  cwd?: string;
}

export interface CLIOutputEvent {
  sessionId: string;
  data: string;
  timestamp: string;
}

export interface CLIStatusEvent {
  sessionId: string;
  running: boolean;
  exitCode?: number;
  error?: string;
}

export interface ServerConfig {
  port: number;
  host: string;
  corsOrigins: string | string[];
  sessionExpiry: number;
  apiKey?: string;
}

export interface ClientConfig {
  serverUrl: string;
  apiKey?: string;
  cwd?: string;
}

export interface CommandRecord {
  commandId: string;
  sessionId: string;
  command: string;
  originalCommand?: string;
  source: string;
  description?: string;
  workingDirectory?: string;
  status: CommandStatus;
  riskLevel: string;
  createdAt: Date;
  decidedAt?: Date;
  approvedBy?: string;
  deniedBy?: string;
  decisionReason?: string;
  completedAt?: Date;
  exitCode?: number;
  timedOut?: boolean;
  cancelled?: boolean;
  idempotencyKey?: string;
}

export interface PendingApprovalRecord {
  approvalId: string;
  sessionId: string;
  command: string;
  description?: string;
  status: 'pending' | 'allow' | 'deny' | 'timed_out' | 'cancelled';
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
  reason?: string;
}

// ─── Agent Context Switching Types ──────────────────────────────

export interface FileChangePayload {
  path: string;
  diff: string;
  before_hash: string;
  after_hash: string;
  projectRoot?: string;
}

export interface CommandPayload {
  command: string;
  exit_code: number;
  output: string;
  snapshot_hash?: string;
}

export interface CommandRollbackToPayload {
  hash: string;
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

export interface ErrorPayload {
  code: string;
  raw: string;
  triggered_handoff: boolean;
}

export interface AgentEvent {
  id: string;
  timestamp: number;
  type: 'file_change' | 'command_run' | 'command_output' | 'agent_switch' | 'error';
  agent: string;
  payload: FileChangePayload | CommandPayload | ErrorPayload | Record<string, unknown>;
}

export interface AgentSession {
  id: string;
  project_root: string;
  active_agent: string;
  events: AgentEvent[];
  created_at: number;
}
