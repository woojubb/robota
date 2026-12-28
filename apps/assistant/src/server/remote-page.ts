import { pointIn } from '../shared/browser-point';
import {
  validBrowserCapture,
  type IBrowserCapture,
} from '@robota-sdk/agent-platform-robota/contract';

interface IViewport {
  clientWidth: number;
  clientHeight: number;
  pageX: number;
  pageY: number;
  scale: number;
}
interface IMethods {
  'Page.getFrameTree': { frameTree: { frame: { id: string; loaderId: string; url: string } } };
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

interface IView {
  document: string;
  viewport: IViewport;
  scale: number;
  quality: number;
  capture: IBrowserCapture;
}

// Reject a new origin, document, viewport or scroll position even if the JPEG happens to match.
async function state(send: TSend, origin: string) {
  const {
    frameTree: { frame },
  } = await send('Page.getFrameTree');
  if (!frame.id || !frame.loaderId || new URL(frame.url).origin !== origin) throw lost();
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
  return { document: JSON.stringify([frame.id, frame.loaderId, frame.url, v]), viewport: v };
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

/** Attach only during a user-requested observation or a confirmed pointer action. The public API
 * never accepts a raw session id, target id, pointer, keystroke or script. */
export function remotePage(
  binding: Pick<BrowserRun, 'connectSession'>,
  id: string,
  targetId: string,
  origin: string,
) {
  let previous: IView | undefined;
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
    async snapshot() {
      previous = undefined;
      const frame = await connected((send) => picture(send, origin));
      if (ended) throw lost();
      previous = frame;
      return frame.capture;
    },
    async click(
      capture: IBrowserCapture,
      point: { x: number; y: number },
      current: () => Promise<boolean>,
      active: () => boolean,
    ) {
      const expected = previous;
      previous = undefined;
      if (!expected || expected.capture !== capture || !pointIn(point, capture)) return false;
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
