import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';

/**
 * The stdin proxy handed to Ink's `render({ stdin })`.
 *
 * Ink tokenizes `ESC [ I` as a keypress and every `useInput` listener would receive `[I`, so the
 * composer would type it. The proxy sits in front of the real stdin, strips the two focus sequences
 * while mode 1004 is negotiated, reports focus and keystrokes, and forwards every other byte
 * unchanged — including a split escape sequence and a bracketed paste, which are Ink's to parse.
 */
const ESC = 0x1b;
const END_OF_TEXT = 0x03;
const FOCUS_IN = '\x1b[I';
const FOCUS_OUT = '\x1b[O';
// Enter's deferred submit and Ink's escape join are the two reads whose timing matters.
const START_HANDOVER_MAX_PAUSE_MS = 70;

interface IDeferredInput {
  readonly bytes: Buffer;
  readonly receivedAt: number;
  pace: boolean;
}

export interface IFocusInputFilterResult {
  /** The bytes Ink receives, byte-identical to the input apart from the stripped focus sequences. */
  readonly forwarded: Buffer;
  readonly focusIn: number;
  readonly focusOut: number;
}

/** Pure: split one chunk into focus events and the bytes that remain. */
export function filterFocusSequences(chunk: Buffer, negotiated: boolean): IFocusInputFilterResult {
  if (!negotiated || !chunk.includes(ESC)) return { forwarded: chunk, focusIn: 0, focusOut: 0 };
  const text = chunk.toString('latin1');
  let focusIn = 0;
  let focusOut = 0;
  let forwarded = '';
  let index = 0;
  while (index < text.length) {
    if (text.startsWith(FOCUS_IN, index)) {
      focusIn += 1;
      index += FOCUS_IN.length;
    } else if (text.startsWith(FOCUS_OUT, index)) {
      focusOut += 1;
      index += FOCUS_OUT.length;
    } else {
      forwarded += text[index];
      index += 1;
    }
  }
  return { forwarded: Buffer.from(forwarded, 'latin1'), focusIn, focusOut };
}

export interface IFocusReportingStdinHooks {
  /** Whether mode 1004 is currently negotiated; read per chunk so a handoff can flip it. */
  readonly negotiated: () => boolean;
  readonly onFocusIn: () => void;
  readonly onFocusOut: () => void;
  /** Any byte that was not a focus sequence. */
  readonly onKeystroke: () => void;
}

type TStdinDataListener = (chunk: Buffer | string) => void;

/** What ink 7.1.1 reads from the stream it is given (`App.js` input handling, `ink.js` kitty probe). */
type TInkStdinSurface = Pick<
  Readable,
  'read' | 'setEncoding' | 'unshift' | 'on' | 'addListener' | 'removeListener'
> & {
  readonly isTTY: boolean;
  // `tty.ReadStream` types these as returning itself; Ink discards the return value.
  setRawMode(mode: boolean): TInkStdinSurface;
  ref(): TInkStdinSurface;
  unref(): TInkStdinSurface;
};

/** The subset of the real stdin the proxy touches (what `process.stdin` provides). */
export interface IFocusReportingStdinSource {
  readonly isTTY?: boolean;
  on(event: 'data', listener: TStdinDataListener): void;
  off(event: 'data', listener: TStdinDataListener): void;
  setRawMode?: (mode: boolean) => void;
  ref?: () => void;
  unref?: () => void;
}

export class FocusReportingStdin extends Readable {
  /** Set while the terminal is handed over: whatever arrives then is not the composer's. */
  private held = false;

  /** One entry for every caller of {@link deferInput} that has not released yet. */
  private readonly waits = new Set<symbol>();

  /** Bytes read while a caller waited, or not handed over yet, in the order they were read. */
  private readonly deferred: IDeferredInput[] = [];

  /** Only the renderer's first start wait preserves the pauses between captured reads. */
  private startupWaitActive = false;
  private replayingStartup = false;
  private lastDelivery: { receivedAt: number; deliveredAt: number } | null = null;
  private handOverTimer: ReturnType<typeof setTimeout> | null = null;
  private replayTailTimer: ReturnType<typeof setTimeout> | null = null;

  /** Whether a {@link handOver} step is queued for a later turn of the event loop. */
  private handOverQueued = false;

  /** Keep separate source reads separate when several arrive in one JavaScript turn. */
  private liveReadInThisTurn = false;

  private readonly onData = (data: Buffer | string): void => {
    if (this.held) return;
    const chunk = typeof data === 'string' ? Buffer.from(data) : data;
    const result = filterFocusSequences(chunk, this.hooks.negotiated());
    for (let i = 0; i < result.focusOut; i += 1) this.hooks.onFocusOut();
    for (let i = 0; i < result.focusIn; i += 1) this.hooks.onFocusIn();
    if (result.forwarded.length === 0) return;
    this.hooks.onKeystroke();
    if (
      this.waits.size === 0 &&
      this.deferred.length === 0 &&
      !this.replayingStartup &&
      !this.liveReadInThisTurn
    ) {
      this.push(result.forwarded);
      this.liveReadInThisTurn = true;
      setImmediate(() => {
        this.liveReadInThisTurn = false;
        this.queueHandOver();
      });
      return;
    }
    this.deferred.push({
      bytes: result.forwarded,
      receivedAt: performance.now(),
      pace: this.startupWaitActive,
    });
    if (this.replayTailTimer !== null) {
      clearTimeout(this.replayTailTimer);
      this.replayTailTimer = null;
    }
    // A person who interrupts must be heard even if what the keys wait for never comes.
    if (result.forwarded.includes(END_OF_TEXT)) {
      this.waits.clear();
      this.startupWaitActive = false;
      this.replayingStartup = false;
      this.lastDelivery = null;
      for (const entry of this.deferred) entry.pace = false;
      if (this.handOverTimer !== null) {
        clearTimeout(this.handOverTimer);
        this.handOverTimer = null;
        this.handOverQueued = false;
      }
    }
    this.queueHandOver();
  };

