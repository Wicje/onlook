import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupTempFixtures, mcpClient, makeWorkspaceRoot } from '@studio/fixtures';
import { TESTID } from './contract.js';
import { decidePermission, unresolvedPermissions, type PermissionEvent } from './support/permissions.js';
import { isPng } from './support/png.js';
import { resolveRequestedFile } from './support/preview.js';
import { unexpectedChanges } from './support/source.js';
import {
  addCodebaseFromFolder,
  closeStudio,
  editorPage,
  FIRST_RUN_ENV,
  isTargetPresent,
  launchStudio,
  missingHint,
  stubFolderPicker,
  type Target,
} from './launch.js';

const target = (process.env['STUDIO_TARGET'] ?? 'build') as Target;

function makeSite(): string {
  const dir = mkdtempSync(join(tmpdir(), 'visual-site-'));
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><h1 id="title">Visual Fixture</h1><button id="cta">Act</button></body></html>\n',
  );
  writeFileSync(join(dir, 'styles.css'), '#cta { background: #2563eb; color: white; }\n');
  writeFileSync(join(dir, 'second.html'), '<!doctype html><html><body><h1>Second page</h1></body></html>\n');
  const git = (args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'e2e@onlook.test']);
  git(['config', 'user.name', 'E2E']);
  git(['add', '.']);
  git(['commit', '-qm', 'site']);
  return dir;
}

/** The card can render a moment before its event reaches the snapshot; wait briefly, then fail. */
async function unresolvedById(window: Page, requestId: string): Promise<PermissionEvent | undefined> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const snapshot = await window.evaluate(async () => await globalThis.studio.agentSnapshot({}));
    // JSON-RPC ids may be numbers; the card spells one as a string.
    const found = unresolvedPermissions(snapshot.events as unknown as PermissionEvent[]).find((entry) => String(entry.requestId) === requestId);
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}

async function reachCanvas(app: ElectronApplication, site: string): Promise<Page> {
  const window = await editorPage(app);
  await window.waitForLoadState('domcontentloaded');
  await expect(window.getByTestId(TESTID.onboardingAgents)).toBeVisible({ timeout: 30_000 });
  const tile = window.getByTestId('onboarding-tile-opencode');
  await tile.click();
  await expect(tile).toHaveAttribute('data-state', 'picked');
  await window.getByTestId(TESTID.onboardingContinue).click();
  await stubFolderPicker(app, site);
  await addCodebaseFromFolder(window);
  await expect(window.getByTestId(TESTID.canvasRegion)).toBeVisible({ timeout: 120_000 });
  await expect(async () => {
    expect(await window.evaluate(async () => Boolean((await globalThis.studio.canvasSnapshot()).doc))).toBe(true);
  }).toPass({ timeout: 180_000 });
  return window;
}

/**
 * Opt-in live visual workflow. It imports a disposable static site through onboarding,
 * creates a Frame for a test-owned server rooted at the worktree, then has the real
 * OpenCode (free model) inspect and restyle the page through Onlook's MCP tools, and
 * verifies the rendered result. Run:
 *   $env:STUDIO_E2E_VISUAL='1'
 *   $env:VISUAL_EVIDENCE_DIR='C:\path\to\evidence'
 *   bun run test:e2e:only tests/e2e/opencode-visual.e2e.ts
 * In the recorded run the two permission requests both named the fixture's styles.css,
 * changing #2563eb to #16a34a.
 */
