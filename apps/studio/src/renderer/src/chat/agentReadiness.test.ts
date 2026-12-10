import { describe, expect, it } from 'bun:test';
import { isAgentReady } from './agentReadiness.js';

describe('isAgentReady', () => {
  it('waits for an ACP session, then allows it', () => {
    expect(isAgentReady({ connectionHarness: 'opencode' })).toBe(false);
    expect(isAgentReady({ connectionHarness: 'opencode', sessionId: 'p1' })).toBe(true);
  });

  it('keeps waiting through a disconnection or a failed initialization', () => {
    expect(isAgentReady({ connectionHarness: 'opencode' })).toBe(false);
    expect(isAgentReady({ connectionHarness: 'opencode', sessionId: undefined })).toBe(false);
  });

  it('allows a replacement session as soon as it is announced', () => {
    expect(isAgentReady({ connectionHarness: 'opencode', sessionId: 'p1' })).toBe(true);
    expect(isAgentReady({ connectionHarness: 'opencode', sessionId: 'p2' })).toBe(true);
  });

  it('does not gate harnesses that publish no readiness fact', () => {
    expect(isAgentReady({ connectionHarness: 'claude' })).toBe(true);
    expect(isAgentReady({ connectionHarness: 'codex' })).toBe(true);
    expect(isAgentReady({})).toBe(true);
  });

  it('follows a Project switch back to ACP', () => {
    expect(isAgentReady({ connectionHarness: 'claude', sessionId: 'c1' })).toBe(true);
    expect(isAgentReady({ connectionHarness: 'opencode' })).toBe(false);
  });
});
