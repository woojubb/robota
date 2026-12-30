/** How the assistant speaks and when it may speak first, the download, and leaving. */
import { useId, type ReactNode } from 'react';

import { useWords } from '../app/words';
import { ConnectionsSetting } from '../connections/Connections';
import { CompanionsSetting } from '../connections/Companions';
import { CompanionServicesSetting } from '../connections/CompanionServices';
import { BrowserHandoff } from '../connections/BrowserHandoff';
import { words } from '../messages/settings';
import { PushRow } from '../push';
import { Download, Leave, SignOut } from './Account';
import { BrowserHost } from './BrowserHost';
import { Language, Zone } from './Place';
import { CallMe, Speech } from './Speech';
import { Briefing, MissedByMail, QuietHours } from './SpeakingFirst';

import './settings.css';

export function SettingsScreen() {
  const t = useWords(words);
  return (
    <div className="settings-screen">
      <Group title={t.first.title}>
        <PushRow />
        <MissedByMail />
        <Briefing />
        <QuietHours />
      </Group>
      <Group title={t.speech.title}>
        <Speech />
        <CallMe />
      </Group>
      <Group title={t.place.title}>
        <Language />
        <Zone />
      </Group>
      <Group title={t.browser.title}>
        <BrowserHost />
      </Group>
      <ConnectionsSetting />
      <CompanionsSetting />
      <CompanionServicesSetting />
      <BrowserHandoff />
      <Group title={t.mine.title}>
        <Download />
        <SignOut />
        <Leave />
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading}>
      <h2 id={heading}>{title}</h2>
      {children}
    </section>
  );
}