  private queueHandOver(): void {
    if (
      this.handOverQueued ||
      this.liveReadInThisTurn ||
      this.held ||
      this.waits.size > 0 ||
      this.deferred.length === 0
    )
      return;
    this.handOverQueued = true;
    const next = this.deferred[0]!;
    const previous = this.lastDelivery;
    const pause =
      this.replayingStartup && previous !== null
        ? Math.min(START_HANDOVER_MAX_PAUSE_MS, Math.max(0, next.receivedAt - previous.receivedAt))
        : 0;
    const remaining = previous === null ? 0 : pause - (performance.now() - previous.deliveredAt);
    if (remaining <= 0) {
      setImmediate(this.handOver);
    } else {
      this.handOverTimer = setTimeout(this.handOver, remaining);
      this.handOverTimer.unref();
    }
  }

  /**
   * One chunk per turn of the event loop, with the start wait's captured pauses where they matter,
   * so Ink reads each as the separate keystroke it was. Nothing is delivered while a caller waits
   * or the terminal is handed over.
   */
  private readonly handOver = (): void => {
    this.handOverQueued = false;
    this.handOverTimer = null;
    if (this.held || this.waits.size > 0) return;
    const next = this.deferred.shift();
    if (next === undefined) return;
    this.push(next.bytes);
    if (next.pace || this.replayingStartup) {
      this.replayingStartup = true;
      this.lastDelivery = { receivedAt: next.receivedAt, deliveredAt: performance.now() };
      if (this.deferred.length === 0) {
        this.replayTailTimer = setTimeout(() => {
          this.replayTailTimer = null;
          this.replayingStartup = false;
          this.lastDelivery = null;
        }, START_HANDOVER_MAX_PAUSE_MS);
        this.replayTailTimer.unref();
      }
    }
    this.queueHandOver();
  };

  constructor(
    private readonly source: IFocusReportingStdinSource,
    private readonly hooks: IFocusReportingStdinHooks,
  ) {
    super({ read() {} });
    source.on('data', this.onData);
  }

  get isTTY(): boolean {
    return this.source.isTTY === true;
  }

  setRawMode(mode: boolean): this {
    this.source.setRawMode?.(mode);
    return this;
  }

  ref(): this {
    this.source.ref?.();
    return this;
  }

  unref(): this {
    this.source.unref?.();
    return this;
  }

  /**
   * Ink declares `stdin?: NodeJS.ReadStream` (a `tty.ReadStream`, which cannot be constructed
   * without an fd) but touches only the members named in `TInkStdinSurface` — verified against ink
   * 7.1.1's App and Ink classes. Assigning `this` to that surface is a typed check that every one of
   * them exists here; the final narrowing is from the surface Ink reads to the type it declares.
   */
  asInkStdin(): NodeJS.ReadStream {
    const surface: TInkStdinSurface = this;
    return surface as NodeJS.ReadStream;
  }

  /**
   * Keep what is typed until the returned release is called. Ink hands each key to whoever is
   * listening at the moment it reads it, so a key read while the listeners of the frame on screen are
   * not attached yet reaches the wrong ones, or no one. Any number of callers may wait at once; when
   * the last has released, the kept bytes are handed to Ink in order, one chunk per turn and starting
   * on a later turn, so a release and a new wait inside one commit let nothing through. The renderer
   * opts into preserving pauses during its start wait, when a held Enter or Esc could otherwise join
   * later typing. A release is idempotent.
   */
  deferInput(options: { preservePauses?: boolean } = {}): () => void {
    const wait = Symbol('wait');
    this.waits.add(wait);
    if (options.preservePauses) this.startupWaitActive = true;
    return () => {
      if (this.waits.delete(wait)) {
        if (options.preservePauses) this.startupWaitActive = false;
        this.queueHandOver();
      }
    };
  }

  /**
   * Drop every byte until {@link release}. While the terminal is handed over, stdin belongs to whoever
   * has the terminal: a child the person started, or the passphrase prompt, which on Windows reads the
   * console through this same stream. A byte forwarded then would reach the composer, and from it
   * prompt history and the model, once the TUI takes the terminal back.
   */
  hold(): void {
    this.held = true;
  }

  /** Forward again after {@link hold}. */
  release(): void {
    this.held = false;
    this.queueHandOver();
  }

  /** Detach from the underlying stdin; the proxy emits nothing afterwards. */
  detach(): void {
    this.source.off('data', this.onData);
    if (this.handOverTimer !== null) clearTimeout(this.handOverTimer);
    if (this.replayTailTimer !== null) clearTimeout(this.replayTailTimer);
  }
}