test('the real OpenCode restyles the live Frame', async () => {
  test.skip(process.env['STUDIO_E2E_VISUAL'] !== '1', 'live visual workflow: set STUDIO_E2E_VISUAL=1');
  test.setTimeout(420_000);
  expect(isTargetPresent(target), missingHint(target)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'visual-state-'));
  // The same harness default record the settings screen writes: without it the session takes
  // OpenCode's own default, which here was an unavailable provider.
  writeFileSync(
    join(stateRoot, 'chat-preferences.json'),
    JSON.stringify({ version: 2, data: { byWorkspace: {}, defaults: { acp: { model: 'opencode/subq-savant-1.4-free' } }, catalog: {} } }),
  );
  const site = makeSite();
  const workspaceRoot = makeWorkspaceRoot();
  const app = await launchStudio(target, {
    ...FIRST_RUN_ENV,
    STUDIO_WORKSPACE_ROOT: workspaceRoot,
    STUDIO_STATE_ROOT: stateRoot,
    // 0 lets the system pick: two live runs never collide on a port.
    STUDIO_MCP_PORT: '0',
  });
  try {
    const window = await reachCanvas(app, site);
    const connection = JSON.parse(readFileSync(join(stateRoot, 'mcp.json'), 'utf8')) as { port: number; token: string };
    const client = mcpClient({ port: connection.port, token: connection.token });
    await client.initialize('visual-e2e');
    const groups = JSON.parse((await client.callTool('list_projects')).text) as {
      workspace: string;
      projects: { project: string; name: string; openInTab: boolean; activeTab: boolean }[];
    }[];
    console.log('PROJECTS', JSON.stringify(groups));
    const projects = groups.flatMap((group) => group.projects);
    expect(projects.length).toBeGreaterThan(0);
    const project = projects[0]!.project;
    const baseline = execFileSync('git', ['-C', project, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    // The test owns the preview server, rooted at the worktree, so an agent edit is live.
    const server = createServer((request, response) => {
      const file = resolveRequestedFile(project, request.url);
      if (file === undefined) {
        response.statusCode = 404;
        response.end('outside');
        return;
      }
      try {
        response.setHeader('content-type', file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
        response.end(readFileSync(file));
      } catch {
        response.statusCode = 404;
        response.end('missing');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const created = await client.callTool('create_frame', { project, url: `http://127.0.0.1:${port}/index.html`, name: 'Visual Fixture' });
      console.log('CREATE_FRAME', created.text.slice(0, 800), 'ERROR', created.isError);
      const framesReply = await client.callTool('list_frames', { project });
      console.log('FRAMES', framesReply.text.slice(0, 2000), 'ERROR', framesReply.isError);
      const frameId = (JSON.parse(framesReply.text) as { id: string }[])[0]!.id;
      await expect(window.getByTestId(TESTID.frameNode).first()).toBeVisible({ timeout: 60_000 });

      const inspect = () => client.callTool('evaluate_in_frame', {
        project,
        frame_id: frameId,
        script: "(() => ({ h1: document.querySelector('h1')?.textContent ?? null, button: document.querySelector('#cta')?.textContent ?? null, bg: document.querySelector('#cta') ? getComputedStyle(document.querySelector('#cta')).backgroundColor : null }))()",
      });
      await expect.poll(async () => (await inspect()).text, { timeout: 60_000 }).toContain('rgb(37, 99, 235)');
      console.log('INITIAL', (await inspect()).text);

      const evidence = process.env['VISUAL_EVIDENCE_DIR'] ?? join(tmpdir(), 'onlook-visual-evidence');
      mkdirSync(evidence, { recursive: true });
      const savePictures = (label: string, result: { content: unknown[] }): string[] => {
        const saved: string[] = [];
        result.content.forEach((part, index) => {
          const image = part as { type?: string; data?: string };
          if (image.type !== 'image' || image.data === undefined) return;
          // The Frame id is in the name: the evidence belongs to the Frame it was taken in.
          const file = join(evidence, `${label}-${frameId}-${index}.png`);
          writeFileSync(file, Buffer.from(image.data, 'base64'));
          saved.push(file);
        });
        return saved;
      };
      const before = await client.callTool('capture_frame', { project, frame_id: frameId });
      const beforeShots = savePictures('before', before);
      console.log('BEFORE_SHOTS', beforeShots, 'CONTENT', before.content.map((part) => (part as { type?: string }).type).join(','));
      expect(beforeShots.length).toBeGreaterThan(0);
      for (const file of beforeShots) expect(isPng(readFileSync(file))).toBe(true);

      // The real agent turn through Onlook's composer.
      const send = window.getByTestId(TESTID.chatSend);
      const input = window.getByTestId(TESTID.chatComposer).locator('textarea, [contenteditable="true"]').first();
      // Drafting works while the session starts; Send enables only once it exists.
      await input.fill(`Use the onlook MCP tools. The Onlook Project path is "${project}". First call create_frame with project="${project}", url="http://127.0.0.1:${port}/second.html", name="Agent Frame". Then call list_frames and reply with the frame count. Then change #cta background in styles.css from #2563eb to #16a34a. Change nothing else. Reply DONE.`);
      await expect.poll(
        async () => ({ label: await send.getAttribute('aria-label'), disabled: await send.isDisabled() }),
        { timeout: 180_000 },
      ).toEqual({ label: 'Send', disabled: false });
      let stop = false;
      const approved: string[] = [];
      const answered = new Set<string>();
      const approver = (async () => {
        while (!stop) {
          const card = window.getByTestId('permission-request').first();
          if (await card.isVisible().catch(() => false)) {
            // The card carries the request id, so it is bound to that exact unresolved
            // request: never to the latest historical one, and never by position.
            // The card can go as fast as it came; re-read it without claiming the next one.
            const requestId = await card.getAttribute('data-request-id', { timeout: 2_000 }).catch(() => null);
            if (requestId === null || requestId === '') {
              await new Promise((resolve) => setTimeout(resolve, 250));
              continue;
            }
            // A card we already answered can linger for a paint; wait for it to go, do not
            // require its request to still be open.
            if (answered.has(requestId)) {
              await new Promise((resolve) => setTimeout(resolve, 250));
              continue;
            }
            const request = await unresolvedById(window, requestId);
            if (request === undefined) throw new Error(`no unresolved permission request for card ${requestId}`);
            answered.add(requestId);
            const previewUrl = `http://127.0.0.1:${port}/second.html`;
            const decision = decidePermission(request, { project, previewUrl });
            const detail = request === undefined
              ? 'none'
              : JSON.stringify({ requestId: request.requestId, toolName: request.toolName, input: request.input }).slice(0, 600);
            console.log('PERMISSION', decision, detail);
            if (decision === 'allow') approved.push(detail);
            // The button inside the validated card, not the first button on the page.
            await card.getByTestId(decision === 'allow' ? 'permission-allow' : 'permission-deny').click().catch(() => undefined);
          } else {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      })();
      const mark = (await window.evaluate(async () => await globalThis.studio.agentSnapshot({}))).lastSeq;
      try {
        await send.click();
        // Wait for the prompt to be taken, not for a fixed number of seconds.
        await expect.poll(
          async () => (await window.evaluate(async () => await globalThis.studio.agentSnapshot({}))).hasUserMessage,
          { timeout: 30_000 },
        ).toBe(true);
        const snapshot = await window.evaluate(async () => await globalThis.studio.agentSnapshot({}));
        const draft = await input.innerText().catch(() => '<none>');
        console.log('AFTER_SEND', JSON.stringify({
          sendLabel: await send.getAttribute('aria-label'),
          sendDisabled: await send.isDisabled(),
          draft,
          pen: snapshot.pen,
          isStreaming: snapshot.isStreaming,
          midTurn: snapshot.midTurn,
          hasUserMessage: snapshot.hasUserMessage,
          events: snapshot.events.slice(-8).map((event) => event.type),
          assistant: await window.locator('[data-testid="chat-message"][data-role="assistant"]').allInnerTexts(),
        }).slice(0, 2000));
        await expect.poll(() => readFileSync(join(project, 'styles.css'), 'utf8').toLowerCase().includes('#16a34a'), { timeout: 180_000 }).toBe(true);
        await expect(window.locator('[data-testid="chat-message"][data-role="assistant"]').filter({ hasText: 'DONE' })).toBeVisible({ timeout: 60_000 });

        // VIS-006: the turn finished cleanly, with nothing left parked.
        const finished = await window.evaluate(async () => await globalThis.studio.agentSnapshot({}));
        const tail = finished.events.filter((event) => event.seq > mark);
        console.log('TAIL', tail.map((event) => event.type).join(','));
        expect(finished.isStreaming).toBe(false);
        const ended = [...tail].reverse().find((event) => event.type === 'turn.ended') as { turnId?: string; stopReason?: string } | undefined;
        const asked = [...tail].reverse().find((event) => event.type === 'message.user') as { turnId?: string } | undefined;
        expect(ended).toBeDefined();
        expect(asked).toBeDefined();
        expect(ended?.turnId).toBe(asked?.turnId);
        expect(['end_turn', 'completed', 'success']).toContain(ended?.stopReason);
        expect(tail.filter((event) => event.type === 'session.error')).toEqual([]);
        expect(unresolvedPermissions(tail as unknown as PermissionEvent[])).toEqual([]);
        await expect(send).toHaveAccessibleName('Send');
      } finally {
        stop = true;
        await approver;
      }
      console.log('APPROVED', approved.length);
      expect(approved.length).toBeGreaterThan(0);

      // A second Frame can only have come from the agent's native MCP call.
      const afterFrames = await client.callTool('list_frames', { project });
      console.log('FRAMES_AFTER', afterFrames.text.slice(0, 2000));
      const listed = JSON.parse(afterFrames.text) as { name: string; url: string; health?: string }[];
      const agentFrame = listed.find((frame) => frame.name === 'Agent Frame');
      expect(agentFrame).toBeDefined();
      expect(agentFrame?.url).toBe(`http://127.0.0.1:${port}/second.html`);
      expect(agentFrame?.health).toBe('live');

      const css = readFileSync(join(project, 'styles.css'), 'utf8');
      console.log('CSS', css);
      expect(css.trim()).toBe('#cta { background: #16a34a; color: white; }');

      // VIS-004: the complete worktree state, tracked and untracked.
      const status = execFileSync('git', ['-C', project, 'status', '--porcelain'], { encoding: 'utf8' });
      console.log('STATUS', JSON.stringify(status));
      expect(unexpectedChanges(status, ['styles.css'])).toEqual([]);
      expect(status).toContain('styles.css');
      // Nothing staged, nothing ignored, and the baseline commit is still the head.
      expect(execFileSync('git', ['-C', project, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim()).toBe('');
      expect(status).not.toMatch(/^!!/m);
      expect(execFileSync('git', ['-C', project, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(baseline);
      const sourceDiff = execFileSync('git', ['-C', project, 'diff', '--', 'styles.css'], { encoding: 'utf8' });
      expect(sourceDiff).toContain('#16a34a');
      expect(sourceDiff).not.toContain('index.html');

      await client.callTool('evaluate_in_frame', { project, frame_id: frameId, script: 'location.reload(); true' });
      await expect.poll(async () => (await inspect()).text, { timeout: 45_000 }).toContain('rgb(22, 163, 74)');
      const final = await inspect();
      console.log('FINAL', final.text);
      const parsed = JSON.parse(final.text) as { h1?: string; button?: string; bg?: string };
      expect(parsed.h1).toBe('Visual Fixture');
      expect(parsed.button).toBe('Act');
      expect(parsed.bg).toBe('rgb(22, 163, 74)');
      // The agent's second Frame may have moved the view; show the edited one again, then
      // capture until the tool answers with a picture rather than prose.
      await client.callTool('show_frame', { project, frame_id: frameId }).catch(() => undefined);
      let afterShots: string[] = [];
      await expect.poll(async () => {
        const after = await client.callTool('capture_frame', { project, frame_id: frameId });
        afterShots = savePictures('after', after);
        return afterShots.length;
      }, { timeout: 30_000 }).toBeGreaterThan(0);
      console.log('AFTER_SHOTS', afterShots);
      for (const file of afterShots) expect(isPng(readFileSync(file))).toBe(true);
    } finally {
      await client.post({ method: 'DELETE' }).catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await closeStudio(app);
    cleanupTempFixtures();
    rmSync(stateRoot, { recursive: true, force: true });
    rmSync(site, { recursive: true, force: true });
  }
  // The test owned these, so it removes them.
  expect(existsSync(stateRoot)).toBe(false);
  expect(existsSync(site)).toBe(false);
});
