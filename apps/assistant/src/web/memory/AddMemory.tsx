/** The dialog to write a memory by hand. */
import { useState, type FormEvent } from 'react';

import { LIMITS, MEMORY_TOPICS, type TMemoryTopic } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/memory';
import { Choice } from '../settings/controls';
import { Button, Dialog, TextArea, TextField } from '../ui';

const isNamed = (about: TMemoryTopic): about is 'person' | 'place' =>
  about === 'person' || about === 'place';

export function AddMemory({ onClose }: { onClose: () => void }) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const [about, setAbout] = useState<TMemoryTopic>('me');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [checked, setChecked] = useState(false);
  const named = isNamed(about);

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    setChecked(true);
    if (!text.trim() || (named && !name.trim())) return;
    const saved = await attempt(() =>
      desk.call('POST /memories', {
        body: { text: text.trim(), about, ...(named ? { name: name.trim() } : {}) },
      }),
    );
    if (!saved) return;
    desk.refresh();
    onClose();
  }
  const { invalid } = t.problems;
  const full = fill(t.problems.full, { limit: LIMITS.memories });
  return (
    <Dialog title={t.form.title} onClose={onClose}>
      <form className="memory-form" noValidate onSubmit={(event) => void save(event)}>
        <Choice
          label={t.form.about}
          options={MEMORY_TOPICS.map((value) => ({ value, text: t.topics[value] }))}
          value={about}
          onChange={setAbout}
        />
        {named ? (
          <TextField
            label={t.form.names[about]}
            value={name}
            maxLength={LIMITS.nameChars}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
            {...(checked && !name.trim() ? { wrong: t.problems.name } : {})}
          />
        ) : null}
        <TextArea
          label={t.text}
          rows={3}
          data-first=""
          value={text}
          maxLength={LIMITS.memoryChars}
          note={fill(t.form.textNote, { n: LIMITS.memoryChars })}
          onChange={(event) => setText(event.target.value)}
          {...(checked && !text.trim() ? { wrong: t.problems.empty } : {})}
        />
        <Problem text={problem ? explain(problem, { invalid, full }) : undefined} />
        <div className="actions">
          <Button type="submit" kind="main" disabled={busy}>
            {t.save}
          </Button>
          <Button kind="quiet" onClick={onClose}>
            {t.cancel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
