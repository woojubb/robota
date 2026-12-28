/** The controller keeps a reviewed live-session frame and proposal only in memory. Only the initiating tab
 * can share one reviewed frame or confirm the point proposed for that exact frame. */
import {
  validBrowserCapture,
  type IBrowserCapture,
} from '@robota-sdk/agent-platform-robota/contract';
import { bounded, codePoints } from '@robota-sdk/service-kit';

import { pointIn } from '../../shared/browser-point';
import type { TRemoteAnswer, TRemoteRequest } from '../../shared/remote-browser';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';
import type { IHost } from '../person/ports';
import type { IRemoteBrowser } from '../remote-browser';
import { askScreen } from '../screen-model';

const ASKS_PER_SESSION = 3;
const ASKS_PER_DAY = 6;
const INSTRUCTION_CHARS = 500;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

type TAction = Extract<TRemoteRequest, { action: 'snapshot' | 'assist' | 'click' }>;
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
  const frame = body['frame'];
  if (typeof frame !== 'string' || !UUID.test(frame)) return refuse('invalid');
  if (action === 'click' && size === 3) return { action, control, frame };
  const raw = body['instruction'];
  if (
    action !== 'assist' ||
    size !== 4 ||
    typeof raw !== 'string' ||
    codePoints(raw) > INSTRUCTION_CHARS
  )
    return refuse('invalid');
  const instruction = bounded(raw, INSTRUCTION_CHARS, { multiline: true }) ?? refuse('invalid');
  return { action, control, frame, instruction };
}

interface ILease {
  provider: string;
  session: string;
  control: string;
  held(): boolean;
  revoke(): void;
}

export function createScreen(core: ICore, host: IHost, browser: IRemoteBrowser, lease: ILease) {
  let frame: IFrame | undefined;
  let running: symbol | undefined;
  let asks = 0;
  let ended = false;

  async function act(request: TAction, session: string): Promise<TRemoteAnswer> {
    if (ended || session !== lease.session || request.control !== lease.control || !lease.held())
      return { status: 'closed' };
    if (running) return { status: 'busy' };
    const before = frame;
    if (
      request.action !== 'snapshot' &&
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
      if (request.action === 'snapshot') {
        const capture = await browser.snapshot(lease.provider);
        if (!validBrowserCapture(capture)) return { status: 'unavailable' };
        if (!(await current()) || !active()) return { status: 'closed' };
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

      if (asks >= ASKS_PER_SESSION || !core.takeToday('remoteScreenRequests', ASKS_PER_DAY))
        return { status: 'limit' };
      asks++;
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
      frame = undefined;
    },
  };
}
