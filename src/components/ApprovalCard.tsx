import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

/** A `tmt ask` call waiting for the person (Settings › Providers › "Ask me in
 *  the app"): what the agent wants to send, to which model, at what cost. */
export interface Approval {
  requestId: string;
  tabId: string;
  model: string;
  name: string;
  provider: string | null;
  prompt: string;
  images: string[];
  imageBytes: number[];
  out: string | null;
  estimate: number;
  maxUsd: number | null;
  spentToday: number;
  dailyLimitUsd: number;
  /** A whole session on the model (`tmt start --model`), not one call: no
   *  price up front, only the model's rates. */
  kind?: 'call' | 'session';
  usdPerMillion?: { in: number; out: number } | null;
}

export type Decision = 'once' | 'session' | 'deny';

export function usd(n: number): string {
  if (n > 0 && n < 0.001) return '<$0.001';
  return `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;
}

function kb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const button = 'h-7 px-3 rounded-sm border border-border text-[12.5px] bg-transparent cursor-pointer hover:border-border-hover';

export function ApprovalCard({ approval, onDecide }: { approval: Approval; onDecide: (d: Decision) => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), [approval.requestId]);
  const after = approval.spentToday + approval.estimate;
  const session = approval.kind === 'session';
  const rate = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
  return (
    <div
      role="alertdialog"
      aria-label={session ? `Allow a session on ${approval.name}?` : `Allow a call to ${approval.name}?`}
      onKeyDown={(e) => { if (e.key === 'Escape') onDecide('deny'); }}
      className="absolute left-3 right-3 bottom-3 z-20 max-w-[640px] mx-auto rounded-md border border-attention/60 bg-card shadow-lg"
    >
      <div className="flex items-center gap-2 px-3.5 h-9 border-b border-border">
        <span className="size-2 rounded-full bg-attention" />
        <span className="text-[13px] text-foreground">{session ? `Wants to start a session on ${approval.name}` : `Wants to call ${approval.name}`}</span>
        <span className="ml-auto font-mono text-[11.5px] text-muted-foreground">
          {session
            ? approval.usdPerMillion ? `${rate(approval.usdPerMillion.in)} / ${rate(approval.usdPerMillion.out)} per 1M` : ''
            : `≈${usd(approval.estimate)}`}
        </span>
      </div>
      <div className="px-3.5 py-2.5 flex flex-col gap-1.5 text-[12px]">
        <div className="font-mono text-[11px] text-muted-foreground">
          {approval.model}{approval.provider ? ` · via ${approval.provider}` : ''}
        </div>
        <div className="text-dim whitespace-pre-wrap max-h-24 overflow-auto">{approval.prompt}</div>
        {approval.images.length > 0 && (
          <div className="text-muted-foreground">
            Sends {approval.images.map((f, i) => `${f} (${kb(approval.imageBytes[i] ?? 0)})`).join(', ')}
          </div>
        )}
        {approval.out && <div className="text-muted-foreground">Writes {approval.out}</div>}
        {session ? (
          <div className="text-muted-foreground">
            It works on its own and is billed per request until it stops; the daily limit doesn&apos;t hold it. Its
            spend shows on the OpenRouter chip.
          </div>
        ) : (
          <div className={cn('text-muted-foreground', after > approval.dailyLimitUsd * 0.8 && 'text-warning')}>
            Today {usd(approval.spentToday)} of {usd(approval.dailyLimitUsd)} · after this ≈{usd(after)}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 px-3.5 pb-3">
        <button ref={first} type="button" className={cn(button, 'text-foreground')} onClick={() => onDecide('once')}>Allow</button>
        <button type="button" className={cn(button, 'text-dim')} onClick={() => onDecide('session')}>
          Allow {approval.name} for this session
        </button>
        <button type="button" className={cn(button, 'ml-auto text-dim hover:text-destructive')} onClick={() => onDecide('deny')}>Deny</button>
      </div>
    </div>
  );
}
