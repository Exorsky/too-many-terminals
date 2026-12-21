/** The right side: one column per session holding the session's views as
 *  tabs, one at a time. It replaced three panels (Recap, Inspector,
 *  Files/Changes) and the Transcript toggle, which could all be open at once
 *  and squeezed the agent to a third of the window.
 *  See docs/features/session-workspace.md#the-right-side. */

export type RightTab = 'transcript' | 'changes' | 'files' | 'recap' | 'details';

/** Strip order. Step 2 adds Shell in front; the strip is a list, not a fixed
 *  row of five, so that is one entry here. */
export const RIGHT_TABS: RightTab[] = ['transcript', 'changes', 'files', 'recap', 'details'];

export const RIGHT_TAB_LABEL: Record<RightTab, string> = {
  transcript: 'Transcript', changes: 'Changes', files: 'Files', recap: 'Recap', details: 'Details',
};

export interface RightSide {
  tab: RightTab;
  /** Remembered while collapsed, so restoring brings the width back. */
  width: number;
  open: boolean;
}

export const MIN_WIDTH = 280;
export const DEFAULT_WIDTH = 420;
/** Below this, inactive tabs show only their icon: six labels don't fit. */
export const ICON_ONLY_BELOW = 340;
/** The agent keeps at least this much beside the side: about 64 columns of
 *  13px monospace, the H2 model's starting value. */
export const AGENT_MIN_WIDTH = 520;
/** A seam dragged closer than this to the window edge folds the side away. */
export const COLLAPSE_BELOW = 140;

export type RightSideAction =
  /** ⌘J and the header toggle. */
  | { type: 'toggle'; id: string }
  | { type: 'show'; id: string; tab: RightTab }
  /** A click in the strip: changes the tab only, so a look stays a look. */
  | { type: 'select'; id: string; tab: RightTab }
  /** An entry point (⌘I, the Recap line, Transcript): open on its tab, or
   *  fold away if that tab is already in front — the toggle these were. */
  | { type: 'toggleTab'; id: string; tab: RightTab }
  /** The seam, or a drag out of the collapsed edge. `max` keeps the agent
   *  its room. */
  | { type: 'resize'; id: string; width: number; max: number }
  | { type: 'forget'; id: string };

export type RightSides = Record<string, RightSide>;

/** A session's right side; one never touched starts as Settings says. */
export function rightSideOf(sides: RightSides, id: string, defaultOpen: boolean): RightSide {
  return sides[id] ?? { tab: 'recap', width: DEFAULT_WIDTH, open: defaultOpen };
}

export function rightSideReducer(sides: RightSides, action: RightSideAction, defaultOpen: boolean): RightSides {
  if (action.type === 'forget') {
    if (!sides[action.id]) return sides;
    const { [action.id]: _gone, ...rest } = sides;
    return rest;
  }
  const side = rightSideOf(sides, action.id, defaultOpen);
  const next = ((): RightSide => {
    switch (action.type) {
      case 'toggle':
        return { ...side, open: !side.open };
      case 'select':
        return { ...side, tab: action.tab };
      case 'show':
        return { ...side, tab: action.tab, open: true };
      case 'toggleTab':
        return side.open && side.tab === action.tab ? { ...side, open: false } : { ...side, tab: action.tab, open: true };
      case 'resize':
        // Folding keeps the last real width for the way back.
        if (action.width < COLLAPSE_BELOW) return { ...side, open: false };
        return { ...side, open: true, width: Math.round(Math.min(Math.max(action.max, MIN_WIDTH), Math.max(MIN_WIDTH, action.width))) };
    }
  })();
  return { ...sides, [action.id]: next };
}
