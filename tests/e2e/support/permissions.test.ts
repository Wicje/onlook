import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { decidePermission, unresolvedPermissions, type PermissionEvent } from './permissions.js';

const project = mkdtempSync(join(tmpdir(), 'permission-project-'));
const styles = join(project, 'styles.css');
const previewUrl = 'http://127.0.0.1:4000/second.html';
const scope = { project, previewUrl };

const requested = (requestId: string, toolName: string, input?: unknown): PermissionEvent => ({
  type: 'permission.requested',
  requestId,
  toolName,
  input,
});

describe('unresolvedPermissions', () => {
  it('keeps only requests with no resolution', () => {
    const events: PermissionEvent[] = [
      requested('1', 'edit'),
      requested('2', 'edit'),
      { type: 'permission.resolved', requestId: '1' },
      requested('2', 'edit'),
    ];
    expect(unresolvedPermissions(events).map((event) => event.requestId)).toEqual(['2']);
  });

  it('answers nothing when every request resolved', () => {
    expect(unresolvedPermissions([requested('1', 'edit'), { type: 'permission.resolved', requestId: '1' }])).toEqual([]);
  });
});

describe('decidePermission', () => {
  const edit = {
    path: styles,
    oldString: '#cta { background: #2563eb; color: white; }',
    newString: '#cta { background: #16a34a; color: white; }',
  };

  it('allows exactly the intended edit, named by its path or an edit tool', () => {
    expect(decidePermission(requested('1', styles, edit), scope)).toBe('allow');
    expect(decidePermission(requested('1', 'edit', edit), scope)).toBe('allow');
    // Both the tool name and the argument can be relative to the Project.
    expect(decidePermission(requested('1', 'styles.css', { ...edit, path: 'styles.css' }), scope)).toBe('allow');
  });

  it('resolves a relative path against the Project it runs in', () => {
    expect(decidePermission(requested('1', 'edit', { ...edit, path: 'styles.css' }), scope)).toBe('allow');
    expect(decidePermission(requested('1', 'edit', { ...edit, path: '../styles.css' }), scope)).toBe('deny');
  });

  it('refuses a sibling path that only shares the prefix', () => {
    expect(decidePermission(requested('1', 'edit', { ...edit, path: `${project}-other/styles.css` }), scope)).toBe('deny');
  });

  it('refuses another file inside the Project', () => {
    expect(decidePermission(requested('1', 'edit', { ...edit, path: join(project, 'index.html') }), scope)).toBe('deny');
  });

  it('refuses traversal and a non-edit tool with the same arguments', () => {
    expect(decidePermission(requested('1', 'edit', { ...edit, path: join(project, '..', 'styles.css') }), scope)).toBe('deny');
    expect(decidePermission(requested('1', 'Bash', edit), scope)).toBe('deny');
  });

  it('refuses a familiar edit with an unexpected argument or a different transformation', () => {
    expect(decidePermission(requested('1', 'edit', { ...edit, command: 'rm -rf' }), scope)).toBe('deny');
    expect(decidePermission(requested('1', 'edit', { ...edit, newString: '#cta { color: red; }' }), scope)).toBe('deny');
    expect(decidePermission(requested('1', 'edit', { ...edit, oldString: '#cta { color: blue; }' }), scope)).toBe('deny');
  });

  it('refuses a missing request', () => {
    expect(decidePermission(undefined, scope)).toBe('deny');
  });

  it('allows only the exact Frame it asked for', () => {
    const frame = { project, url: previewUrl, name: 'Agent Frame' };
    expect(decidePermission(requested('2', 'onlook_create_frame', frame), scope)).toBe('allow');
    expect(decidePermission(requested('2', 'onlook_create_frame', { ...frame, name: 'Other' }), scope)).toBe('deny');
    expect(decidePermission(requested('2', 'onlook_create_frame', { ...frame, project: `${project}-other` }), scope)).toBe('deny');
    expect(decidePermission(requested('2', 'onlook_create_frame', { ...frame, url: 'http://127.0.0.1:4000/index.html' }), scope)).toBe('deny');
    expect(decidePermission(requested('2', 'onlook_create_frame', { ...frame, extra: true }), scope)).toBe('deny');
    expect(decidePermission(requested('2', 'edit', frame), scope)).toBe('deny');
    // Exact identity: a wrapper that merely contains the name is not the tool.
    expect(decidePermission(requested('2', 'evil_create_frame', frame), scope)).toBe('deny');
    expect(decidePermission(requested('2', 'create_frame_extra', frame), scope)).toBe('deny');
  });
});
