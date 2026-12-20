import { Answer, OutLink as Link } from '@robota-sdk/service-kit/web';

/** A link that has a name says beside it where it leads. */
export const OutLink = (link: { href: string; name?: string }) => (
  <Link {...link} siteClass="site" />
);

/** What the assistant said. The server takes out every mark but a named link. */
export const Said = ({ text }: { text: string }) => (
  <Answer className="said" siteClass="site" named text={text} />
);
