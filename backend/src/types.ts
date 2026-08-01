/**
 * AI Command Bridge — Shared Types (Backend)
 */

export interface MessageEnvelope<T = unknown> {
  id: string;
  type: string;
  sessionId: string;
  timestamp: string;
  payload: T;
}

export interface Session {
  id: string;
  pairingCode: string;
  extensionSocketId: string | null;
  mobileSocketId: string | null;
  createdAt: Date;
  expiresAt: Date;
  metadata: Record<string, unknown>;
}

export interface CommandRecord {
  commandId: string;
  sessionId: string;
  command: string;
  source: string;
  status: string;
  riskLevel: string;
  createdAt: Date;
  decidedAt?: Date;
  completedAt?: Date;
  exitCode?: number;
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
