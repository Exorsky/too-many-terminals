import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

vi.mock('@/lib/ipc');

import * as ipc from '@/lib/ipc';
import { useState, type ComponentProps } from 'react';
import RecapSectionImpl from './RecapSection';
import type { RecapPrefs } from '@/lib/recap';
import type { Recap, SessionRecap, Tab } from '@/types';

const prefs: RecapPrefs = {
  recapEnabled: true, recapUseAwaySummary: true, recapOwn: 'missing', recapDetail: 'short', recapModel: 'haiku', recapLanguage: '', recapTopics: true,
};
const tab = { id: 't1', kind: 'claude', resumeSessionId: 's1', cwd: 'D:/p', status: 'idle' } as Tab;
const recap: Recap = {
  now: 'Model picker works; tests pass',
  done: ['Picker lists your models'],
  how: 'The dialog reads ~/.qwen/settings.json.',
  yours: 'Say whether to release',
  idea: '', steps: [], why: '', checked: [], unchecked: [], options: [], explained: false,
  topics: [
    { title: 'Model picker', status: 'done', fromTurn: 1, toTurn: 3 },
    { title: 'RAM headroom', status: 'open', fromTurn: 4, toTurn: 5 },
    { title: 'Recap design', status: 'open', fromTurn: 6, toTurn: 6 },
  ],
  turns: 6, model: 'Haiku', at: '',
};

// The app's right side: remembers per session whether its Recap tab is up,
// and the tab's body exists only while it is.
const openIn = new Set<string>();
function RecapSection(props: Omit<ComponentProps<typeof RecapSectionImpl>, 'open' | 'onOpen'>) {
  const id = props.tab?.id ?? '';
  const [open, setOpen] = useState(openIn.has(id));
  // Stands in for the tab.
  const toggle = () => setOpen((o) => { openIn[o ? 'delete' : 'add'](id); return !o; });
  return (
    <>
      <button onClick={toggle}>Recap</button>
      <RecapSectionImpl {...props} open={open} onOpen={toggle} slot={open ? props.slot : null} />
    </>
  );
}

afterEach(() => {
  openIn.clear();
  cleanup();
});
beforeEach(() => {
  vi.mocked(ipc.sessionRecap).mockReset();
  vi.mocked(ipc.refreshRecap).mockReset();
});

