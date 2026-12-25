// The explainer in a live browser, with GitHub and the visitor's wallet played: the page reads a repository, the
// played model calls the browser's tools, the tool results reach the model, the answer's citations open the cited lines
// in the viewer, and the issue draft waits for the visitor's approval.

import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

const ROUTER = [
  "import type { Route } from './types.ts';",
  'export function createRouter(routes: Route[]) {',
  '  const table = new Map(routes.map((route) => [route.path, route]));',
  '  return { match: (path: string) => table.get(path) ?? null };',
  '}',
  '',
].join('\n');

const FILES: Record<string, string> = {
  'README.md': '# hello\n\nA tiny routr.\n',
  'src/index.ts': "export { createRouter } from './router.ts';\n",
  'src/router.ts': ROUTER,
  'src/types.ts': 'export interface Route { path: string }\n',
  'package.json': '{\n  "homepage": "https://hello.example/docs",\n  "author": "Octo <octo@hello.example>"\n}\n',
};

// GitHub played from the files above, as the repository octo/hello on its branch main.
async function playGitHub(context: BrowserContext) {
  await context.route('https://api.github.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/repos/octo/hello') {
      return route.fulfill({ json: {
        full_name: 'octo/hello', name: 'hello', owner: { login: 'octo' }, description: 'A tiny router',
        stargazers_count: 42, forks_count: 3, open_issues_count: 1, language: 'TypeScript',
        license: { spdx_id: 'MIT' }, topics: [], default_branch: 'main', html_url: 'https://github.com/octo/hello',
      } });
    }
    if (url.pathname === '/repos/octo/hello/git/trees/main') {
      const files = Object.entries(FILES).map(([path, text]) => ({ path, type: 'blob', size: text.length }));
      return route.fulfill({ json: { tree: [{ path: 'src', type: 'tree' }, ...files], truncated: false } });
    }
    return route.fulfill({ status: 404, json: { message: 'Not Found' } });
  });
  await context.route('https://raw.githubusercontent.com/**', async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.replace('/octo/hello/main/', ''));
    const text = FILES[path];
    return text === undefined ? route.fulfill({ status: 404, body: '404' })
      : route.fulfill({ body: text, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' } });
  });
}

type Step = { calls: { id: string; name: string; arguments: Record<string, unknown> }[] } | string;

interface PlayedRequest {
  messages: { role: string; content: unknown; toolCallId?: string }[];
  tools?: { name: string }[];
}

interface PlayedWindow extends Window {
  __requests?: PlayedRequest[];
}

// A connected wallet whose model answers each request by its last message: a question by the first script key it
// holds, a tool result by `tool:<call id>`. Every request is kept on the page.
async function playWallet(page: Page, script: Record<string, Step>) {
  await page.addInitScript((steps: Record<string, Step>) => {
    const win = window as PlayedWindow;
    win.__requests = [];
    const textOf = (content: unknown) => (typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? '').join(' ') : '');
    Object.assign(window, { aiwallet: {
      isAIWallet: true,
      host: 'extension',
      onLink: () => () => undefined,
      request: async (method: string, params: PlayedRequest, onEvent?: (event: unknown) => void) => {
        if (method === 'status') {
          return { connected: true, providerName: 'Test AI', model: 'test-model' };
        }
        if (method !== 'chat') {
          return {};
        }
        win.__requests!.push(JSON.parse(JSON.stringify(params)));
        const last = params.messages.at(-1)!;
        const key = last.role === 'tool' ? `tool:${last.toolCallId}`
          : Object.keys(steps).find((question) => textOf(last.content).includes(question)) ?? '';
        const step = steps[key] ?? `No step played for ${key || textOf(last.content)}.`;
        onEvent?.({ kind: 'start', providerName: 'Test AI', model: 'test-model' });
        if (typeof step === 'string') {
          onEvent?.({ kind: 'text', delta: step });
          return { message: { role: 'assistant', content: step }, finishReason: 'stop', model: 'test-model' };
        }
        return { message: { role: 'assistant', content: '', toolCalls: step.calls }, finishReason: 'toolCalls', model: 'test-model' };
      },
    } });
  }, script);
}

const requests = (page: Page) => page.evaluate(() => (window as PlayedWindow).__requests ?? []);

async function ask(page: Page, question: string) {
  await page.getByRole('textbox', { name: 'How does this repo work?' }).fill(question);
  await page.keyboard.press('Enter');
}

test.beforeEach(async ({ context }) => {
  await playGitHub(context);
});

