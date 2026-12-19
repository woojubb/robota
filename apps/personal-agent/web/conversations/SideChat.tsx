import { SessionSurface, useWsSession } from '@robota-sdk/agent-ui-web/client';
import { useEffect, useRef, useState } from 'react';

import { Button, errorText, inputClass, Notice } from '../shell/ui.js';

import type { IConversationMessage, TConversationEntry } from '@robota-sdk/agent-ui-web/client';

/** How many of the main chat's latest turns a side chat can start from, and how much of each. */
const CONTEXT_TURNS = 6;
const CONTEXT_TURN_LENGTH = 600;

function textOf(entry: TConversationEntry): { role: string; text: string } | undefined {
  const message = entry as Partial<IConversationMessage>;
  if (
    (message.role === 'user' || message.role === 'assistant') &&
    typeof message.content === 'string' &&
    message.content.trim() !== ''
  )
    return { role: message.role, text: message.content.trim() };
  return undefined;
}

function lastAnswer(messages: readonly TConversationEntry[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const turn = textOf(messages[index]!);
    if (turn?.role === 'assistant') return turn.text;
  }
  return undefined;
}

/**
 * The main chat's latest turns, quoted for a side chat to start from; undefined when the main chat
 * has nothing yet. It is quoted text in the person's first message, not a shared conversation.
 */
export function recentTurns(messages: readonly TConversationEntry[]): string | undefined {
  const turns = messages
    .map(textOf)
    .filter((turn): turn is { role: string; text: string } => turn !== undefined)
    .slice(-CONTEXT_TURNS);
  if (turns.length === 0) return undefined;
  const quoted = turns.map((turn) => {
    const text =
      turn.text.length <= CONTEXT_TURN_LENGTH
        ? turn.text
        : `${turn.text.slice(0, CONTEXT_TURN_LENGTH - 1)}…`;
    return `${turn.role === 'user' ? 'Me' : 'You'}: ${text}`;
  });
  return `For context, the latest turns of my main chat:\n\n${quoted.join('\n\n')}`;
}

/**
 * A side chat: its own connection, so its own chat, opened beside the main one. Nothing said here
 * reaches the main chat unless the person brings it back, and then as their own message. A new side
 * chat can start from the main chat's latest turns; a listed one reopens where it was.
 */
