import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ipc');

import * as ipc from '@/lib/ipc';
import { resetGitForTest } from '@/lib/git';
import { clearIssueCache } from '@/lib/jira';
import { patchSettings, resetSettingsForTest } from '@/lib/settings-store';
import type { Tab } from '@/types';
import NewSessionDialog from './NewSessionDialog';

const tab = (id: string, name: string, over: Partial<Tab> = {}): Tab => ({
  id, name, kind: 'claude', cwd: '/p', projectDir: '/p', shellId: null, resumeSessionId: null,
  exited: false, status: 'idle', ...over,
});

beforeEach(() => {
  vi.mocked(ipc.qwenModels).mockResolvedValue({ models: [], defaultId: null });
  vi.clearAllMocks();
  resetSettingsForTest();
  clearIssueCache();
  resetGitForTest();
  vi.mocked(ipc.gitStatus).mockResolvedValue({
    root: '/p', branch: 'main', head: null, upstream: null, ahead: 0, behind: 0, files: [],
  });
  vi.mocked(ipc.saveSettings).mockResolvedValue();
  vi.mocked(ipc.jiraIssue).mockResolvedValue({
    key: 'ITA-7', summary: 'Rotate cert', status: 'Open', statusCategory: 'new',
    assignee: null, reporter: null, priority: null, created: null, updated: null,
  });
  patchSettings({
    jiraEnabled: true, jiraBaseUrl: 'https://jira.example.com', jiraProjectKeys: ['ITA'],
    jiraPromptTemplates: { ITA: 'work on {key}' },
  });
});
afterEach(cleanup);

function renderDialog(sessions: Tab[]) {
  const onStart = vi.fn();
  const onResume = vi.fn();
  render(
    <NewSessionDialog
      open onOpenChange={vi.fn()} defaultDir={null} projects={[]} counts={new Map()}
      onStart={onStart} onAddProject={vi.fn()}
      initialIssue={{ key: 'ITA-7', summary: 'Rotate cert' }}
      sessions={sessions}
      lastUsed={new Map([['old', 1_000], ['new', 2_000]])}
      onResume={onResume}
    />,
  );
  return { onStart, onResume, dialog: screen.getByRole('dialog') };
}

describe('New session for a ticket that already has sessions', () => {
  it('offers the latest one and resumes it on Enter', () => {
    const { onStart, onResume, dialog } = renderDialog([
      tab('a', 'ITA-7 · first try', { resumeSessionId: 'old' }),
      tab('b', 'ITA-7 · second try', { resumeSessionId: 'new', writes: 2 }),
      tab('c', 'unrelated'),
    ]);
    expect(screen.getByText('ITA-7 already has 2 sessions')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume latest' })).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onResume).toHaveBeenCalledWith('b');
    expect(onStart).not.toHaveBeenCalled();
  });

  it('⌘Enter starts a new one anyway, with the project template as the prompt', () => {
    const { onStart, onResume, dialog } = renderDialog([tab('a', 'ITA-7 · first try')]);
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true });
    expect(onResume).not.toHaveBeenCalled();
    expect(onStart).toHaveBeenCalledWith(null, 'claude', 'ITA-7 · Rotate cert', 'work on ITA-7', { agent: 'claude', worktree: false });
  });

  it('says nothing when the ticket has no session yet', () => {
    const { onStart, dialog } = renderDialog([tab('c', 'unrelated')]);
    expect(screen.queryByText(/already has/)).not.toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onStart).toHaveBeenCalledOnce();
  });
});

describe('Starting a session', () => {
  it('disables the Start button and ignores a second click and Enter while the start is pending', async () => {
    let release: () => void = () => {};
    const onStart = vi.fn().mockReturnValue(new Promise<void>((res) => { release = res; }));
    render(
      <NewSessionDialog
        open onOpenChange={vi.fn()} defaultDir="/p" projects={['/p']} counts={new Map()}
        onStart={onStart} onAddProject={vi.fn()}
      />,
    );
    const start = screen.getByRole('button', { name: 'Start session' });
    fireEvent.click(start);
    expect(onStart).toHaveBeenCalledOnce();
    expect(start).toBeDisabled();
    fireEvent.click(start);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    expect(onStart).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled());
  });
});

