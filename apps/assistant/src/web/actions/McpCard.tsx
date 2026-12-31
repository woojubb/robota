/** The exact service request remains visible while the person decides. */
import { useId, useState } from 'react';

import type { IMcpApprovalView } from '../../shared/contract';
import { useDesk } from '../app/desk';
import { clock, dateOf, longDate } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/mcp';
import { Button } from '../ui';
import { Problem, useAttempt, useProblemWords } from './attempt';

import './actions.css';

export function McpCard({ approval: shown }: { approval: IMcpApprovalView }) {
  const [decided, setDecided] = useState<IMcpApprovalView>();
  const approval = shown.state === 'waiting' ? (decided ?? shown) : shown;
  const desk = useDesk();
  const t = useWords(words);
  const locale = useLocale();
  const explain = useProblemWords();
  const heading = useId();
  const { busy, problem, attempt } = useAttempt();
  const waits = approval.state === 'waiting';
  const title = waits
    ? t.ask
    : approval.state === 'approved'
      ? t.approved
      : approval.state === 'declined'
        ? t.declined
        : t.expired;
  const args = JSON.stringify(approval.arguments, null, 2);

  async function decide(approve: boolean): Promise<void> {
    const answer = await attempt(
      () => desk.call('POST /mcp-approvals/:id', { params: [approval.id], body: { approve } }),
      (code) => {
        if (code === 'conflict') desk.refresh();
      },
    );
    if (!answer) return;
    setDecided(answer.approval);
    desk.refresh();
  }

  return (
    <section className="pd-panel card action-card" {...(waits ? { 'data-asks': '' } : {})} aria-labelledby={heading}>
      <h3 id={heading}>{title}</h3>
      <dl>
        <dt>{t.service}</dt><dd><bdi>{approval.service}</bdi></dd>
        <dt>{approval.method === 'companion' ? t.method : t.address}</dt>
        <dd><bdi>{approval.method === 'companion' ? t.localMethod : approval.url}</bdi></dd>
        <dt>{t.tool}</dt><dd><bdi>{approval.tool}</bdi></dd>
      </dl>
      <div className="action-becomes">
        <p>{t.arguments}</p>
        <pre className="mcp-arguments">{args === '{}' ? t.empty : args}</pre>
      </div>
      {approval.method === 'companion' && (waits || approval.state === 'approved') ? (
        <p className="action-until">{t.localRun}</p>
      ) : null}
      {waits ? (
        <>
          <p className="action-until">
            {fill(t.until, { date: `${longDate(dateOf(approval.expiresAt, desk.profile.zone), locale)} ${clock(approval.expiresAt, desk.profile.zone)}` })}
          </p>
          <Problem text={problem ? explain(problem) : undefined} />
          <div className="actions">
            <Button kind="now" disabled={busy} onClick={() => void decide(true)}>{t.allow}</Button>
            <Button kind="quiet" disabled={busy} onClick={() => void decide(false)}>{t.decline}</Button>
          </div>
        </>
      ) : null}
    </section>
  );
}
