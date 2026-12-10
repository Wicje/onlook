export interface FixtureChange {
  status: string;
  path: string;
}

/** `git status --porcelain` lines, with a rename's destination as the path. */
export function parsePorcelain(text: string): FixtureChange[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const status = line.slice(0, 2).trim();
      let path = line.slice(3).trim();
      if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
      const arrow = path.indexOf(' -> ');
      if (arrow >= 0) path = path.slice(arrow + 4);
      return { status, path };
    });
}

/** Every change the fixture does not expect, tracked or untracked. */
export function unexpectedChanges(text: string, allowed: readonly string[]): FixtureChange[] {
  return parsePorcelain(text).filter((change) => !allowed.includes(change.path));
}
