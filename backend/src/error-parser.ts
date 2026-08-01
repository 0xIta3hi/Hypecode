/**
 * AI Command Bridge — Error Parser
 *
 * Detects and classifies errors from AI agents.
 * Identifies context limit errors and other critical failures.
 */

import { logger } from './logger.js';
import type { ErrorPayload } from './types.js';

export class ErrorParser {
  /**
   * Error patterns for each agent.
   * If any pattern matches the error text, it's classified as that error type.
   */
  private static readonly ERROR_PATTERNS: Record<string, Record<string, RegExp[]>> = {
    'claude-code': {
      context_limit: [
        /context length exceeded/i,
        /context limit/i,
        /max.*tokens/i,
        /token limit/i,
        /too many tokens/i,
        /exceeds maximum/i,
      ],
      rate_limit: [
        /rate.*limit/i,
        /rate_limited/i,
        /too many requests/i,
        /throttled/i,
      ],
      auth_error: [
        /unauthorized/i,
        /authentication failed/i,
        /invalid api key/i,
        /api key.*invalid/i,
      ],
      network_error: [
        /connection.*refused/i,
        /connection.*timeout/i,
        /econnrefused/i,
        /etimedout/i,
        /network error/i,
      ],
    },
    codex: {
      context_limit: [
        /context_length_exceeded/i,
        /max completion tokens/i,
        /exceeds max tokens/i,
        /token count.*exceeded/i,
        /context.*limit/i,
      ],
      rate_limit: [
        /rate_limit_exceeded/i,
        /rate limit/i,
        /429/,
      ],
      auth_error: [
        /authentication_error/i,
        /invalid.*key/i,
        /unauthorized/i,
        /403/,
      ],
      network_error: [
        /connection error/i,
        /network error/i,
        /timeout/i,
        /503/,
      ],
    },
    ollama: {
      context_limit: [
        /context length/i,
        /context size.*exceeded/i,
        /model context limit/i,
        /exceeds context window/i,
        /sequence too long/i,
      ],
      rate_limit: [
        /rate.*limit/i,
        /throttle/i,
      ],
      auth_error: [
        /unauthorized/i,
        /authentication/i,
      ],
      network_error: [
        /connection.*refused/i,
        /connection.*timeout/i,
        /econnrefused/i,
        /network/i,
      ],
    },
  };

  /**
   * Detect if error text matches a context limit pattern for the given agent.
   */
  static detectContextLimitError(errorText: string, agent: string): boolean {
    const patterns = this.ERROR_PATTERNS[agent]?.context_limit ?? [];
    return patterns.some((pattern) => pattern.test(errorText));
  }

  /**
   * Parse error text and return structured ErrorPayload.
   * Classifies the error and determines if it should trigger a handoff.
   */
  static parseError(errorText: string, agent: string): ErrorPayload {
    const isContextLimit = this.detectContextLimitError(errorText, agent);

    // Determine error code
    let code = 'UNKNOWN_ERROR';

    if (isContextLimit) {
      code = 'CONTEXT_LIMIT_EXCEEDED';
    } else {
      const patternGroups = this.ERROR_PATTERNS[agent] ?? {};
      for (const [errorType, patterns] of Object.entries(patternGroups)) {
        if (errorType === 'context_limit') continue; // already checked
        if ((patterns as RegExp[]).some((pattern) => pattern.test(errorText))) {
          code = errorType.toUpperCase();
          break;
        }
      }
    }

    const payload: ErrorPayload = {
      code,
      raw: errorText,
      triggered_handoff: isContextLimit,
    };

    return payload;
  }

  /**
   * Get all known error codes for an agent.
   * Useful for debugging and logging.
   */
  static getKnownErrorCodes(agent: string): string[] {
    const patterns = this.ERROR_PATTERNS[agent];
    if (!patterns) {
      return [];
    }

    return Object.keys(patterns).map((key) => key.toUpperCase());
  }

  /**
   * Register a new error pattern for an agent.
   * Allows dynamic pattern registration at runtime.
   */
  static registerPattern(agent: string, errorType: string, pattern: RegExp): void {
    if (!this.ERROR_PATTERNS[agent]) {
      this.ERROR_PATTERNS[agent] = {};
    }

    if (!this.ERROR_PATTERNS[agent][errorType]) {
      this.ERROR_PATTERNS[agent][errorType] = [];
    }

    this.ERROR_PATTERNS[agent][errorType].push(pattern);
    logger.debug(`Registered error pattern for ${agent}/${errorType}: ${pattern.source}`);
  }

  /**
   * Log error classification for debugging.
   */
  static logErrorClassification(errorText: string, agent: string, payload: ErrorPayload): void {
    logger.warn(`Error classified for ${agent}:`, {
      code: payload.code,
      triggered_handoff: payload.triggered_handoff,
      error_preview: errorText.slice(0, 100),
    });
  }
}
