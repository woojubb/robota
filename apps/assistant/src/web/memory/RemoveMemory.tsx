/** Deleting one memory: which messages would go with it, word for word, and the choice to keep them. */
import { useEffect, useId, useState } from 'react';

import type { IItem, IMemoryView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useTimes, wallOf } from '../agenda/times';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/memory';
import { Button, Dialog } from '../ui';
import { useSentence } from './Fact';

type TWords = { state: 'reading' | 'unread' } | { state: 'read'; items: readonly IItem[] };

/** The messages that belong to it, asked for when the dialog opens. */
function useItsWords({ id, words: has }: IMemoryView): TWords {
  const { call } = useDesk();
  const [found, setFound] = useState<TWords>(
    has ? { state: 'reading' } : { state: 'read', items: [] },
  );
  useEffect(() => {
    if (!has) return undefined;
    let open = true;
    call('GET /memories/:id/words', { params: [id] }).then(
      ({ items }) => open && setFound({ state: 'read', items }),
      () => open && setFound({ state: 'unread' }),
    );
    return () => {
      open = false;
    };
    // Asked for once: the messages of a dialog that is being read must not change under it.
  }, [id, has]);
  return found;
}

export function RemoveMemory({ memory, onClose }: { memory: IMemoryView; onClose: () => void }) {
  const desk = useDesk();
  const { removal: t, cancel, problems } = useWords(words);
  const sentence = useSentence()(memory);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const found = useItsWords(memory);
  const [keep, setKeep] = useState(false);
  const items = found.state === 'read' ? found.items : [];
  const withWords = items.length > 0 && !keep;

  async function remove(): Promise<void> {
    const removed = await attempt(() =>
      desk.call('DELETE /memories/:id', {
        params: [memory.id],
        query: { words: withWords ? '1' : '0' },
      }),
    );
    if (!removed) return;
    desk.refresh();
    onClose();
  }
  return (
    <Dialog title={t.title} onClose={onClose}>
      <div className="memory-form">
        <blockquote>
          <bdi>{sentence}</bdi>
        </blockquote>
        {found.state === 'reading' ? <p role="status">{t.reading}</p> : null}
        {found.state === 'unread' ? <p role="alert">{t.unread}</p> : null}
        {items.length > 0 ? <KeepOrNot items={items} keep={keep} onKeep={setKeep} /> : null}
        <p className="memory-note">
          {t.agenda} {t.final}
        </p>
        <Problem text={problem ? explain(problem, { not_found: problems.not_found }) : undefined} />
        <div className="actions">
          <Button
            kind="danger"
            disabled={busy || found.state === 'reading'}
            onClick={() => void remove()}
          >
            {t.confirm}
          </Button>
          <Button kind="quiet" data-first="" onClick={onClose}>
            {cancel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function KeepOrNot({
  items,
  keep,
  onKeep,
}: {
  items: readonly IItem[];
  keep: boolean;
  onKeep: (keep: boolean) => void;
}) {
  const { removal: t } = useWords(words);
  const times = useTimes();
  const name = useId();
  return (
    <fieldset className="memory-choice">
      <legend className="hidden-words">{t.choice}</legend>
      <label>
        <input type="radio" name={name} checked={!keep} onChange={() => onKeep(false)} />
        <span>
          {t.with}
          <small>{fill(t.withNote, { n: items.length })}</small>
        </span>
      </label>
      <ul data-kept={keep || undefined}>
        {items.map((item) => (
          <li key={item.id} data-who={item.who}>
            <small>
              {item.who === 'person' ? `${t.me}, ` : ''}
              {times.when(wallOf(item.at, times.zone))}
            </small>
            {item.text}
          </li>
        ))}
      </ul>
      <label>
        <input type="radio" name={name} checked={keep} onChange={() => onKeep(true)} />
        <span>
          {t.only}
          <small>{t.onlyNote}</small>
        </span>
      </label>
    </fieldset>
  );
}
