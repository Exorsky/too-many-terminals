import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '@/lib/ipc';
import { resetSettingsForTest, DEFAULT_SETTINGS } from '@/lib/settings-store';

/** Fields added after these fixtures were written. */
const { agentControl, newTabPosition, pathLinksEnabled, jiraEnabled, jiraBaseUrl, jiraProjectKeys, jiraTokenVar, recapEnabled, recapUseAwaySummary, watchingStatus, limitedStatus, recapOwn, recapDetail, recapModel, recapLanguage, recapTopics, providers, rightSideOpen, rightSideHover } = DEFAULT_SETTINGS;
const NEW_DEFAULTS = { agentControl, newTabPosition, pathLinksEnabled, jiraEnabled, jiraBaseUrl, jiraProjectKeys, jiraTokenVar, recapEnabled, recapUseAwaySummary, watchingStatus, limitedStatus, recapOwn, recapDetail, recapModel, recapLanguage, recapTopics, providers, rightSideOpen, rightSideHover };
import SettingsView from './SettingsView';

vi.mock('@/lib/ipc');

beforeEach(() => {
  resetSettingsForTest();
  vi.mocked(ipc.loadSettings).mockResolvedValue({
    selectedThemeId: 'default', customThemes: [], showMarkdownToggle: true, notificationsEnabled: true, autoSleepMinutes: 15, usageRefreshSeconds: 60, compactList: false, ...NEW_DEFAULTS,
  });
  vi.mocked(ipc.saveSettings).mockResolvedValue(undefined);
  vi.mocked(ipc.qwenModels).mockResolvedValue({ models: [], defaultId: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SettingsView', () => {
  it('opens on Interface, with the right side\'s options and the Transcript button', () => {
    render(<SettingsView />);
    expect(screen.getByRole('switch', { name: 'Right side open for new sessions' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Show the right side on hover' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Transcript button' })).toBeInTheDocument();
  });

  it('toggling them persists each', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByRole('switch', { name: 'Transcript button' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ showMarkdownToggle: false }));
    await userEvent.click(screen.getByRole('switch', { name: 'Right side open for new sessions' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ rightSideOpen: false }));
    await userEvent.click(screen.getByRole('switch', { name: 'Show the right side on hover' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ rightSideHover: false }));
  });

  it('toggles the notification preference from the Notifications category', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Notifications'));
    await userEvent.click(screen.getByRole('switch', { name: 'Notify when a session needs you' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ notificationsEnabled: false }));
  });

  it('links to the OS notification settings when the platform has a settings pane', async () => {
    vi.mocked(ipc.canOpenSystemNotificationSettings).mockReturnValue(true);
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Notifications'));
    await userEvent.click(screen.getByRole('button', { name: 'system notification settings' }));
    expect(ipc.openSystemNotificationSettings).toHaveBeenCalled();
  });

  it('omits the settings link on platforms without a notification settings pane', async () => {
    vi.mocked(ipc.canOpenSystemNotificationSettings).mockReturnValue(false);
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Notifications'));
    expect(screen.queryByRole('button', { name: 'system notification settings' })).not.toBeInTheDocument();
  });

  it('turns agents’ use of the app off from the Sessions category', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Sessions'));
    await userEvent.click(screen.getByRole('switch', { name: 'Let agents use the app' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ agentControl: false }));
  });

  it('turns the watching and limited states off from the Sessions category', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Sessions'));
    await userEvent.click(screen.getByRole('switch', { name: 'Show background work as watching' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ watchingStatus: false }));
    await userEvent.click(screen.getByRole('switch', { name: 'Show usage limits as limited' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ limitedStatus: false }));
  });

  it('changing the auto-sleep threshold persists it from the Sessions category', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Sessions'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Auto-sleep idle sessions' }), '30');
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ autoSleepMinutes: 30 }));
  });

  it('switches to the Appearance category on click', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByText('Appearance'));
    expect(await screen.findByText('Theme')).toBeInTheDocument();
  });
});

describe('the Jira token variable', () => {
  it('takes a variable name and refuses a pasted token', async () => {
    const { isEnvVarName } = await import('./SettingsView');
    expect(isEnvVarName('JIRA_API_TOKEN')).toBe(true);
    expect(isEnvVarName('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdEFGH')).toBe(false);
    expect(isEnvVarName('jira token')).toBe(false);
  });
});

