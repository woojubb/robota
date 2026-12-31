/** The frame around the screens: the name, the way between them, and the column beside the conversation. */
import { ProductMark } from '@robota-sdk/product-design';
import { useEffect, useRef, type MouseEvent } from 'react';

import { AgendaPanel, AgendaScreen } from '../agenda';
import { useAgendaPanel, type TAgendaPanel } from '../agenda/panel';
import { MemoryPanel, MemoryScreen } from '../memory';
import { words } from '../messages/app';
import { SettingsScreen } from '../settings';
import { Conversation } from '../thread';
import { FindInConversation } from '../thread/Find';
import { addressOf, followLink, SCREENS, usePlace, type TScreen } from './address';
import { Announcer } from './Announcer';
import './app.css';
import { Icon } from '../ui';
import { dateOf, longDate } from './times';
import { useWide } from './browser';
import { useDesk } from './desk';
import { useNewBuild } from './new-build';
import { fill, useLocale, useWords } from './words';
import { ZoneOffer } from './ZoneOffer';

/** Says where one is, and what came while nobody looked. */
function useTitle(screen: TScreen, unread: number): void {
  const t = useWords(words);
  useEffect(() => {
    const given = { screen: t[screen], name: t.name, count: unread };
    document.title = fill(unread > 0 ? t.titleWaiting : t.title, given);
  }, [t, screen, unread]);
}

function Head({ screen }: { screen: TScreen }) {
  const t = useWords(words);
  const { unread } = useDesk();
  return (
    <header className="head">
      <a className="name" href={addressOf('talk')}>
        <ProductMark />
        {t.name}
      </a>
      <nav aria-label={t.nav}>
        {SCREENS.map((name) => (
          <a
            key={name}
            className="pd-nav-item"
            href={addressOf(name)}
            data-screen={name}
            aria-current={name === screen ? 'page' : undefined}
          >
            <Icon name={name} />
            {t[name]}
            {name === 'talk' && name !== screen && unread > 0 ? (
              <span className="unread"> {fill(t.unread, { count: unread })}</span>
            ) : null}
          </a>
        ))}
      </nav>
    </header>
  );
}

function ScreenTitle({ screen, now }: { screen: TScreen; now: number }) {
  const t = useWords(words);
  const { profile } = useDesk();
  const date = dateOf(now, profile.zone);
  const locale = useLocale();
  return (
    <div className="screen-title">
      <h1>{t[screen]}</h1>
      <time dateTime={date}>{longDate(date, locale)}</time>
      {screen === 'talk' ? <FindInConversation /> : null}
    </div>
  );
}

/** Without a new address, which would open the conversation at its item again. */
function toBox(event: MouseEvent): void {
  event.preventDefault();
  document.getElementById('say')?.focus();
}

const OTHER_SCREENS = {
  agenda: AgendaScreen,
  memory: MemoryScreen,
  settings: SettingsScreen,
} as const;

/** What already stands in the middle is not shown beside it once more. */
function Beside({ screen, panel }: { screen: TScreen; panel: TAgendaPanel }) {
  const t = useWords(words);
  return (
    <aside className="beside" aria-label={t.beside}>
      {screen === 'agenda' ? null : <AgendaPanel panel={panel} />}
      {screen === 'memory' ? null : <MemoryPanel />}
    </aside>
  );
}

export function Shell() {
  const t = useWords(words);
  const { screen } = usePlace();
  const { offline, unread } = useDesk();
  const newBuild = useNewBuild(offline);
  const wide = useWide();
  const panel = useAgendaPanel(wide && screen !== 'agenda');
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  useTitle(screen, unread);
  useEffect(() => {
    if (!first.current && screen !== 'talk') main.current?.focus();
    first.current = false;
  }, [screen]);
  const Other = screen === 'talk' ? undefined : OTHER_SCREENS[screen];
  return (
    <div className="page" data-screen={screen} onClick={followLink}>
      {screen === 'talk' ? (
        <a className="skip" href="#say" onClick={toBox}>
          {t.skip}
        </a>
      ) : null}
      <Head screen={screen} />
      <main ref={main} tabIndex={-1} aria-label={t[screen]}>
        <ScreenTitle screen={screen} now={panel.times.now} />
        <div role="status" className="offline">
          {offline ? <p className="pd-notice">{t.offline}</p> : null}
          {newBuild ? (
            <p className="pd-notice">
              <a href={addressOf('talk')} target="_blank" rel="noopener noreferrer">
                {t.newBuild}
              </a>
            </p>
          ) : null}
        </div>
        <ZoneOffer />
        {/* Kept while another screen is open, with what was loaded and where one was reading. */}
        <div className="screen" hidden={screen !== 'talk'}>
          <Conversation now={panel.times.now} nextInPanel={panel.showsNext} />
        </div>
        {Other ? (
          <div className="screen other" key={screen}>
            <Other />
          </div>
        ) : null}
      </main>
      {wide ? <Beside screen={screen} panel={panel} /> : null}
      <Announcer />
    </div>
  );
}
