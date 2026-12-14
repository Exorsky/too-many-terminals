/**
 * Which agent a session runs — Claude Code or Qwen Code — and the few
 * choices that go with it. See docs/features/qwen.md.
 */
import type { AgentId, Tab } from '@/types';
import type { QwenModel, QwenModels } from './ipc';
import { agentOf } from './sessions';

export const AGENT_LABEL: Record<AgentId, string> = { claude: 'Claude', qwen: 'Qwen' };

/** The letter in the agent tag. A letter in a frame rather than a brand
 *  colour: Claude's orange would read as `attention`, and the status colours
 *  are reserved (docs/design.md). */
export const AGENT_LETTER: Record<AgentId, string> = { claude: 'C', qwen: 'Q' };

/** What New Session hands over besides where and what: which agent, its
 *  server, and whether the session gets a worktree of its own. */
export interface NewSessionAgent {
  agent: AgentId;
  model?: string;
  worktree?: boolean;
}

const LAST_AGENT_KEY = 'tmt.lastAgent';
const LAST_QWEN_MODEL_KEY = 'tmt.lastQwenModel';

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* private mode: just not remembered */ }
}

/** The agent last started from New Session — what ⌘N starts too. */
export function lastAgent(): AgentId {
  return read(LAST_AGENT_KEY) === 'qwen' ? 'qwen' : 'claude';
}

export function rememberAgent(agent: AgentId, model?: string): void {
  write(LAST_AGENT_KEY, agent);
  if (model) write(LAST_QWEN_MODEL_KEY, model);
}

export function lastQwenModel(): string | null {
  return read(LAST_QWEN_MODEL_KEY);
}

/** Which server to preselect: the last one picked, else Qwen's own default,
 *  else the first that answers — each only if it answers right now. Null when
 *  none does. */
export function pickModel(list: QwenModels, last: string | null): QwenModel | null {
  const up = (id: string | null) => list.models.find((m) => m.id === id && m.up) ?? null;
  return up(last) ?? up(list.defaultId) ?? list.models.find((m) => m.up) ?? null;
}

/** The servers as last listed by New Session, so a label can be shown
 *  elsewhere without asking every server again. Empty until then. */
let knownModels: QwenModel[] = [];
export function rememberModels(models: QwenModel[]): void { knownModels = models; }

/** The server's short name for the session header: the part of the user's
 *  label in parentheses ("Qwen4 35B (Basalt)" → "Basalt"), else the id. */
export function modelShortName(id: string, models: QwenModel[] = knownModels): string {
  const name = models.find((m) => m.id === id)?.name ?? id;
  return /\(([^)]+)\)\s*$/.exec(name)?.[1] ?? name;
}

/** What to call a session's agent where a word is shown: the model it runs
 *  on ("Basalt", "gpt-5"), not the CLI underneath — Qwen Code drives any
 *  model the user set up, so "Qwen" would be wrong for most of them. */
export function agentLabel(tab: Pick<Tab, 'agent' | 'model'>): string {
  if (tab.agent !== 'qwen') return AGENT_LABEL.claude;
  return tab.model ? modelShortName(tab.model) : AGENT_LABEL.qwen;
}

/** What ⌘N starts. */
export function lastAgentLabel(): string {
  return agentLabel({ agent: lastAgent(), model: lastQwenModel() ?? undefined });
}

/** Live sessions per agent, for the ledger. */
export function agentCounts(tabs: Tab[]): Record<AgentId, number> {
  const counts: Record<AgentId, number> = { claude: 0, qwen: 0 };
  for (const t of tabs) if (t.kind === 'claude' && !t.archived) counts[agentOf(t)]++;
  return counts;
}
