/** Deleting everything that is remembered, after the person typed that they mean it. */
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/memory';
import { TypedConfirmation } from '../settings/TypedConfirmation';

export function RemoveAll({ onClose }: { onClose: () => void }) {
  const desk = useDesk();
  const { removalAll: t, removeAll, cancel } = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  async function remove(): Promise<void> {
    const removed = await attempt(() => desk.call('DELETE /memories', { body: { confirm: true } }));
    if (!removed) return;
    desk.refresh();
    onClose();
  }
  return (
    <TypedConfirmation
      title={t.title}
      text={fill(t.text, { n: desk.memories.length })}
      prompt={fill(t.prompt, { word: t.word })}
      expected={t.word}
      action={removeAll}
      cancel={cancel}
      busy={busy}
      onConfirm={() => void remove()}
      onClose={onClose}
    >
      <Problem text={problem ? explain(problem) : undefined} />
    </TypedConfirmation>
  );
}
