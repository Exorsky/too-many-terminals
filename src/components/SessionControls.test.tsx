import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SessionControls from './SessionControls';

function renderControls(overrides: Partial<React.ComponentProps<typeof SessionControls>> = {}) {
  const props = {
    canRead: true,
    transcriptShown: false,
    onTranscript: vi.fn(),
    onSplitShell: vi.fn(),
    rightOpen: true,
    onToggleRight: vi.fn(),
    ...overrides,
  };
  render(<SessionControls {...props} />);
  return props;
}

const splitButton = () => screen.getByRole('button', { name: 'Split' });

afterEach(cleanup);

describe('SessionControls', () => {
  it('Transcript opens the right side on it, and says when it is shown', async () => {
    const props = renderControls();
    const button = screen.getByRole('button', { name: 'Transcript' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(button);
    expect(props.onTranscript).toHaveBeenCalled();
    cleanup();
    renderControls({ transcriptShown: true });
    expect(screen.getByRole('button', { name: 'Transcript' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('the right-side toggle sits last and reports its state', async () => {
    const props = renderControls({ rightOpen: false });
    const toggle = screen.getByRole('button', { name: 'Right side' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle.title).toMatch(/Right side/);
    const buttons = screen.getAllByRole('button');
    expect(buttons[buttons.length - 1]).toBe(toggle);
    await userEvent.click(toggle);
    expect(props.onToggleRight).toHaveBeenCalled();
  });

  it('the Split menu offers only shells now', async () => {
    const props = renderControls();
    await userEvent.click(splitButton());
    expect(screen.queryByText('Transcript to the right')).toBeNull();
    await userEvent.click(await screen.findByText('Shell to the right'));
    expect(props.onSplitShell).toHaveBeenCalledWith('right');
    await userEvent.click(splitButton());
    await userEvent.click(await screen.findByText('Shell below'));
    expect(props.onSplitShell).toHaveBeenCalledWith('bottom');
  });

  it('without a transcript, no Transcript button', () => {
    renderControls({ canRead: false });
    expect(screen.queryByRole('button', { name: 'Transcript' })).toBeNull();
  });
});
