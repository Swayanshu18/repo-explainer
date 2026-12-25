import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRepo } from './repoUrl.ts';

test('reads a repository in every way people copy it', () => {
  const expected = { owner: 'tensorpass', repo: 'aiconnect' };
  for (const input of [
    'tensorpass/aiconnect',
    ' tensorpass/aiconnect ',
    'github.com/tensorpass/aiconnect',
    'https://github.com/tensorpass/aiconnect',
    'https://www.github.com/tensorpass/aiconnect/',
    'https://github.com/tensorpass/aiconnect/tree/main/packages/core',
    'https://github.com/tensorpass/aiconnect/blob/main/README.md#L10',
    'https://github.com/tensorpass/aiconnect?tab=readme',
    'https://github.com/tensorpass/aiconnect.git',
    'git@github.com:tensorpass/aiconnect.git',
    'ssh://git@github.com/tensorpass/aiconnect.git',
  ]) {
    assert.deepEqual(parseRepo(input), expected, input);
  }
  assert.deepEqual(parseRepo('vercel/next.js'), { owner: 'vercel', repo: 'next.js' });
});

test('names no repository for other hosts, a lone name or a malformed path', () => {
  for (const input of ['', '   ', 'aiconnect', 'https://gitlab.com/tensorpass/aiconnect', 'example.com/a/b',
    'github.com/tensorpass', '-bad/name', 'owner/..', 'owner/re po']) {
    assert.equal(parseRepo(input), null, input);
  }
});
