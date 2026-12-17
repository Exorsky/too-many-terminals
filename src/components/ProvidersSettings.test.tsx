import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '@/lib/ipc';
import { getSettings, resetSettingsForTest } from '@/lib/settings-store';
import ProvidersSettingsPage, { OPENROUTER, OPENROUTER_KEY, priceLine } from './ProvidersSettings';

vi.mock('@/lib/ipc');

const nb: ipc.CatalogModel = {
  id: 'google/gemini-2.5-flash-image', name: 'Nano Banana', context: 32768, takes: ['image', 'text'], makes: ['image', 'text'],
  tools: false, prompt: 3e-7, completion: 2.5e-6, image: 3e-7, imageOutput: 3e-5, request: 0,
};

beforeEach(() => {
  resetSettingsForTest();
  vi.mocked(ipc.saveSettings).mockResolvedValue(undefined);
  vi.mocked(ipc.qwenModelList).mockResolvedValue([]);
  vi.mocked(ipc.providerCatalog).mockResolvedValue([nb]);
  vi.mocked(ipc.providerCalls).mockResolvedValue({ calls: [], spentToday: 0.25 });
  vi.mocked(ipc.providerKeyStatus).mockResolvedValue({ source: null, mask: null, limits: null });
  vi.mocked(ipc.providerKeySet).mockResolvedValue(undefined);
  vi.mocked(ipc.providerAddModel).mockResolvedValue(undefined);
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Settings › Providers', () => {
  it('says the models are loading rather than showing nothing', async () => {
    vi.mocked(ipc.qwenModelList).mockReturnValue(new Promise(() => {}));
    render(<ProvidersSettingsPage />);
    expect(screen.getByText('Loading your models…')).toBeInTheDocument();
    expect(screen.queryByText('No OpenRouter models yet.')).toBeNull();
  });

  it('saves a key to the credential store and then shows only its mask', async () => {
    render(<ProvidersSettingsPage />);
    await userEvent.type(screen.getByLabelText('OpenRouter key'), 'sk-or-v1-abc');
    vi.mocked(ipc.providerKeyStatus).mockResolvedValue({ source: 'keychain', mask: 'sk-or-…abc', limits: null });
    await userEvent.click(screen.getByText('Save'));
    expect(ipc.providerKeySet).toHaveBeenCalledWith(OPENROUTER_KEY, 'sk-or-v1-abc');
    await waitFor(() => expect(screen.getByText('sk-or-…abc')).toBeInTheDocument());
    expect(screen.queryByDisplayValue('sk-or-v1-abc')).toBeNull();
  });

  it('adds a model from the catalog for agents, knowing it makes images and can’t run a session', async () => {
    render(<ProvidersSettingsPage />);
    await userEvent.click(screen.getByText('+ Add from the OpenRouter catalog'));
    await userEvent.click(await screen.findByRole('button', { name: 'Add Nano Banana' }));
    expect(ipc.providerAddModel).toHaveBeenCalledWith({ id: nb.id, name: 'Nano Banana', baseUrl: OPENROUTER, envKey: OPENROUTER_KEY });
    await waitFor(() => expect(getSettings().providers.models[nb.id]).toEqual({ agents: true, provider: '', makesImages: true, tools: false }));
  });

  it('outlines an already-added model, and removes it from there', async () => {
    vi.mocked(ipc.qwenModelList).mockResolvedValue([{ id: nb.id, name: 'Nano Banana', baseUrl: OPENROUTER, up: false }]);
    render(<ProvidersSettingsPage />);
    await userEvent.click(screen.getByText('+ Add from the OpenRouter catalog'));
    const remove = await screen.findByRole('button', { name: 'Remove Nano Banana from your list' });
    expect(remove.textContent).toContain('In list');
    expect(remove.closest('[data-added]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Nano Banana' })).toBeNull();
    vi.mocked(ipc.providerRemoveModel).mockResolvedValue(undefined);
    await userEvent.click(remove);
    expect(ipc.providerRemoveModel).toHaveBeenCalledWith(nb.id);
  });

  it('picks how providers are chosen', async () => {
    render(<ProvidersSettingsPage />);
    expect(screen.getByRole('radio', { name: 'Balanced' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Cheapest' }));
    expect(getSettings().providers.routing).toBe('cheapest');
    expect(screen.getByText(/The cheapest provider first/)).toBeInTheDocument();
  });

  it('switches the mode and shows today’s spend', async () => {
    render(<ProvidersSettingsPage />);
    await userEvent.click(screen.getByText('Ask me in the app'));
    expect(getSettings().providers.mode).toBe('app');
    expect(await screen.findByText(/spent today \$0\.250/)).toBeInTheDocument();
  });

  it('prices an image model per picture and a text model per million tokens', () => {
    expect(priceLine(nb)).toBe('≈$0.039/image');
    expect(priceLine({ ...nb, makes: ['text'], prompt: 3.5e-8, completion: 5e-7 })).toBe('$0.04 in · $0.50 out /1M');
  });
});
