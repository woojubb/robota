import {
  checkedBrowserTargets,
  validBrowserCapture,
} from '@robota-sdk/agent-platform-robota/contract';
import type { TRemoteAnswer, TRemoteRequest } from '../../shared/remote-browser';
import type { ICore } from '../person/core';
import type { IHost } from '../person/ports';
import type { IRemoteBrowser } from '../remote-browser';
import { screenReply } from '../screen-model';
import type { TMove } from '../remote-navigation';
import { decide, directions } from './decision';

export const ASKS_PER_DAY = 12;
type TRequest = Extract<TRemoteRequest, { run: string }>;
interface ITask {
  run: string;
  instruction: string;
  ticket?: string;
  previous?: { jpeg: string; move: TMove };
  refreshed?: boolean;
  cancelled?: boolean;
  pending?: Promise<unknown>;
}

/** One browser step per request. No timers, background agent or resumable credentials. */
export function automatic(
  core: ICore,
  host: IHost,
  browser: IRemoteBrowser,
  access: { provider: string; held(): boolean; current(): Promise<boolean>; revoke(): void },
) {
  const { provider, held, current, revoke } = access;
  let task: ITask | undefined;
  // Includes early cancellations. At capacity refuse new starts rather than evict a fence.
  const used = new Set<string>();
  function remember(run: string) {
    if (used.size < 128) used.add(run);
  }

  async function pause(run: string): Promise<TRemoteAnswer> {
    remember(run);
    const job = task;
    if (job && job.run !== run) return { status: 'busy' };
    if (job) {
      job.cancelled = true;
      // A model reply may arrive later but it can no longer move this tab. Wait only
      // for the browser itself so a dispatched move cannot race a person's input.
      if (job.pending) await job.pending.catch(() => undefined);
      if (task === job) task = undefined;
    }
    if (!held()) return { status: 'closed' };
    return { status: task ? 'busy' : 'paused' };
  }

  async function perform(job: ITask): Promise<TRemoteAnswer> {
    const active = () => task === job && !job.cancelled && held();
    const valid = async () => active() && (await current()) && active();
    if (!browser.observe || !browser.advance) return { status: 'unavailable' };
    if (!(await valid()) || !active()) return { status: 'closed' };
    const view = await (job.pending = browser.observe(provider));
    job.pending = undefined;
    if (!(await valid()) || !active()) return { status: 'closed' };
    if ('manual' in view) return { status: 'manual' };
    const { capture } = view;
    if (!validBrowserCapture(capture)) return { status: 'unavailable' };
    const targets = checkedBrowserTargets(view.targets, capture);
    if (!core.takeToday('remoteScreenRequests', ASKS_PER_DAY)) return { status: 'limit' };
    const reply = await screenReply(
      core,
      host,
      capture,
      job.instruction,
      valid,
      directions(capture, targets, job.previous?.move),
    );
    if (!(await valid()) || !active()) return { status: 'closed' };
    if (typeof reply !== 'string') return reply;
    const choice = decide(reply, targets);
    if (choice.status !== 'move') return choice;
    const { move, text } = choice;
    if (
      job.previous?.jpeg === capture.jpeg &&
      JSON.stringify(move) === JSON.stringify(job.previous.move)
    )
      return { status: 'manual' };
    // Leave room for an observation of the result. Never spend the final frame on a blind move.
    if (core.today('remoteScreenRequests') >= ASKS_PER_DAY) return { status: 'limit' };
    // A lost browser response may mean a navigation is still committing. Retire the
    // tab before reporting an interruption or allowing anyone to type in it.
    const result = await (job.pending = browser
      .advance(provider, capture, move, valid, active)
      .catch(() => {
        if (held()) revoke();
        return undefined;
      }));
    job.pending = undefined;
    if (!(await valid()) || !active()) return { status: 'closed' };
    if (!result) return { status: 'closed' };
    if (result === 'changed') {
      if (job.refreshed) return { status: 'manual' };
      job.refreshed = true;
      job.ticket = crypto.randomUUID();
      return { status: 'refreshing', ticket: job.ticket };
    }
    if (result !== 'moved') return { status: result };
    job.previous = { jpeg: capture.jpeg, move };
    job.ticket = crypto.randomUUID();
    return { status: 'progress', ticket: job.ticket, text };
  }

  async function act(request: TRequest): Promise<TRemoteAnswer> {
    if (request.action === 'pause') return pause(request.run);
    if (request.action === 'auto') {
      if (used.has(request.run) || used.size >= 128) return { status: 'stale' };
      remember(request.run);
      if (task) return { status: 'busy' };
      task = { run: request.run, instruction: request.instruction };
    } else if (
      !task ||
      task.cancelled ||
      task.run !== request.run ||
      task.ticket !== request.ticket
    )
      return { status: 'stale' };
    const job = task;
    job.ticket = undefined;
    try {
      return await perform(job);
    } catch {
      return { status: 'unavailable' };
    } finally {
      if (task === job && !job.ticket && !job.cancelled) task = undefined;
    }
  }
  return {
    act,
    busy: () => !!task,
    clear: () => {
      task = undefined;
    },
  };
}