export function SideChat({
  wsUrl,
  hosted = false,
  resumeId,
  mainSessionId,
  canBringBack = true,
  context,
  onStarted,
  onBringBack,
  onClose,
  onOpenModelSettings,
}: {
  readonly wsUrl: string;
  readonly hosted?: boolean;
  /** The side chat to reopen; a new one starts when absent. */
  readonly resumeId?: string;
  /** Keep the side panel from driving the same session as the main panel. */
  readonly mainSessionId?: string;
  /** Whether the main panel can receive a message for the chat this side chat came from. */
  readonly canBringBack?: boolean;
  /** The main chat's latest turns, offered to a new side chat. */
  readonly context?: string;
  /**
   * A new side chat got its first message: record it so the menu lists it. Resolves to the title the
   * record kept (a question that looks like a secret is not kept), or undefined when it was not kept.
   */
  readonly onStarted: (sessionId: string, title: string) => Promise<string | undefined>;
  readonly onBringBack: (text: string) => void;
  readonly onClose: () => void;
  readonly onOpenModelSettings: () => void;
}): React.ReactElement {
  const side = useWsSession(wsUrl, { restoreSession: false, ...(hosted && { hosted }) });
  const keptChat = useRef<Pick<typeof side, 'messages' | 'sessionStatus'> | undefined>(undefined);
  const target = useRef(resumeId);
  const attemptedEpoch = useRef<number | undefined>(undefined);
  const [confirmed, setConfirmed] = useState<{ sessionId: string; epoch: number }>();
  const [failure, setFailure] = useState<{ message: string; epoch: number }>();
  const [question, setQuestion] = useState('');
  const [withContext, setWithContext] = useState(context !== undefined);
  const [asked, setAsked] = useState(false);
  const [naming, setNaming] = useState<string | undefined>(undefined);

  const { boundSessionId, connectionEpoch, selectSession, status } = side;
  useEffect(() => {
    if (
      status !== 'connected' ||
      boundSessionId === null ||
      attemptedEpoch.current === connectionEpoch
    )
      return;
    if (target.current !== undefined && target.current === mainSessionId) return;
    attemptedEpoch.current = connectionEpoch;
    void selectSession(target.current).then(
      (sessionId) => {
        if (attemptedEpoch.current !== connectionEpoch) return;
        target.current = sessionId;
        setConfirmed({ sessionId, epoch: connectionEpoch });
      },
      (error: unknown) => {
        if (attemptedEpoch.current === connectionEpoch)
          setFailure({ message: errorText(error), epoch: connectionEpoch });
      },
    );
  }, [boundSessionId, connectionEpoch, mainSessionId, selectSession, status]);

  const sessionId =
    status === 'connected' &&
    side.sessionReady !== false &&
    confirmed?.epoch === connectionEpoch &&
    confirmed.sessionId === boundSessionId &&
    confirmed.sessionId === side.sessionStatus?.sessionId &&
    confirmed.sessionId !== mainSessionId
      ? confirmed.sessionId
      : undefined;
  if (hosted && sessionId !== undefined) {
    keptChat.current = { messages: side.messages, sessionStatus: side.sessionStatus };
  }
  const mayUseSession = (): boolean => sessionId !== undefined && side.isBoundToSession(sessionId);
  const answer = sessionId === undefined ? undefined : lastAnswer(side.messages);
  const overlap = target.current !== undefined && target.current === mainSessionId;
  const bindingMoved =
    status === 'connected' &&
    confirmed?.epoch === connectionEpoch &&
    boundSessionId !== null &&
    confirmed.sessionId !== boundSessionId;
  const selectionFailed =
    status === 'connected'
      ? failure?.epoch === connectionEpoch
        ? failure.message
        : side.sessionsError?.message
      : undefined;
  const error = overlap
    ? 'This side chat is open in the main panel.'
    : side.connectionLost
      ? hosted
        ? 'Could not connect to your side chat. If your session expired, reopen it from your service.'
        : 'The connection to the side chat was lost.'
      : bindingMoved
        ? 'The connection moved away from the side chat.'
        : selectionFailed;

  // Named after the question as the record kept it, rather than the quoted context its first
  // message starts with, once the first turn is over (a session busy with a turn is not renamed).
  const turnOver = answer !== undefined && !side.isThinking && side.activeTools.length === 0;
  const { isBoundToSession, sendCommandSilently } = side;
  useEffect(() => {
    if (
      naming === undefined ||
      !turnOver ||
      sessionId === undefined ||
      !isBoundToSession(sessionId)
    )
      return;
    setNaming(undefined);
    // The open session's own rename path; renaming it through the list would be overwritten.
    sendCommandSilently('rename', `Side: ${naming.slice(0, 60)}`, sessionId);
  }, [naming, turnOver, sessionId, isBoundToSession, sendCommandSilently]);
  const starting = resumeId === undefined && !asked;
  // Keep the open composer mounted with its own chat identity while the hosted socket reconnects.
  const keepSurface = hosted && confirmed !== undefined && !starting && !overlap;
  return (
    <aside
      aria-label="Side chat"
      className="absolute inset-0 z-20 flex h-full flex-col bg-background md:static md:w-[480px] md:flex-shrink-0 md:border-l md:border-border"
    >
      <div className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="text-[14px] font-semibold">Side chat</span>
        <span className="ml-auto flex gap-2">
          <Button
            disabled={answer === undefined || !canBringBack || !turnOver}
            onClick={() => {
              if (answer !== undefined && canBringBack && turnOver && mayUseSession())
                onBringBack(answer);
            }}
          >
            Bring back
          </Button>
          <Button onClick={onClose}>Close</Button>
        </span>
      </div>
      {sessionId === undefined && !keepSurface ? (
        <div className="flex flex-col items-start gap-3 p-4">
          {error === undefined ? (
            <Notice>
              {status === 'connected'
                ? 'Opening side chat…'
                : hosted
                  ? 'Connecting to your side chat…'
                  : 'Connecting…'}
            </Notice>
          ) : (
            <>
              <Notice tone="error">{error}</Notice>
              {!overlap && (
                <Button onClick={side.retryConnection}>{hosted ? 'Retry' : 'Try again'}</Button>
              )}
            </>
          )}
        </div>
      ) : starting ? (
        <form
          aria-label="Start a side chat"
          className="flex flex-col gap-3 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const asking = question.trim();
            if (asking === '' || sessionId === undefined || !mayUseSession()) return;
            const prompt =
              withContext && context !== undefined
                ? `${context}\n\nMy question: ${asking}`
                : asking;
            setAsked(true);
            side.send({ type: 'submit', prompt, sessionId });
            void onStarted(sessionId, asking)
              .then((kept) => {
                if (kept !== undefined) setNaming(kept);
              })
              .catch(() => undefined);
          }}
        >
          <label className="flex flex-col gap-1 text-[13px]">
            Ask on the side
            <textarea
              className={inputClass}
              rows={3}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
            />
          </label>
          {context !== undefined && (
            <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <input
                type="checkbox"
                checked={withContext}
                onChange={(event) => setWithContext(event.target.checked)}
              />
              Start from the main chat's latest turns
            </label>
          )}
          <div>
            <Button type="submit" tone="primary" disabled={question.trim() === ''}>
              Ask
            </Button>
          </div>
        </form>
      ) : (
        <div className="min-h-0 flex-1">
          <SessionSurface
            state={{
              ...side,
              ...(hosted && {
                ...(sessionId === undefined && keptChat.current),
                status: sessionId === undefined && status === 'connected' ? 'connecting' : status,
                connectionLost: error !== undefined,
                sessionReady: sessionId !== undefined,
              }),
              send: (message) => {
                if (!mayUseSession()) return;
                side.send(
                  message.type === 'submit'
                    ? { ...message, sessionId: message.sessionId ?? sessionId }
                    : message,
                );
              },
              sendCommandSilently: (name, args, boundSessionId) => {
                if (mayUseSession())
                  side.sendCommandSilently(name, args, boundSessionId ?? sessionId);
              },
              answerPermission: (id, answer) => {
                if (mayUseSession()) side.answerPermission(id, answer);
              },
              answerAsk: (id, answer) => {
                if (mayUseSession()) side.answerAsk(id, answer);
              },
            }}
            surface="web"
            draftMode="volatile"
            sessionNavigation={false}
            browserTextAttachments
            sessionBoundComposer
            onOpenModelSettings={onOpenModelSettings}
            {...(hosted && { onHostedRetry: side.retryConnection })}
          />
        </div>
      )}
    </aside>
  );
}
