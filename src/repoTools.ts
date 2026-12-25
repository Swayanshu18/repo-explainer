// The tools the visitor's AI reads the repository with. They run in the visitor's browser, so the site has no server:
// AI Connect takes any object with `listTools` and `callTool` in place of an MCP server. Each result is JSON, so the
// github.com addresses it gives are whole fields, which the answer guard lets the answer link to.

import type { ToolCallOptions, ToolDefinition, ToolSource } from '@tensorpass/aiconnect';
import { blobUrl, listIssues, rawUrl, treeUrl } from './github.ts';
import type { Fetch, RepoInfo, TreeEntry } from './github.ts';

// The most lines one read_file call returns, and the longest line it keeps.
export const MAX_READ_LINES = 400;
const MAX_LINE_LENGTH = 400;
// The largest file read_file reads, and the largest search_code searches.
const MAX_READ_BYTES = 1_000_000;
const MAX_SEARCH_BYTES = 200_000;
// How many files one search reads, and how many matches it returns.
export const MAX_SEARCH_FILES = 80;
const MAX_MATCHES = 50;
const SEARCH_CONCURRENCY = 8;

const TEXT_EXTENSIONS = new Set([
  'c', 'cc', 'cfg', 'cjs', 'clj', 'cmake', 'conf', 'cpp', 'cs', 'css', 'cts', 'dart', 'ex', 'exs', 'go', 'gradle',
  'graphql', 'h', 'hpp', 'hs', 'html', 'ini', 'java', 'js', 'json', 'jsx', 'kt', 'kts', 'less', 'lua', 'm', 'md',
  'mdx', 'mjs', 'ml', 'mts', 'php', 'pl', 'proto', 'ps1', 'py', 'r', 'rb', 'rs', 'rst', 'sass', 'scala', 'scss', 'sh',
  'sql', 'svelte', 'swift', 'tf', 'toml', 'ts', 'tsx', 'txt', 'vue', 'xml', 'yaml', 'yml', 'zig',
]);
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'gemfile', 'rakefile', 'procfile', 'justfile', 'license']);
// Folders and files a search skips, since they hold built, vendored or generated code.
const SKIPPED = /(^|\/)(node_modules|vendor|dist|build|out|target|coverage|\.next|\.git)\/|(\.min\.(js|css)|\.map|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum))$/;

const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : name;
};

export const isSearchable = (entry: TreeEntry): boolean => entry.type === 'file'
  && (entry.size ?? 0) <= MAX_SEARCH_BYTES
  && !SKIPPED.test(entry.path)
  && (TEXT_EXTENSIONS.has(extensionOf(entry.path)) || TEXT_NAMES.has(extensionOf(entry.path)));

// AI Connect's answer guard lets an answer give a web or email address only when the page, the visitor or a tool gave
// it, and a tool gives one only as a whole field of its JSON result: an address inside free text, such as a file's
// lines, counts as none, so an answer that quoted a repo's homepage or its maintainers' email was held back whole.
// Each result that carries the repo's text also lists the addresses that text holds, exactly as written, and the
// origin of each web address. The guard still holds back any other address, such as one the model made up or one
// with the conversation written into its query.
const WEB_ADDRESS = /https?:\/\/[^\s<>"'`()[\]{}|\\^]+/g;
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const MAX_ADDRESSES = 60;

export function addressesIn(...texts: string[]): { links?: string[]; emails?: string[] } {
  const links = new Set<string>();
  const emails = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(WEB_ADDRESS)) {
      const address = match[0].replace(/[.,;:!?]+$/, '');
      try {
        const url = new URL(address);
        links.add(address);
        links.add(url.origin);
      } catch {
        // A text that only looks like an address gives nothing.
      }
    }
    for (const match of text.matchAll(EMAIL_ADDRESS)) {
      emails.add(match[0].replace(/\.+$/, ''));
    }
  }
  return {
    ...(links.size ? { links: [...links].slice(0, MAX_ADDRESSES) } : {}),
    ...(emails.size ? { emails: [...emails].slice(0, MAX_ADDRESSES) } : {}),
  };
}

const stringArg = (args: Record<string, unknown>, name: string): string =>
  typeof args[name] === 'string' ? (args[name] as string).trim() : '';

