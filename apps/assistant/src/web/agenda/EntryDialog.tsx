/** The dialog to write an entry, or to change, finish or delete one. */
import { useState } from 'react';

import type { IEntryInput, IEntryView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { words } from '../messages/agenda';
import { Button, Dialog, TextField } from '../ui';
import { EntryForm } from './EntryForm';

import './form.css';

export function EntryDialog({
  entry,
  onClose,
}: {
  entry: IEntryView | Partial<IEntryInput>;
  onClose: () => void;
}) {
  const t = useWords(words);
  if (entry.kind === 'briefing')
    return (
      <Dialog title={t.briefing.title} onClose={onClose}>
        <BriefingForm onClose={onClose} />
      </Dialog>
    );
  const kept = 'id' in entry ? entry : undefined;
  return (
    <Dialog title={kept ? t.form.change : t.form.new} onClose={onClose}>
      <EntryForm entry={entry} onClose={onClose}>
        {kept ? <EndButtons entry={kept} onClose={onClose} /> : null}
      </EntryForm>
    </Dialog>
  );
}

function EndButtons({ entry, onClose }: { entry: IEntryView; onClose: () => void }) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  async function end(how: 'done' | 'gone'): Promise<void> {
    const ended = await attempt(() =>
      how === 'done'
        ? desk.call('PATCH /agenda/:id', { params: [entry.id], body: { state: 'done' } })
        : desk.call('DELETE /agenda/:id', { params: [entry.id] }),
    );
    if (!ended) return;
    desk.refresh();
    onClose();
  }
  return (
    <span className="entry-ends">
      {entry.repeat ? null : (
        <Button disabled={busy} onClick={() => void end('done')}>
          {t.form.finish}
        </Button>
      )}
      <Button kind="danger" disabled={busy} onClick={() => void end('gone')}>
        {t.form.remove}
      </Button>
      <Problem text={problem ? explain(problem, { not_found: t.problems.not_found }) : undefined} />
    </span>
  );
}

/** The briefing is a habit and not an entry: only its time can be changed here. */
function BriefingForm({ onClose }: { onClose: () => void }) {
  const desk = useDesk();
  const { briefing, form, problems } = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const [at, setAt] = useState(desk.profile.briefing.at);
  async function save(on: boolean): Promise<void> {
    const saved = await attempt(() =>
      desk.call('PATCH /profile', {
        body: { briefing: { on, at: at || desk.profile.briefing.at } },
      }),
    );
    if (!saved) return;
    desk.refresh();
    onClose();
  }
  return (
    <form
      className="entry-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (at) void save(true);
      }}
    >
      <TextField
        label={briefing.time}
        type="time"
        value={at}
        note={briefing.note}
        onChange={(event) => setAt(event.target.value)}
        {...(at ? {} : { wrong: problems.time })}
      />
      <Problem text={problem ? explain(problem) : undefined} />
      <div className="actions">
        <Button type="submit" kind="main" disabled={busy}>
          {form.save}
        </Button>
        <Button kind="quiet" onClick={onClose}>
          {form.cancel}
        </Button>
        <span className="entry-ends">
          <Button disabled={busy} onClick={() => void save(false)}>
            {briefing.off}
          </Button>
        </span>
      </div>
    </form>
  );
}
