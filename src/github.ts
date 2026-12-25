// What the explainer reads of a public GitHub repository, from the visitor's browser with no token: the repository's
// details and its whole file tree from the REST API (two requests per repository, inside the 60 an hour GitHub gives
// a visitor without a token), and each file's text from raw.githubusercontent.com, which counts against no API limit.

import type { RepoRef } from './repoUrl.ts';

export type Fetch = typeof fetch;

export interface TreeEntry {
  path: string;
  type: 'file' | 'dir';
  // The size of a file in bytes.
  size?: number;
}

export interface RepoInfo {
  owner: string;
  repo: string;
  fullName: string;
  description: string;
  stars: number;
  forks: number;
  openIssues: number;
  language: string | null;
  license: string | null;
  topics: string[];
  branch: string;
  htmlUrl: string;
  // Every file and folder of the default branch, folders first by path.
  tree: TreeEntry[];
  // GitHub cut the tree short: the repository holds more than its API lists in one answer.
  truncated: boolean;
}

export class GitHubError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

const API = 'https://api.github.com';

// Encodes each segment of a path for an address, keeping its slashes.
export const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

export const rawUrl = (info: RepoInfo, path: string): string =>
  `https://raw.githubusercontent.com/${info.fullName}/${encodePath(info.branch)}/${encodePath(path)}`;

// The page of a file on github.com, at its lines when they are given.
export function blobUrl(info: RepoInfo, path: string, start?: number, end?: number): string {
  const base = `https://github.com/${info.fullName}/blob/${encodePath(info.branch)}/${encodePath(path)}`;
  if (!start) {
    return base;
  }
  return end && end !== start ? `${base}#L${start}-L${end}` : `${base}#L${start}`;
}

export const treeUrl = (info: RepoInfo, path: string): string =>
  path ? `https://github.com/${info.fullName}/tree/${encodePath(info.branch)}/${encodePath(path)}` : info.htmlUrl;

// Reads a github.com address of a file of this repository back into its path and lines, or null for any other address.
export function readBlobUrl(info: RepoInfo, href: string): { path: string; start?: number; end?: number } | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const prefix = `/${info.fullName}/blob/${encodePath(info.branch)}/`.toLowerCase();
  if (url.hostname !== 'github.com' || !url.pathname.toLowerCase().startsWith(prefix)) {
    return null;
  }
  const path = decodeURIComponent(url.pathname.slice(prefix.length));
  const lines = /^#L(\d+)(?:-L(\d+))?$/.exec(url.hash);
  if (!lines) {
    return { path };
  }
  const start = Number(lines[1]);
  return { path, start, end: lines[2] ? Number(lines[2]) : start };
}

