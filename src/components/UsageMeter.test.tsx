import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '@/lib/ipc';
import { resetUsageForTest } from '@/lib/usage-store';
import { resetSettingsForTest } from '@/lib/settings-store';
import type { Tab } from '@/types';
import UsageMeter, { tokens } from './UsageMeter';

vi.mock('@/lib/ipc');

const IN_2H = new Date(Date.now() + 2 * 3600_000 + 60_000).toISOString();
const IN_3D = new Date(Date.now() + 3 * 86400_000 + 5 * 3600_000).toISOString();
const tab = (id: string, patch: Partial<Tab> = {}): Tab => ({
  id, kind: 'claude', name: id, shellId: null, cwd: '/p', projectDir: '/p', resumeSessionId: `s-${id}`, exited: false, status: 'idle', ...patch,
});
const basalt: ipc.LocalServer = {
  name: 'Basalt', baseUrl: 'http://127.0.0.1:8081/v1', up: true, model: 'Qwen4-35B-A3B', maxContext: 131072, busy: true, ctxUsed: 48000, tokS: 96, images: true,
};

beforeEach(() => {
  resetSettingsForTest();
  vi.mocked(ipc.getSessionUsageStats).mockResolvedValue({
    available: true, session: { percent: 42, resetsAtIso: IN_2H }, week: { percent: 18, resetsAtIso: IN_3D }, fetchedAtMs: Date.now(), fromCache: false,
  });
  vi.mocked(ipc.providerKeyStatus).mockResolvedValue({
    source: 'keychain', mask: 'sk-or-…abc', limits: { limit: 10, remaining: 9.5, reset: 'daily', usageToday: 0.5, expiresAt: '2026-12-16T17:01:00Z', credits: { total: 10, used: 2.5, left: 7.5 } },
  });
  vi.mocked(ipc.providerCalls).mockResolvedValue({ calls: [], spentToday: 0.12 });
  vi.mocked(ipc.onProviderCall).mockResolvedValue(() => {});
  vi.mocked(ipc.localServers).mockResolvedValue([basalt]);
  vi.mocked(ipc.sessionContexts).mockResolvedValue({ a: 148_000, big: 255_611 });
});

afterEach(() => { cleanup(); resetUsageForTest(); vi.clearAllMocks(); });

const tabs = [tab('a'), tab('big'), tab('q', { agent: 'qwen', model: 'Qwen4-35B-A3B', status: 'working' })];
const meter = () => render(<UsageMeter tabs={tabs} onOpenLogbook={vi.fn()} onOpenProviders={vi.fn()} />);

describe('UsageMeter', () => {
  it('shows one chip per provider with its one number', async () => {
    meter();
    const chips = await screen.findByTestId('usage-meter');
    await screen.findByText('Basalt');
    expect(within(chips).getByText('42%')).toBeInTheDocument();
    expect(within(chips).getByText('$0.500')).toBeInTheDocument();
    expect(within(chips).getByText('busy')).toBeInTheDocument();
  });

  it('shows Claude by its 5-hour window, the week only in the panel', async () => {
    vi.mocked(ipc.getSessionUsageStats).mockResolvedValue({
      available: true, session: { percent: 10, resetsAtIso: IN_2H }, week: { percent: 93, resetsAtIso: IN_3D }, fetchedAtMs: Date.now(), fromCache: false,
    });
    meter();
    const chips = await screen.findByTestId('usage-meter');
    expect(await within(chips).findByText('Claude 5h')).toBeInTheDocument();
    expect(within(chips).getByText('10%')).toBeInTheDocument();
    await userEvent.click(chips);
    expect(screen.getByText(/Claude week at 93%/)).toBeInTheDocument();
  });

  it('folds providers past three, and keeps servers that are off out of the way', async () => {
    const off = { ...basalt, name: '127.0.0.1:11434', baseUrl: 'http://127.0.0.1:11434/v1', up: false, model: null };
    vi.mocked(ipc.localServers).mockResolvedValue([off, basalt, { ...basalt, name: 'Strata', baseUrl: 'http://127.0.0.1:8080/v1', model: 'other' }]);
    meter();
    const chips = await screen.findByTestId('usage-meter');
    expect(await within(chips).findByText('+1')).toBeInTheDocument();
    expect(within(chips).queryByText('off')).toBeNull();
    expect(within(chips).getByText('Basalt')).toBeInTheDocument();
    await userEvent.click(chips);
    expect(screen.getByText('Not answering: 127.0.0.1:11434')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '127.0.0.1:11434' })).toBeNull();
  });

  it('flags a server that is off while a session runs on it', async () => {
    vi.mocked(ipc.localServers).mockResolvedValue([{ ...basalt, up: false }]);
    meter();
    await userEvent.click(await screen.findByTestId('usage-meter'));
    expect(await screen.findByText("Basalt isn't answering, and sessions run on it")).toBeInTheDocument();
  });

  it('opens a panel saying where each provider stands and who uses it', async () => {
    meter();
    await userEvent.click(await screen.findByTestId('usage-meter'));
    const panel = screen.getByRole('region', { name: 'Usage by provider' });
    expect(within(panel).getByText('Session · 5h')).toBeInTheDocument();
    expect(await within(panel).findByText('148K/200K')).toBeInTheDocument();
    expect(within(panel).getByText('256K/1M')).toBeInTheDocument();
    expect(within(panel).getByText('$0.500/$10.00')).toBeInTheDocument();
    expect(within(panel).getByText('$7.50 left')).toBeInTheDocument();
    expect(within(panel).getByText('$0.120/$2.00')).toBeInTheDocument();
    expect(within(panel).getByText('48K/131K')).toBeInTheDocument();
    expect(within(panel).getByText('96 t/s')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('radio', { name: 'Basalt' }));
    expect(within(panel).queryByText('Session · 5h')).toBeNull();
    expect(within(panel).getByText('q')).toBeInTheDocument();
    await act(async () => { await userEvent.keyboard('{Escape}'); });
    expect(screen.queryByRole('region', { name: 'Usage by provider' })).toBeNull();
  });

  it('writes token counts short', () => {
    expect(tokens(148_000)).toBe('148K');
    expect(tokens(1_000_000)).toBe('1M');
    expect(tokens(950)).toBe('950');
  });
});