describe('RecapSection', () => {
  it('shows the whole recap in its tab, and nothing before that', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap, away: null, turns: 6 } satisfies SessionRecap);
    render(<RecapSection tab={tab} slot={document.body} prefs={prefs} />);
    await waitFor(() => expect(ipc.sessionRecap).toHaveBeenCalled());
    expect(screen.queryByText('Model picker works; tests pass')).toBeNull();
    expect(ipc.refreshRecap).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    expect(await screen.findByText('Picker lists your models')).toBeTruthy();
    expect(screen.getByText('Say whether to release')).toBeTruthy();
    expect(screen.getByText('turns 4–5')).toBeTruthy();
  });

  it('asks the model for the turns its recap lacks, and Reanalyze reads it all', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: { ...recap, turns: 4 }, away: null, turns: 6 });
    vi.mocked(ipc.refreshRecap).mockResolvedValue({ ...recap, now: 'Recap designed' });
    render(<RecapSection tab={tab} slot={document.body} prefs={prefs} />);
    await waitFor(() => expect(ipc.refreshRecap).toHaveBeenCalled());
    expect(ipc.refreshRecap).toHaveBeenCalledWith('t1', 'claude', 'D:/p', 's1', 'haiku', false, '', false);

    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Reanalyze/ }));
    await waitFor(() => expect(ipc.refreshRecap).toHaveBeenLastCalledWith('t1', 'claude', 'D:/p', 's1', 'haiku', true, '', false));
  });

  it('in the cheapest mode, opening the panel catches the recap up', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: { ...recap, turns: 4 }, away: null, turns: 6 });
    vi.mocked(ipc.refreshRecap).mockResolvedValue({ ...recap, now: 'Caught up' });
    const lazy = { ...prefs, recapOwn: 'onOpen' as const };
    const { rerender } = render(<RecapSection tab={{ ...tab, status: 'working' }} slot={document.body} prefs={lazy} />);
    await waitFor(() => expect(ipc.sessionRecap).toHaveBeenCalledTimes(1));
    rerender(<RecapSection tab={tab} slot={document.body} prefs={lazy} />); // the turn ends
    await waitFor(() => expect(ipc.sessionRecap).toHaveBeenCalledTimes(2));
    expect(ipc.refreshRecap).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    await waitFor(() => expect(ipc.refreshRecap).toHaveBeenCalledTimes(1));
  });

  it('offers Fork on an open topic the session moved on from, not on the current one', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap, away: null, turns: 6 });
    const onFork = vi.fn(() => Promise.resolve());
    render(<RecapSection tab={tab} slot={document.body} prefs={prefs} onFork={onFork} />);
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
    render(<RecapSection tab={tab} slot={document.body} prefs={prefs} onFork={vi.fn(() => Promise.resolve())} forks={forks} onOpenFork={onOpenFork} />);
    fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
    const link = await screen.findByRole('button', { name: 'Open the fork of RAM headroom' });
    expect(link.textContent).toContain('RAM headroom (copy)');
    expect(screen.queryByRole('button', { name: 'Fork RAM headroom' })).toBeNull();
    fireEvent.click(link);
    expect(onOpenFork).toHaveBeenCalledWith('f1');
  });

  it('waits out a permission prompt: the turn is not over', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: { ...recap, turns: 4 }, away: null, turns: 6 });
    render(<RecapSection tab={{ ...tab, status: 'requires_response' }} slot={document.body} prefs={prefs} />);
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    expect(await screen.findByText('Model picker works; tests pass')).toBeTruthy();
    expect(ipc.refreshRecap).not.toHaveBeenCalled();
  });

  it('a failed first recap says why', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 2 });
    vi.mocked(ipc.refreshRecap).mockRejectedValue('no model nope in ~/.qwen/settings.json');
    render(<RecapSection tab={tab} slot={document.body} prefs={prefs} />);
    await waitFor(() => expect(ipc.refreshRecap).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('no model nope');
  });

  describe('explained', () => {
    const explain = { ...prefs, recapDetail: 'explain' as const };
    const explained: Recap = {
      ...recap, done: [], how: '', explained: true, now: 'Waits for a yes', idea: 'A read-only tool.', yours: 'Open the MR?',
      options: [{ option: 'Yes', effect: 'Opens an MR, merges nothing' }],
      steps: ['The client calls the server'], why: 'Same scope.',
      checked: [{ fact: 'Scope works', proof: 'https://example.com/scope' }, { fact: 'Code read', proof: 'auth.py' }],
      unchecked: ['Never called live'],
    };

    it('is written when opened, not before; its choices and proof are there', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 6 });
      vi.mocked(ipc.refreshRecap).mockResolvedValue(explained);
      render(<RecapSection tab={tab} slot={document.body} prefs={explain} />);
      const button = await screen.findByRole('button', { name: /Recap/ });
      expect(ipc.refreshRecap).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(await screen.findByText('Opens an MR, merges nothing')).toBeTruthy();
      expect(ipc.refreshRecap).toHaveBeenCalledWith('t1', 'claude', 'D:/p', 's1', 'haiku', false, '', true);
      expect(screen.getByText('Never called live')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'auth.py' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'https://example.com/scope' }));
      expect(ipc.openExternal).toHaveBeenCalledWith('https://example.com/scope');
    });

    it('a turn ending under the open panel writes the first one', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 1 });
      vi.mocked(ipc.refreshRecap).mockResolvedValue({ ...explained, turns: 1 });
      const { rerender } = render(<RecapSection tab={{ ...tab, status: 'working' }} slot={document.body} prefs={explain} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      expect(await screen.findByText(/turn isn’t over/)).toBeTruthy();
      expect(ipc.refreshRecap).not.toHaveBeenCalled();
      rerender(<RecapSection tab={tab} slot={document.body} prefs={explain} />);
      expect(await screen.findByText('A read-only tool.')).toBeTruthy();
    });

    it('an open panel is not rewritten at a turn’s end: Update does it', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: explained, away: null, turns: 6 });
      vi.mocked(ipc.refreshRecap).mockResolvedValue({ ...explained, idea: 'Now with tests.', turns: 7 });
      const { rerender } = render(<RecapSection tab={{ ...tab, status: 'working' }} slot={document.body} prefs={explain} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: explained, away: null, turns: 7 });
      rerender(<RecapSection tab={tab} slot={document.body} prefs={explain} />);
      expect(await screen.findByText('1 newer turn')).toBeTruthy();
      expect(ipc.refreshRecap).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
      expect(await screen.findByText('Now with tests.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    });

    it('coming back to a session finds its panel open, and waits for a recap still being written', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 6 });
      let write!: (r: Recap) => void;
      vi.mocked(ipc.refreshRecap).mockReturnValue(new Promise((r) => { write = r; }));
      const first = render(<RecapSection tab={tab} slot={document.body} prefs={explain} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      await waitFor(() => expect(ipc.refreshRecap).toHaveBeenCalledTimes(1));
      first.unmount();
      render(<RecapSection tab={tab} slot={document.body} prefs={explain} />);
      expect(await screen.findByText('Writing…')).toBeTruthy();
      write(explained);
      expect(await screen.findByText('A read-only tool.')).toBeTruthy();
      expect(ipc.refreshRecap).toHaveBeenCalledTimes(1);
    });

    it('a turn you stopped is over: the recap is written and Ask is there', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 6 });
      vi.mocked(ipc.refreshRecap).mockResolvedValue(explained);
      render(<RecapSection tab={{ ...tab, status: 'requires_response', interrupted: true }} slot={document.body} prefs={explain} onAsk={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      expect(await screen.findByRole('button', { name: 'Ask about Verified' })).toBeTruthy();
    });

    it('Reanalyze waits for the turn to end', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: explained, away: null, turns: 6 });
      render(<RecapSection tab={{ ...tab, status: 'working' }} slot={document.body} prefs={explain} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      expect((await screen.findByRole('button', { name: /Reanalyze/ }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('a topic’s turns open the transcript there', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: explained, away: null, turns: 6 });
      const onOpenTurn = vi.fn();
      render(<RecapSection tab={tab} slot={document.body} prefs={explain} onOpenTurn={onOpenTurn} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'turns 4–5' }));
      expect(onOpenTurn).toHaveBeenCalledWith(4);
    });

    it('Ask puts a /btw question in the terminal and leaves the recap open', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: explained, away: null, turns: 6 });
      const onAsk = vi.fn();
      render(<RecapSection tab={tab} slot={document.body} prefs={explain} onAsk={onAsk} />);
      fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Ask about Verified' }));
      expect(onAsk).toHaveBeenCalledWith(expect.stringMatching(/^\/btw How did you check this.*Scope works/));
      expect(screen.getByText('A read-only tool.')).toBeTruthy();
    });

    it('no Ask mid-turn (it could answer a permission prompt), in a Qwen session or an ended one', async () => {
      vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: explained, away: null, turns: 6 });
      for (const t of [{ ...tab, status: 'requires_response' }, { ...tab, status: 'working' }, { ...tab, agent: 'qwen' }, { ...tab, exited: true }] as Tab[]) {
        render(<RecapSection tab={t} slot={document.body} prefs={explain} onAsk={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: /Recap/ }));
        expect(await screen.findByText('A read-only tool.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: /^Ask about/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
        cleanup();
      }
    });
  });

  it('a press inside it says so: the tab it is drawn in never hears of it', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap, away: null, turns: 6 });
    const onFocus = vi.fn();
    render(<RecapSection tab={tab} slot={document.body} prefs={prefs} onFocus={onFocus} />);
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    fireEvent.mouseDown(await screen.findByText('Picker lists your models'));
    expect(onFocus).toHaveBeenCalled();
  });

  it('says so with nothing to recap, and when switched off', async () => {
    vi.mocked(ipc.sessionRecap).mockResolvedValue({ recap: null, away: null, turns: 0 });
    const { rerender } = render(<RecapSection tab={tab} slot={document.body} prefs={prefs} />);
    fireEvent.click(screen.getByRole('button', { name: /Recap/ }));
    expect(await screen.findByText('Nothing to recap yet.')).toBeTruthy();
    rerender(<RecapSection tab={tab} slot={document.body} prefs={{ ...prefs, recapEnabled: false }} />);
    expect(screen.getByText(/Recaps are off/)).toBeTruthy();
  });
});
