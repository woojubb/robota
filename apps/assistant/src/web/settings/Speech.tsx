/** How the assistant talks to the person, and by which name. */
import { useState } from 'react';

import { LIMITS, type TSpeech } from '../../shared/contract';
import { useWords } from '../app/words';
import { words } from '../messages/settings';
import { Button } from '../ui';
import { Choice } from './controls';
import { Row } from './Row';
import { useSetting } from './use-setting';

const SPEECHES: readonly TSpeech[] = ['polite', 'casual'];

export function Speech() {
  const { speech: t } = useWords(words);
  const { profile, change, ...kept } = useSetting();
  return (
    <Row title={t.speech} note={<q>{t.examples[profile.speech]}</q>} {...kept}>
      {() => (
        <Choice
          label={t.speech}
          hideLabel
          options={SPEECHES.map((value) => ({ value, text: t.kinds[value] }))}
          value={profile.speech}
          onChange={(speech) => change({ speech })}
        />
      )}
    </Row>
  );
}

export function CallMe() {
  const { speech: t } = useWords(words);
  const { profile, change, ...kept } = useSetting();
  const name = profile.callMe ?? '';
  // What is being typed, until it is saved or left as it was.
  const [typed, setTyped] = useState<string>();
  function save(): void {
    const callMe = (typed ?? name).trim();
    setTyped(undefined);
    if (callMe !== name) change({ callMe });
  }
  return (
    <Row title={t.callMe} note={t.callMeNote} {...kept}>
      {(label) => (
        <form
          className="setting-name"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <input
            className="pd-input"
            aria-labelledby={label}
            value={typed ?? name}
            maxLength={LIMITS.nameChars}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
            onBlur={save}
          />
          {typed !== undefined && typed.trim() !== name ? (
            <Button type="submit">{t.save}</Button>
          ) : null}
        </form>
      )}
    </Row>
  );
}
