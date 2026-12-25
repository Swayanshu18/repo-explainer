import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RepoTools, MAX_READ_LINES } from './repoTools.ts';
import { readBlobUrl } from './github.ts';
import type { RepoInfo } from './github.ts';

const FILES: Record<string, string> = {
  'README.md': '# Hello\n\nA tiny router.\n',
  'CONTRIBUTING.md': 'Open an issue first.\n',
  'src/index.ts': "export { createRouter } from './router.ts';\n",
  'src/router.ts': Array.from({ length: 450 }, (_, index) => (index === 9 ? 'export function createRouter() {' : `// line ${index + 1}`)).join('\n'),
  'src/router.test.ts': "import { createRouter } from './router.ts';\n",
  'dist/router.js': 'function createRouter() {}\n',
  'logo.png': '\u0000PNG',
};

function repo(): RepoInfo {
  const dirs = ['src', 'dist'].map((path) => ({ path, type: 'dir' as const }));
  const files = Object.entries(FILES).map(([path, text]) => ({ path, type: 'file' as const, size: text.length }));
  return {
    owner: 'octo', repo: 'hello', fullName: 'octo/hello', description: 'A tiny router', stars: 5, forks: 1,
    openIssues: 2, language: 'TypeScript', license: 'MIT', topics: ['router'], branch: 'main',
    htmlUrl: 'https://github.com/octo/hello', tree: [...dirs, ...files], truncated: false,
  };
}

// A fetch that serves the files from raw.githubusercontent.com and the issues from the API, and counts the requests.
function fakeFetch() {
  const requests: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    const raw = /^https:\/\/raw\.githubusercontent\.com\/octo\/hello\/main\/(.+)$/.exec(url);
    if (raw) {
      const text = FILES[decodeURIComponent(raw[1])];
      return text === undefined ? new Response('404', { status: 404 }) : new Response(text);
    }
    if (url.startsWith('https://api.github.com/repos/octo/hello/issues')) {
      return Response.json([
        { number: 7, title: 'Add docs', html_url: 'https://github.com/octo/hello/issues/7', comments: 1,
          created_at: '2026-12-01T00:00:00Z', body: 'Please  add\ndocs', labels: [{ name: 'good first issue' }], assignee: null },
        { number: 8, title: 'A pull request', html_url: 'x', comments: 0, created_at: '2026-12-02T00:00:00Z',
          body: null, labels: [], pull_request: {}, assignee: null },
      ]);
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetcher, requests };
}

const call = async (tools: RepoTools, name: string, args: Record<string, unknown> = {}) =>
  JSON.parse(await tools.callTool(name, args)) as Record<string, any>;

test('lists seven tools, with draft_issue the only one that is not read only', async () => {
  const tools = await new RepoTools(repo(), fakeFetch().fetcher).listTools();
  assert.equal(tools.length, 7);
  assert.deepEqual(tools.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name), ['draft_issue']);
});

test('the overview gives the details, the top level and the start of the README', async () => {
  const result = await call(new RepoTools(repo(), fakeFetch().fetcher), 'repo_overview');
  assert.equal(result.repository, 'octo/hello');
  assert.equal(result.files, 7);
  assert.deepEqual(result.top_level.slice(0, 2).map((entry: { name: string }) => entry.name), ['dist', 'src']);
  assert.match(result.readme.start, /A tiny router/);
  assert.equal(result.contributing_guide.path, 'CONTRIBUTING.md');
});

test('list_directory lists a folder, and refuses one the repository lacks', async () => {
  const tools = new RepoTools(repo(), fakeFetch().fetcher);
  const result = await call(tools, 'list_directory', { path: '/src/' });
  assert.deepEqual(result.entries.map((entry: { name: string }) => entry.name), ['index.ts', 'router.test.ts', 'router.ts']);
  await assert.rejects(tools.callTool('list_directory', { path: 'lib' }), /no folder lib/);
});