describe('New session with Qwen', () => {
  beforeEach(() => {
    localStorage.clear();
    patchSettings({ jiraEnabled: false });
    vi.mocked(ipc.qwenModels).mockResolvedValue({
      defaultId: 'basalt',
      models: [
        { id: 'strata', name: 'Qwen4 (Strata)', baseUrl: 'http://127.0.0.1:8080/v1', up: false },
        { id: 'basalt', name: 'Qwen4 (Basalt)', baseUrl: 'http://127.0.0.1:8081/v1', up: true },
      ],
    });
  });

  function renderPlain(sessions: Tab[] = [], defaultDir: string | null = '/p') {
    const onStart = vi.fn();
    render(
      <NewSessionDialog
        open onOpenChange={vi.fn()} defaultDir={defaultDir} projects={['/p']} counts={new Map()}
        onStart={onStart} onAddProject={vi.fn()} sessions={sessions}
      />,
    );
    return onStart;
  }

  it('lists Claude and the user’s own models, keeps a down one out of reach, and starts on the one picked', async () => {
    const onStart = renderPlain();
    await waitFor(() => expect(screen.getByText('not answering')).toBeInTheDocument());
    expect(screen.getByRole('radio', { name: /Claude Code$/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /Strata/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /Basalt/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onStart).toHaveBeenCalledWith('/p', 'claude', '', undefined, { agent: 'qwen', model: 'basalt', worktree: false });
    // Remembered: the next dialog, and ⌘N, start on that model.
    expect(localStorage.getItem('tmt.lastAgent')).toBe('qwen');
    expect(localStorage.getItem('tmt.lastQwenModel')).toBe('basalt');
  });

  it('preselects the last model if it answers', async () => {
    localStorage.setItem('tmt.lastAgent', 'qwen');
    localStorage.setItem('tmt.lastQwenModel', 'basalt');
    renderPlain();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Basalt/ })).toHaveAttribute('aria-checked', 'true'));
  });

  it('falls back to Claude when the last model doesn’t answer', async () => {
    localStorage.setItem('tmt.lastAgent', 'qwen');
    vi.mocked(ipc.qwenModels).mockResolvedValue({
      defaultId: null, models: [{ id: 'strata', name: 'Strata', baseUrl: 'http://x/v1', up: false }],
    });
    const onStart = renderPlain();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Claude Code$/ })).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onStart).toHaveBeenCalledWith('/p', 'claude', '', undefined, { agent: 'claude', worktree: false });
  });

  it('ticks "Own branch" when another session is already live in that project', async () => {
    const onStart = renderPlain([tab('a', 'busy')]);
    expect(await screen.findByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onStart).toHaveBeenCalledWith('/p', 'claude', '', undefined, { agent: 'claude', worktree: true });
  });

  it('offers no branch in a folder outside any git repo, even with a session live there', async () => {
    vi.mocked(ipc.gitStatus).mockResolvedValue(null);
    const onStart = renderPlain([tab('a', 'busy')]);
    await waitFor(() => expect(ipc.gitStatus).toHaveBeenCalledWith('/p'));
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onStart).toHaveBeenCalledWith('/p', 'claude', '', undefined, { agent: 'claude', worktree: false });
  });

  it('offers no branch in the Inbox — there is no repo to branch', () => {
    renderPlain([], null);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('groups models under headers naming the harness, with no per-row agent tags', async () => {
    vi.mocked(ipc.qwenModels).mockResolvedValue({
      defaultId: null,
      models: [
        { id: 'or', name: 'Or model', baseUrl: 'https://openrouter.ai/api/v1', up: true },
        { id: 'loc', name: 'Loc model', baseUrl: 'http://127.0.0.1:8080/v1', up: true },
      ],
    });
    renderPlain();
    await waitFor(() => expect(screen.getByText('Or model')).toBeInTheDocument());
    const orHeader = screen.getByText('OpenRouter');
    expect(orHeader).toHaveTextContent('OpenRouter · runs in Qwen Code');
    expect(orHeader.querySelector('.text-faint')).not.toBeNull();
    expect(screen.getByText('Local')).toHaveTextContent('Local · Qwen Code');
    // The header names the harness; no "Q" tag on the rows, the Claude row keeps its own.
    expect(screen.queryAllByLabelText('Qwen')).toHaveLength(0);
    expect(screen.getByLabelText('Claude')).toBeInTheDocument();
    // An OpenRouter row repeats no host; a local row keeps host:port.
    expect(screen.queryByText('openrouter.ai/api')).not.toBeInTheDocument();
    expect(screen.getByText('127.0.0.1:8080')).toBeInTheDocument();
  });

  it('hides a model that only makes pictures', async () => {
    vi.mocked(ipc.qwenModels).mockResolvedValue({
      defaultId: 'loc',
      models: [
        { id: 'nb', name: 'Nano Banana', baseUrl: 'https://openrouter.ai/api/v1', up: true },
        { id: 'loc', name: 'Loc model', baseUrl: 'http://127.0.0.1:8080/v1', up: true },
      ],
    });
    patchSettings({
      providers: {
        mode: 'ask', dailyLimitUsd: 2, qwenMayCall: true, routing: 'balanced',
        models: { nb: { agents: true, provider: '', makesImages: true, tools: true } },
      },
    });
    renderPlain();
    await waitFor(() => expect(screen.getByText('Loc model')).toBeInTheDocument());
    expect(screen.queryByText('Nano Banana')).not.toBeInTheDocument();
  });

  it('hides a model whose policy says it can’t call tools', async () => {
    vi.mocked(ipc.qwenModels).mockResolvedValue({
      defaultId: 'loc',
      models: [
        { id: 'img', name: 'Image model', baseUrl: 'https://openrouter.ai/api/v1', up: true },
        { id: 'loc', name: 'Loc model', baseUrl: 'http://127.0.0.1:8080/v1', up: true },
      ],
    });
    patchSettings({
      providers: {
        mode: 'ask', dailyLimitUsd: 2, qwenMayCall: true, routing: 'balanced',
        models: { img: { agents: true, provider: '', makesImages: true, tools: false } },
      },
    });
    renderPlain();
    await waitFor(() => expect(screen.getByText('Loc model')).toBeInTheDocument());
    expect(screen.queryByText('Image model')).not.toBeInTheDocument();
  });

  it('points to Settings › Providers for more models', async () => {
    renderPlain();
    await waitFor(() => expect(screen.getByText('More models: Settings › Providers.')).toBeInTheDocument());
    expect(screen.queryByText(/settings\.json/)).not.toBeInTheDocument();
  });
});
