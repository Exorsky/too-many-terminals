import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ApprovalCard, usd, type Approval } from './ApprovalCard';

const approval: Approval = {
  requestId: 'r1', tabId: 't1', model: 'google/gemini-2.5-flash-image', name: 'Nano Banana', provider: null,
  prompt: 'A hero image for the landing page', images: ['assets/sketch.png'], imageBytes: [2048], out: 'assets/hero.png',
  estimate: 0.0387, maxUsd: null, spentToday: 0.12, dailyLimitUsd: 2,
};

describe('ApprovalCard', () => {
  it('shows what would be sent and where it goes, and answers', () => {
    const onDecide = vi.fn();
    render(<ApprovalCard approval={approval} onDecide={onDecide} />);
    expect(screen.getByText('Wants to call Nano Banana')).toBeInTheDocument();
    expect(screen.getByText('Sends assets/sketch.png (2 KB)')).toBeInTheDocument();
    expect(screen.getByText('Writes assets/hero.png')).toBeInTheDocument();
    expect(screen.getByText(/Today \$0\.120 of \$2\.00/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Allow Nano Banana for this session'));
    expect(onDecide).toHaveBeenLastCalledWith('session');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(onDecide).toHaveBeenLastCalledWith('deny');
  });

  it('writes money the way the rest of the page does', () => {
    expect(usd(0.0387)).toBe('$0.039');
    expect(usd(0.0004)).toBe('<$0.001');
    expect(usd(2)).toBe('$2.00');
  });
});
