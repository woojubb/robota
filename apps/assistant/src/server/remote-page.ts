import type { TReadingSelection } from '../shared/remote-browser';
import { readingDate, readingURL, type IReadingDetails } from '../shared/requested-site';
import { fillDate, type IReadingMethods } from './reading-form';
import { pointIn } from '../shared/browser-point';
import {
  validBrowserCapture,
  type IBrowserCapture,
} from '@robota-sdk/agent-platform-robota/contract';
import {
  inspect,
  scroll,
  targets,
  type IAnchor,
  type TMove,
  type TObservation,
  type TProgress,
} from './remote-navigation';

interface IViewport {
  clientWidth: number;
  clientHeight: number;
  pageX: number;
  pageY: number;
  scale: number;
}
interface IMethods extends IReadingMethods {
  'Page.getLayoutMetrics': { cssVisualViewport: IViewport };
  'Page.captureScreenshot': { data: string };
  'Input.dispatchMouseEvent': unknown;
}
type TSend = <K extends keyof IMethods>(
  method: K,
  params?: Record<string, unknown>,
) => Promise<IMethods[K]>;
const lost = () => new Error('Remote browser unavailable');

function commands(socket: WebSocket): TSend {
  let seq = 0;
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const fail = () => {
        clear();
        reject(lost());
      };
      const timeout = setTimeout(fail, 4000);
      function clear() {
        clearTimeout(timeout);
        socket.removeEventListener('close', fail);
        socket.removeEventListener('error', fail);
        socket.removeEventListener('message', onMessage);
      }
      function onMessage(event: MessageEvent) {
        try {
          const raw = event.data;
          if (typeof raw !== 'string' && !(raw instanceof ArrayBuffer)) return fail();
          const reply = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
          if (reply.id !== id) return;
          if (reply.error || !reply.result) return fail();
          clear();
          resolve(reply.result);
        } catch {
          fail();
        }
      }
      socket.addEventListener('close', fail);
      socket.addEventListener('error', fail);
      socket.addEventListener('message', onMessage);
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch {
        fail();
      }
    });
}

interface IView extends Awaited<ReturnType<typeof state>> {
  scale: number;
  quality: number;
  capture: IBrowserCapture;
}

// Reject a new origin, document, viewport or scroll position even if the JPEG happens to match.
async function state(send: TSend, origin: string) {
  const {
    frameTree: { frame },
  } = await send('Page.getFrameTree');
  const url = new URL(frame.url);
  if (!frame.id || !frame.loaderId || url.protocol !== 'https:' || url.origin !== origin)
    throw lost();
  const { cssVisualViewport: v } = await send('Page.getLayoutMetrics');
  if (
    !v ||
    v.scale !== 1 ||
    ![v.clientWidth, v.clientHeight, v.pageX, v.pageY].every(Number.isFinite) ||
    v.clientWidth < 1 ||
    v.clientHeight < 1 ||
    v.clientWidth > 4096 ||
    v.clientHeight > 4096 ||
    v.pageX < 0 ||
    v.pageY < 0
  )
    throw lost();
  return {
    document: JSON.stringify([frame.id, frame.loaderId, frame.url, v]),
    viewport: v,
    frameId: frame.id,
    loaderId: frame.loaderId,
    url: frame.url,
  };
}

async function picture(send: TSend, origin: string, match?: IView): Promise<IView> {
  const current = await state(send, origin);
  if (match && match.document !== current.document) throw lost();
  const v = current.viewport;
  const max = Math.min(1, 960 / v.clientWidth, 720 / v.clientHeight);
  const options = match
    ? [[match.scale, match.quality]]
    : [
        [max, 60],
        [max * 0.67, 48],
        [max * 0.5, 35],
        [max * 0.33, 29],
        [max * 0.2, 26],
      ];
  for (const [scale, quality] of options) {
    const { data: jpeg } = await send('Page.captureScreenshot', {
      format: 'jpeg',
      quality,
      captureBeyondViewport: false,
      clip: { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale },
    });
    if (typeof jpeg !== 'string' || jpeg.length > 16_384) continue;
    for (const width of new Set([
      Math.floor(v.clientWidth * scale),
      Math.ceil(v.clientWidth * scale),
    ])) {
      for (const height of new Set([
        Math.floor(v.clientHeight * scale),
        Math.ceil(v.clientHeight * scale),
      ])) {
        const capture = { jpeg, width, height };
        if (!validBrowserCapture(capture)) continue;
        if ((await state(send, origin)).document !== current.document) throw lost();
        return { ...current, capture, scale, quality };
      }
    }
  }
  throw lost();
}

/** A confirmed pointer and a navigation under delegated control use disjoint, single-use frames.
 * The public API never accepts a raw session id, target id, pointer, keystroke or script. */
