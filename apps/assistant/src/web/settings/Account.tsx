/** What belongs to the person: taking it along, signing out, and leaving for good. */
import { useState } from 'react';

import { Problem, useAttempt, useProblemWords, type TProblem } from '../actions/attempt';
import { ask } from '../app/client';
import { useDesk } from '../app/desk';
import { dateOf } from '../app/times';
import { fill, useWords } from '../app/words';
import { words } from '../messages/settings';
import { unsubscribe } from '../push/browser';
import { Button } from '../ui';
import { Row } from './Row';
import { TypedConfirmation } from './TypedConfirmation';

function useTrouble(): (problem: TProblem | undefined) => string | undefined {
  const explain = useProblemWords();
  return (problem) => problem && explain(problem);
}

function saveFile(name: string, content: unknown): void {
  const file = new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function Download() {
  const { call, profile } = useDesk();
  const { mine: t } = useWords(words);
  const trouble = useTrouble();
  const { busy, problem, attempt } = useAttempt();
  async function download(): Promise<void> {
    const all = await attempt(async () => ({ kept: await call('GET /export') }));
    if (all) saveFile(fill(t.file, { date: dateOf(Date.now(), profile.zone) }), all.kept);
  }
  return (
    <Row title={t.download} note={t.downloadNote} problem={trouble(problem)}>
      {() => (
        <Button disabled={busy} aria-label={t.download} onClick={() => void download()}>
          {t.downloadAction}
        </Button>
      )}
    </Row>
  );
}

export function SignOut() {
  const { profile, signOut } = useDesk();
  const { mine: t } = useWords(words);
  const trouble = useTrouble();
  const { busy, problem, attempt } = useAttempt();
  const leave = () =>
    attempt(async () => {
      // The service forgets this browser with the session; here it must not go on showing anything.
      await unsubscribe().catch(() => undefined);
      await signOut();
      return {};
    });
  return (
    <Row
      title={t.signOut}
      note={fill(t.signOutNote, { email: profile.email })}
      problem={trouble(problem)}
    >
      {() => (
        <Button disabled={busy} onClick={() => void leave()}>
          {t.signOutAction}
        </Button>
      )}
    </Row>
  );
}

export function Leave() {
  const { mine: t } = useWords(words);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Row title={t.leave} note={t.leaveNote}>
        {() => (
          <Button aria-label={t.leave} onClick={() => setOpen(true)}>
            {t.leaveAction}
          </Button>
        )}
      </Row>
      {open ? <Leaving onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Leaving({ onClose }: { onClose: () => void }) {
  const { profile, signedOut } = useDesk();
  const { leaving: t } = useWords(words);
  const trouble = useTrouble();
  const { busy, problem, attempt } = useAttempt();
  async function leave(): Promise<void> {
    const left = await attempt(() =>
      ask<object>('DELETE', '/account', { body: { confirm: profile.email } }),
    );
    if (!left) return;
    await unsubscribe().catch(() => undefined);
    signedOut();
  }
  return (
    <TypedConfirmation
      title={t.title}
      text={t.text}
      prompt={fill(t.prompt, { email: profile.email })}
      expected={profile.email}
      action={t.confirm}
      cancel={t.cancel}
      busy={busy}
      onConfirm={() => void leave()}
      onClose={onClose}
    >
      <Problem text={trouble(problem)} />
    </TypedConfirmation>
  );
}
