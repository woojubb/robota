/** One memory: the sentence, where it came from, and correcting it where it stands. */
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { LIMITS } from '../../shared/contract';
import type { IMemoryView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useTimes } from '../agenda/times';
import { useDesk } from '../app/desk';
import { dateOf } from '../app/times';
import { fill, useWords } from '../app/words';
import { words } from '../messages/memory';
import { Button, TextArea } from '../ui';
import { needsName } from './find';

export function useSentence(): (memory: Pick<IMemoryView, 'text' | 'name'>) => string {
  const t = useWords(words);
  return (memory) =>
    needsName(memory) ? fill(t.named, { name: memory.name ?? '', text: memory.text }) : memory.text;
}

export function Origin({ memory }: { memory: IMemoryView }) {
  const t = useWords(words);
  const times = useTimes();
  return (
    <small>
      {memory.from === 'talk'
        ? fill(t.from.talk, { date: times.date(dateOf(memory.at, times.zone)) })
        : t.from.written}
    </small>
  );
}

export function Fact({ memory, onRemove }: { memory: IMemoryView; onRemove: () => void }) {
  const t = useWords(words);
  const sentence = useSentence()(memory);
  const [editing, setEditing] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const edited = useRef(false);
  useEffect(() => {
    if (edited.current && !editing) edit.current?.focus();
    edited.current = editing;
  }, [editing]);
  if (editing) return <CorrectFact memory={memory} onClose={() => setEditing(false)} />;
  return (
    <li className="fact">
      <p>
        <bdi>{sentence}</bdi>
      </p>
      <Origin memory={memory} />
      <div>
        <button
          className="pd-action"
          data-pd-variant="quiet"
          data-pd-size="small"
          ref={edit}
          type="button"
          aria-label={fill(t.editOne, { text: sentence })}
          onClick={() => setEditing(true)}
        >
          {t.edit}
        </button>
        <button
          type="button"
          className="pd-action"
          data-pd-variant="quiet"
          data-pd-size="small"
          aria-label={fill(t.removeOne, { text: sentence })}
          onClick={onRemove}
        >
          {t.remove}
        </button>
      </div>
    </li>
  );
}

function CorrectFact({ memory, onClose }: { memory: IMemoryView; onClose: () => void }) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const [text, setText] = useState(memory.text);
  const [checked, setChecked] = useState(false);
  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    setChecked(true);
    const sentence = text.trim();
    if (!sentence) return;
    if (sentence === memory.text) return onClose();
    const saved = await attempt(() =>
      desk.call('PUT /memories/:id', { params: [memory.id], body: { text: sentence } }),
    );
    if (!saved) return;
    desk.refresh();
    onClose();
  }
  const { invalid, not_found } = t.problems;
  return (
    <li className="fact fact-edit">
      <form
        onSubmit={(event) => void save(event)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
      >
        <TextArea
          label={t.text}
          rows={2}
          autoFocus
          value={text}
          maxLength={LIMITS.memoryChars}
          onChange={(event) => setText(event.target.value)}
          {...(checked && !text.trim() ? { wrong: t.problems.empty } : {})}
        />
        <Problem text={problem ? explain(problem, { invalid, not_found }) : undefined} />
        <div className="actions">
          <Button type="submit" kind="main" disabled={busy}>
            {t.save}
          </Button>
          <Button kind="quiet" onClick={onClose}>
            {t.cancel}
          </Button>
        </div>
      </form>
    </li>
  );
}
