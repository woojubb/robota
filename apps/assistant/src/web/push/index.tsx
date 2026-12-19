/** Notifications of this browser: the card that offers them, and the row in the settings. */
import { useState } from 'react';

import { Problem, useProblemWords, type TProblem } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { words } from '../messages/push';
import { Row } from '../settings/Row';
import { Button, Switch } from '../ui';
import { useNotifications, type TNotifications } from './use-notifications';

import './push.css';

/** Put off on this browser by this person; the settings still offer them. */
const laterKey = (person: string) => `notifications-later-${person}`;

function useStateWords(): (state: TNotifications) => string {
  const { states } = useWords(words);
  const { mailReminders } = useDesk().profile;
  return (state) => (state === 'off' && !mailReminders ? states.offNoMail : states[state]);
}

function useTrouble(): (problem: TProblem | undefined) => string | undefined {
  const { invalid } = useWords(words);
  const explain = useProblemWords();
  return (problem) => problem && explain(problem, { invalid });
}

export function PushCard() {
  const { person } = useDesk();
  const t = useWords(words);
  const say = useStateWords();
  const trouble = useTrouble();
  const { state, problem, turnOn } = useNotifications();
  const [later, setLater] = useState(() => localStorage.getItem(laterKey(person)) !== null);
  const offers = state === 'off' || state === 'other' || state === 'asking' || state === 'turning';
  if (state === 'checking') return null;
  if (!offers || later)
    return (
      <p className="push-state" role="status">
        {offers ? t.laterSaid : say(state)}
      </p>
    );
  const busy = state === 'asking' || state === 'turning';
  return (
    <div className="push-card">
      {state === 'off' ? null : (
        <p className="push-state" role="status">
          {say(state)}
        </p>
      )}
      <div className="actions">
        <Button kind="main" disabled={busy} onClick={() => void turnOn()}>
          {t.turnOn}
        </Button>
        <Button
          kind="quiet"
          disabled={busy}
          onClick={() => {
            localStorage.setItem(laterKey(person), '1');
            setLater(true);
          }}
        >
          {t.later}
        </Button>
      </div>
      <Problem text={trouble(problem)} />
    </div>
  );
}

export function PushRow() {
  const t = useWords(words);
  const say = useStateWords();
  const trouble = useTrouble();
  const { state, problem, turnOn, turnOff } = useNotifications();
  const busy = state === 'checking' || state === 'asking' || state === 'turning';
  return (
    <Row title={t.title} note={<span role="status">{say(state)}</span>} problem={trouble(problem)}>
      {(label) => (
        <Switch
          on={state === 'on' || state === 'turning'}
          labelledBy={label}
          disabled={busy || state === 'impossible'}
          onChange={(on) => void (on ? turnOn() : turnOff())}
        />
      )}
    </Row>
  );
}
