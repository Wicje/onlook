import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { cleanupTempFixtures, mcpClient, makeSourceCheckout, makeWorkspaceRoot } from '@studio/fixtures';
import { TESTID } from './contract.js';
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

function waitForFile(path: string, timeoutMs = 30_000): Promise<void> {
  return expect.poll(() => existsSync(path), { timeout: timeoutMs }).toBe(true);
}

test('the outside-agent token reaches every Project', async () => {
  test.setTimeout(420_000);
  expect(isTargetPresent(target), missingHint(target)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'mcp-scope-state-'));
  const workspaceRoot = makeWorkspaceRoot();
  const first = makeSourceCheckout();
  const second = makeSourceCheckout();

  let app = await launchStudio(target, {
    ...FIRST_RUN_ENV,
    STUDIO_WORKSPACE_ROOT: workspaceRoot,
    STUDIO_STATE_ROOT: stateRoot,
    STUDIO_MCP_PORT: '0',
  });
  const connectionFile = join(stateRoot, 'mcp.json');
  try {
    const window = await editorPage(app);
    await window.waitForLoadState('domcontentloaded');
    await expect(window.getByTestId(TESTID.onboardingAgents)).toBeVisible({ timeout: 30_000 });
    const tile = window.getByTestId('onboarding-tile-opencode');
    await tile.click();
    await window.getByTestId(TESTID.onboardingContinue).click();
    await stubFolderPicker(app, first.path);
    await addCodebaseFromFolder(window);
    await expect(window.getByTestId(TESTID.canvasRegion)).toBeVisible({ timeout: 120_000 });

    await waitForFile(connectionFile);
    const connection = JSON.parse(readFileSync(connectionFile, 'utf8')) as { port: number; token: string };
    const client = mcpClient({ port: connection.port, token: connection.token });
    try {
      await client.initialize('scope-e2e');
      // A second Project through the supported local-folder MCP interface, no account state.
      const opened = await client.callTool('open_folder', { folder: second.path });
      console.log('OPEN_FOLDER', opened.isError, opened.text.slice(0, 300));
      expect(opened.isError).toBe(false);
      await expect.poll(async () => {
        const groups = JSON.parse((await client.callTool('list_projects')).text) as { projects: unknown[] }[];
        return groups.flatMap((group) => group.projects).length;
      }, { timeout: 60_000 }).toBe(2);
      const groups = JSON.parse((await client.callTool('list_projects')).text) as { projects: { project: string; name: string }[] }[];
      const projects = groups.flatMap((group) => group.projects);
      console.log('PROJECTS', JSON.stringify(projects.map((project) => project.name)));
      const other = projects[1]!.project;

      // The test owns a preview for the second Project.
      const server = createServer((_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><html><body><h1>Other Project</h1><button id="b">B</button></body></html>');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as AddressInfo).port;
      try {
        const made = await client.callTool('create_frame', { project: other, url: `http://127.0.0.1:${port}/`, name: 'Other Frame' });
        console.log('CREATE_FRAME_OTHER', made.isError, made.text.slice(0, 200));
        expect(made.isError).toBe(false);
        // The Frame is made before its page finishes loading.
        await expect.poll(async () => {
          const listed = JSON.parse((await client.callTool('list_frames', { project: other })).text) as { name: string; health?: string }[];
          return listed.find((frame) => frame.name === 'Other Frame')?.health;
        }, { timeout: 30_000 }).toBe('live');
        const frames = JSON.parse((await client.callTool('list_frames', { project: other })).text) as { id: string; name: string; health?: string }[];
        const frameId = frames.find((frame) => frame.name === 'Other Frame')!.id;
        const evaluated = await client.callTool('evaluate_in_frame', { project: other, frame_id: frameId, script: 'document.querySelector("h1")?.textContent' });
        console.log('EVAL_OTHER', evaluated.isError, evaluated.text);
        expect(evaluated.isError).toBe(false);
        const captured = await client.callTool('capture_frame', { project: other, frame_id: frameId });
        console.log('CAPTURE_OTHER', captured.isError, captured.content.map((part) => (part as { type?: string }).type).join(','));
        expect(captured.content.some((part) => (part as { type?: string }).type === 'image')).toBe(true);
        const read = await client.callTool('read_project_file', { project: other, path: 'index.html' });
        console.log('READ_OTHER', read.isError, read.text.slice(0, 160));
        const wrote = await client.callTool('write_project_file', { project: other, path: 'index.html', content: '<h1>changed</h1>' });
        console.log('WRITE_OTHER', wrote.isError, wrote.text.slice(0, 160));
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      // Invalid credentials are refused.
      const wrong = mcpClient({ port: connection.port, token: `${connection.token}x` });
      const refused = await wrong.initialize('wrong-token');
      console.log('WRONG_TOKEN', refused.status);
      expect(refused.status).toBe(404);

      // A transport session ends, the application token does not.
      await client.post({ method: 'DELETE' });
      const reopened = mcpClient({ port: connection.port, token: connection.token });
      const afterDelete = await reopened.initialize('after-delete');
      console.log('AFTER_DELETE', afterDelete.status);
      expect(afterDelete.status).toBe(200);
      await reopened.post({ method: 'DELETE' });
    } finally {
      await client.post({ method: 'DELETE' }).catch(() => undefined);
    }

    // Restart: the token in mcp.json still works.
    await closeStudio(app);
    app = await launchStudio(target, {
      ...FIRST_RUN_ENV,
      STUDIO_WORKSPACE_ROOT: workspaceRoot,
      STUDIO_STATE_ROOT: stateRoot,
      STUDIO_MCP_PORT: '0',
    });
    await waitForFile(connectionFile);
    const restarted = JSON.parse(readFileSync(connectionFile, 'utf8')) as { port: number; token: string };
    expect(restarted.token).toBe(connection.token);
    const afterRestart = mcpClient({ port: restarted.port, token: restarted.token });
    const restartedInit = await afterRestart.initialize('after-restart');
    console.log('AFTER_RESTART', restartedInit.status);
    expect(restartedInit.status).toBe(200);
    await afterRestart.post({ method: 'DELETE' });
  } finally {
    await closeStudio(app);
    cleanupTempFixtures();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
