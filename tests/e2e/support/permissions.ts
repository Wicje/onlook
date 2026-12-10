import { isAbsolute, join, resolve } from 'node:path';
import { isWithin, samePath } from './paths.js';

export interface PermissionEvent {
  type: string;
  requestId?: string;
  toolName?: string;
  input?: unknown;
}

export interface FixtureScope {
  /** The disposable Project's worktree. */
  project: string;
  /** The preview server the agent may add a Frame for. */
  previewUrl: string;
}

/** Requests still waiting for an answer, oldest first: a resolved one is never answered again. */
export function unresolvedPermissions(events: readonly PermissionEvent[]): PermissionEvent[] {
  const open = new Map<string, PermissionEvent>();
  for (const event of events) {
    if (event.requestId === undefined) continue;
    if (event.type === 'permission.requested') open.set(event.requestId, event);
    else if (event.type === 'permission.resolved') open.delete(event.requestId);
  }
  return [...open.values()];
}

interface AskedInput {
  path?: unknown;
  oldString?: unknown;
  newString?: unknown;
  project?: unknown;
  url?: unknown;
  name?: unknown;
}

const OLD_STYLE = '#cta { background: #2563eb; color: white; }';
const NEW_STYLE = '#cta { background: #16a34a; color: white; }';
const EDIT_KEYS = ['newString', 'oldString', 'path'];
const FRAME_KEYS = ['name', 'project', 'url'];
/** Exact identities, never a substring: a wrapper named `evil_create_frame` is not the tool. */
const FRAME_TOOLS = new Set(['create_frame', 'onlook_create_frame', 'onlook__create_frame', 'mcp__onlook__create_frame']);

/** Exactly these keys: an extra argument is a different operation, however familiar it looks. */
function sameKeys(given: readonly string[], expected: readonly string[]): boolean {
  const wanted = [...expected].sort();
  return given.length === wanted.length && [...given].sort().every((key, index) => key === wanted[index]);
}

/**
 * The only operations this fixture approves:
 * - its own `styles.css` edit, from `#2563eb` to `#16a34a`, by an edit tool that names
 *   exactly that file and passes no other argument;
 * - the Frame it asked the agent to add for the preview server.
 * Everything else is denied, including a sibling path that shares a prefix, a different file
 * in the Project, a shell command that happens to name the stylesheet, or a familiar edit
 * with an extra argument.
 */
export function decidePermission(request: PermissionEvent | undefined, scope: FixtureScope): 'allow' | 'deny' {
  if (request === undefined) return 'deny';
  const input = (request.input ?? {}) as AskedInput;
  const keys = Object.keys(input);
  const styles = join(scope.project, 'styles.css');
  const tool = request.toolName ?? '';
  // A tool that names its file can name it relatively, from the Project it runs in.
  const toolPath = tool === '' ? undefined : (isAbsolute(tool) ? tool : resolve(scope.project, tool));
  const isEditTool =
    (toolPath !== undefined && samePath(toolPath, styles)) ||
    /^(edit|write|str_replace|write_file)$/i.test(tool);
  // The agent runs in the Project, so a relative path it names is relative to that worktree.
  const named = typeof input.path === 'string'
    ? (isAbsolute(input.path) ? input.path : resolve(scope.project, input.path))
    : undefined;
  if (
    isEditTool &&
    sameKeys(keys, EDIT_KEYS) &&
    named !== undefined &&
    isWithin(scope.project, named) &&
    samePath(named, styles) &&
    input.oldString === OLD_STYLE &&
    input.newString === NEW_STYLE
  ) {
    return 'allow';
  }
  if (
    FRAME_TOOLS.has(tool) &&
    sameKeys(keys, FRAME_KEYS) &&
    input.project === scope.project &&
    input.url === scope.previewUrl &&
    input.name === 'Agent Frame'
  ) {
    return 'allow';
  }
  return 'deny';
}
