import type { IBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';
import { checkedAddress } from './browser-destination';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const REMOTE_STARTS_PER_DAY = 12;
export const REMOTE_MS = 150_000;
export type TRemoteRequest =
  | {
      action: 'start';
      url: string;
      control: string;
      network?: 'web';
      readingAt?: number;
      readingId?: string;
      readingGender?: 'male' | 'female';
    }
  | { action: 'snapshot'; control: string }
  | {
      action: 'interpret';
      control: string;
      ticket: string;
      focus: 'love' | 'daily';
      locale: 'ko' | 'en';
    }
  | { action: 'assist'; control: string; frame: string; instruction: string }
  | { action: 'click'; control: string; frame: string }
  | { action: 'auto'; control: string; run: string; instruction: string }
  | { action: 'step'; control: string; run: string; ticket: string }
  | { action: 'pause'; control: string; run: string }
  | { action: 'stop'; control: string };
/** Coarse picker outcomes only. The live page, chosen value and browser diagnostics stay private. */
const SELECTIONS = [
  'filled',
  'manual',
  'loading',
  'changed',
  'unconfirmed',
  'unavailable',
] as const;
export type TReadingSelection = (typeof SELECTIONS)[number];
export function readingSelection(value: unknown): TReadingSelection {
  return SELECTIONS.find((choice) => choice === value) ?? 'manual';
}

export type TRemoteAnswer =
  | { status: 'open'; viewer: string; remainingMs: number; prefill?: TReadingSelection }
  | { status: 'captured'; frame: string; capture: IBrowserCapture }
  | { status: 'advised'; text: string; point?: { x: number; y: number } }
  | { status: 'interpreted'; text: string }
  | { status: 'noResult' }
  | { status: 'clicked' }
  | { status: 'refreshing'; ticket: string }
  | { status: 'progress'; ticket: string; text: string }
  | { status: 'done'; text: string }
  | { status: 'manual'; text?: string }
  | { status: 'paused' }
  | { status: 'limit'; scope?: 'person' | 'service' }
  | { status: 'unavailable'; reason?: 'incomplete' | 'rejected' | 'model' }
  | { status: 'stale' | 'closed' | 'busy' };

/** Accept the reviewed web address only. Payments and control-plane hosts stay local. */
export function remoteAddress(raw: unknown): URL | undefined {
  if (typeof raw !== 'string') return;
  const url = checkedAddress(raw);
  if (!url || /(?:^|\.)(?:browser\.run|robota\.io|localhost|invalid|onion)$/iu.test(url.hostname))
    return;
  if (/(?:^|[./])(?:check[-_]?out|pay(?:ments?)?)(?:[./]|$)/iu.test(url.hostname + url.pathname))
    return;
  return url;
}

/** Both the outer viewer and the nested transport must name the dedicated viewer origin.
 * A browser-wide debugger, arbitrary iframe or second session is never an acceptable result. */
export function viewerUrl(raw: unknown, session?: string, target?: string): string | undefined {
  if (
    typeof raw !== 'string' ||
    raw.length > 8192 ||
    !raw.startsWith('https://live.browser.run/ui/') ||
    /[#\\\s]/u.test(raw)
  )
    return;
  const url = new URL(raw);
  if (!/^\/ui\/[a-z-]+$/u.test(url.pathname)) return;
  const endpoints = url.searchParams.getAll('wss');
  if (endpoints.length !== 1 || url.searchParams.has('ws')) return;
  const parts =
    /^live\.browser\.run\/api\/devtools\/browser\/([a-z0-9_-]+)\/page\/([a-z0-9_-]+)\?jwt=([a-z0-9._-]+)$/iu.exec(
      endpoints[0] ?? '',
    );
  if (!parts || (session && session !== parts[1]) || (target && target !== parts[2])) return;
  return raw;
}