// The message a visitor reads for a failed request, with the reason GitHub gives.
async function failure(response: Response, ref: RepoRef): Promise<GitHubError> {
  if (response.status === 404) {
    return new GitHubError(`GitHub has no public repository ${ref.owner}/${ref.repo}.`, 404);
  }
  const remaining = response.headers.get('x-ratelimit-remaining');
  if ((response.status === 403 || response.status === 429) && remaining === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const when = reset ? new Date(reset * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'later';
    return new GitHubError(`GitHub's limit of 60 requests an hour for this network is used up. Try again at ${when}.`,
      response.status);
  }
  let reason = '';
  try {
    reason = ((await response.json()) as { message?: string }).message ?? '';
  } catch {
    // A body that is not JSON leaves the status alone.
  }
  return new GitHubError(`GitHub answered ${response.status}${reason ? `: ${reason}` : ''}.`, response.status);
}

async function getJson<T>(url: string, ref: RepoRef, fetcher: Fetch, signal?: AbortSignal): Promise<T> {
  const response = await fetcher(url, { headers: { Accept: 'application/vnd.github+json' }, signal });
  if (!response.ok) {
    throw await failure(response, ref);
  }
  return (await response.json()) as T;
}

interface RepoAnswer {
  full_name: string;
  name: string;
  owner: { login: string };
  description: string | null;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language: string | null;
  license: { spdx_id?: string; name?: string } | null;
  topics?: string[];
  default_branch: string;
  html_url: string;
}

interface TreeAnswer {
  tree: { path: string; type: 'blob' | 'tree' | 'commit'; size?: number }[];
  truncated: boolean;
}

const CACHE_PREFIX = 'repo-explainer:repo:';

function cached(ref: RepoRef): RepoInfo | null {
  try {
    const text = sessionStorage.getItem(`${CACHE_PREFIX}${ref.owner}/${ref.repo}`.toLowerCase());
    return text ? (JSON.parse(text) as RepoInfo) : null;
  } catch {
    return null;
  }
}

function keep(info: RepoInfo): void {
  try {
    sessionStorage.setItem(`${CACHE_PREFIX}${info.fullName}`.toLowerCase(), JSON.stringify(info));
  } catch {
    // No sessionStorage, or a tree past its quota: the next visit asks GitHub again.
  }
}

// Reads the repository's details and file tree, from this tab's cache when it read them before.
export async function loadRepo(ref: RepoRef, options: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<RepoInfo> {
  const fromCache = cached(ref);
  if (fromCache) {
    return fromCache;
  }
  const fetcher = options.fetch ?? fetch;
  const repo = await getJson<RepoAnswer>(`${API}/repos/${ref.owner}/${ref.repo}`, ref, fetcher, options.signal);
  const tree = await getJson<TreeAnswer>(
    `${API}/repos/${repo.full_name}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`,
    ref, fetcher, options.signal,
  );
  const entries: TreeEntry[] = tree.tree
    .filter((entry) => entry.type !== 'commit')
    .map((entry) => (entry.type === 'tree'
      ? { path: entry.path, type: 'dir' as const }
      : { path: entry.path, type: 'file' as const, size: entry.size ?? 0 }));
  const license = repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id
    : repo.license?.name ?? null;
  const info: RepoInfo = {
    owner: repo.owner.login,
    repo: repo.name,
    fullName: repo.full_name,
    description: repo.description ?? '',
    stars: repo.stargazers_count,
    forks: repo.forks_count,
    openIssues: repo.open_issues_count,
    language: repo.language,
    license,
    topics: repo.topics ?? [],
    branch: repo.default_branch,
    htmlUrl: repo.html_url,
    tree: entries,
    truncated: tree.truncated,
  };
  keep(info);
  return info;
}

interface IssueAnswer {
  number: number;
  title: string;
  html_url: string;
  comments: number;
  created_at: string;
  body: string | null;
  labels: ({ name?: string } | string)[];
  pull_request?: unknown;
  assignee: unknown;
}

export interface Issue {
  number: number;
  title: string;
  url: string;
  labels: string[];
  comments: number;
  created: string;
  assigned: boolean;
  excerpt: string;
}

// The repository's open issues, newest first, without its pull requests: those with the label when one is given.
export async function listIssues(info: RepoInfo, label: string | undefined, options: { fetch?: Fetch; signal?: AbortSignal } = {}):
  Promise<Issue[]> {
  const query = new URLSearchParams({ state: 'open', per_page: '30' });
  if (label) {
    query.set('labels', label);
  }
  const issues = await getJson<IssueAnswer[]>(`${API}/repos/${info.fullName}/issues?${query}`, info,
    options.fetch ?? fetch, options.signal);
  return issues
    .filter((issue) => !issue.pull_request)
    .slice(0, 15)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      url: issue.html_url,
      labels: issue.labels.map((item) => (typeof item === 'string' ? item : item.name ?? '')).filter(Boolean),
      comments: issue.comments,
      created: issue.created_at.slice(0, 10),
      assigned: Boolean(issue.assignee),
      excerpt: (issue.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 280),
    }));
}
