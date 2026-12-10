import type { ChildProcess } from 'node:child_process';
import { signalGroup, startChild } from '../../env/child.js';
import { isWindows } from '../../env/platform.js';
import { executableCommand } from '../../env/windows.js';

/**
 * ACP is newline-delimited JSON-RPC 2.0: every frame carries `jsonrpc`, unlike codex's app-server,
 * whose frames are classified by shape alone (ONL-2xxx). One peer, one child, one buffer.
 */

type RequestId = number | string;

/** A peer that never sends a newline must not grow the buffer without bound. */
const MAX_FRAME_CHARS = 8 * 1024 * 1024;

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface Frame {
  jsonrpc?: string;
  id?: RequestId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

export interface RpcHandlers {
  /** A notification from the agent: no id, no reply. */
  onNotification?: (method: string, params: unknown) => void;
  /** A request from the agent that expects a reply — `session/request_permission` is the one that matters. */
  onRequest?: (id: RequestId, method: string, params: unknown) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onStderr?: (text: string) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  /** Absent for a call with no deadline, such as a turn that runs as long as the agent does. */
  timer?: ReturnType<typeof setTimeout>;
}

class RpcClosedError extends Error {
  constructor(message = 'the agent closed the connection') {
    super(message);
    this.name = 'RpcClosedError';
  }
}

export class StdioRpc {
  private readonly child: ChildProcess;
  private readonly pending = new Map<RequestId, Pending>();
  private buffer = '';
  private nextId = 1;
  private closed = false;
  private closing = false;
  private exited = false;
  private readonly deadlineMs: number;

  constructor(
    command: string,
    args: readonly string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; deadlineMs?: number },
    private readonly handlers: RpcHandlers = {},
  ) {
    this.deadlineMs = options.deadlineMs ?? 30_000;
    // A globally installed CLI is often a `.cmd` shim on Windows, which `spawn` cannot run
    // directly: `executableCommand` goes through cmd.exe for those, and leaves real
    // executables alone.
    const launch = executableCommand(command, [...args]);
    this.child = startChild(launch.bin, launch.args, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(launch.windowsVerbatimArguments === undefined
        ? {}
        : { windowsVerbatimArguments: launch.windowsVerbatimArguments }),
    });

    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => this.read(chunk));
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => this.handlers.onStderr?.(chunk));
    // A write to a child that just died arrives here, not in `write`'s try/catch.
    this.child.stdin?.on('error', (error: Error) => this.fail(error));

    this.child.on('error', (error: Error) => this.fail(new Error(`could not start ${command}: ${error.message}`)));
    this.child.on('exit', (code, signal) => {
      this.exited = true;
      this.fail(new RpcClosedError(`the agent exited (${signal ?? String(code)})`));
      // A close we asked for is already reported by its caller; only an unexpected exit is news.
      if (!this.closing) this.handlers.onExit?.(code, signal);
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  request(method: string, params: unknown, deadlineMs = this.deadlineMs): Promise<unknown> {
    if (this.closed) return Promise.reject(new RpcClosedError());
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      // Zero means no deadline: a turn is bounded by the app's own stop and stall handling,
      // not by the transport.
      const timer = deadlineMs > 0
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`${method} did not answer within ${String(deadlineMs)}ms`));
          }, deadlineMs)
        : undefined;
      this.pending.set(id, { resolve, reject, ...(timer === undefined ? {} : { timer }) });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', method, params });
  }

  respond(id: RequestId, result: unknown): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', id, result });
  }

  respondError(id: RequestId, code: number, message: string): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  /**
   * Ends the child the polite way first: ACP's own `session/cancel` runs before this at the
   * session. Resolves once the child is gone, so a quit cannot leave it holding the worktree.
   */
  async close(graceMs = 2_000): Promise<void> {
    // `fail()` also marks it closed, so closed alone would skip killing a child it left alive.
    if (this.closing) return;
    this.closing = true;
    this.closed = true;
    for (const [, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(new RpcClosedError('the session closed'));
    }
    this.pending.clear();
    if (this.exited) return;
    // Attached before the signal: a listener added after a fast exit never fires.
    const ended = new Promise<void>((resolve) => {
      if (this.exited) resolve();
      else this.child.once('exit', () => resolve());
    });
    this.child.stdin?.end();
    // Windows has no graceful signal for a tree: the polite close is stdin's EOF, and the
    // tree ends only if that did not work. Elsewhere SIGTERM goes first, as before.
    if (isWindows()) {
      const kill = setTimeout(() => {
        if (!this.exited) signalGroup(this.child, 'SIGKILL', 'signal-child');
      }, graceMs);
      try {
        await ended;
      } finally {
        clearTimeout(kill);
      }
      return;
    }
    this.child.kill('SIGTERM');
    // A child that ignores SIGTERM would outlive the session and hold the worktree.
    const kill = setTimeout(() => {
      if (!this.exited) this.child.kill('SIGKILL');
    }, graceMs);
    try {
      await ended;
    } finally {
      clearTimeout(kill);
    }
  }

  private write(frame: Frame): void {
    try {
      this.child.stdin?.write(`${JSON.stringify(frame)}\n`);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line !== '') this.dispatch(line);
      newline = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > MAX_FRAME_CHARS) {
      this.fail(new Error(`the agent sent a frame larger than ${String(MAX_FRAME_CHARS / (1024 * 1024))} MiB`));
      void this.close(0);
    }
  }

  private dispatch(line: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(line) as Frame;
    } catch {
      // The agent's own stdout chatter is not a protocol frame; `--print-logs` sends logs to stderr.
      this.handlers.onStderr?.(line);
      return;
    }

    if (frame.method !== undefined) {
      if (frame.id === undefined) {
        this.handlers.onNotification?.(frame.method, frame.params);
        return;
      }
      this.handlers.onRequest?.(frame.id, frame.method, frame.params);
      return;
    }

    if (frame.id === undefined) return;
    const pending = this.pending.get(frame.id);
    if (pending === undefined) return;
    this.pending.delete(frame.id);
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    if (frame.error !== undefined) {
      pending.reject(new Error(`${frame.error.message} (${String(frame.error.code)})`));
      return;
    }
    pending.resolve(frame.result);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
