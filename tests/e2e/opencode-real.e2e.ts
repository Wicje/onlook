import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupTempFixtures, makeSourceCheckout, makeWorkspaceRoot } from '@studio/fixtures';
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

async function reachCanvas(app: ElectronApplication): Promise<Page> {
  const window = await editorPage(app);
  await window.waitForLoadState('domcontentloaded');
  await expect(window.getByTestId(TESTID.onboardingAgents)).toBeVisible({ timeout: 30_000 });
  const tile = window.getByTestId('onboarding-tile-opencode');
  await tile.click();
  await expect(tile).toHaveAttribute('data-state', 'picked');
  await window.getByTestId(TESTID.onboardingContinue).click();
  await stubFolderPicker(app, makeSourceCheckout().path);
  await addCodebaseFromFolder(window);
  await expect(window.getByTestId(TESTID.canvasRegion)).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    expect(await window.evaluate(async () => Boolean((await globalThis.studio.canvasSnapshot()).doc))).toBe(true);
  }).toPass({ timeout: 180_000 });
  return window;
}

/**
 * Opt-in live diagnostic. Before the readiness gate, the composer accepted the draft while
 * the ACP session did not exist yet; main answered `{accepted:false}`, the draft stayed, and
 * no turn ever started. With the gate, Send waits for `session.started`, then the real
 * OpenCode (free model) answers. Run:
 *   $env:STUDIO_E2E_REAL_OPENCODE='1'; bun run test:e2e:only tests/e2e/opencode-real.e2e.ts
 * It spends no money on the free model, but it is a live network turn, so it is not CI.
 */
test('the real OpenCode answers in the Project chat', async () => {
  test.skip(process.env['STUDIO_E2E_REAL_OPENCODE'] !== '1', 'live OpenCode turn: set STUDIO_E2E_REAL_OPENCODE=1');
  test.setTimeout(480_000);
  expect(isTargetPresent(target), missingHint(target)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'opencode-real-state-'));
  writeFileSync(
    join(stateRoot, 'chat-preferences.json'),
    JSON.stringify({ version: 2, data: { byWorkspace: {}, defaults: { acp: { model: 'opencode/subq-savant-1.4-free' } }, catalog: {} } }),
  );
  const app = await launchStudio(target, {
    ...FIRST_RUN_ENV,
    STUDIO_WORKSPACE_ROOT: makeWorkspaceRoot(),
    STUDIO_STATE_ROOT: stateRoot,
  });
  try {
    const window = await reachCanvas(app);
    const send = window.getByTestId(TESTID.chatSend);
    const input = window.getByTestId(TESTID.chatComposer).locator('textarea, [contenteditable="true"]').first();
    await input.fill('Reply with exactly: real-opencode-e2e');
    // The fix: a draft alone does not enable Send before the ACP session exists.
    await expect(send).toBeEnabled({ timeout: 180_000 });
    await send.click();
    // Assistant only: the user's own prompt carries the same words.
    await expect(
      window.locator('[data-testid="chat-message"][data-role="assistant"]').filter({ hasText: 'real-opencode-e2e' }),
    ).toBeVisible({ timeout: 180_000 });
    await expect(send).toHaveAccessibleName('Send', { timeout: 30_000 });
    await expect(window.locator('[data-testid="chat-message"][data-kind="error"]')).toHaveCount(0);
  } finally {
    await closeStudio(app);
    cleanupTempFixtures();
  }
});
