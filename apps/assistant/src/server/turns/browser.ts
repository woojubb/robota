/** The views of the current question and its most recent answer, scoped to one person in memory. */
import {
  AGENT_RUN,
  BROWSER_CLICK,
  BROWSER_FOLLOW,
  BROWSER_OPEN,
  BROWSER_SCROLL,
  BROWSER_SEARCH,
  MAX_WEB_PAGES,
  browserAddress,
  stepsOf,
  validBrowserCapture,
  type IAgentRunRequest,
  type TAgentRun,
} from '@robota-sdk/agent-platform-robota/contract';
import { cut, oneLine, visible } from '@robota-sdk/service-kit';

import type { IBrowserFrame, IBrowserPreview, IChanges } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IHost, IPorts } from '../person/ports';
import type { ITurn, TStore } from './store';

const KEPT_MS = 5 * 60_000;

function actionOf(name: string): IBrowserFrame['action'] | undefined {
  if (name === BROWSER_CLICK) return 'click';
  if (name === BROWSER_OPEN) return 'open';
  if (name === BROWSER_FOLLOW) return 'follow';
  if (name === BROWSER_SCROLL) return 'scroll';
  if (name === BROWSER_SEARCH) return 'search';
  return undefined;
}

export const isBrowserTool = (name: string): boolean => actionOf(name) !== undefined;

/** The step output is untrusted text for the model. Only paired, native results can supply pixels. */
function framesOf(run: TAgentRun, web: NonNullable<IAgentRunRequest['web']>): IBrowserFrame[] {
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  const frames: IBrowserFrame[] = [];
  const max = Math.min(web.pages ?? MAX_WEB_PAGES, MAX_WEB_PAGES);
  for (const step of stepsOf(run)) {
    if (frames.length >= max) break;
    if (step.type === 'message' || !step.id) continue;
    if (step.type === 'tool_call') {
      calls.set(step.id, {
        name: step.server === undefined && !calls.has(step.id) ? step.name : '',
        args: step.arguments,
      });
      continue;
    }
    const called = calls.get(step.id);
    calls.delete(step.id);
    const action = actionOf(step.name);
    if (
      !action ||
      called?.name !== step.name ||
      step.server !== undefined ||
      (step.isError !== undefined && step.isError !== false) ||
      !Array.isArray(step.sources) ||
      step.sources.length !== 1
    )
      continue;
    const source = step.sources[0];
    if (typeof source?.url !== 'string' || typeof source.title !== 'string') continue;
    const url = browserAddress(source.url, web.withhold);
    if (!url || !validBrowserCapture(step.capture)) continue;
    if (action === 'click') {
      const previous = frames.at(-1);
      if (
        !web.browserVision ||
        !previous?.url ||
        new URL(previous.url).origin !== url.origin ||
        !called.args ||
        Object.keys(called.args).length !== 2
      )
        continue;
      const { x, y } = called.args;
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x >= previous.capture.width ||
        y >= previous.capture.height
      )
        continue;
      previous.clicked = { x, y };
    }
    frames.push({
      action,
      site: url.hostname,
      url: url.href,
      title: cut(oneLine(visible(source.title)), 160),
      capture: step.capture,
    });
  }
  return frames;
}

interface IHeld {
  run: string;
  endUser: string;
  preview: IBrowserPreview;
}

export function createPreviews(core: ICore, host: IHost, store: TStore, ports: IPorts) {
  let active: IHeld | undefined;
  let completed: IHeld | undefined;
  // Polls replay all steps. Frames discarded at sign-out must not reappear on the next poll.
  let cursor: { run: string; count: number; person: string } | undefined;

  function current(held: IHeld | undefined, now: number): IHeld | undefined {
    if (!held || held.preview.expiresAt <= now) return undefined;
    if (held.preview.person !== host.person() || held.endUser !== host.endUser()) return undefined;
    const turn = store.byId(held.preview.turn);
    if (turn?.run !== held.run) return undefined;
    if (held === active) return turn.state === 'sent' ? held : undefined;
    if (turn.state !== 'done') return undefined;
    // The answer can also disappear through a memory deletion.
    return ports.thread
      .ofTurns([turn.id])
      .some(({ who, cause }) => who === 'assistant' && cause === 'answer')
      ? held
      : undefined;
  }

  function clear() {
    active = undefined;
    completed = undefined;
  }

  return {
    clear,
    observe(turn: ITurn, run: TAgentRun): boolean {
      if (
        turn.lane !== 'asked' ||
        turn.state !== 'sent' ||
        turn.run !== run.id ||
        !run.steps?.length ||
        !store.still(turn)
      )
        return false;
      // An object restart can replay the whole run. Keep the same deadline across restarts.
      const now = core.now();
      const expiresAt = turn.composedAt + KEPT_MS;
      if (now >= expiresAt) return false;
      const person = host.person();
      if (cursor?.run === run.id && cursor.person !== person) return false;
      const endUser = host.endUser();
      if (!person || !endUser || run.endUserId !== endUser || run.capability !== AGENT_RUN)
        return false;
      let web: IAgentRunRequest['web'];
      try {
        const body = JSON.parse(turn.request) as { endUserId?: string; request?: IAgentRunRequest };
        if (body.endUserId !== endUser) return false;
        web = body.request?.web;
      } catch {
        return false;
      }
      if (web?.browser !== true) return false;
      const frames = framesOf(run, web);
      const before = cursor?.run === run.id ? cursor.count : 0;
      if (frames.length <= before) return false;
      cursor = { run: run.id, count: frames.length, person };
      const prior = current(active, now);
      const previous = prior?.run === run.id ? prior.preview : undefined;
      active = {
        run: run.id,
        endUser,
        preview: {
          person,
          turn: turn.id,
          expiresAt,
          // A newly arrived click also annotates its source frame. Never restore discarded frames.
          frames: frames.slice(before - (previous?.frames.length ?? 0)),
        },
      };
      return true;
    },
    end(turn: ITurn, succeeded: boolean) {
      if (turn.lane !== 'asked') return;
      if (succeeded) completed = active?.run === turn.run ? active : undefined;
      active = undefined;
      cursor = undefined;
    },
    prune() {
      completed = current(completed, core.now());
    },
    view(): Pick<IChanges, 'browser'> {
      const now = core.now();
      active = current(active, now);
      completed = current(completed, now);
      const browser = [active, completed].flatMap((one) => {
        if (!one) return [];
        const { expiresAt, ...view } = one.preview;
        return [{ ...view, remainingMs: expiresAt - now }];
      });
      return browser.length ? { browser } : {};
    },
    wakeAt(): number | undefined {
      const next = Math.min(
        active?.preview.expiresAt ?? Infinity,
        completed?.preview.expiresAt ?? Infinity,
      );
      return Number.isFinite(next) ? next : undefined;
    },
    expire(now: number) {
      if (
        (active && active.preview.expiresAt <= now) ||
        (completed && completed.preview.expiresAt <= now)
      )
        core.change(() => {
          active = current(active, now);
          completed = current(completed, now);
        });
    },
  };
}

export type TPreviews = ReturnType<typeof createPreviews>;
