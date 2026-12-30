import { staticAssets, type TAssets, type TStaticFiles } from '@robota-sdk/agent-platform';

import type { IOfferItem, IShowcase } from './console/description.js';
import { CONSOLE_FILES } from './console/assets.generated.js';

export type { ICapabilityGuide, ICapabilityLanding, ICode } from './console/description.js';

const DEFAULT_TITLE = 'Platform console';

/** What a deployment adds to its console: where it sends people, each an https address, and what it offers them. */
export interface IConsoleLinks {
  terms?: string;
  privacy?: string;
  /** An https address, or an email address to write to. */
  contact?: string;
  /** What was built on the deployment, shown on the landing page. */
  showcases?: readonly IShowcase[];
  /**
   * What an account gets here, such as a free plan: plain text, a blank line between paragraphs, and the
   * amounts it holds. Shown on the landing page, its title also beside the sign-up button; the kit itself
   * promises nothing.
   */
  offer?: {
    title: string;
    text: string;
    items?: readonly IOfferItem[];
  };
}

/**
 * The web console as embedded files, ready for a gateway's `assets`, under the deployment's own title.
 * `apiUrl` is where its guides tell machines to call, when the API answers on another host. An address in
 * `links` that is not one of these is a mistake in the composition, so it is refused when the host is assembled.
 */
export function consoleAssets(
  options: { title?: string; apiUrl?: string; links?: IConsoleLinks } = {},
): TAssets {
  const title = escape(options.title ?? DEFAULT_TITLE);
  const { terms, privacy, contact, showcases, offer } = options.links ?? {};
  const told = {
    'api-url': options.apiUrl,
    'terms-url': https('terms', terms),
    'privacy-url': https('privacy', privacy),
    'contact-url':
      contact !== undefined && EMAIL.test(contact)
        ? `mailto:${contact}`
        : https('contact', contact),
    showcases:
      showcases &&
      JSON.stringify(
        showcases.map(({ title, text, url }) => ({ title, text, url: https('showcase', url) })),
      ),
    'offer-title': offer?.title,
    'offer-items': offer?.items && JSON.stringify(offer.items),
    'offer-text': offer?.text,
  };
  const page = (html: string): string =>
    Object.entries(told).reduce(
      (text, [name, value]) =>
        // A function, since a replacement text gives `$` a meaning of its own.
        text.replace(metaTag(name, ''), () => metaTag(name, escape(value ?? ''))),
      html.replaceAll(DEFAULT_TITLE, () => title),
    );
  const files: TStaticFiles = Object.fromEntries(
    Object.entries(CONSOLE_FILES).map(([path, file]) => [
      path,
      file.type.startsWith('text/html') ? { ...file, body: page(file.body) } : file,
    ]),
  );
  return staticAssets(files);
}

/** A plain address only: nothing that could add a header or a body to the mail it opens. */
const EMAIL = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/;

const metaTag = (name: string, content: string): string =>
  `<meta name="platform-${name}" content="${content}" />`;

function https(name: string, url: string | undefined): string | undefined {
  if (url !== undefined && !(URL.canParse(url) && new URL(url).protocol === 'https:'))
    throw new Error(`The console link "${name}" must be an https address`);
  return url;
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
