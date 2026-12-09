import { describe, expect, it } from 'bun:test';
import { withOnlookPermissions } from './permissions.js';

const asks = [
  { action: 'edit', resource: '*', effect: 'ask' },
  { action: 'shell', resource: '*', effect: 'ask' },
];

describe('withOnlookPermissions', () => {
  it('asks before edits and shell commands, and changes nothing else', () => {
    const env = { PATH: 'C:\\tools', HOME: 'C:\\Users\\me' };
    const result = withOnlookPermissions(env);

    expect(result['PATH']).toBe(env.PATH);
    expect(result['HOME']).toBe(env.HOME);
    expect(JSON.parse(result['OPENCODE_CONFIG_CONTENT'] ?? '')).toEqual({ permissions: asks });
    // A new object: the caller's environment is not edited in place.
    expect(env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT');
  });

  it('adds its asks to an empty inline policy instead of treating it as a decision', () => {
    const result = withOnlookPermissions({ OPENCODE_CONFIG_CONTENT: '{}' });
    expect(JSON.parse(result['OPENCODE_CONFIG_CONTENT'] ?? '')).toEqual({ permissions: asks });
  });

  it("keeps the person's rules after Onlook's, so their explicit rule wins", () => {
    const theirs = [{ action: 'edit', resource: '*', effect: 'allow' }];
    const result = withOnlookPermissions({
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: 'x', permissions: theirs }),
    });
    expect(JSON.parse(result['OPENCODE_CONFIG_CONTENT'] ?? '')).toEqual({ model: 'x', permissions: [...asks, ...theirs] });
  });

  it('leaves inline content it cannot merge exactly as it is', () => {
    for (const content of ['not json', '[]', 'null']) {
      const env = { OPENCODE_CONFIG_CONTENT: content };
      expect(withOnlookPermissions(env)).toBe(env);
    }
  });
});
