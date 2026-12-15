import { describe, expect, it } from 'vitest';
import { askPrompt, forkable, forkOf, forkPrompt, isUnresolvedCopy, lineBehind, needsRefresh, nowLine, recapKey, type RecapPrefs } from './recap';
import type { Recap, RecapTopic, SessionRecap, Tab } from '@/types';

const prefs: RecapPrefs = {
  recapEnabled: true, recapUseAwaySummary: true, recapOwn: 'missing', recapDetail: 'short', recapModel: 'haiku', recapLanguage: '', recapTopics: true,
};
const recap = (turns: number, now = 'Fixing the hook'): Recap => ({
  now, done: [], how: '', yours: '', idea: '', steps: [], why: '', checked: [], unchecked: [], options: [], explained: false, topics: [], turns, model: 'Haiku', at: '',
});
const view = (turns: number, own?: number, away?: number): SessionRecap => ({
  turns,
  recap: own === undefined ? null : recap(own),
  away: away === undefined ? null : { text: 'Built the picker. Tests pass.', at: '', turn: away },
});

describe('needsRefresh', () => {
  it('asks the model when new turns are past both recaps', () => {
    expect(needsRefresh(view(3, 2), prefs, false)).toBe(true);
    expect(needsRefresh(view(3), prefs, false)).toBe(true);
  });

  it('never mid-turn, never with nothing new, never when off', () => {
    expect(needsRefresh(view(3, 2), prefs, true)).toBe(false);
    expect(needsRefresh(view(3, 3), prefs, false)).toBe(false);
    expect(needsRefresh(view(0), prefs, false)).toBe(false);
    expect(needsRefresh(view(3, 2), { ...prefs, recapEnabled: false }, false)).toBe(false);
    expect(needsRefresh(view(3, 2), { ...prefs, recapOwn: 'never' }, false)).toBe(false);
  });

  it("skips the call while Claude's own summary covers every turn — unless told always", () => {
    expect(needsRefresh(view(3, 1, 3), prefs, false)).toBe(false);
    expect(needsRefresh(view(3, 1, 2), prefs, false)).toBe(true);
    expect(needsRefresh(view(3, 1, 3), { ...prefs, recapUseAwaySummary: false }, false)).toBe(true);
    expect(needsRefresh(view(3, 1, 3), { ...prefs, recapOwn: 'always' }, false)).toBe(true);
  });
});

describe('the cheapest mode', () => {
  const lazy = { ...prefs, recapOwn: 'onOpen' as const };
  it('calls when the session or its popover opens, never at a turn end', () => {
    expect(needsRefresh(view(3, 2), lazy, false, 'turn')).toBe(false);
    expect(needsRefresh(view(3, 2), lazy, false, 'open')).toBe(true);
    expect(needsRefresh(view(3, 2), lazy, false, 'asked')).toBe(true);
    expect(needsRefresh(view(3, 3), lazy, false, 'asked')).toBe(false);
    expect(needsRefresh(view(3, 1, 3), lazy, false, 'open')).toBe(false);
  });
});

describe('an explained recap', () => {
  const explain = { ...prefs, recapDetail: 'explain' as const };
  const done = (turns: number, own: number): SessionRecap => ({ ...view(turns), recap: { ...recap(own), explained: true } });
  it('is written only when opened, even where Claude\'s own covers it all', () => {
    expect(needsRefresh(view(3), explain, false, 'turn')).toBe(false);
    expect(needsRefresh(view(3), explain, false, 'open')).toBe(false);
    expect(needsRefresh(view(3, undefined, 3), explain, false, 'asked')).toBe(true);
    expect(needsRefresh(view(3), explain, true, 'asked')).toBe(false);
    expect(needsRefresh(view(3), { ...explain, recapOwn: 'never' }, false, 'asked')).toBe(false);
  });
  it('replaces a short one, and is not rewritten while current', () => {
    expect(needsRefresh(view(3, 3), explain, false, 'asked')).toBe(true);
    expect(needsRefresh(done(3, 3), explain, false, 'asked')).toBe(false);
    expect(needsRefresh(done(4, 3), explain, false, 'asked')).toBe(true);
  });
  it('the strip says how far behind its line is', () => {
    expect(lineBehind(done(5, 3), explain)).toBe(2);
    expect(lineBehind(view(5, 3, 5), explain)).toBe(0); // Claude's newer summary speaks
    expect(lineBehind(null, explain)).toBe(0);
  });
});

describe('askPrompt', () => {
  it('is one short /btw line in the picked language', () => {
    const p = askPrompt('why', `Because\n of ${'x'.repeat(600)}`, 'Russian');
    expect(p).toMatch(/^\/btw Why this way/);
    expect(p).toContain('Answer in Russian.');
    expect(p).not.toContain('\n');
    expect(p.length).toBeLessThan(500);
    expect(askPrompt('steps', 'a', '')).toContain('the language I write in');
  });
});

