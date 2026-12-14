import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

vi.mock('@/lib/ipc');

import * as ipc from '@/lib/ipc';
import RecapSection from './RecapSection';
import type { RecapPrefs } from '@/lib/recap';
import type { Recap, SessionRecap, Tab } from '@/types';

const prefs: RecapPrefs = {
  recapEnabled: true, recapUseAwaySummary: true, recapOwn: 'missing', recapModel: 'haiku', recapLanguage: '', recapTopics: true,
};
const tab = { id: 't1', kind: 'claude', resumeSessionId: 's1', cwd: 'D:/p', status: 'idle' } as Tab;
const recap: Recap = {
  now: 'Model picker works; tests pass',
  done: ['Picker lists your models'],
  how: 'The dialog reads ~/.qwen/settings.json.',
  yours: 'Say whether to release',
  topics: [
    { title: 'Model picker', status: 'done', fromTurn: 1, toTurn: 3 },
    { title: 'RAM headroom', status: 'open', fromTurn: 4, toTurn: 5 },
    { title: 'Recap design', status: 'open', fromTurn: 6, toTurn: 6 },
  ],
  turns: 6, model: 'Haiku', at: '',
};

afterEach(cleanup);
beforeEach(() => {
  vi.mocked(ipc.sessionRecap).mockReset();
  vi.mocked(ipc.refreshRecap).mockReset();
});

describe('RecapSection', () => {
  it('shows the now line and open topics; the popover has the whole recap', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap, away: null, turns: 6 } satisfies SessionRecap);
    render(<RecapSection tab={tab} prefs={prefs} />);
    expect(await screen.findByText('Model picker works; tests pass')).toBeTruthy();
    expect(screen.getByText('2 topics')).toBeTruthy();
    expect(ipc.refreshRecap).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    expect(await screen.findByText('Picker lists your models')).toBeTruthy();
    expect(screen.getByText('Say whether to release')).toBeTruthy();
    expect(screen.getByText('turns 4–5')).toBeTruthy();
  });

  it('asks the model for the turns its recap lacks, and Reanalyze reads it all', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: { ...recap, turns: 4 }, away: null, turns: 6 });
    vi.mocked(ipc.refreshRecap).mockResolvedValue({ ...recap, now: 'Recap designed' });
    render(<RecapSection tab={tab} prefs={prefs} />);
    expect(await screen.findByText('Recap designed')).toBeTruthy();
    expect(ipc.refreshRecap).toHaveBeenCalledWith('t1', 'claude', 'D:/p', 's1', 'haiku', false, '');

    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Reanalyze/ }));
    await waitFor(() => expect(ipc.refreshRecap).toHaveBeenLastCalledWith('t1', 'claude', 'D:/p', 's1', 'haiku', true, ''));
  });

  it('in the cheapest mode, opening the popover catches the recap up', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: { ...recap, turns: 4 }, away: null, turns: 6 });
    vi.mocked(ipc.refreshRecap).mockResolvedValue({ ...recap, now: 'Caught up' });
    const lazy = { ...prefs, recapOwn: 'onOpen' as const };
    const { rerender } = render(<RecapSection tab={{ ...tab, status: 'working' }} prefs={lazy} />);
    expect(await screen.findByText('Model picker works; tests pass')).toBeTruthy();
    rerender(<RecapSection tab={tab} prefs={lazy} />); // the turn ends
    await waitFor(() => expect(ipc.sessionRecap).toHaveBeenCalledTimes(2));
    expect(ipc.refreshRecap).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    await waitFor(() => expect(ipc.refreshRecap).toHaveBeenCalledTimes(1));
  });

  it('offers Fork on an open topic the session moved on from, not on the current one', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap, away: null, turns: 6 });
    const onFork = vi.fn(() => Promise.resolve());
    render(<RecapSection tab={tab} prefs={prefs} onFork={onFork} />);
    fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
    expect(screen.queryByRole('button', { name: 'Fork Recap design' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fork Model picker' })).toBeNull();
    const trigger = await screen.findByRole('button', { name: 'Fork RAM headroom' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByText('From a short brief'));
    await waitFor(() => expect(onFork).toHaveBeenCalledWith(recap.topics[1], 'brief'));
  });

  it('a topic already forked links to its fork instead of offering Fork again', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap, away: null, turns: 6 });
    const forks = [{ id: 'f1', name: 'RAM headroom (copy)', fork: { from: 's1', topic: { title: 'RAM headroom', fromTurn: 4 } } } as Tab];
    const onOpenFork = vi.fn();
    render(<RecapSection tab={tab} prefs={prefs} onFork={vi.fn(() => Promise.resolve())} forks={forks} onOpenFork={onOpenFork} />);
    fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
    const link = await screen.findByRole('button', { name: 'Open the fork of RAM headroom' });
    expect(link.textContent).toContain('RAM headroom (copy)');
    expect(screen.queryByRole('button', { name: 'Fork RAM headroom' })).toBeNull();
    fireEvent.click(link);
    expect(onOpenFork).toHaveBeenCalledWith('f1');
  });

  it('waits out a permission prompt: the turn is not over', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: { ...recap, turns: 4 }, away: null, turns: 6 });
    render(<RecapSection tab={{ ...tab, status: 'requires_response' }} prefs={prefs} />);
    expect(await screen.findByText('Model picker works; tests pass')).toBeTruthy();
    expect(ipc.refreshRecap).not.toHaveBeenCalled();
  });

  it('a failed first recap shows, rather than leaving no section', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 2 });
    vi.mocked(ipc.refreshRecap).mockRejectedValue('no model nope in ~/.qwen/settings.json');
    render(<RecapSection tab={tab} prefs={prefs} />);
    expect(await screen.findByText('couldn’t write one')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('no model nope');
  });

  it('is absent with nothing to say, and when switched off', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 0 });
    const { container, rerender } = render(<RecapSection tab={tab} prefs={prefs} />);
    await waitFor(() => expect(ipc.sessionRecap).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
    rerender(<RecapSection tab={tab} prefs={{ ...prefs, recapEnabled: false }} />);
    expect(container.innerHTML).toBe('');
  });
});
