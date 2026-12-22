/**
 * Unsaved edits, by file. Kept outside the editor because an editor goes away
 * with whatever it is in: another session, the Home page, a link followed.
 * The text must not. It lasts until you save it, discard it, or quit.
 */
interface Draft {
  text: string;
  /** The file as it was when the edit began, to tell a change since. */
  base: string;
}

const drafts = new Map<string, Draft>();

export const draftOf = (path: string): Draft | undefined => drafts.get(path);
export const keepDraft = (path: string, draft: Draft): void => { drafts.set(path, draft); };
export const dropDraft = (path: string): void => { drafts.delete(path); };
