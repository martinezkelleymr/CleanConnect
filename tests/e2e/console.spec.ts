// Agent Console E2E (Wave 2). The real console page (built by the Playwright webServer) talks to the REAL console
// handlers (console.ts, agent-chat.ts, agent-job-background.ts) running in this Node process: page.route forwards
// /api/console/* and /api/agent-chat into them. GitHub and Claude are Tessa's loopback mocks. The guard is faked per
// persona (the default test build has no Supabase project, so no Bearer token is sent; Vera's suite tests the guard).
// No real Supabase, Claude or GitHub call. Never run `playwright install`.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import { start as startGithub, type GithubMock } from '../mocks/github-api';
import { start as startAnthropic, proposeChange, text, type AnthropicMock } from '../mocks/anthropic-sse';
import { createHarness, CONSOLE_PASSWORD, type Harness, type Who } from '../support/console-harness';
import { axeSeriousOrCritical } from './helpers';

const AGENT = 'pwa-mobile-expert';
let gh: GithubMock;
let ai: AnthropicMock;

test.beforeAll(async () => {
  gh = await startGithub(0, { files: { 'docs/notes.md': '# Notes\n', 'src/pages/home.ts': 'export const home = 1;\n' } });
  ai = await startAnthropic(0);
});
test.afterAll(async () => { await gh?.close(); await ai?.close(); });

/** Routes the console API into the handlers. The cookie jar lives here (the __Host- cookie needs https). */
async function wire(page: Page, opts: { who?: Who; configured?: boolean } = {}): Promise<Harness> {
  const site = new URL(test.info().project.use.baseURL ?? 'http://localhost:4173').origin;
  const h = await createHarness({
    site, requireBearer: false,
    ...(opts.configured === false ? {} : { githubUrl: gh.url, githubRepo: `${gh.owner}/${gh.repo}`, anthropicUrl: ai.url }),
  });
  h.who = opts.who ?? 'admin';
  let cookie = '';
  const handle = async (route: Route) => {
    const r = route.request();
    const headers = new Headers(await r.allHeaders());
    headers.delete('cookie');
    if (cookie) headers.set('cookie', cookie);
    const body = ['GET', 'HEAD'].includes(r.method()) ? undefined : (r.postDataBuffer() ?? undefined);
    const req = new Request(r.url(), { method: r.method(), headers, body });
    const res = new URL(r.url()).pathname.startsWith('/api/agent-chat') ? await h.chat(req) : await h.console(req);
    const set = res.headers.get('set-cookie');
    if (set) { const pair = set.split(';')[0]!; cookie = pair.endsWith('=') ? '' : pair; }
    const out: Record<string, string> = {};
    res.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
    await route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
  };
  await page.route('**/api/console/**', handle);
  await page.route('**/api/agent-chat', handle);
  return h;
}

