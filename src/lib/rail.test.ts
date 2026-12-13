import { describe, expect, it } from 'vitest';
import { groupWrites, monogram, projectRecency, railProjects, RECENT_CAP } from './rail';
import type { Tab } from '@/types';

const DAY = 86_400_000;
const NOW = 1_000 * DAY;

function tab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: Math.random().toString(36).slice(2),
    kind: 'claude',
    name: 'Session',
    shellId: null,
    cwd: '/p',
    projectDir: '/p',
    resumeSessionId: null,
    exited: false,
    status: 'idle',
    ...overrides,
  };
}

const rail = (tabs: Tab[], opts: { projects?: string[]; pinned?: string[]; current?: string | null; lastUsed?: Map<string, number> } = {}) =>
  railProjects({
    projects: opts.projects ?? ['/a', '/b', '/c'],
    pinned: opts.pinned ?? [],
    tabs,
    lastUsed: opts.lastUsed ?? new Map(),
    now: NOW,
    current: opts.current ?? null,
  });

describe('monogram', () => {
  it('takes the first letters of the first two words, else the first two characters', () => {
    expect(monogram('flight-tracker')).toBe('FT');
    expect(monogram('3d-slasher-test')).toBe('3S');
    expect(monogram('WoW Claude')).toBe('WC');
    expect(monogram('media_downloader')).toBe('MD');
    expect(monogram('vps')).toBe('VP');
    expect(monogram('')).toBe('?');
  });
});

describe('railProjects', () => {
  it('keeps pinned projects in the order pinned, dropping ones no longer open', () => {
    expect(rail([], { pinned: ['/c', '/gone', '/a'] }).pinned).toEqual(['/c', '/a']);
  });

  it('shows a project touched in the last three days, not one from last week', () => {
    const r = rail([
      tab({ projectDir: '/a', createdAt: NOW - 2 * DAY }),
      tab({ projectDir: '/b', statusChangedAt: NOW - 5 * DAY }),
    ]);
    expect(r.recent).toEqual(['/a']);
  });

  it('reads a restored session’s age from its transcript', () => {
    const r = rail([tab({ projectDir: '/b', resumeSessionId: 's1' })], { lastUsed: new Map([['s1', NOW - DAY]]) });
    expect(r.recent).toEqual(['/b']);
  });

  it('shows a live project however old, ahead of merely recent ones', () => {
    const r = rail([
      tab({ projectDir: '/a', createdAt: NOW - 1000 }),
      tab({ projectDir: '/b', status: 'working', statusChangedAt: NOW - 30 * DAY }),
      tab({ projectDir: '/c', status: 'requires_response', statusChangedAt: NOW - 40 * DAY }),
    ]);
    expect(r.recent).toEqual(['/b', '/c', '/a']);
  });

  it('never repeats a pinned project, and ignores archived sessions and the Inbox', () => {
    const r = rail([
      tab({ projectDir: '/a', createdAt: NOW }),
      tab({ projectDir: '/b', createdAt: NOW, archived: true }),
      tab({ projectDir: null, createdAt: NOW }),
    ], { pinned: ['/a'] });
    expect(r).toEqual({ pinned: ['/a'], recent: [] });
  });

  it('caps the recent squares so the rail never scrolls', () => {
    const projects = Array.from({ length: 10 }, (_, i) => `/p${i}`);
    const tabs = projects.map((dir, i) => tab({ projectDir: dir, createdAt: NOW - i * 1000 }));
    expect(rail(tabs, { projects }).recent).toEqual(projects.slice(0, RECENT_CAP));
  });

  it('always gives the project you are in a square', () => {
    expect(rail([], { current: '/b' }).recent).toEqual(['/b']);
    expect(rail([], { current: 'all' }).recent).toEqual([]);
    expect(rail([], { current: '/b', pinned: ['/b'] }).recent).toEqual([]);
  });
});

describe('projectRecency', () => {
  it('is the freshest open session per project', () => {
    const r = projectRecency([
      tab({ projectDir: '/a', createdAt: 5 }),
      tab({ projectDir: '/a', createdAt: 9 }),
      tab({ projectDir: '/a', createdAt: 99, archived: true }),
      tab({ projectDir: '/b', kind: 'file', createdAt: 99 }),
      tab({ projectDir: null, createdAt: 99 }),
    ], new Map());
    expect([...r]).toEqual([['/a', 9]]);
  });
});

describe('groupWrites', () => {
  it('folds consecutive writes to one target into a run with a count', () => {
    expect(groupWrites([
      { label: 'mcp · publish', atIso: '10:01' },
      { label: 'mcp · publish', atIso: '10:05' },
      { label: 'git push', atIso: '10:06' },
      { label: 'mcp · publish', atIso: '10:09' },
    ])).toEqual([
      { label: 'mcp · publish', count: 2, firstIso: '10:01', lastIso: '10:05' },
      { label: 'git push', count: 1, firstIso: '10:06', lastIso: '10:06' },
      { label: 'mcp · publish', count: 1, firstIso: '10:09', lastIso: '10:09' },
    ]);
    expect(groupWrites([])).toEqual([]);
  });
});
