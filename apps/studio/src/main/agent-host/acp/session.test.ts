import { tmpdir } from 'node:os';
import { describe, expect, it } from 'bun:test';
import type { AgentConnection, StudioEvent } from '@studio/events';
import type { BackendState } from '../backend.js';
import { AcpSession, acpCapabilities, acpSessionRequest, sessionAnswer } from './session.js';

interface Peer {
  isClosed: boolean;
  respond(id: number | string, result: unknown): void;
  respondError(id: number | string, code: number, message: string): void;
}

interface PermissionParams {
  toolCall?: { toolCallId?: string; title?: string; kind?: string; rawInput?: unknown };
  options?: readonly { optionId?: string; name?: string; kind?: string }[];
}

function makeSession(onExited?: () => void) {
  const events: StudioEvent[] = [];
  const states: BackendState[] = [];
  const connections: AgentConnection[] = [];
  const session = new AcpSession({
    cwd: tmpdir(),
    bin: 'opencode',
    onEvent: (event) => events.push(event),
    onState: (state) => states.push(state),
    onConnection: (connection) => connections.push(connection),
    ...(onExited === undefined ? {} : { onExited }),
  });
  const answered: { id: number | string; result: unknown }[] = [];
  const peer: Peer = {
    isClosed: false,
    respond: (id, result) => answered.push({ id, result }),
    respondError: (id, code, message) => answered.push({ id, result: { code, message } }),
  };
  (session as unknown as { peer: Peer }).peer = peer;
  return { session, events, states, answered, peer };
}

function ask(session: AcpSession, id: number, params: PermissionParams): void {
  (session as unknown as { onRequest(id: number, method: string, params: unknown): void })
    .onRequest(id, 'session/request_permission', params);
}

const offered: PermissionParams = {
  toolCall: { toolCallId: 'call-1', title: 'Write the file', kind: 'edit', rawInput: { path: 'a.ts' } },
  options: [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ],
};

describe('acpSessionRequest', () => {
  const servers = [{ name: 'onlook', url: 'http://127.0.0.1:1/mcp/token', headers: [] }];

  it('starts a new session when there is nothing to resume', () => {
    expect(acpSessionRequest(undefined, 'C:\\work', servers)).toEqual({
      method: 'session/new',
      params: { cwd: 'C:\\work', mcpServers: servers },
    });
  });

  it('resumes a stored session without replaying it', () => {
    expect(acpSessionRequest('ses_1', 'C:\\work', servers)).toEqual({
      method: 'session/resume',
      params: { sessionId: 'ses_1', cwd: 'C:\\work', mcpServers: servers },
    });
  });
});

describe('acpCapabilities', () => {
  it('reads what the agent advertised, not what the product usually does', () => {
    expect(acpCapabilities(undefined)).toEqual({ canResume: false, canHttpMcp: false });
    expect(acpCapabilities({ mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } })).toEqual({
      canResume: true,
      canHttpMcp: true,
    });
    expect(acpCapabilities({ mcpCapabilities: { sse: true } })).toEqual({ canResume: false, canHttpMcp: false });
  });
});

describe('sessionAnswer', () => {
  it('refuses an answer that is not a session object', () => {
    expect(() => sessionAnswer(null, 'session/resume')).toThrow(/answered no session/);
    expect(() => sessionAnswer(['a'], 'session/new')).toThrow(/answered no session/);
    expect(() => sessionAnswer({ sessionId: 7 }, 'session/new')).toThrow(/invalid session id/);
    expect(() => sessionAnswer({ sessionId: '' }, 'session/new')).toThrow(/invalid session id/);
  });

  it('allows a resume answer with no id, since the caller already knows it', () => {
    expect(sessionAnswer({ configOptions: [] }, 'session/resume')).toEqual({ configOptions: [] });
  });
});

