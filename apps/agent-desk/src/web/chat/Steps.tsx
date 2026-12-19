import type { ITurnView } from '../../shared/contract';
import { useChatWords } from '../words';
import { Icon } from '../ui/Icon';

interface IStepsProps {
  turn?: Pick<ITurnView, 'status' | 'steps'>;
  /** What became of a message for the owner, for somebody other than the visitor who wrote it. */
  message?: (sent: boolean) => string;
}

/** What the agent does about a message, line by line, and what it found. */
export function Steps({ turn, message }: IStepsProps) {
  const { t } = useChatWords();
  const steps = turn?.steps ?? [];
  const working = !turn || turn.status === 'working';
  if (!working && steps.length === 0) return null;
  // The newest search without a result may still be running: only what follows shows that it ended.
  const searching = (index: number) =>
    working && index === steps.length - 1 && steps[index]?.kind === 'search';
  const last = steps.at(-1);
  const pending =
    working && last?.kind === 'search' && last.titles.length === 0 && !last.all
      ? undefined
      : steps.length === 0
        ? t('chat.reading')
        : t('chat.writing');
  return (
    <ul className="steps">
      {steps.map((step, index) => {
        if (step.kind === 'message')
          return (
            <li key={index}>
              <Icon name={step.sent ? 'check' : 'close'} />
              <span>
                {message?.(step.sent) ?? t(step.sent ? 'chat.messageSent' : 'chat.messageNotSent')}
              </span>
            </li>
          );
        const open = step.titles.length === 0 && !step.all && searching(index);
        return (
          <li key={index} className={open ? 'open' : undefined}>
            <Icon name="search" />
            <span>
              {t(open ? 'chat.lookingUp' : 'chat.lookedUp', { query: step.query })}
              {step.titles.length > 0 && (
                <span className="found">
                  {step.titles.map((title) => (
                    <span key={title}>{title}</span>
                  ))}
                </span>
              )}
              {step.all ? (
                <span className="nothing">{t('chat.readAll')}</span>
              ) : (
                step.titles.length === 0 &&
                !open && <span className="nothing">{t('chat.foundNothing')}</span>
              )}
            </span>
          </li>
        );
      })}
      {working && pending && (
        <li className="open">
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>{pending}</span>
        </li>
      )}
    </ul>
  );
}
