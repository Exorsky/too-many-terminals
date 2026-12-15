import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ipc');

import * as ipc from '@/lib/ipc';
import type { Tab } from '@/types';
import type { SessionActions } from './SessionMenu';
import SessionInspector from './SessionInspector';

const tab: Tab = {
  id: 't1', name: 'Rotate cert', kind: 'claude', cwd: '/p', projectDir: '/p', shellId: null, resumeSessionId: null,
  exited: false, status: 'idle',
};

const actions: SessionActions = {
  rename: vi.fn(), setProject: vi.fn(), togglePin: vi.fn(), createTask: vi.fn(), openBeside: vi.fn(),
  openDirectory: vi.fn(), openInVscode: vi.fn(), sleep: vi.fn(), archive: vi.fn(), close: vi.fn(),
};

const call = (over: Partial<ipc.ProviderCall> = {}): ipc.ProviderCall => ({ id: "",
  at: '2026-12-15T10:00:00', session: 't1', model: 'm', name: 'Ask', provider: null,
  cost: 0.039, seconds: 5, prompt: 'do the thing', files: [], error: null, ...over,
});

function renderInspector() {
  render(
    <SessionInspector
      session={tab} projects={[]} linkedTasks={[]} actions={actions}
      onClose={vi.fn()} onOpenTask={vi.fn()} onWritesSeen={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.mocked(ipc.providerCalls).mockResolvedValue({ calls: [], spentToday: 0 });
  vi.mocked(ipc.onProviderCall).mockResolvedValue(vi.fn());
});
afterEach(cleanup);

describe('SessionInspector Model calls', () => {
  it('shows no section when the session made no calls', async () => {
    renderInspector();
    await waitFor(() => expect(ipc.providerCalls).toHaveBeenCalledWith('t1'));
    expect(screen.queryByText('Model calls')).not.toBeInTheDocument();
  });

  it('lists the calls with their costs and the session total', async () => {
    vi.mocked(ipc.providerCalls).mockResolvedValue({
      calls: [call({ name: 'Second ask' }), call({ name: 'First ask', files: ['src/a.ts'] })],
      spentToday: 0.078,
    });
    renderInspector();
    expect(await screen.findByText('Model calls')).toBeInTheDocument();
    expect(screen.getByText('Second ask')).toBeInTheDocument();
    expect(screen.getByText('First ask')).toBeInTheDocument();
    expect(screen.getAllByText('$0.039')).toHaveLength(2);
    // The first file name follows the prompt, separated by " · ".
    expect(screen.getByText('do the thing · src/a.ts')).toBeInTheDocument();
    expect(screen.getByText('Session total $0.078')).toBeInTheDocument();
  });

  it('shows the error of a failed call in place of its prompt', async () => {
    vi.mocked(ipc.providerCalls).mockResolvedValue({
      calls: [call({ cost: 0, error: 'rate limited' })],
      spentToday: 0,
    });
    renderInspector();
    expect(await screen.findByText('rate limited')).toBeInTheDocument();
    expect(screen.queryByText('do the thing')).not.toBeInTheDocument();
    expect(screen.getByText('$0.000')).toBeInTheDocument();
  });
});