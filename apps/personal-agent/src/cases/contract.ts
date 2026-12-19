/**
 * The cases' routes: the matters the agent follows for the person, the one answer the person gives to a
 * question it asks, and the choice of the service a case may use. A case is shown by what the person
 * reads; the bookkeeping the agent keeps beside it never reaches the page.
 */
import { answers, get, post, takes } from '../base/contract/route.js';
import type { IFeedItemView } from '../goals/contract.js';

export type TCaseEventKind = 'observed' | 'noted' | 'asked' | 'answered' | 'closed';

export interface ICaseView {
  readonly id: string;
  readonly title: string;
  readonly origin: { readonly connectorId?: string; readonly source: string };
  readonly state: 'open' | 'closed';
  readonly notes: readonly { readonly at: string; readonly text: string }[];
  readonly question?: {
    readonly text: string;
    readonly options: readonly string[];
    readonly allowsReply: boolean;
    readonly askedAt: string;
    readonly feedItemId: string;
  };
  /** What happened on the case, oldest first. */
  readonly history: readonly {
    readonly at: string;
    readonly kind: TCaseEventKind;
    readonly text: string;
  }[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One of the offered choices, or a reply in the person's own words. */
export type TQuestionAnswer = { readonly choice: string } | { readonly reply: string };

/** An answer as the server reads it, before it knows which of the two it was given. */
export interface IQuestionAnswerBody {
  readonly choice?: string;
  readonly reply?: string;
}

/** The owner's explicit choice of a service a case may use. */
export interface ICaseConnectorBinding {
  readonly revision: string;
  readonly connectorId?: string;
  readonly error?: true;
}

/** Change the choice, or fence the case off from every service; one change at a time, against a revision. */
export interface ICaseConnectorChange {
  readonly revision: string;
  readonly connectorId?: string | null;
  readonly fence?: true;
}

/** How the questions to the person were answered, by the kind of service they came from. */
export interface IReactionSummaryView {
  readonly asked: number;
  readonly answered: number;
  readonly unanswered: number;
  readonly open: number;
  readonly dismissed: number;
  readonly medianSecondsToAnswer: number | null;
}

export const CASE_ROUTES = {
  list: get('cases', answers<{ readonly cases: readonly ICaseView[] }>()),
  reactions: get(
    'cases/reactions',
    answers<{ readonly reactions: Readonly<Record<string, IReactionSummaryView>> }>(),
  ),
  one: get('cases/:caseId', answers<{ readonly case: ICaseView }>()),
  binding: get('cases/:caseId/connector', answers<{ readonly binding: ICaseConnectorBinding }>()),
  bind: post(
    'cases/:caseId/connector',
    answers<{ readonly binding: ICaseConnectorBinding }>(),
    takes<ICaseConnectorChange>(),
  ),
  // The answer is recorded where it is given; the agent's turn on the case starts behind it, so the
  // answer needs the started agent and is finished before a stop.
  answer: post(
    'feed/:itemId/answer',
    answers<{ readonly item: IFeedItemView; readonly case: ICaseView }>(),
    takes<IQuestionAnswerBody>(),
    { needsAgent: true, finishBeforeStop: true },
  ),
};
