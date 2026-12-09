import { tmpdir } from 'node:os';
import { describe, expect, it } from 'bun:test';
import type { AgentConnection, StudioEvent } from '@studio/events';
import type { BackendState } from '../backend.js';
import { AcpSession } from './session.js';

interface Peer {
  isClosed: boolean;
  respond(id: number | string, result: unknown): void;
  respondError(id: number | string, code: number, message: string): void;
}

interface PermissionParams {
  toolCall?: { toolCallId?: string; title?: string; kind?: string; rawInput?: unknown };
  options?: readonly { optionId?: string; name?: string; kind?: string }[];
}

function makeSession() {
  const events: StudioEvent[] = [];
  const states: BackendState[] = [];
  const connections: AgentConnection[] = [];
  const session = new AcpSession({
    cwd: tmpdir(),
    bin: 'opencode',
    onEvent: (event) => events.push(event),
    onState: (state) => states.push(state),
    onConnection: (connection) => connections.push(connection),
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