async function openConsole(page: Page) {
  await page.goto('/console/');
  await expect(page.getByRole('heading', { level: 1, name: 'Console password' })).toBeVisible();
  await page.getByLabel('Console password').fill(CONSOLE_PASSWORD);
  await page.getByRole('button', { name: 'Open console' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agent Console' })).toBeVisible();
  await expect(page).toHaveTitle('Agents: CleanConnect');
}

async function pickAgent(page: Page) {
  await page.locator(`[data-agent="${AGENT}"]:visible, [data-agent-row="${AGENT}"]:visible`).first().click();
  await expect(page.getByRole('heading', { level: 2, name: `Chat with ${AGENT}` })).toBeVisible();
}

test.describe('Agent Console', () => {
  test('Approve flow: job → proposal diff → confirm → commit on the mocked GitHub (axe clean)', async ({ page }) => {
    gh.reset(); ai.reset();
    await wire(page);
    ai.enqueue(proposeChange({ summary: 'Clarify the notes', files: [{ path: 'docs/notes.md', action: 'update', content: '# Notes\n\nClearer.\n' }] }), text('Done.'));
    await openConsole(page);
    await expect(page.getByRole('status').filter({ hasText: 'Approvals left today: 5 of 5.' })).toBeVisible();
    await pickAgent(page);
    await page.getByLabel(`Message for ${AGENT}`).fill('Make the notes clearer');
    await page.getByRole('button', { name: 'Start agent job' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Proposed change' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { level: 3, name: 'docs/notes.md' })).toBeVisible();
    await expect(page.locator('.diff__line--add .diff__code').filter({ hasText: 'Clearer.' })).toHaveCount(1);
    await expect(page.getByText('Approve saves this change to main and deploys the site.').first()).toBeVisible();
    expect((await axeSeriousOrCritical(page)).map((v) => v.id)).toEqual([]);

    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Approve this change?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect((await axeSeriousOrCritical(page)).map((v) => v.id)).toEqual([]);
    await dialog.getByRole('button', { name: 'Approve and deploy' }).click();

    await expect(page.getByRole('heading', { name: 'Change saved. Deploying now.' })).toBeFocused();
    await expect(page.getByRole('link', { name: /View the commit on GitHub/ })).toHaveAttribute('href', /^https:\/\/github\.com\//);
    await expect(page.getByText('Approvals left today: 4 of 5.').first()).toBeVisible();
    expect(gh.commitsCreated()).toBe(1);
  });

  test('read-only mode: the banner shows, agents still list, Send is off with its reason', async ({ page }) => {
    await wire(page, { configured: false });
    await openConsole(page);
    await expect(page.getByText('The console is read-only')).toBeVisible();
    await pickAgent(page);
    await expect(page.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
    expect((await axeSeriousOrCritical(page)).map((v) => JSON.stringify(v.nodes.map((n) => n.html)))).toEqual([]);
  });

  test('a non-admin gets the no-access screen and nothing about agents', async ({ page }) => {
    await wire(page, { who: 'customer' });
    await page.goto('/console/');
    await expect(page.getByRole('heading', { level: 1, name: "You don't have access to this page" })).toBeVisible();
    await expect(page.getByText('Agents', { exact: true })).toHaveCount(0);
    await expect(page).toHaveTitle('CleanConnect');
  });

  test('W2-2(b): a window opened by another page refuses to start', async ({ page, context }) => {
    const h = await wire(page);
    void h;
    await page.goto('/');
    const [popup] = await Promise.all([context.waitForEvent('page'), page.evaluate(() => { window.open('/console/'); })]);
    await popup.waitForLoadState();
    await expect(popup.getByRole('heading', { level: 1, name: 'Open the console in its own tab' })).toBeVisible();
    await expect(popup.getByLabel('Console password')).toHaveCount(0);
  });

  test('W2-2(c): a GET without X-Console-CSRF is 403 even with the console cookie', async ({ page }) => {
    await wire(page);
    await openConsole(page);
    const status = await page.evaluate(async () => (await fetch('/api/console/agents', { credentials: 'same-origin' })).status);
    expect(status).toBe(403);
  });

  test('W2-4: the meta CSP equals the /console/* header policy minus frame-ancestors; innerHTML throws', async ({ page }) => {
    await wire(page, { who: 'customer' });
    await page.goto('/console/');
    const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    const headersFile = join(process.cwd(), 'dist/_headers');
    test.skip(!existsSync(headersFile), 'dist/_headers missing (build-headers did not run)');
    const block = readFileSync(headersFile, 'utf8').split(/\n(?=\/)/).find((b) => b.startsWith('/console/*'));
    const header = /Content-Security-Policy:\s*(.+)/.exec(block ?? '')?.[1] ?? '';
    const norm = (v: string) => v.split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter((d) => d && !d.startsWith('frame-ancestors')).sort();
    expect(norm(meta ?? '')).toEqual(norm(header));
    const result = await page.evaluate(() => { try { document.body.innerHTML = '<b>x</b>'; return 'assigned'; } catch (e) { return (e as Error).name; } });
    expect(result).toBe('TypeError');
  });
});
