/** Keep one tab under a single controller. Both one-frame advice and an explicitly started
 * task lose their authority on stop, logout or loss of the in-memory lease. */
import {
  validBrowserCapture,
  type IBrowserCapture,
} from '@robota-sdk/agent-platform-robota/contract';
import { bounded, codePoints } from '@robota-sdk/service-kit';

import { pointIn } from '../../shared/browser-point';
import { UUID, type TRemoteAnswer, type TRemoteRequest } from '../../shared/remote-browser';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';
import type { IHost } from '../person/ports';
import type { IRemoteBrowser } from '../remote-browser';
import { askScreen } from '../screen-model';

import { automatic, ASKS_PER_DAY } from './automatic';
import { interpretScreen } from './interpret';

const MANUAL_ASKS_PER_SESSION = 3;
const INSTRUCTION_CHARS = 500;
type TAction = Exclude<TRemoteRequest, { action: 'start' | 'stop' }>;
type TPoint = { x: number; y: number };
interface IFrame {
  id: string;
  capture: IBrowserCapture;
  point?: TPoint;
}

export function screenAction(body: Record<string, unknown>, control: string): TAction {
  const size = Object.keys(body).length;
  const action = body['action'];
  if (action === 'snapshot' && size === 2) return { action, control };
  if (action === 'interpret') {
    const ticket = body['ticket'];
    const focus = body['focus'];
    const locale = body['locale'];
    if (
      size !== 5 ||
      typeof ticket !== 'string' ||
      !UUID.test(ticket) ||
      (focus !== 'love' && focus !== 'daily') ||
      (locale !== 'ko' && locale !== 'en')
    )
      return refuse('invalid');
    return { action, control, focus, locale, ticket };
  }
  if (action === 'auto' || action === 'pause' || action === 'step') {
    const run = body['run'];
    if (typeof run !== 'string' || !UUID.test(run)) return refuse('invalid');
    if (action === 'pause' && size === 3) return { action, control, run };
    if (action === 'auto' && size === 4)
      return { action, control, run, instruction: taskText(body['instruction']) };
    const ticket = body['ticket'];
    if (action === 'step' && size === 4 && typeof ticket === 'string' && UUID.test(ticket))
      return { action, control, run, ticket };
    return refuse('invalid');
  }
  const frame = body['frame'];
  if (typeof frame !== 'string' || !UUID.test(frame)) return refuse('invalid');
  if (action === 'click' && size === 3) return { action, control, frame };
  if (action !== 'assist' || size !== 4) return refuse('invalid');
  return { action, control, frame, instruction: taskText(body['instruction']) };
}

function taskText(raw: unknown): string {
  if (typeof raw !== 'string' || codePoints(raw) > INSTRUCTION_CHARS) return refuse('invalid');
  return bounded(raw, INSTRUCTION_CHARS, { multiline: true }) ?? refuse('invalid');
}

interface ILease {
  reading: boolean;
  provider: string;
  session: string;
  control: string;
  held(): boolean;
  revoke(): void;
}

export function createScreen(core: ICore, host: IHost, browser: IRemoteBrowser, lease: ILease) {
  let frame: IFrame | undefined;
  let running: symbol | undefined;
  const readings = new Set<string>();
  let asks = 0;
  let ended = false;

  const held = () => !ended && lease.held();
  const auto = automatic(core, host, browser, {
    provider: lease.provider,
    held,
    revoke: lease.revoke,
    current: async () => {
      const signed = await host.sessionCurrent?.(lease.session);
      if (!signed && held()) lease.revoke();
      return !!signed && held();
    },
  });

  function takeQuestion(): boolean {
    if (!core.takeToday('remoteScreenRequests', ASKS_PER_DAY)) return false;
    asks++;
    return true;
  }

  async function act(request: TAction, session: string): Promise<TRemoteAnswer> {
    if (ended || session !== lease.session || request.control !== lease.control || !lease.held())
      return { status: 'closed' };
    if (request.action === 'interpret') {
      if (!lease.reading) return { status: 'closed' };
      // Retain even unsuccessful attempts until the tab closes. A replay could see a new page.
      if (readings.has(request.ticket)) return { status: 'stale' };
      if (readings.size >= 128) return { status: 'limit' };
      readings.add(request.ticket);
    }
    if ('run' in request) {
      if (request.action === 'pause') return auto.act(request);
      if (running) return { status: 'busy' };
      if (request.action === 'auto') frame = undefined;
      return auto.act(request);
    }
    if (running || auto.busy()) return { status: 'busy' };
    const before = frame;
    if (
      'frame' in request &&
      (!before || before.id !== request.frame || (request.action === 'click') !== !!before.point)
    )
      return { status: 'stale' };

    const attempt = Symbol();
    running = attempt;
    // Consume an approval before any await. Neither a lost response nor a model error
    // authorizes replay. Taking another snapshot replaces every earlier approval.
    frame = undefined;
    const active = () => !ended && running === attempt && lease.held();
    async function current(): Promise<boolean> {
      if (!active()) return false;
      const signed = await host.sessionCurrent?.(session);
      if (!active()) return false;
      if (!signed) {
        lease.revoke();
        return false;
      }
      return true;
    }
    try {
      if (!(await current()) || !active()) return { status: 'closed' };
      // Avoid taking a private frame for a question we cannot answer. Reserve the day
      // only once a valid frame is ready, since capture can fail or outlive the login.
      if (
        (request.action === 'assist' || request.action === 'interpret') &&
        (asks >= MANUAL_ASKS_PER_SESSION || core.today('remoteScreenRequests') >= ASKS_PER_DAY)
      )
        return { status: 'limit' };
      if (request.action === 'snapshot' || request.action === 'interpret') {
        const capture = await browser.snapshot(lease.provider);
        if (!validBrowserCapture(capture)) return { status: 'unavailable' };
        if (!(await current()) || !active()) return { status: 'closed' };
        if (request.action === 'interpret') {
          if (!takeQuestion()) return { status: 'limit' };
          const answer = await interpretScreen(core, host, capture, request, current);
          if (!(await current()) || !active()) return { status: 'closed' };
          return answer;
        }
        const id = crypto.randomUUID();
        frame = { id, capture };
        return { status: 'captured', frame: id, capture: { ...capture } };
      }
      if (!before) return { status: 'stale' };
      if (request.action === 'click') {
        if (!before.point) return { status: 'stale' };
        const clicked = await browser.click(
          lease.provider,
          before.capture,
          before.point,
          current,
          active,
        );
        if (!(await current()) || !active()) return { status: 'closed' };
        return { status: clicked ? 'clicked' : 'stale' };
      }

      if (!takeQuestion()) return { status: 'limit' };
      const advice = await askScreen(core, host, before.capture, request.instruction, current);
      if (!(await current()) || !active()) return { status: 'closed' };
      if (advice.status !== 'advised') return { status: advice.status };
      const { point, text } = advice;
      if (!pointIn(point, before.capture)) return { status: 'advised', text };
      frame = { ...before, point: { x: point.x, y: point.y } };
      return { status: 'advised', text, point: { x: point.x, y: point.y } };
    } catch {
      // Never expose upstream exceptions. They may include page or model input.
      return { status: 'unavailable' };
    } finally {
      running = undefined;
    }
  }
  return {
    act,
    clear() {
      ended = true;
      auto.clear();
      frame = undefined;
    },
  };
}