describe('AcpSession without a resolved executable', () => {
  it('announces cli_missing instead of searching the PATH again', async () => {
    const events: StudioEvent[] = [];
    const connections: AgentConnection[] = [];
    const session = new AcpSession({
      cwd: tmpdir(),
      onEvent: (event) => events.push(event),
      onState: () => {},
      onConnection: (connection) => connections.push(connection),
    });

    await (session as unknown as { connect(): Promise<void> }).connect();

    expect(connections).toEqual([
      { status: 'cli_missing', harness: 'opencode', detail: 'opencode was not found on the user PATH' },
    ]);
    expect(events.some((event) => event.type === 'session.error')).toBe(true);
  });
});

describe('AcpSession permissions', () => {
  it('keeps the request open when the answer was never offered', () => {
    const { session, events, answered } = makeSession();
    ask(session, 7, offered);

    expect(events.some((event) => event.type === 'permission.requested')).toBe(true);
    expect(session.needsAttention).toBe(true);

    expect(session.respond('7', 'made-up-option')).toBe(false);
    expect(answered).toEqual([]);
    expect(session.needsAttention).toBe(true);

    expect(session.respond('7', 'allow-once')).toBe(true);
    expect(answered).toEqual([
      { id: 7, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } },
    ]);
    expect(session.needsAttention).toBe(false);

    const resolved = events.filter((event) => event.type === 'permission.resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ requestId: '7', optionId: 'allow-once', outcome: 'allow_once' });

    // The request is gone: a second answer is stale, not a second response.
    expect(session.respond('7', 'allow-once')).toBe(false);
    expect(answered).toHaveLength(1);
  });

  it('reports the outcome of an always-allow and a reject', () => {
    const always = makeSession();
    ask(always.session, 8, offered);
    expect(always.session.respond('8', 'allow-always')).toBe(true);
    expect(always.events.filter((event) => event.type === 'permission.resolved')[0]).toMatchObject({ outcome: 'allow_always' });

    const reject = makeSession();
    ask(reject.session, 9, offered);
    expect(reject.session.respond('9', 'reject-once')).toBe(true);
    expect(reject.events.filter((event) => event.type === 'permission.resolved')[0]).toMatchObject({ outcome: 'deny' });
  });

  it('refuses every answer when the agent offered no options', () => {
    const { session, answered } = makeSession();
    ask(session, 10, { toolCall: { toolCallId: 'call-2', title: 'Unknown' }, options: [] });

    expect(session.respond('10', 'allow-once')).toBe(false);
    expect(answered).toEqual([]);
    expect(session.needsAttention).toBe(true);
  });

  it('refuses an answer for a request it never received', () => {
    const { session, answered } = makeSession();
    expect(session.respond('missing', 'allow-once')).toBe(false);
    expect(answered).toEqual([]);
  });

  it('refuses an answer once the peer is closed', () => {
    const { session, answered, peer } = makeSession();
    ask(session, 11, offered);
    peer.isClosed = true;

    expect(session.respond('11', 'allow-once')).toBe(false);
    expect(answered).toEqual([]);
    expect(session.needsAttention).toBe(true);
  });

  it('never draws an unknown option kind as consent', () => {
    const { session, events } = makeSession();
    ask(session, 12, { toolCall: { toolCallId: 'call-3' }, options: [{ optionId: 'future', name: 'Future option', kind: 'something_new' }] });

    const request = events.find((event) => event.type === 'permission.requested');
    expect(request).toMatchObject({ options: [{ optionId: 'future', kind: 'reject_once' }] });
    expect(session.respond('12', 'future')).toBe(true);
    expect(events.find((event) => event.type === 'permission.resolved')).toMatchObject({ outcome: 'deny' });
  });

  it('keeps the question parked until the last request is answered', () => {
    const { session, answered } = makeSession();
    ask(session, 13, offered);
    ask(session, 14, offered);
    expect(session.questionParkedSince).toBeDefined();

    expect(session.respond('13', 'allow-once')).toBe(true);
    expect(session.questionParkedSince).toBeDefined();

    expect(session.respond('14', 'allow-once')).toBe(true);
    expect(session.questionParkedSince).toBeUndefined();
    expect(answered).toHaveLength(2);
  });

  it('dismisses every parked request at once', async () => {
    const { session, events, answered } = makeSession();
    ask(session, 15, offered);
    ask(session, 16, offered);

    expect(await session.dismissQuestion()).toBe(true);

    expect(answered).toEqual([
      { id: 15, result: { outcome: { outcome: 'cancelled' } } },
      { id: 16, result: { outcome: { outcome: 'cancelled' } } },
    ]);
    expect(events.filter((event) => event.type === 'permission.resolved' && event.dismissed === true)).toHaveLength(2);
    expect(session.needsAttention).toBe(false);
    expect(session.questionParkedSince).toBeUndefined();
    expect(await session.dismissQuestion()).toBe(false);
  });

  it('keeps one prompt in flight and ignores its late answer after a local stop', async () => {
    const { session, events } = makeSession();
    let settle: ((value: unknown) => void) | undefined;
    const peer = {
      ...((session as unknown as { peer: Peer }).peer),
      notify: () => {},
      close: async () => {},
      request: (method: string, _params?: unknown, _deadline?: number) => {
        if (method === 'session/prompt') return new Promise<unknown>((resolve) => { settle = resolve; });
        return Promise.resolve({});
      },
    };
    const internals = session as unknown as {
      sessionId: string;
      peer: typeof peer;
      endTurn(reason: string, message: string): void;
      pendingPrompt?: { abandoned: boolean };
    };
    internals.sessionId = 's';
    internals.peer = peer;

    expect(session.prompt('one')).toBe(true);
    // An unanswered prompt owns the session: no second turn can start beside it.
    expect(session.prompt('two')).toBe(false);

    internals.endTurn('interrupted', 'the turn was stopped');
    internals.pendingPrompt!.abandoned = true;
    settle!({ stopReason: 'end_turn' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The late answer added no turn of its own, and the next prompt can begin.
    expect(events.filter((event) => event.type === 'turn.ended')).toHaveLength(1);
    expect(session.prompt('two')).toBe(true);
  });

  it('retires a child that ignores cancellation after the real four seconds', async () => {
    let exited = 0;
    const { session, events } = makeSession(() => { exited += 1; });
    let rejectPrompt: ((error: Error) => void) | undefined;
    let closed = false;
    const peer = {
      ...((session as unknown as { peer: Peer }).peer),
      notify: () => {},
      close: async () => {
        closed = true;
        rejectPrompt?.(new Error('the session closed'));
      },
      request: (method: string) => {
        if (method !== 'session/prompt') return Promise.resolve({});
        return new Promise<unknown>((_resolve, reject) => { rejectPrompt = reject; });
      },
    };
    const internals = session as unknown as { sessionId?: string; peer: typeof peer; pendingPrompt?: unknown };
    internals.sessionId = 's';
    internals.peer = peer;

    expect(session.prompt('E2E_IGNORE_CANCEL')).toBe(true);
    await session.interrupt();
    await new Promise((resolve) => setTimeout(resolve, 4_200));

    expect(closed).toBe(true);
    expect(exited).toBe(1);
    expect(internals.pendingPrompt).toBeUndefined();
    expect(events.filter((event) => event.type === 'turn.ended')).toHaveLength(1);
    // This session is retired; the host is told to start a fresh one next time.
    expect(session.prompt('another')).toBe(false);
  }, 10_000);

  it('refuses a repeated request id instead of replacing the first request', () => {
    const { session, answered } = makeSession();
    ask(session, 17, offered);
    ask(session, 17, offered);

    expect(answered).toEqual([
      { id: 17, result: { code: -32600, message: 'duplicate permission request id 17' } },
    ]);
    expect(session.respond('17', 'allow-once')).toBe(true);
  });
});
