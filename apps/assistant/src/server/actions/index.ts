/** What waits for the person before it happens, and that it happens once. */
import { LIMITS, type IActionView } from '../../shared/contract';
import { CHECK_ADDRESS } from '../directory/people';
import { receiptsFor } from '../messages/post';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IActions, IHost, IPorts } from '../person/ports';
import { ALLOWANCE_TABLE, createAllowance } from './allowance';
import { checkLetter, isFamiliar } from './letter';
import { carryOut, manyReceipt, shownNow, titlesOf } from './many';
import {
  ACTION_TABLES,
  createRows,
  viewOf,
  type ILetterPayload,
  type IManyPayload,
  type TAction,
  type TLetterAction,
} from './rows';
import { createSending } from './sending';
import { writeMail } from './tool';

const DAY_MS = 86_400_000;

export function createActions(core: ICore, ports: IPorts, host: IHost) {
  const rows = createRows(core.sql);
  const allowance = createAllowance(core, ports);
  const sending = createSending(core, ports, host, rows, allowance);

  const view = (action: TAction) => viewOf(action, (payload) => titlesOf(ports, payload));

  /** `call` is one that may come again and then is the same proposal. */
  function propose(
    kind: TAction['kind'],
    payload: ILetterPayload | IManyPayload,
    run: string,
    call: string | null,
  ): string {
    return core.change(() => {
      const known = call === null ? undefined : rows.ofCall(run, call);
      if (known) return known.id;
      if (rows.waiting() >= LIMITS.waitingActions) refuse('full');
      const [id, createdAt] = [core.newId(), core.now()];
      rows.add({
        id,
        kind,
        payload,
        run,
        call,
        createdAt,
        expiresAt: createdAt + LIMITS.actionDays * DAY_MS,
      });
      return id;
    });
  }

  const port: IActions = {
    view(id) {
      const action = rows.get(id);
      return action && view(action);
    },
    proposeLetter(letter, { run, call, turn }) {
      const unfamiliar = !isFamiliar(ports.thread, letter.to, turn);
      return propose('letter', { letter, unfamiliar }, run, call);
    },
    proposeMany(many, { run }) {
      const payload = shownNow(ports, many);
      if (payload.targets.length === 0) refuse('not_found');
      return propose('many', payload, run, null);
    },
    waiting: rows.waiting,
    forget: (ids) => core.change(() => ids.forEach(rows.forget)),
  };

  function receipt(text: string): void {
    ports.thread.add({ who: 'assistant', cause: 'notice', text });
  }

  function approveLetter(action: TLetterAction, given: unknown): void {
    if (given !== undefined) {
      const letter = checkLetter(given);
      if (typeof letter === 'string') return refuse('invalid');
      const { to } = action.payload.letter;
      // Another address is one the person has just written.
      const unfamiliar = action.payload.unfamiliar && letter.to === to;
      rows.rewrite(action.id, { letter, unfamiliar });
    }
    if (!allowance.take(action.id)) refuse('person_daily_limit');
    sending.begin(action.id);
  }

  function approveMany(id: string, payload: IManyPayload): void {
    const outcome = carryOut(ports, payload);
    rows.end(id, outcome.done > 0 ? 'done' : 'refused');
    receipt(manyReceipt(receiptsFor(ports.profile.get()).many, payload.does, outcome));
  }

  function decline(action: TAction): void {
    const { id, kind } = action;
    if (action.kind === 'letter' && action.payload.letter.to !== CHECK_ADDRESS)
      ports.usage.mail('letter', 'cancelled');
    rows.end(id, 'declined');
    receipt(receiptsFor(ports.profile.get())[kind].declined);
  }

  /** Whether this was decided already. Another letter is another decision, and what is over has none. */
  function isSame(action: TAction, approve: boolean, given: unknown): boolean {
    if (action.state === 'waiting' || action.state === 'expired') return false;
    if (approve === (action.state === 'declined')) return false;
    if (!approve || given === undefined || action.kind !== 'letter') return true;
    return JSON.stringify(checkLetter(given)) === JSON.stringify(action.payload.letter);
  }

  function decide(id: string, body: Record<string, unknown>): IActionView {
    const { approve, letter } = body;
    if (typeof approve !== 'boolean') refuse('invalid');
    return core.change(() => {
      const action = rows.get(id) ?? refuse('not_found');
      const now = core.now();
      if (action.state !== 'waiting' || action.expiresAt <= now)
        return isSame(action, approve === true, letter) ? view(action) : refuse('conflict');
      rows.decided(id, now);
      if (!approve) decline(action);
      else if (action.kind === 'letter') approveLetter(action, letter);
      else if (letter !== undefined) refuse('invalid');
      else approveMany(id, action.payload);
      ports.thread.refresh('action', id);
      return view(rows.get(id) ?? action);
    });
  }

  const feature = {
    name: 'actions',
    tables: [[...ACTION_TABLES, ALLOWANCE_TABLE]],
    routes: {
      'POST /actions/:id': ({ params, body }) => ({ action: decide(params[0] ?? '', body) }),
    },
    tools: [writeMail(port)],
    wakeAt: rows.nextAt,
    onWake() {
      core.change(() => {
        for (const action of rows.due(core.now())) {
          if (action.state === 'waiting') {
            rows.end(action.id, 'expired');
            ports.thread.refresh('action', action.id);
          } else if (action.kind === 'letter') {
            if (action.sending) sending.lost(action);
            else sending.begin(action.id);
          }
        }
      });
    },
    export: () => ({ actions: rows.all().map(view) }),
  } satisfies IFeature;
  return { port, feature };
}