test('find_files matches text and globs, files named for the text first', async () => {
  const tools = new RepoTools(repo(), fakeFetch().fetcher);
  const byText = await call(tools, 'find_files', { query: 'router' });
  assert.deepEqual(byText.matches.map((match: { path: string }) => match.path),
    ['src/router.ts', 'dist/router.js', 'src/router.test.ts']);
  const byGlob = await call(tools, 'find_files', { query: 'src/**/*.test.ts' });
  assert.deepEqual(byGlob.matches.map((match: { path: string }) => match.path), ['src/router.test.ts']);
});

test('read_file numbers the lines, caps a read and gives the address of the lines it read', async () => {
  const tools = new RepoTools(repo(), fakeFetch().fetcher);
  const first = await call(tools, 'read_file', { path: 'src/router.ts' });
  assert.equal(first.start_line, 1);
  assert.equal(first.end_line, MAX_READ_LINES);
  assert.equal(first.total_lines, 450);
  assert.match(first.more, /Lines 401 to 450/);
  assert.equal(first.url, 'https://github.com/octo/hello/blob/main/src/router.ts#L1-L400');
  assert.match(first.content, /^ {2}1 \| \/\/ line 1$/m);
  const part = await call(tools, 'read_file', { path: 'src/router.ts', start_line: 8, end_line: 11 });
  assert.equal(part.content.split('\n').length, 4);
  assert.match(part.content, /10 \| export function createRouter\(\) \{/);
  assert.equal(part.more, 'Lines 12 to 450 are left: read them with start_line.');
});

test('read_file refuses a folder, a binary file and a path it lacks, naming the file meant', async () => {
  const tools = new RepoTools(repo(), fakeFetch().fetcher);
  await assert.rejects(tools.callTool('read_file', { path: 'src' }), /is a folder/);
  await assert.rejects(tools.callTool('read_file', { path: 'logo.png' }), /binary/);
  await assert.rejects(tools.callTool('read_file', { path: 'lib/router.ts' }), /Did you mean src\/router\.ts/);
});

test('search_code finds the lines in source files, skips built code and reads each file once', async () => {
  const { fetcher, requests } = fakeFetch();
  const tools = new RepoTools(repo(), fetcher);
  const result = await call(tools, 'search_code', { query: 'createRouter' });
  assert.deepEqual(result.matches.map((match: { path: string; line: number }) => `${match.path}:${match.line}`),
    ['src/index.ts:1', 'src/router.ts:10', 'src/router.test.ts:1']);
  assert.equal(result.matches[1].url, 'https://github.com/octo/hello/blob/main/src/router.ts#L10');
  assert.ok(!requests.some((url) => url.includes('dist/')));
  await call(tools, 'read_file', { path: 'src/router.ts' });
  assert.equal(requests.filter((url) => url.endsWith('src/router.ts')).length, 1);
  const regex = await call(tools, 'search_code', { query: '^export function', regex: true, path: 'src' });
  assert.deepEqual(regex.matches.map((match: { line: number }) => match.line), [10]);
  await assert.rejects(tools.callTool('search_code', { query: '(', regex: true }), /not a valid regular expression/);
});

test('list_issues leaves out pull requests, and draft_issue fills a form without sending it', async () => {
  const tools = new RepoTools(repo(), fakeFetch().fetcher);
  const issues = await call(tools, 'list_issues', { label: 'good first issue' });
  assert.deepEqual(issues.issues.map((issue: { number: number }) => issue.number), [7]);
  assert.equal(issues.issues[0].excerpt, 'Please add docs');
  const draft = await call(tools, 'draft_issue', { title: 'Typo in README', body: 'It says *routr*.' });
  const url = new URL(draft.url);
  assert.equal(url.pathname, '/octo/hello/issues/new');
  assert.equal(url.searchParams.get('title'), 'Typo in README');
  assert.equal(url.searchParams.get('body'), 'It says *routr*.');
});

test('a github.com address of the repository reads back into its file and lines', () => {
  const info = repo();
  assert.deepEqual(readBlobUrl(info, 'https://github.com/octo/hello/blob/main/src/router.ts#L10-L20'),
    { path: 'src/router.ts', start: 10, end: 20 });
  assert.deepEqual(readBlobUrl(info, 'https://github.com/octo/hello/blob/main/src/router.ts#L4'),
    { path: 'src/router.ts', start: 4, end: 4 });
  assert.deepEqual(readBlobUrl(info, 'https://github.com/octo/hello/blob/main/README.md'), { path: 'README.md' });
  assert.equal(readBlobUrl(info, 'https://github.com/other/repo/blob/main/README.md'), null);
  assert.equal(readBlobUrl(info, 'https://example.com/octo/hello/blob/main/README.md'), null);
});

test('a search past the file cap reads first the files named for the query, and tests after source', async () => {
  const fillers = Array.from({ length: 100 }, (_, index) => ({ path: `a/file${index}.ts`, type: 'file' as const, size: 10 }));
  const info: RepoInfo = { ...repo(), tree: [
    ...fillers,
    { path: 'z/deep/nested/widget.test.ts', type: 'file', size: 30 },
    { path: 'z/deep/nested/widget.ts', type: 'file', size: 30 },
  ] };
  const read: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const path = String(input).replace('https://raw.githubusercontent.com/octo/hello/main/', '');
    read.push(path);
    return new Response(path.endsWith('widget.ts') ? 'export class Widget {}\n' : path.endsWith('widget.test.ts')
      ? "import { Widget } from './widget.ts'; // class Widget\n" : '// nothing\n');
  }) as typeof fetch;
  const result = await call(new RepoTools(info, fetcher), 'search_code', { query: 'class Widget' });
  assert.deepEqual(read.slice(0, 2), ['z/deep/nested/widget.ts', 'z/deep/nested/widget.test.ts']);
  assert.deepEqual(result.matches.map((match: { path: string }) => match.path), ['z/deep/nested/widget.ts', 'z/deep/nested/widget.test.ts']);
  assert.equal(result.files_not_searched, 22);
  assert.match(result.hint, /narrow the search with path/);
});

