import { useState } from 'react';

import { LIMITS, REPORT_REASONS, type IReportBody } from '../../shared/contract';
import { call, failureOf, type TFailure } from '../api';
import { useChatWords } from '../words';
import { Ask, Field, Problem, Window } from '../ui/kit';

export function ReportWindow({ slug, onClose }: { slug: string; onClose: () => void }) {
  const { t } = useChatWords();
  const [reason, setReason] = useState<IReportBody['reason']>();
  const [detail, setDetail] = useState('');
  const [phase, setPhase] = useState<'open' | 'sending' | 'sent'>('open');
  const [failure, setFailure] = useState<TFailure>();
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    if (phase !== 'sent' && detail.trim() !== '') setLeaving(true);
    else onClose();
  };

  const send = async () => {
    if (!reason) return;
    setPhase('sending');
    setFailure(undefined);
    try {
      const body: IReportBody = { reason, detail: detail.trim() };
      await call('POST', `/public/${encodeURIComponent(slug)}/reports`, { body });
      setPhase('sent');
    } catch (error) {
      setFailure(failureOf(error));
      setPhase('open');
    }
  };

  return (
    <Window title={t('visitor.reportTitle')} onClose={leave}>
      {phase === 'sent' ? (
        <div className="form" role="status">
          <p>{t('visitor.reportThanks')}</p>
          <div className="actions">
            <button type="button" className="button" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <p className="report-intro">{t('visitor.reportIntro')}</p>
          <fieldset className="report-reasons">
            <legend>{t('visitor.reportReason')}</legend>
            {REPORT_REASONS.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="reason"
                  value={value}
                  checked={reason === value}
                  onChange={() => setReason(value)}
                />
                <span>{t(`visitor.reasons.${value}`)}</span>
              </label>
            ))}
          </fieldset>
          <Field label={t('visitor.reportDetail')} hint={t('visitor.reportDetailHint')}>
            {(props) => (
              <textarea
                {...props}
                className="input"
                value={detail}
                maxLength={LIMITS.noteChars}
                onChange={(event) => setDetail(event.target.value)}
              />
            )}
          </Field>
          {failure && <Problem failure={failure} />}
          <div className="actions">
            <button type="submit" className="button" disabled={!reason || phase === 'sending'}>
              {t('visitor.reportSend')}
            </button>
            <button type="button" className="text-button" onClick={leave}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      {leaving && (
        <Ask
          title={t('visitor.reportLeaveTitle')}
          text={t('visitor.reportLeaveText')}
          stay={t('visitor.reportStay')}
          go={t('visitor.reportLeave')}
          onStay={() => setLeaving(false)}
          onGo={onClose}
        />
      )}
    </Window>
  );
}
