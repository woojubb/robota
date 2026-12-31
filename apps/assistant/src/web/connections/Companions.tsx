/** Visible pairing for a user-owned CLI; no service is advertised as connected. */
import { useEffect, useState } from 'react';

import type { ICompanionPairCode, ICompanionView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { failureOf, type TFailure } from '../app/client';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/companions';
import { Button, TextField } from '../ui';

import './companions.css';

export function CompanionsSetting() {
  const t = useWords(words);
  const [open, setOpen] = useState(false);
  return open ? (
    <Companions />
  ) : (
    <section className="companions">
      <h2>{t.title}</h2>
      <p>{t.intro}</p>
      <Button onClick={() => setOpen(true)}>{t.manage}</Button>
    </section>
  );
}

export function Companions() {
  const t = useWords(words);
  const explain = useProblemWords();
  const desk = useDesk();
  const [companions, setCompanions] = useState<ICompanionView[]>();
  const [loadError, setLoadError] = useState<TFailure>();
  const [pair, setPair] = useState<ICompanionPairCode>();
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const { busy, problem, attempt, forget } = useAttempt();

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setCompanions(undefined);
    setLoadError(undefined);
    void desk.call('GET /companions', { signal: controller.signal }).then(
      ({ companions: found }) => { if (active) setCompanions(found); },
      (error: unknown) => {
        if (!active) return;
        const reason = failureOf(error);
        setLoadError(reason);
        if (reason === 'signed_out') desk.signedOut();
      },
    );
    return () => { active = false; controller.abort(); };
  }, [desk.call, desk.person, desk.signedOut, revision]);

  useEffect(() => {
    if (!pair) return;
    const delay = Math.max(0, Date.parse(pair.expiresAt) - Date.now());
    const timer = setTimeout(() => setPair(undefined), delay);
    return () => clearTimeout(timer);
  }, [pair]);

  async function makeCode(): Promise<void> {
    forget();
    setNotice('');
    // The server invalidates the previous code even if this response is lost.
    setPair(undefined);
    const answer = await attempt(() => desk.call('POST /companion-pair-code'));
    if (answer) setPair(answer);
  }

  async function revoke(id: string): Promise<void> {
    forget();
    const answer = await attempt(() => desk.call('DELETE /companions/:id', { params: [id] }));
    if (!answer) return;
    setCompanions((previous) => previous?.filter((item) => item.id !== id));
    setNotice(t.revoked);
  }

  return (
    <section className="companions" aria-label={t.title}>
      <h2>{t.title}</h2>
      <p>{t.intro}</p>
      <div className="companions-actions">
        <Button onClick={() => void makeCode()} disabled={busy}>{t.getCode}</Button>
        <Button onClick={() => setRevision((old) => old + 1)} disabled={busy}>{t.refresh}</Button>
      </div>
      <Problem text={problem ? fill(t.failed, { why: explain(problem) }) : undefined} />
      <Problem text={loadError ? fill(t.failed, { why: explain(loadError) }) : undefined} />
      {notice ? <p role="status">{notice}</p> : null}
      {pair ? (
        <div className="pd-panel card companions-code">
          <TextField label={t.code} value={pair.code} readOnly autoComplete="off" />
          <p>{t.expires}</p>
          <p><code>{t.command}</code></p>
          <p>{t.after}</p>
        </div>
      ) : null}
      {companions === undefined && !loadError ? <p role="status">{t.loading}</p> : null}
      {companions?.length === 0 ? <p>{t.empty}</p> : null}
      {companions?.map((companion) => (
        <div className="pd-panel card companions-item" key={companion.id}>
          <strong>{companion.name}</strong>
          <p>{t.paired}</p>
          <Button kind="danger" onClick={() => void revoke(companion.id)} disabled={busy}>
            {t.revoke}
          </Button>
        </div>
      ))}
    </section>
  );
}
