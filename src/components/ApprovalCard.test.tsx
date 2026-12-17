import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ApprovalCard, usd, type Approval } from './ApprovalCard';

const approval: Approval = {
  requestId: 'r1', tabId: 't1', model: 'google/gemini-2.5-flash-image', name: 'Nano Banana', provider: null,
  prompt: 'A hero image for the landing page', images: ['assets/sketch.png'], imageBytes: [2048], out: 'assets/hero.png',
  estimate: 0.0387, maxUsd: null, spentToday: 0.12, dailyLimitUsd: 2,
};

describe('ApprovalCard', () => {
  afterEach(cleanup);

  it('asks for a whole session with the model’s rates, not a price', () => {
    render(<ApprovalCard approval={{ ...approval, kind: 'session', name: 'DeepSeek V4.1', images: [], imageBytes: [], out: null, estimate: 0, usdPerMillion: { in: 0.14, out: 0.28 } }} onDecide={vi.fn()} />);
    expect(screen.getByText('Wants to start a session on DeepSeek V4.1')).toBeInTheDocument();
    expect(screen.getByText('$0.14 / $0.28 per 1M')).toBeInTheDocument();
    expect(screen.getByText(/billed per request until it stops/)).toBeInTheDocument();
    expect(screen.queryByText(/after this/)).toBeNull();
  });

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
