// Reads the repository a visitor names, in any of the ways people copy it: `owner/repo`, a github.com address of the
// repository or of any page inside it, or a clone address.

export interface RepoRef {
  owner: string;
  repo: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

// Returns the repository, or null when the text names no GitHub repository.
export function parseRepo(input: string): RepoRef | null {
  let text = input.trim();
  if (!text) {
    return null;
  }
  text = text.replace(/^git@github\.com:/i, 'github.com/');
  text = text.replace(/^(?:https?|git|ssh):\/\/(?:git@)?/i, '');
  text = text.replace(/^www\./i, '');
  const hasHost = /^[^/]+\.[a-z]{2,}(?::\d+)?\//i.test(text) || /^[^/]+\.[a-z]{2,}$/i.test(text);
  if (hasHost) {
    if (!/^github\.com\//i.test(text)) {
      return null;
    }
    text = text.slice('github.com/'.length);
  }
  const [owner, rawName] = text.split(/[/?#]/);
  const repo = (rawName ?? '').replace(/\.git$/i, '');
  if (!owner || !repo || !OWNER.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') {
    return null;
  }
  return { owner, repo };
}

export const fullName = (ref: RepoRef): string => `${ref.owner}/${ref.repo}`;