describe('nowLine', () => {
  it('the newer of the two recaps speaks', () => {
    expect(nowLine(view(3, 3, 2), prefs)).toBe('Fixing the hook');
    expect(nowLine(view(4, 2, 4), prefs)).toBe('Built the picker.');
    expect(nowLine(view(4, 2, 4), { ...prefs, recapUseAwaySummary: false })).toBe('Fixing the hook');
  });

  it('nothing to say is null, so the section hides', () => {
    expect(nowLine(null, prefs)).toBeNull();
    expect(nowLine(view(2), prefs)).toBeNull();
  });
});

describe('recapKey', () => {
  const tab = { kind: 'claude', resumeSessionId: 's1' } as Tab;
  it('an agent session with a transcript has one; a shell or a fresh session not', () => {
    expect(recapKey(tab)).toEqual({ sessionId: 's1', agent: 'claude' });
    expect(recapKey({ ...tab, agent: 'qwen' })).toEqual({ sessionId: 's1', agent: 'qwen' });
    expect(recapKey({ ...tab, kind: 'shell' })).toBeNull();
    expect(recapKey({ ...tab, resumeSessionId: null })).toBeNull();
  });
});

describe('forkable', () => {
  const topic = (status: 'open' | 'done', fromTurn: number, toTurn: number) => ({ title: 't', status, fromTurn, toTurn });
  it('open topics the session moved on from, not the one it is on', () => {
    expect([...forkable([topic('done', 1, 3), topic('open', 4, 6), topic('open', 7, 9)])]).toEqual([1]);
    expect([...forkable([topic('open', 1, 9)])]).toEqual([]);
    expect([...forkable([topic('done', 1, 3), topic('done', 4, 9)])]).toEqual([]);
    // Ranges a recap draws to the last turn: only the narrowest is current.
    expect([...forkable([topic('open', 1, 23), topic('done', 3, 6), topic('open', 12, 23), topic('open', 21, 23)])]).toEqual([0, 2]);
    expect([...forkable([])]).toEqual([]);
  });

  it('the context fork says which topic to keep to', () => {
    expect(forkPrompt(topic('open', 4, 6))).toBe('Continue only with the topic "t" (turns 4–6 of this session). Leave its other topics aside.');
    expect(forkPrompt(topic('open', 5, 5))).toContain('(turn 5 of');
  });
});

describe('forkOf', () => {
  const topic = (status: 'open' | 'done', title: string, fromTurn: number): RecapTopic => ({ title, status, fromTurn, toTurn: fromTurn + 1 });
  const forkTab = (id: string, name: string, f: Tab['fork']) => ({ id, name, fork: f } as Tab);
  const topicFork = { from: 's1', topic: { title: 'Old thread', fromTurn: 1 } };
  it('finds the fork by the topic it was made from', () => {
    const forks = [forkTab('f1', 'Old thread', topicFork)];
    expect(forkOf(topic('open', 'Old thread', 1), forks)).toBe(forks[0]);
  });

  it('falls back to fromTurn when the recap retitled the topic', () => {
    const renamed = { from: 's1', topic: { title: 'The old thread', fromTurn: 1 } };
    expect(forkOf(topic('open', 'Old thread, revisited', 1), [forkTab('f1', 'x', renamed)])).toBeTruthy();
    // Neither the title nor the turn matches: no link.
    expect(forkOf(topic('open', 'Other', 2), [forkTab('f1', 'x', renamed)])).toBeUndefined();
    // Another open topic on the same first turn doesn't claim a fork its title still names.
    const both = [topic('open', 'Old thread', 1), topic('open', 'Providers', 1)];
    const forks = [forkTab('f1', 'x', topicFork)];
    expect(forkOf(both[0], forks, both)).toBe(forks[0]);
    expect(forkOf(both[1], forks, both)).toBeUndefined();
  });

  it('a done topic, and forks with no topic field, have no link', () => {
    const forks = [forkTab('f1', 'Old thread', topicFork)];
    expect(forkOf(topic('done', 'Old thread', 1), forks)).toBeUndefined();
    expect(forkOf(topic('open', 'Old thread', 1), [forkTab('f2', 'y', { from: 's1', copy: true })])).toBeUndefined();
    expect(forkOf(topic('open', 'Old thread', 1), [])).toBeUndefined();
  });
});

describe('a fork made as a copy', () => {
  const tab = { kind: 'claude', resumeSessionId: 'parent', fork: { from: 'parent', copy: true } } as Tab;
  it("holds its parent's id until its own arrives: no recap, and spawning forks again", () => {
    expect(isUnresolvedCopy(tab)).toBe(true);
    expect(recapKey(tab)).toBeNull();
    const resolved = { ...tab, resumeSessionId: 'own' };
    expect(isUnresolvedCopy(resolved)).toBe(false);
    expect(recapKey(resolved)).toEqual({ sessionId: 'own', agent: 'claude' });
    expect(isUnresolvedCopy({ ...tab, fork: { from: 'parent' } })).toBe(false); // a brief fork
  });
});
