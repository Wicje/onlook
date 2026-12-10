import type { HarnessId } from '@studio/events';

export interface AgentReadiness {
  /** Published by `session.started`; absent until the backend has a session. */
  sessionId?: string;
  /** The harness the connection speaks for, when known. */
  connectionHarness?: HarnessId;
}

/**
 * ACP announces its backend session when it is ready. Before that, main refuses a prompt
 * outright, so the composer must not offer to send one. Other harnesses have no such fact
 * to wait on and keep their existing behavior.
 */
export function isAgentReady({ sessionId, connectionHarness }: AgentReadiness): boolean {
  return sessionId !== undefined || connectionHarness !== 'opencode';
}
