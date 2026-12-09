import { tmpdir } from 'node:os';
import type { AgentConnection } from '@studio/events';
import { log } from '../../log/index.js';
import { devSwitches } from '../../env/dev-switches.js';
import { hostExecutable } from '../../env/executable.js';
import { userEnv, type Env } from '../../env/shell-env.js';
import type { AgentBackend } from '../backend.js';
import { StdioRpc } from './rpc.js';
import { AcpSession, type AcpSessionOptions } from './session.js';

const logger = log('agent-host');

/**
 * A real path, not `execSync('opencode --version')`: probing must not start a TUI.
 * The login-shell environment is the user's, not the project's: `hostExecutable` refuses a
 * project-local binary, and the child is launched with the same environment it was found in.
 */
export async function opencodeBin(cwd: string): Promise<{ bin: string; env: Env } | undefined> {
  const env = await userEnv();
  if (devSwitches.opencodeBin !== undefined) return { bin: devSwitches.opencodeBin, env };
  const bin = hostExecutable('opencode', cwd, env);
  return bin === undefined ? undefined : { bin, env };
}

/**
 * The handshake is the health check: an `opencode` that starts but cannot `initialize` is as useless
 * as a missing one, and only this tells them apart.
 */
export async function probeAcpConnection(timeoutMs = 20_000): Promise<AgentConnection> {
  const resolved = await opencodeBin(tmpdir());
  if (resolved === undefined) return { status: 'cli_missing', harness: 'opencode' };

  const peer = new StdioRpc(resolved.bin, ['acp'], { env: resolved.env, deadlineMs: timeoutMs });
  try {
    const result = (await peer.request('initialize', { protocolVersion: 1, clientCapabilities: {} })) as {
      agentInfo?: { version?: string };
    };
    logger.info('opencode acp reachable', { version: result.agentInfo?.version });
    return { status: 'ok', harness: 'opencode' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('opencode acp unavailable', { error: message });
    return {
      status: message.includes('could not start') ? 'cli_missing' : 'error',
      harness: 'opencode',
      detail: message,
    };
  } finally {
    await peer.close();
  }
}

export async function createAcpSession(options: Omit<AcpSessionOptions, 'bin' | 'env'>): Promise<AgentBackend> {
  const resolved = await opencodeBin(options.cwd);
  // No bare-name fallback: a PATH the resolver just refused must not be searched again by `spawn`.
  return new AcpSession({
    ...options,
    ...(resolved === undefined ? {} : { bin: resolved.bin, env: resolved.env }),
  });
}
