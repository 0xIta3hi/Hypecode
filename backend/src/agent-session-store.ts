/**
 * AI Command Bridge — Agent Session Store
 *
 * Manages event logs for agent context switching.
 * Persists AgentSession and AgentEvent objects to .hypecode/session.json.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { logger } from './logger.js';
import type { AgentSession, AgentEvent, FileChangePayload, ErrorPayload, CommandPayload } from './types.js';

export class AgentSessionStore {
  private sessions = new Map<string, AgentSession>();
  private sessionToProjectRoot = new Map<string, string>();

  /**
   * Register a project root for a session (called by extension on startup).
   * This tells the store where to persist the event log.
   */
  registerProjectRoot(sessionId: string, projectRoot: string): void {
    this.sessionToProjectRoot.set(sessionId, projectRoot);
    logger.debug(`Registered project root for session ${sessionId}: ${projectRoot}`);
  }

  /**
   * Create a new agent session or load existing one from disk.
   * Called once per session to initialize the event log.
   */
  async initializeSession(sessionId: string, projectRoot: string, activeAgent: string): Promise<AgentSession> {
    // Store mapping
    this.sessionToProjectRoot.set(sessionId, projectRoot);

    // Try to load from disk
    const session = await this.loadSessionFromDisk(sessionId, projectRoot);

    if (session) {
      this.sessions.set(sessionId, session);
      logger.info(`Loaded existing agent session from disk: ${sessionId}`);
      return session;
    }

    // Create new session
    const newSession: AgentSession = {
      id: sessionId,
      project_root: projectRoot,
      active_agent: activeAgent,
      events: [],
      created_at: Date.now(),
    };

    this.sessions.set(sessionId, newSession);
    await this.persistSessionToDisk(sessionId, newSession);
    logger.info(`Created new agent session: ${sessionId}`);
    return newSession;
  }

  /**
   * Add a file change event to the session.
   */
  async addFileChangeEvent(
    sessionId: string,
    agent: string,
    payload: FileChangePayload,
    projectRoot?: string
  ): Promise<AgentEvent | null> {
    const session = this.getSession(sessionId);
    if (!session) {
      logger.warn(`Session not found: ${sessionId}`);
      return null;
    }

    // Register project root if provided and not already registered
    if (projectRoot && !this.sessionToProjectRoot.has(sessionId)) {
      this.sessionToProjectRoot.set(sessionId, projectRoot);
      logger.debug(`Registered project root for session ${sessionId}: ${projectRoot}`);
    }

    const event: AgentEvent = {
      id: uuidv4(),
      timestamp: Date.now(),
      type: 'file_change',
      agent,
      payload,
    };

    session.events.push(event);
    await this.persistSessionToDisk(sessionId, session);
    logger.debug(`Added file change event to session ${sessionId}: ${payload.path}`);

    return event;
  }

  /**
   * Add a command execution event to the session.
   */
  async addCommandEvent(
    sessionId: string,
    agent: string,
    payload: CommandPayload
  ): Promise<AgentEvent | null> {
    const session = this.getSession(sessionId);
    if (!session) {
      logger.warn(`Session not found: ${sessionId}`);
      return null;
    }

    const event: AgentEvent = {
      id: uuidv4(),
      timestamp: Date.now(),
      type: 'command_run',
      agent,
      payload,
    };

    session.events.push(event);
    await this.persistSessionToDisk(sessionId, session);
    logger.debug(`Added command event to session ${sessionId}`);

    return event;
  }

  /**
   * Add an error event (context limit, network failure, etc.).
   */
  async addErrorEvent(
    sessionId: string,
    agent: string,
    payload: ErrorPayload
  ): Promise<AgentEvent | null> {
    const session = this.getSession(sessionId);
    if (!session) {
      logger.warn(`Session not found: ${sessionId}`);
      return null;
    }

    const event: AgentEvent = {
      id: uuidv4(),
      timestamp: Date.now(),
      type: 'error',
      agent,
      payload,
    };

    session.events.push(event);
    await this.persistSessionToDisk(sessionId, session);
    logger.warn(`Added error event to session ${sessionId}: ${payload.code}`);

    return event;
  }

  /**
   * Record an agent switch event.
   */
  async switchAgent(sessionId: string, fromAgent: string, toAgent: string): Promise<AgentEvent | null> {
    const session = this.getSession(sessionId);
    if (!session) {
      logger.warn(`Session not found: ${sessionId}`);
      return null;
    }

    session.active_agent = toAgent;

    const event: AgentEvent = {
      id: uuidv4(),
      timestamp: Date.now(),
      type: 'agent_switch',
      agent: fromAgent,
      payload: { to_agent: toAgent, switched_at: Date.now() },
    };

    session.events.push(event);
    await this.persistSessionToDisk(sessionId, session);
    logger.info(`Agent switched in session ${sessionId}: ${fromAgent} → ${toAgent}`);

    return event;
  }

  /**
   * Get a session by ID (from memory).
   */
  getSession(sessionId: string): AgentSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  /**
   * Query events by type and optional agent filter.
   */
  queryEvents(
    sessionId: string,
    type?: AgentEvent['type'],
    agent?: string
  ): AgentEvent[] {
    const session = this.getSession(sessionId);
    if (!session) {
      return [];
    }

    return session.events.filter((event) => {
      if (type && event.type !== type) {
        return false;
      }
      if (agent && event.agent !== agent) {
        return false;
      }
      return true;
    });
  }

  /**
   * Get all events since a timestamp (for context handoff).
   */
  getEventsSince(sessionId: string, timestamp: number): AgentEvent[] {
    const session = this.getSession(sessionId);
    if (!session) {
      return [];
    }

    return session.events.filter((event) => event.timestamp >= timestamp);
  }

  /**
   * Load session from disk (.hypecode/session.json).
   */
  private async loadSessionFromDisk(sessionId: string, projectRoot: string): Promise<AgentSession | null> {
    try {
      const sessionPath = path.join(projectRoot, '.hypecode', 'session.json');
      const data = await fs.readFile(sessionPath, 'utf-8');
      const parsed = JSON.parse(data) as AgentSession;

      // Validate that it matches the expected session ID
      if (parsed.id === sessionId) {
        return parsed;
      }

      logger.warn(`Session ID mismatch when loading from disk: ${sessionId} !== ${parsed.id}`);
      return null;
    } catch (err) {
      // File doesn't exist or can't be read — this is normal for new sessions
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }

      logger.error(`Failed to load session from disk: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Persist session to disk (.hypecode/session.json).
   */
  private async persistSessionToDisk(sessionId: string, session: AgentSession): Promise<void> {
    try {
      const projectRoot = this.sessionToProjectRoot.get(sessionId);
      if (!projectRoot) {
        logger.warn(`No project root registered for session ${sessionId}`);
        return;
      }

      const hypecodeDir = path.join(projectRoot, '.hypecode');
      const sessionPath = path.join(hypecodeDir, 'session.json');

      // Ensure .hypecode directory exists
      await fs.mkdir(hypecodeDir, { recursive: true });

      // Write session JSON
      await fs.writeFile(sessionPath, JSON.stringify(session, null, 2), 'utf-8');
      logger.debug(`Persisted agent session to disk: ${sessionPath}`);
    } catch (err) {
      logger.error(`Failed to persist session to disk: ${(err as Error).message}`);
    }
  }

  /**
   * Get the full timeline (all events) for a session.
   */
  getFullTimeline(sessionId: string): AgentEvent[] {
    const session = this.getSession(sessionId);
    if (!session) {
      return [];
    }
    // Return a copy to prevent external mutations
    return JSON.parse(JSON.stringify(session.events));
  }

  /**
   * Get all events from a session (returns a copy).
   * Used by handoff summarizer to generate context for next agent.
   */
  getSessionEvents(sessionId: string): AgentEvent[] {
    const session = this.getSession(sessionId);
    if (!session) {
      return [];
    }

    // Return a copy to prevent external mutations
    return JSON.parse(JSON.stringify(session.events));
  }

  /**
   * Cleanup: flush any pending writes (no-op for now, can be extended).
   */
  async dispose(): Promise<void> {
    this.sessions.clear();
    this.sessionToProjectRoot.clear();
    logger.info('AgentSessionStore disposed');
  }
}