test('the AI reads the repository with the browser tools, and its citation opens the lines in the viewer', async ({ page }) => {
  await playWallet(page, {
    'How does routing work?': { calls: [{ id: 'c1', name: 'find_files', arguments: { query: 'router' } }] },
    'tool:c1': { calls: [{ id: 'c2', name: 'read_file', arguments: { path: 'src/router.ts' } }] },
    'tool:c2': 'Routing lives in [src/router.ts:2-4](https://github.com/octo/hello/blob/main/src/router.ts#L2-L4): '
      + '`createRouter` keeps the routes in a map and `match` looks a path up.',
  });
  await page.goto('/?repo=octo/hello');
  await expect(page.locator('.repo-name')).toHaveText('octo/hello');
  await expect(page.getByRole('button', { name: 'README.md' })).toBeVisible();

  await ask(page, 'How does routing work?');
  const answer = page.locator('.aic-answer').last();
  await expect(answer).toContainText('createRouter keeps the routes in a map');

  const sent = await requests(page);
  expect(sent).toHaveLength(3);
  expect(sent[0].tools?.map((tool) => tool.name)).toEqual(
    ['repo_overview', 'list_directory', 'find_files', 'read_file', 'search_code', 'list_issues', 'draft_issue']);
  expect(JSON.stringify(sent[1].messages.at(-1)!.content)).toContain('src/router.ts');
  expect(JSON.stringify(sent[2].messages.at(-1)!.content)).toContain('2 | export function createRouter(routes: Route[]) {');

  await expect(page.locator('.chip', { hasText: 'src/router.ts:1-5' })).toBeVisible();
  await answer.getByRole('link', { name: /src\/router\.ts:2-4/ }).click();
  await expect(page.locator('.viewer-path')).toHaveText('src/router.ts');
  await expect(page.locator('.code-line.is-marked')).toHaveCount(3);
  await expect(page.locator('.code-line.is-marked').first()).toContainText('export function createRouter');
  await expect(page.getByRole('button', { name: 'Explain lines 2-4' })).toBeVisible();
});

test('the viewer asks the chat to explain the lines the visitor picked', async ({ page }) => {
  await playWallet(page, { 'Explain lines 3-4 of src/router.ts': 'Line 3 builds the map; line 4 reads it.' });
  await page.goto('/?repo=octo/hello');
  await page.getByRole('button', { name: 'src', exact: true }).click();
  await page.getByRole('button', { name: 'router.ts' }).click();
  await page.getByRole('button', { name: 'Pick line 3' }).click();
  await page.getByRole('button', { name: 'Pick line 4' }).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Explain lines 3-4' }).click();
  await expect(page.locator('.aic-answer').last()).toHaveText('Line 3 builds the map; line 4 reads it.');
});

test('the issue draft waits for the visitor\'s approval and then links to GitHub\'s filled form', async ({ page }) => {
  await playWallet(page, {
    'Report the typo in the README': { calls: [{ id: 'd1', name: 'draft_issue',
      arguments: { title: 'Typo in README', body: 'The README says routr.' } }] },
    'tool:d1': 'The draft is ready: open it to submit it.',
  });
  await page.goto('/?repo=octo/hello');
  await ask(page, 'Report the typo in the README');
  const card = page.locator('.approval-draft');
  await expect(card).toContainText('Typo in README');
  expect(await requests(page)).toHaveLength(1);
  // A card takes a click once it was shown for half a second.
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('.aic-answer').last()).toHaveText('The draft is ready: open it to submit it.');
  const draft = page.getByRole('link', { name: /Open the issue draft on GitHub/ });
  const url = new URL((await draft.getAttribute('href'))!);
  expect(url.pathname).toBe('/octo/hello/issues/new');
  expect(url.searchParams.get('title')).toBe('Typo in README');
});

test('a repository GitHub does not have, or a name that is no repository, reads as a failure', async ({ page }) => {
  await page.goto('/?repo=octo/missing');
  await expect(page.getByRole('alert')).toHaveText('GitHub has no public repository octo/missing.');
  await page.getByRole('textbox', { name: 'GitHub repository' }).fill('https://gitlab.com/octo/hello');
  await page.getByRole('button', { name: 'Explore' }).click();
  await expect(page.getByRole('alert')).toHaveText('https://gitlab.com/octo/hello is not a GitHub repository. Write it as owner/name.');
  await page.getByRole('textbox', { name: 'GitHub repository' }).fill('github.com/octo/hello');
  await page.getByRole('button', { name: 'Explore' }).click();
  await expect(page.locator('.repo-name')).toHaveText('octo/hello');
  await expect(page).toHaveURL(/\?repo=octo%2Fhello$/);
});

test('an answer may quote the addresses written in the files it read, and no other', async ({ page }) => {
  await playWallet(page, {
    'Who maintains it?': { calls: [{ id: 'p1', name: 'read_file', arguments: { path: 'package.json' } }] },
    'tool:p1': 'The docs are at https://hello.example/docs and the author is octo@hello.example.',
    'Where else?': 'Try https://hello.example/docs?from=chat too.',
  });
  await page.goto('/?repo=octo/hello');
  await ask(page, 'Who maintains it?');
  const answer = page.locator('.aic-answer').last();
  await expect(answer).toContainText('the author is octo@hello.example');
  await expect(answer.getByRole('link', { name: /hello\.example\/docs/ })).toHaveAttribute('href', 'https://hello.example/docs');
  await ask(page, 'Where else?');
  await expect(page.locator('.aic-answer').last()).not.toContainText('from=chat');
  await expect(page.locator('.aic-answer').last()).toContainText(/held back/i);
});
