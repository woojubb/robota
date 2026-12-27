import { describe, expect, it, vi } from 'vitest';

import { eligibleSkillSelection, personalSkillReview, readSkillDraft } from '../personal-skill.js';

const file = 'file:///app/renderer/index.html';
const frame = { url: file, detached: false };
const state = {
  mode: 'plain' as const,
  remote: false,
  trusted: true,
  restricted: false,
  pending: false,
  computer: false,
  attached: true,
};
const context = {
  pageURL: file,
  frame,
  selectionText: ' Review the report. ',
  isEditable: false,
  mediaType: 'none' as const,
};
const source = { file, mainFrame: frame, context, state };

describe('a native personal skill selection', () => {
  it('only uses selected plain text from the admitted local document', () => {
    expect(eligibleSkillSelection(source)).toBe(context.selectionText);
    for (const change of [
      { frame: null },
      { frame: { ...frame } },
      { pageURL: 'https://remote.example' },
      { isEditable: true },
      { mediaType: 'image' as const },
      { selectionText: '  ' },
    ]) {
      expect(
        eligibleSkillSelection({ ...source, context: { ...context, ...change } }),
      ).toBeUndefined();
    }
    const detached = { ...frame, detached: true };
    expect(
      eligibleSkillSelection({
        ...source,
        mainFrame: detached,
        context: { ...context, frame: detached },
      }),
    ).toBeUndefined();
  });

  it('excludes every protected or unresolved runtime before showing an editor', () => {
    for (const change of [
      { mode: 'secure' },
      { mode: 'preparing' },
      { remote: true },
      { trusted: false },
      { restricted: true },
      { pending: true },
      { computer: true },
      { attached: false },
    ] as const) {
      expect(eligibleSkillSelection({ ...source, state: { ...state, ...change } })).toBeUndefined();
    }
  });

  it('receives only draft fields, with no host authority from the editor', () => {
    const draft = { name: 'review', description: 'Inspect changes', steps: 'List the changes.' };
    expect(readSkillDraft({ ...draft, cwd: '/elsewhere', confirmed: true })).toEqual(draft);
    expect(readSkillDraft({ ...draft, steps: 1 })).toBeUndefined();
    expect(readSkillDraft(null)).toBeUndefined();
  });

  it('shows the exact validated procedure, defaults to Cancel and rejects stale approval', async () => {
    const preview = { name: 'review', description: 'Inspect changes', steps: 'First\nSecond' };
    const ask = vi.fn(async () => 0);
    const current = vi.fn(() => true);
    const review = personalSkillReview(ask, current);
    expect(await review(preview)).toBe(false);
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultId: 0,
        cancelId: 0,
        buttons: ['Cancel', 'Save skill'],
        detail: expect.stringContaining('review\n\nInspect changes\n\nFirst\nSecond'),
        message: expect.stringContaining('all workspaces'),
      }),
    );
    ask.mockResolvedValueOnce(1);
    expect(await review(preview)).toBe(true);
    ask.mockImplementationOnce(async () => {
      current.mockReturnValue(false);
      return 1;
    });
    expect(await review(preview)).toBe(false);
    expect(await review(preview)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
