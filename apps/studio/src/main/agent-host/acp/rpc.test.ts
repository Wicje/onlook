import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { isWindows } from '../../env/platform.js';
import { StdioRpc } from './rpc.js';

const FIXTURE = String.raw`
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim() === '') continue;
    const frame = JSON.parse(line);
    if (frame.method === 'ping') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { pong: frame.params.n } }) + '\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'note', params: { from: 'fixture' } }) + '\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 'srv-1', method: 'ask', params: { q: 'why' } }) + '\n');
    } else if (frame.method === 'hang') {
      // no answer on purpose
    } else if (frame.method === 'garbage') {
      process.stdout.write('not a frame\n');
    } else if (frame.method === 'huge') {
      process.stdout.write('x'.repeat(9 * 1024 * 1024));
    } else if (frame.id === 'srv-1' && frame.result !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'answered', params: frame.result }) + '\n');
    } else if (frame.method === 'bye') {
      process.exit(0);
    }
  }
});
`;

let scratch: string;
let script: string;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'acp-rpc-'));
  script = join(scratch, 'fixture.mjs');
  writeFileSync(script, FIXTURE);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('StdioRpc', () => {
  it('correlates responses, notifications and agent requests over stdio', async () => {
    const noted = deferred<unknown>();
    const asked = deferred<{ id: number | string; method: string; params: unknown }>();
    const answered = deferred<unknown>();
    const peer = new StdioRpc(process.execPath, [script], { deadlineMs: 5_000 }, {
      onNotification: (method, params) => {
        if (method === 'note') noted.resolve(params);
        if (method === 'answered') answered.resolve(params);
      },
      onRequest: (id, method, params) => asked.resolve({ id, method, params }),
    });
    try {
      expect(await peer.request('ping', { n: 3 })).toEqual({ pong: 3 });
      expect(await noted.promise).toEqual({ from: 'fixture' });
      expect(await asked.promise).toEqual({ id: 'srv-1', method: 'ask', params: { q: 'why' } });
      peer.respond('srv-1', { ok: true });
      expect(await answered.promise).toEqual({ ok: true });
    } finally {
      await peer.close();
    }
  });

  it('rejects a request the agent never answers', async () => {
    const peer = new StdioRpc(process.execPath, [script], { deadlineMs: 5_000 });
    try {
      await expect(peer.request('hang', {}, 100)).rejects.toThrow(/did not answer within 100ms/);
    } finally {
      await peer.close();
    }
  });

  it('treats non-protocol stdout as stderr text', async () => {
    const garbage = deferred<string>();
    let seen = '';
    const peer = new StdioRpc(process.execPath, [script], { deadlineMs: 5_000 }, {
      onStderr: (text) => {
        seen += text;
        if (seen.includes('not a frame')) garbage.resolve(seen);
      },
    });
    try {
      peer.notify('garbage', {});
      expect(await garbage.promise).toContain('not a frame');
    } finally {
      await peer.close();
    }
  });

  it('does not report an exit it asked for', async () => {
    const exits: unknown[] = [];
    const peer = new StdioRpc(process.execPath, [script], { deadlineMs: 5_000 }, { onExit: (code) => exits.push(code) });
    await peer.close();
    expect(exits).toEqual([]);
  });

  it('reports an exit nobody asked for', async () => {
    const exit = deferred<number | null>();
    new StdioRpc(process.execPath, ['-e', 'process.exit(3)'], { deadlineMs: 5_000 }, {
      onExit: (code) => exit.resolve(code),
    });
    expect(await exit.promise).toBe(3);
  });

  it('leaves a request with no deadline open until the peer answers or closes', async () => {
    const peer = new StdioRpc(process.execPath, [script], { deadlineMs: 5_000 });
    let settled = false;
    const pending = peer.request('hang', {}, 0).then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(settled).toBe(false);
    await peer.close();
    await pending;
    expect(settled).toBe(true);
  });

  it('refuses a frame that never ends', async () => {
    const peer = new StdioRpc(process.execPath, [script], { deadlineMs: 5_000 });
    try {
      await expect(peer.request('huge', {}, 5_000)).rejects.toThrow(/larger than 8 MiB/);
      expect(peer.isClosed).toBe(true);
    } finally {
      await peer.close();
    }
  });

  it('launches a batch shim on Windows', async () => {
    if (!isWindows()) return;
    const shim = join(scratch, 'opencode.cmd');
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
    const peer = new StdioRpc(shim, [], { deadlineMs: 5_000 });
    try {
      // `spawn` alone refuses a `.cmd`; reaching the fixture proves the shim went through cmd.exe.
      expect(await peer.request('ping', { n: 1 })).toEqual({ pong: 1 });
    } finally {
      await peer.close();
    }
  });
});
