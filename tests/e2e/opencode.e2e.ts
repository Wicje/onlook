import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupTempFixtures, makeSourceCheckout, makeWorkspaceRoot } from '@studio/fixtures';
import { TESTID } from './contract.js';
import {
  addCodebaseFromFolder,
  closeStudio,
  editorPage,
  expectCanvasDocument,
  FIRST_RUN_ENV,
  isTargetPresent,
  launchStudio,
  missingHint,
  repoRoot,
  stubFolderPicker,
  type Target,
} from './launch.js';

const target = (process.env['STUDIO_TARGET'] ?? 'build') as Target;

/** The fixture agent is a plain script: a .cmd shim on Windows, an executable elsewhere. */
function acpShim(): { shim: string; pidFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'acp-fixture-'));
  const fixture = join(repoRoot, 'tests/e2e/fixtures/acp-agent.mjs');
  const pidFile = join(dir, 'pids.txt');
  if (process.platform === 'win32') {
    const shim = join(dir, 'acp.cmd');
    writeFileSync(shim, `@echo off\r\nset ACP_FIXTURE_PID_FILE=${pidFile}\r\n"${process.execPath}" "${fixture}" %*\r\n`);
    return { shim, pidFile };
  }
  const shim = join(dir, 'acp');
  writeFileSync(shim, `#!/bin/sh\nexport ACP_FIXTURE_PID_FILE="${pidFile}"\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });
  chmodSync(shim, 0o755);
  return { shim, pidFile };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function reachCanvas(app: ElectronApplication): Promise<Page> {
  const window = await editorPage(app);
  await window.waitForLoadState('domcontentloaded');
  await expect(window.getByTestId(TESTID.onboardingAgents)).toBeVisible({ timeout: 30_000 });

  // The local CLI row needs no install and no sign-in: picking it is the whole setup.
  const tile = window.getByTestId('onboarding-tile-opencode');
  await expect(tile).toBeVisible();
  await tile.click();
  await expect(tile).toHaveAttribute('data-state', 'picked');

  const cont = window.getByTestId(TESTID.onboardingContinue);
  await expect(cont).toBeEnabled();
  await cont.click();

  await stubFolderPicker(app, makeSourceCheckout().path);
  await addCodebaseFromFolder(window);
  await expect(window.getByTestId(TESTID.canvasRegion)).toBeVisible({ timeout: 60_000 });
  await expectCanvasDocument(window);
  return window;
}

function findFile(root: string, name: string): string | undefined {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(path, name);
      if (found !== undefined) return found;
    } else if (entry.name === name) {
      return path;
    }
  }
  return undefined;
}

async function send(window: Page, text: string): Promise<void> {
  const input = window.getByTestId(TESTID.chatComposer).locator('textarea, [contenteditable="true"]').first();
  await input.click();
  await input.fill(text);
  await input.press('Enter');
}

test('OpenCode is offered without sign-in and reaches the canvas', async () => {
  test.setTimeout(180_000);
  expect(isTargetPresent(target), missingHint(target)).toBe(true);
  const app = await launchStudio(target, {
    ...FIRST_RUN_ENV,
    STUDIO_WORKSPACE_ROOT: makeWorkspaceRoot(),
  });
  try {
    await reachCanvas(app);
  } finally {
    await closeStudio(app);
    cleanupTempFixtures();
  }
});

test('a deterministic ACP agent drives models, streaming and approvals', async () => {
  test.setTimeout(300_000);
  expect(isTargetPresent(target), missingHint(target)).toBe(true);
  const workspaceRoot = makeWorkspaceRoot();
  const { shim, pidFile } = acpShim();
  const app = await launchStudio(target, {
    ...FIRST_RUN_ENV,
    STUDIO_WORKSPACE_ROOT: workspaceRoot,
    STUDIO_OPENCODE_BIN: shim,
  });
  try {
    const window = await reachCanvas(app);

    // Model discovery from session/new.
    await expect(window.getByTestId(TESTID.chatModelEffort)).toBeEnabled({ timeout: 60_000 });
    await window.getByTestId(TESTID.chatModelEffort).click();
    await expect(window.getByTestId(TESTID.chatModelRow).filter({ hasText: 'Fixture Model' }).first()).toBeVisible();
    await window.keyboard.press('Escape');

    // A permission the person denies: the agent is told, and nothing is written.
    await send(window, 'E2E_PERMISSION');
    await expect(window.getByTestId(TESTID.chatMessage).filter({ hasText: 'Fixture streaming.' })).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId('permission-request')).toBeVisible({ timeout: 30_000 });
    await window.getByTestId('permission-deny').click();
    await expect(window.getByTestId(TESTID.chatMessage).filter({ hasText: 'Permission denied.' })).toBeVisible({ timeout: 30_000 });
    expect(findFile(workspaceRoot, 'fixture-edit.txt')).toBeUndefined();

    // The same call approved: the fixture writes, and the UI reports the finished turn.
    await send(window, 'E2E_PERMISSION');
    await expect(window.getByTestId('permission-request')).toBeVisible({ timeout: 30_000 });
    await window.getByTestId('permission-allow').click();
    await expect(window.getByTestId(TESTID.chatMessage).filter({ hasText: 'Permission allowed.' })).toBeVisible({ timeout: 30_000 });
    const written = findFile(workspaceRoot, 'fixture-edit.txt');
    expect(written).toBeDefined();
    expect(readFileSync(written!, 'utf8')).toContain('fixture wrote this');
    expect(existsSync(written!)).toBe(true);
    await expect(window.getByTestId(TESTID.chatSend)).toHaveAccessibleName('Send', { timeout: 30_000 });

    // Cancellation: stop while the fixture streams, and the turn settles.
    await send(window, 'E2E_CANCEL');
    await expect(window.getByTestId(TESTID.chatMessage).filter({ hasText: 'tick' })).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId(TESTID.chatSend)).toHaveAccessibleName(/stop/i);
    await window.getByTestId(TESTID.chatSend).click();
    await expect(window.getByTestId(TESTID.chatMessage).filter({ hasText: 'Fixture cancelled.' })).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId(TESTID.chatSend)).toHaveAccessibleName('Send', { timeout: 30_000 });
  } finally {
    await closeStudio(app);
    cleanupTempFixtures();
  }
  // Every fixture child the launch started is gone once the application closed.
  const pids = existsSync(pidFile)
    ? readFileSync(pidFile, 'utf8').trim().split(/\s+/).map(Number)
    : [];
  expect(pids.length).toBeGreaterThan(0);
  for (const pid of pids) {
    await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
  }
});
