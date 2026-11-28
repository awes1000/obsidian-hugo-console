import { describe, expect, it } from 'vitest';
import type { SyncBaselineEntry } from '@hugo-console/shared';
import { computeSyncPlan } from '../src/sync/planner.js';

const e = (sha256: string, size = 100, mtimeMs = 1000): SyncBaselineEntry => ({
  sha256,
  size,
  mtimeMs
});

describe('three-way sync planner', () => {
  it('classifies push, pull, delete-remote, delete-local, unchanged, and conflicts accurately', () => {
    const plan = computeSyncPlan({
      local: {
        'content/posts/unchanged/index.md': e('h1'),
        'content/posts/local-added/index.md': e('h2'),
        'content/posts/local-modified/index.md': e('h3-new'),
        'content/posts/remote-modified/index.md': e('h4-base'),
        'content/posts/remote-deleted/index.md': e('h5-base'),
        'content/posts/both-modified/index.md': e('h6-local'),
        'content/posts/local-mod-remote-del/index.md': e('h7-local'),
        'config/hugo.yaml': e('cfg-local')
      },
      remote: {
        'content/posts/unchanged/index.md': e('h1'),
        'content/posts/local-modified/index.md': e('h3-base'),
        'content/posts/remote-added/index.md': e('h8'),
        'content/posts/remote-modified/index.md': e('h4-remote'),
        'content/posts/local-deleted/index.md': e('h9-base'),
        'content/posts/both-modified/index.md': e('h6-remote'),
        'content/posts/local-del-remote-mod/index.md': e('h10-remote'),
        'config/hugo.yaml': e('cfg-remote')
      },
      baseline: {
        'content/posts/unchanged/index.md': e('h1'),
        'content/posts/local-modified/index.md': e('h3-base'),
        'content/posts/remote-modified/index.md': e('h4-base'),
        'content/posts/remote-deleted/index.md': e('h5-base'),
        'content/posts/local-deleted/index.md': e('h9-base'),
        'content/posts/both-modified/index.md': e('h6-base'),
        'content/posts/local-mod-remote-del/index.md': e('h7-base'),
        'content/posts/local-del-remote-mod/index.md': e('h10-base')
      },
      knownSections: ['posts']
    });

    const byPath = Object.fromEntries(plan.items.map((i) => [i.path, i.action]));

    expect(byPath['content/posts/unchanged/index.md']).toBe('unchanged');
    expect(byPath['content/posts/local-added/index.md']).toBe('push');
    expect(byPath['content/posts/local-modified/index.md']).toBe('push');
    expect(byPath['content/posts/remote-added/index.md']).toBe('pull');
    expect(byPath['content/posts/remote-modified/index.md']).toBe('pull');
    expect(byPath['content/posts/local-deleted/index.md']).toBe('delete-remote');
    expect(byPath['content/posts/remote-deleted/index.md']).toBe('delete-local');
    expect(byPath['content/posts/both-modified/index.md']).toBe('conflict');
    expect(byPath['content/posts/local-mod-remote-del/index.md']).toBe('conflict');
    expect(byPath['content/posts/local-del-remote-mod/index.md']).toBe('conflict');
    expect(byPath['config/hugo.yaml']).toBe('conflict'); // both created with different content, no base

    expect(plan.pushCount).toBe(2);
    expect(plan.pullCount).toBe(2);
    expect(plan.deleteRemoteCount).toBe(1);
    expect(plan.deleteLocalCount).toBe(1);
    expect(plan.conflictCount).toBe(4);
    expect(plan.unchangedCount).toBe(1);
  });

  it('handles initial pull into empty vault cleanly', () => {
    const plan = computeSyncPlan({
      local: {},
      remote: {
        'config/hugo.yaml': e('a'),
        'content/posts/first/index.md': e('b'),
        'assets/css/custom.css': e('c')
      },
      baseline: {}
    });
    expect(plan.pullCount).toBe(3);
    expect(plan.conflictCount).toBe(0);
    expect(plan.pushCount).toBe(0);
  });
});