test('the addresses a file holds come back as whole fields, so the answer guard lets the answer quote them', async () => {
  const { validateAnswer } = await import('@tensorpass/aiconnect/guards');
  const text = '{\n  "homepage": "https://tensorpass.app/docs",\n  "author": "TensorPass <hello@tensorpass.app>"\n}\n';
  const info: RepoInfo = { ...repo(), tree: [{ path: 'package.json', type: 'file', size: text.length }] };
  const tools = new RepoTools(info, (async () => new Response(text)) as typeof fetch);
  const result = await tools.callTool('read_file', { path: 'package.json' });
  const parsed = JSON.parse(result);
  assert.deepEqual(parsed.links, ['https://tensorpass.app/docs', 'https://tensorpass.app']);
  assert.deepEqual(parsed.emails, ['hello@tensorpass.app']);

  const context = { policy: { allowedLinkHosts: ['github.com'] }, origin: 'http://localhost:5180', toolResults: [result] };
  const quoted = 'The docs are at https://tensorpass.app/docs, the site is https://tensorpass.app, and the author is hello@tensorpass.app.';
  assert.deepEqual(validateAnswer(quoted, context), { ok: true });
  // An address the files do not hold, such as one carrying the conversation in its query, is still held back.
  assert.equal(validateAnswer('Open https://tensorpass.app/docs?q=my-question', context).ok, false);
  assert.equal(validateAnswer('Write to someone@tensorpass.app', context).ok, false);
  assert.equal(validateAnswer('The docs are at https://tensorpass.app/docs', { ...context, toolResults: [] }).ok, false);
});

test('addressesIn reads each address once, without the punctuation after it, and skips what is no address', async () => {
  const { addressesIn } = await import('./repoTools.ts');
  assert.deepEqual(addressesIn('See https://a.example/x. Or (https://b.example/y), mail a@b.example.', 'https://a.example/x'), {
    links: ['https://a.example/x', 'https://a.example', 'https://b.example/y', 'https://b.example'],
    emails: ['a@b.example'],
  });
  assert.deepEqual(addressesIn('no address here, just http:// and @handle'), {});
});
