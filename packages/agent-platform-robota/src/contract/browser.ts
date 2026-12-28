import { pageAddress } from './page-address.js';
import { privateKindIn } from './withheld-words.js';
import { MAX_BROWSER_JPEG_CHARS, type IBrowserCapture } from './agent-run.js';

const SENSITIVE_FIELD =
  /auth|credential|token|secret|password|passwd|session|signature|api[-_]?key|(?:^|[-_])(?:code|key|sid|jwt|sig|otp|ticket|action|nonce|state|expires?)(?:$|[-_])/i;
const UNSAFE_PATH =
  /(?:^|[/.;?&=_-])(?:sign[-_]?(?:out|in|up)|log[-_]?(?:out|in)|delete|remove|confirm|revoke|unsubscribe|check[-_]?out|pay(?:ments?)?|purchase|forms?|submit|reset|activate|invite|auth(?:orize)?|callback|credentials?|passwords?|passwd|otp|token|session|secret|oauth2?)(?:$|[/.;?&=_-])/i;
const OPAQUE = /[a-z0-9]{32,}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i;

/** Address policy shared with the renderer. The host must still check DNS and every network hop. */
export function browserAddress(text: string, withhold: readonly string[] = []): URL | undefined {
  if (
    typeof text !== 'string' ||
    text.length > 1024 ||
    !/^https:\/\/[^/?#\\]+/i.test(text) ||
    /^https:\/\/[^/?#]*@/i.test(text) ||
    /[#\\\s]/u.test(text)
  )
    return undefined;
  const url = pageAddress(text);
  if (!url || url.href.length > 1024) return undefined;
  // Reject ambiguous encoding instead of checking one spelling and sending another.
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.href.replace(/\+/g, ' '));
  } catch {
    return undefined;
  }
  if (/%[0-9a-f]{2}|\p{Cc}/iu.test(decoded) || UNSAFE_PATH.test(decoded) || OPAQUE.test(decoded))
    return undefined;
  for (const [key] of url.searchParams) if (SENSITIVE_FIELD.test(key)) return undefined;
  if (privateKindIn(decoded, withhold)) return undefined;
  return url;
}

/** A hit-tested control in the displayed JPEG, with its origin at the upper left. */
export interface IBrowserTarget {
  x: number;
  y: number;
  kind: 'button' | 'link';
}

/** A malformed or ambiguous target set leaves the observation view-only. */
export function checkedBrowserTargets(value: unknown, capture: IBrowserCapture): IBrowserTarget[] {
  if (
    !Array.isArray(value) ||
    value.length > 24 ||
    !Number.isInteger(capture.width) ||
    !Number.isInteger(capture.height)
  )
    return [];
  const targets: IBrowserTarget[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const fields = Object.keys(item);
    if (
      fields.length !== 3 ||
      fields.some((name) => name !== 'x' && name !== 'y' && name !== 'kind')
    )
      return [];
    const { x, y, kind } = item as IBrowserTarget;
    if (
      !Number.isInteger(x) ||
      x < 0 ||
      x >= capture.width ||
      !Number.isInteger(y) ||
      y < 0 ||
      y >= capture.height ||
      (kind !== 'button' && kind !== 'link') ||
      targets.some((target) => target.x === x && target.y === y)
    )
      return [];
    targets.push({ x, y, kind });
  }
  return targets;
}

export interface IBrowserSearch {
  action: string;
  field: string;
}

/** Only the destination and the name of one empty field can survive an observed GET search form. */
export function browserSearchForm(value: unknown, page: URL): IBrowserSearch | undefined {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return;
  const { action, field } = value as IBrowserSearch;
  if (typeof field !== 'string' || !/^(?:q|query|search|s|keyword)$/u.test(field)) return;
  const target = browserAddress(action);
  if (
    !target ||
    target.origin !== page.origin ||
    target.href !== action ||
    action.includes('?') ||
    !/^\/(?:[\w-]+\/)*search(?:\/|\.html|\.php)?$/u.test(target.pathname)
  )
    return;
  return { action: target.href, field };
}

/** Verify the declared dimensions against the JPEG frame before displaying a bounded step. */
export function validBrowserCapture(value: unknown): value is IBrowserCapture {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false;
  const { width, height, jpeg } = value as IBrowserCapture;
  if (
    !Number.isInteger(width) ||
    width < 1 ||
    width > 1600 ||
    !Number.isInteger(height) ||
    height < 1 ||
    height > 1200 ||
    typeof jpeg !== 'string' ||
    jpeg.length > MAX_BROWSER_JPEG_CHARS ||
    !jpeg.startsWith('/9j/')
  )
    return false;
  let data: string;
  try {
    data = atob(jpeg);
  } catch {
    return false;
  }
  if (btoa(data) !== jpeg || !data.endsWith('\xff\xd9')) return false;
  const word = (i: number) => data.charCodeAt(i) * 256 + data.charCodeAt(i + 1);
  let frame = false;
  for (let i = 2; i < data.length - 4;) {
    if (data.charCodeAt(i++) !== 0xff) return false;
    const marker = data.charCodeAt(i++);
    const length = word(i);
    if (length < 2 || i + length > data.length - 2) return false;
    if (marker === 0xda) return frame && length >= 8 && i + length < data.length - 2;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (frame || length < 11 || word(i + 3) !== height || word(i + 5) !== width) return false;
      frame = true;
    }
    i += length;
  }
  return false;
}