const numberArg = (args: Record<string, unknown>, name: string): number | undefined => {
  const value = Number(args[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
};

// A folder path written as the tree writes it: no leading or trailing slash, and "" for the root.
const folderOf = (path: string): string => path.replace(/^\.?\/+|\/+$/g, '');

const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

// A glob with * and ** read as a case-insensitive pattern over the whole path, or a plain text read as a substring.
function pathMatcher(query: string): (path: string) => boolean {
  if (!query.includes('*')) {
    const needle = query.toLowerCase();
    return (path) => path.toLowerCase().includes(needle);
  }
  const source = query.split(/(\*\*\/?|\*)/).map((piece) => {
    if (piece === '**' || piece === '**/') {
      return '.*';
    }
    return piece === '*' ? '[^/]*' : piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  const pattern = new RegExp(`(^|/)${source}$`, 'i');
  return (path) => pattern.test(path);
}

const TOOLS: ToolDefinition[] = [
  {
    name: 'repo_overview',
    title: 'Read the repository overview',
    description: 'The repository\'s description, stars, main language, licence, topics, top level files and folders, '
      + 'and the start of its README. Call it first when you know little about the repository.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_directory',
    title: 'List a folder',
    description: 'The files and folders directly inside one folder of the repository, with file sizes.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'The folder, such as "src/router". Empty for the root.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'find_files',
    title: 'Find files by name',
    description: 'Files whose path contains the text, or matches a glob with * and **, such as "router" or '
      + '"src/**/*.test.ts". Use it to locate code before reading it.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'A part of the path, or a glob.' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    title: 'Read a file',
    description: `The lines of one file, numbered, at most ${MAX_READ_LINES} per call, with the github.com address `
      + 'of those lines to cite. Read the rest of a long file with start_line.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The file\'s path, such as "src/index.ts".' },
        start_line: { type: 'integer', description: 'The first line to read, from 1.' },
        end_line: { type: 'integer', description: 'The last line to read.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_code',
    title: 'Search the code',
    description: `Lines that contain the text, in up to ${MAX_SEARCH_FILES} source and text files, case-insensitive. `
      + 'Use it to find where a function, class or setting is defined or used. Narrow a large repository with path.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The text to find, such as "function createRouter".' },
        path: { type: 'string', description: 'Only search inside this folder, such as "packages/core/src".' },
        regex: { type: 'boolean', description: 'Read query as a JavaScript regular expression.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_issues',
    title: 'List open issues',
    description: 'Open issues of the repository, newest first, without pull requests. Give a label such as '
      + '"good first issue" or "help wanted" to find issues for a first contribution.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { label: { type: 'string', description: 'Only issues with this label.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'draft_issue',
    title: 'Draft an issue on GitHub',
    description: 'Prepares a GitHub "new issue" form for this repository, filled with a title and a body, for the '
      + 'visitor to review and submit themselves. Call it only when the visitor asks to report something.',
    annotations: { readOnlyHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The issue\'s title.' },
        body: { type: 'string', description: 'The issue\'s body in Markdown.' },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
  },
];

export class RepoTools implements ToolSource {
  readonly info: RepoInfo;
  private readonly fetcher: Fetch;
  private readonly files = new Map<string, Promise<string>>();
  private readonly byPath: Map<string, TreeEntry>;

  constructor(info: RepoInfo, fetcher: Fetch = (input, init) => fetch(input, init)) {
    this.info = info;
    this.fetcher = fetcher;
    this.byPath = new Map(info.tree.map((entry) => [entry.path, entry]));
  }

  async listTools(): Promise<ToolDefinition[]> {
    return TOOLS;
  }

  async callTool(name: string, args: Record<string, unknown>, options: ToolCallOptions = {}): Promise<string> {
    const result = await this.run(name, args ?? {}, options.signal);
    return JSON.stringify(result);
  }

  private run(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> | unknown {
    switch (name) {
      case 'repo_overview':
        return this.overview(signal);
      case 'list_directory':
        return this.listDirectory(folderOf(stringArg(args, 'path')));
      case 'find_files':
        return this.findFiles(stringArg(args, 'query'));
      case 'read_file':
        return this.readFile(stringArg(args, 'path'), numberArg(args, 'start_line'), numberArg(args, 'end_line'), signal);
      case 'search_code':
        return this.searchCode(stringArg(args, 'query'), folderOf(stringArg(args, 'path')), args.regex === true, signal);
      case 'list_issues':
        return this.issues(stringArg(args, 'label'), signal);
      case 'draft_issue':
        return this.draftIssue(stringArg(args, 'title'), stringArg(args, 'body'));
      default:
        throw new Error(`There is no tool named ${name}.`);
    }
  }

  // The file's text, read once per page and shared with the code viewer.
  fileText(path: string, signal?: AbortSignal): Promise<string> {
    const known = this.files.get(path);
    if (known) {
      return known;
    }
    const reading = this.fetcher(rawUrl(this.info, path), { signal }).then(async (response) => {
      if (!response.ok) {
        throw new Error(`GitHub answered ${response.status} for ${path}.`);
      }
      return response.text();
    });
    this.files.set(path, reading);
    reading.catch(() => this.files.delete(path));
    return reading;
  }

  // The file the path names, or an error that suggests the files the model may have meant.
  private fileAt(path: string): TreeEntry {
    const entry = this.byPath.get(folderOf(path));
    if (entry?.type === 'file') {
      return entry;
    }
    if (entry?.type === 'dir') {
      throw new Error(`${path} is a folder: call list_directory to see what it holds.`);
    }
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    const near = this.info.tree.filter((item) => item.type === 'file' && item.path.toLowerCase().endsWith(`/${name}`))
      .slice(0, 5).map((item) => item.path);
    throw new Error(`The repository has no file ${path}.${near.length ? ` Did you mean ${near.join(', ')}?` : ''}`);
  }

  private async overview(signal?: AbortSignal) {
    const { info } = this;
    const top = this.listDirectory('').entries;
    const readme = info.tree.find((entry) => entry.type === 'file' && /^readme(\.[a-z]+)?$/i.test(entry.path));
    const contributing = info.tree.find((entry) => entry.type === 'file'
      && /^(\.github\/|docs\/)?contributing(\.[a-z]+)?$/i.test(entry.path));
    let readmeStart = '';
    if (readme) {
      try {
        readmeStart = (await this.fileText(readme.path, signal)).slice(0, 4000);
      } catch {
        readmeStart = '';
      }
    }
    return {
      repository: info.fullName,
      url: info.htmlUrl,
      description: info.description,
      stars: info.stars,
      forks: info.forks,
      open_issues: info.openIssues,
      language: info.language,
      licence: info.license,
      topics: info.topics,
      default_branch: info.branch,
      files: info.tree.filter((entry) => entry.type === 'file').length,
      tree_cut_short: info.truncated || undefined,
      top_level: top,
      readme: readme ? { path: readme.path, url: blobUrl(info, readme.path), start: readmeStart } : null,
      ...addressesIn(info.description, readmeStart),
      contributing_guide: contributing ? { path: contributing.path, url: blobUrl(info, contributing.path) } : null,
    };
  }

  private listDirectory(path: string) {
    if (path && this.byPath.get(path)?.type !== 'dir') {
      throw new Error(`The repository has no folder ${path}.`);
    }
    const inside = this.info.tree.filter((entry) => parentOf(entry.path) === path);
    inside.sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1));
    return {
      path: path || '/',
      url: treeUrl(this.info, path),
      total: inside.length,
      entries: inside.slice(0, 200).map((entry) => ({
        name: entry.path.slice(path ? path.length + 1 : 0),
        type: entry.type,
        ...(entry.type === 'file' ? { size: entry.size } : {}),
      })),
    };
  }

  private findFiles(query: string) {
    if (!query) {
      throw new Error('find_files needs a query, such as "router" or "src/**/*.ts".');
    }
    const matches = pathMatcher(query);
    const name = query.toLowerCase();
    const found = this.info.tree.filter((entry) => entry.type === 'file' && matches(entry.path));
    // Files whose own name holds the text come before files that only sit in a folder that does.
    const own = (path: string) => (path.slice(path.lastIndexOf('/') + 1).toLowerCase().includes(name) ? 0 : 1);
    found.sort((a, b) => own(a.path) - own(b.path) || a.path.length - b.path.length);
    return {
      query,
      total: found.length,
      matches: found.slice(0, 40).map((entry) => ({ path: entry.path, size: entry.size, url: blobUrl(this.info, entry.path) })),
    };
  }

  private async readFile(path: string, start?: number, end?: number, signal?: AbortSignal) {
    if (!path) {
      throw new Error('read_file needs the path of a file.');
    }
    const entry = this.fileAt(path);
    if ((entry.size ?? 0) > MAX_READ_BYTES) {
      throw new Error(`${entry.path} is ${Math.round((entry.size ?? 0) / 1000)} KB, too large to read. Use search_code.`);
    }
    const text = await this.fileText(entry.path, signal);
    if (text.includes('\u0000')) {
      throw new Error(`${entry.path} is a binary file.`);
    }
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    const first = Math.min(start ?? 1, lines.length);
    const last = Math.min(lines.length, Math.max(first, end ?? first + MAX_READ_LINES - 1), first + MAX_READ_LINES - 1);
    const width = String(last).length;
    const content = lines.slice(first - 1, last).map((line, index) => {
      const shown = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)} …` : line;
      return `${String(first + index).padStart(width)} | ${shown}`;
    }).join('\n');
    return {
      path: entry.path,
      url: blobUrl(this.info, entry.path, first, last),
      start_line: first,
      end_line: last,
      total_lines: lines.length,
      ...(last < lines.length ? { more: `Lines ${last + 1} to ${lines.length} are left: read them with start_line.` } : {}),
      content,
      ...addressesIn(content),
    };
  }

  private async searchCode(query: string, path: string, regex: boolean, signal?: AbortSignal) {
    if (!query) {
      throw new Error('search_code needs a query.');
    }
    let test: (line: string) => boolean;
    if (regex) {
      let pattern: RegExp;
      try {
        pattern = new RegExp(query, 'i');
      } catch {
        throw new Error(`${query} is not a valid regular expression.`);
      }
      test = (line) => pattern.test(line);
    } else {
      const needle = query.toLowerCase();
      test = (line) => line.toLowerCase().includes(needle);
    }
    const prefix = path ? `${path}/` : '';
    const candidates = this.info.tree.filter((entry) => entry.path.startsWith(prefix) && isSearchable(entry));
    // A repository can hold more files than one search reads, so the likeliest are read first: files whose path holds
    // a word of the query, then source before tests (unless the query is about tests) and before documentation and
    // data, then shallow files before deep ones.
    const words = (query.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? []).map((word) => word.toLowerCase());
    const aboutTests = /test|spec/i.test(query);
    const rank = (entry: TreeEntry) => {
      const lower = `/${entry.path.toLowerCase()}`;
      return (words.some((word) => lower.includes(word)) ? -4 : 0)
        + (!aboutTests && /[._/](tests?|specs?|__tests__)[./]/.test(lower) ? 2 : 0)
        + (/\.(md|mdx|rst|txt|json|ya?ml|toml|xml)$/.test(lower) ? 1 : 0);
    };
    candidates.sort((a, b) => rank(a) - rank(b) || a.path.split('/').length - b.path.split('/').length);
    const searched = candidates.slice(0, MAX_SEARCH_FILES);
    const matches: { path: string; line: number; text: string; url: string }[] = [];
    let unreadable = 0;
    for (let index = 0; index < searched.length; index += SEARCH_CONCURRENCY) {
      const batch = searched.slice(index, index + SEARCH_CONCURRENCY);
      const texts = await Promise.all(batch.map((entry) => this.fileText(entry.path, signal).catch(() => null)));
      batch.forEach((entry, at) => {
        const text = texts[at];
        if (text === null) {
          unreadable += 1;
          return;
        }
        text.split(/\r?\n/).forEach((line, lineIndex) => {
          if (matches.length < MAX_MATCHES && test(line)) {
            const number = lineIndex + 1;
            matches.push({ path: entry.path, line: number, text: line.trim().slice(0, 200), url: blobUrl(this.info, entry.path, number) });
          }
        });
      });
      if (matches.length >= MAX_MATCHES) {
        break;
      }
    }
    return {
      query,
      path: path || '/',
      files_searched: searched.length - unreadable,
      files_not_searched: candidates.length - searched.length || undefined,
      hint: candidates.length > searched.length ? 'Not every file was searched: narrow the search with path.' : undefined,
      matches,
      more_matches: matches.length >= MAX_MATCHES || undefined,
      ...addressesIn(...matches.map((match) => match.text)),
    };
  }

  private async issues(label: string, signal?: AbortSignal) {
    const issues = await listIssues(this.info, label || undefined, { fetch: this.fetcher, signal });
    return { label: label || null, issues, ...addressesIn(...issues.map((issue) => `${issue.title} ${issue.excerpt}`)) };
  }

  private draftIssue(title: string, body: string) {
    if (!title) {
      throw new Error('draft_issue needs a title.');
    }
    const query = new URLSearchParams({ title, body });
    return {
      url: `https://github.com/${this.info.fullName}/issues/new?${query}`,
      note: 'The form is filled in but not sent: the visitor opens it, reviews it and submits it on GitHub.',
    };
  }
}