export function remotePage(
  binding: Pick<BrowserRun, 'connectSession'>,
  id: string,
  targetId: string,
  initial: URL,
) {
  const origin = initial.origin;
  let freshReading = initial.href === readingURL().href;
  let previous: (IView & { links?: IAnchor[] }) | undefined;
  let ended = false;
  async function connected<T>(task: (send: TSend) => Promise<T>): Promise<T> {
    if (ended) throw lost();
    try {
      const { webSocket } = await binding.connectSession(id, { targetId });
      const response = await webSocket.fetch('http://host', { headers: { Upgrade: 'websocket' } });
      const socket = response.webSocket;
      if (!socket) throw lost();
      socket.binaryType = 'arraybuffer';
      socket.accept();
      try {
        return await task(commands(socket));
      } finally {
        socket.close();
      }
    } catch {
      throw lost();
    }
  }
  return {
    close() {
      ended = true;
      previous = undefined;
    },
    async fillReadingDate(
      date: string,
      current: () => Promise<boolean>,
      active: () => boolean,
      details?: IReadingDetails,
    ): Promise<TReadingSelection> {
      if (ended || !freshReading) return 'manual';
      freshReading = false;
      try {
        if (readingDate(date) !== date || !active() || !(await current()) || ended || !active())
          return 'manual';
        return await connected((send) =>
          fillDate(send, date, current, () => !ended && active(), details),
        );
      } catch {
        // A transport failure cannot establish a selection.
        return 'unavailable';
      }
    },
    async snapshot() {
      freshReading = false;
      previous = undefined;
      const frame = await connected((send) => picture(send, origin));
      if (ended) throw lost();
      previous = frame;
      return frame.capture;
    },
    async observe(): Promise<TObservation> {
      freshReading = false;
      previous = undefined;
      return connected(async (send) => {
        const page = await state(send, origin);
        const before = await inspect(send, page);
        if (!before || ended) return { manual: true };
        const frame = await picture(send, origin);
        if (frame.document !== page.document || ended) throw lost();
        const after = await inspect(send, frame);
        if (!after) return { manual: true };
        if ((await state(send, origin)).document !== frame.document || ended) throw lost();
        const links = after.links.filter(({ x, y, href }) =>
          before.links.some((i) => i.href === href && i.x === x && i.y === y),
        );
        previous = { ...frame, links };
        return { capture: frame.capture, targets: targets(links, frame, frame.capture) };
      });
    },
    async advance(
      capture: IBrowserCapture,
      move: TMove,
      current: () => Promise<boolean>,
      active: () => boolean,
    ): Promise<TProgress> {
      const expected = previous;
      previous = undefined;
      if (
        !expected?.links ||
        expected.capture !== capture ||
        ended ||
        !(await current()) ||
        !active()
      )
        return 'stale';
      const anchor =
        move.action === 'click'
          ? expected.links[
              targets(expected.links, expected, capture).findIndex(
                ({ x, y }) => x === move.x && y === move.y,
              )
            ]
          : undefined;
      if (move.action === 'click' && !anchor) return 'manual';
      return connected(async (send) => {
        if (ended || !(await current()) || !active()) return 'stale';
        const fresh = await picture(send, origin, expected).catch(() => undefined);
        if (ended || !active()) return 'stale';
        if (!fresh || fresh.capture.jpeg !== capture.jpeg) {
          // No input has been sent. A resized viewer or new pixels can justify a
          // fresh decision, never another attempt with the old coordinates.
          const now = fresh ?? (await state(send, origin));
          const samePage =
            now.frameId === expected.frameId &&
            now.loaderId === expected.loaderId &&
            now.url === expected.url;
          if (samePage && (fresh || now.document !== expected.document) && !ended && active())
            return 'changed';
          return 'stale';
        }
        const live = await inspect(send, fresh);
        if (!live) return 'manual';
        if ((await state(send, origin)).document !== fresh.document || ended) return 'stale';
        if (!(await current()) || ended || !active()) return 'stale';
        if (move.action !== 'click')
          return (await scroll(send, live.executionContextId, move.action)) ? 'moved' : 'manual';
        // Navigate the pinned href directly so arbitrary listeners and form controls never get input.
        if (
          !anchor ||
          !live.links.some(
            ({ x, y, href }) => anchor.x === x && anchor.y === y && anchor.href === href,
          )
        )
          return 'stale';
        const nav = await send('Page.navigate', { frameId: fresh.frameId, url: anchor.href });
        if (nav.frameId !== fresh.frameId || nav.errorText || nav.isDownload || !nav.loaderId)
          throw lost();
        const destination = await state(send, origin);
        if (destination.frameId !== nav.frameId || destination.loaderId !== nav.loaderId)
          throw lost();
        // The navigation receipt identifies a committed loader. Wait for its DOM and
        // discard the result if another document took over before it became ready.
        await inspect(send, destination);
        if ((await state(send, origin)).loaderId !== nav.loaderId) throw lost();
        return 'moved';
      });
    },
    async click(
      capture: IBrowserCapture,
      point: { x: number; y: number },
      current: () => Promise<boolean>,
      active: () => boolean,
    ) {
      const expected = previous;
      previous = undefined;
      if (!expected || expected.links || expected.capture !== capture || !pointIn(point, capture))
        return false;
      if (ended || !(await current()) || !active()) return false;
      return connected(async (send) => {
        if (ended || !(await current()) || !active()) return false;
        // No directory round trip between the last frame check and pointer down. A live page
        // can still change after that observation. A click receipt never proves a site outcome.
        const fresh = await picture(send, origin, expected).catch(() => undefined);
        if (!fresh || fresh.capture.jpeg !== capture.jpeg || ended || !active()) return false;
        const mouse = {
          x: ((point.x + 0.5) / capture.width) * fresh.viewport.clientWidth,
          y: ((point.y + 0.5) / capture.height) * fresh.viewport.clientHeight,
          button: 'left',
          clickCount: 1,
        };
        await send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed', buttons: 1 });
        await send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased', buttons: 0 });
        return true;
      });
    },
  };
}