describe('Settings › Recap', () => {
  it('renders on its own page, recaps on by default', async () => {
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(rail).getByRole('button', { name: /Recap/ }));
    expect(screen.getByRole('switch', { name: 'Show recaps' })).toBeChecked();
    expect(screen.getByRole('switch', { name: "Use Claude Code's own recap" })).toBeInTheDocument();
    expect(screen.getByText('Write our own recap')).toBeInTheDocument();
    expect(screen.getByText('Recap model')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Topics' })).toBeInTheDocument();
  });

  it('toggling "Show recaps" persists it', async () => {
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(rail).getByRole('button', { name: /Recap/ }));
    await userEvent.click(screen.getByRole('switch', { name: 'Show recaps' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ recapEnabled: false }));
  });

  it('says the servers are being checked until the model list answers', async () => {
    let resolveModels: (v: ipc.QwenModels) => void = () => {};
    vi.mocked(ipc.qwenModels).mockReturnValue(new Promise<ipc.QwenModels>((res) => { resolveModels = res; }));
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(rail).getByRole('button', { name: /Recap/ }));
    const select = await screen.findByRole('combobox', { name: 'Recap model' });
    expect(within(select).getByRole('option', { name: 'Checking your servers…' })).toBeDisabled();
    resolveModels({ models: [], defaultId: null });
    await waitFor(() =>
      expect(within(select).queryByRole('option', { name: 'Checking your servers…' })).not.toBeInTheDocument());
  });

  it('lists Claude\'s models plus the user\'s own models, a down one marked', async () => {
    vi.mocked(ipc.qwenModels).mockResolvedValue({
      models: [
        { id: 'mine-up', name: 'My Up Model', baseUrl: 'https://up.example.com', up: true },
        { id: 'mine-down', name: 'My Down Model', baseUrl: 'https://down.example.com', up: false },
      ],
      defaultId: null,
    });
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(rail).getByRole('button', { name: /Recap/ }));
    const select = await screen.findByRole('combobox', { name: 'Recap model' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Claude Sonnet 5.5',
      'Claude Haiku 5.5',
      'My Up Model',
      'My Down Model (not answering)',
    ]);
  });
});

describe('Settings › Recap › Detail', () => {
  it('Explain by default, written only on opening; Short brings back every timing', async () => {
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(rail).getByRole('button', { name: /Recap/ }));
    const when = () => within(screen.getByRole('combobox', { name: 'Write our own recap' })).getAllByRole('option').length;
    expect(when()).toBe(2);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Detail' }), 'short');
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ recapDetail: 'short' }));
    expect(when()).toBe(4);
  });
});

describe('Settings › Integrations › Path links', () => {
  it('is on by default and switches off', async () => {
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    await userEvent.click(within(rail).getByRole('button', { name: /Path links/ }));
    const toggle = screen.getByRole('switch', { name: 'Path links' });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ pathLinksEnabled: false }));
  });
});

describe('Settings › Integrations › Jira', () => {
  it('has its own switch, and the rail shows whether it is on', async () => {
    render(<SettingsView />);
    const rail = screen.getByRole('navigation', { name: 'Settings' });
    // Providers has a dot of its own now; this one is Jira's.
    const jira = () => within(rail).getByRole('button', { name: /Jira/ });
    expect(within(jira()).getByLabelText('Off')).toBeInTheDocument();
    await userEvent.click(jira());
    await userEvent.click(screen.getByRole('switch', { name: 'Jira' }));
    expect(ipc.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ jiraEnabled: true }));
    // On, but no URL yet: nothing works, so the dot doesn't claim otherwise.
    expect(within(jira()).getByLabelText('Off')).toBeInTheDocument();
    const url = screen.getByLabelText('Jira URL');
    await userEvent.type(url, 'https://jira.example.com');
    url.blur();
    expect(await within(jira()).findByLabelText('On')).toBeInTheDocument();
  });

  it('refuses a pasted token: not saved, and cleared from the field', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByRole('button', { name: /Jira/ }));
    const field = screen.getByLabelText('Token variable') as HTMLInputElement;
    await userEvent.type(field, 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdEFGH');
    field.blur();
    await screen.findByText(/looks like the token itself/);
    expect(field.value).toBe('');
    const saved = vi.mocked(ipc.saveSettings).mock.calls.map((c) => c[0].jiraTokenVar);
    expect(saved).not.toContain('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdEFGH');
  });
  it('keeps a prompt template per project key, and an empty one removes it', async () => {
    render(<SettingsView />);
    await userEvent.click(screen.getByRole('button', { name: /Jira/ }));
    await userEvent.type(screen.getByLabelText('Project keys'), 'INMN, ITA');
    await userEvent.tab();
    const inmn = await screen.findByLabelText('Prompt for INMN issues');
    expect(screen.getByLabelText('Prompt for ITA issues')).toBeInTheDocument();
    await userEvent.type(inmn, '/inmn-ticket-analysis {{key}');
    await userEvent.tab();
    expect(ipc.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ jiraPromptTemplates: { INMN: '/inmn-ticket-analysis {key}' } }),
    );
    await userEvent.clear(inmn);
    await userEvent.tab();
    expect(ipc.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ jiraPromptTemplates: {} }));
  });

  it('says where the token was found, or that it was not', async () => {
    vi.mocked(ipc.jiraTokenFound).mockImplementation(async (v) => (v === 'JIRA_API_TOKEN' ? 'Keychain (claude-env)' : null));
    render(<SettingsView />);
    await userEvent.click(screen.getByRole('button', { name: /Jira/ }));
    const field = screen.getByLabelText('Token variable') as HTMLInputElement;
    await userEvent.clear(field);
    await userEvent.type(field, 'JIRA_API_TOKEN');
    field.blur();
    expect(await screen.findByText('● found in Keychain (claude-env)')).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, 'NOPE_TOKEN');
    field.blur();
    expect(await screen.findByText('● not found')).toBeInTheDocument();
  });
});
