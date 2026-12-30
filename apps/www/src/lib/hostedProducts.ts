import type { MarketingLocale } from './marketing';
import { productPublicConfig } from './product-config.generated';

/** Only the official site may send visitors to Robota's hosted services. */
export function hostedProducts(locale: MarketingLocale) {
  const identity = productPublicConfig.identity;
  const website = identity.websiteUrl?.replace(/\/+$/u, '');
  const repo = identity.repositoryUrl?.replace(/\/+$/u, '');
  if (website !== 'https://robota.io' || repo !== 'https://github.com/woojubb/robota') return undefined;

  return {
    console: { name: 'Robota Console', href: 'https://console.robota.io/', language: 'en' },
    desk: { name: 'Robota Desk', href: `https://desk.robota.io/${locale}`, language: locale },
    frontDeskUrl: `https://frontdesk.robota.io/${locale}`,
    // A desktop-only update can follow the latest CLI release.
    desktopUrl: `${repo}/releases`,
  } as const;
}
