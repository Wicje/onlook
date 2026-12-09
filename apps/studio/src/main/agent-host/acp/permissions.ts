import type { Env } from '../../env/shell-env.js';

/**
 * OpenCode's own permission policy, not Onlook's: without one, its build mode auto-approves
 * edits and shell commands, and Onlook's approval card never sees them. Inline content is
 * authoritative while it is set, so these asks also outrank a Project or global allow rule;
 * that is deliberate, because Onlook's card is the approval surface here. A person's own
 * inline rules are kept after Onlook's, so their explicit allow or deny still wins.
 */
export function withOnlookPermissions(env: Env): Env {
  const asks = [
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'shell', resource: '*', effect: 'ask' },
  ];
  const existing = env['OPENCODE_CONFIG_CONTENT'];
  if (existing === undefined) {
    return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions: asks }) };
  }
  let config: unknown;
  try {
    config = JSON.parse(existing);
  } catch {
    // Their content is not ours to rewrite: leave it exactly as it is.
    return env;
  }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return env;
  const record = config as { permissions?: unknown };
  const theirs = Array.isArray(record.permissions) ? record.permissions : [];
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...record, permissions: [...asks, ...theirs] }),
  };
}
