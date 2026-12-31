/**
 * For development only, and in no build: one screen or card with sample data, as `?show=<name>&locale=ko`,
 * so that a browser without a window can take its picture.
 */
import '@robota-sdk/product-design/styles.css';
import '@robota-sdk/product-design/workspace.css';
import { ProductTheme } from '@robota-sdk/product-design';
import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import type {
  IActionView,
  IEntryInput,
  IEntryView,
  TActionState,
  TLocale,
} from '../../shared/contract';
import { ActionCard } from '../actions';
import { AgendaPanel, AgendaScreen, EntryCard, EntryDialog } from '../agenda';
import { useAgendaPanel } from '../agenda/panel';
import { MemoryPanel, MemoryScreen } from '../memory';
import { PushCard } from '../push';
import { SettingsScreen } from '../settings';
import {
  NOW,
  OnDesk,
  sampleDesk,
  sampleEntries,
  sampleLetter,
  sampleMemories,
  sampleWords,
} from './sample-desk';

import '../styles/fonts.css';
import '../styles/tokens.css';
import '../styles/base.css';
import './screens.css';

Date.now = () => NOW;

const asked = new URLSearchParams(location.search);
const locale: TLocale = asked.get('locale') === 'en' ? 'en' : 'ko';
const entries = sampleEntries(locale);
const letter = sampleLetter(locale);
document.documentElement.lang = locale;

function action(state: TActionState, change: Partial<IActionView> = {}): IActionView {
  const createdAt = new Date(NOW).toISOString();
  const expiresAt = '2027-01-02T00:41:00.000Z';
  return { id: `a-${state}`, kind: 'letter', state, letter, createdAt, expiresAt, ...change };
}
const many = (state: TActionState): IActionView =>
  action(state, {
    kind: 'many',
    letter: undefined,
    many: {
      what: 'entries',
      does: 'remove',
      titles: Object.values(entries).map(({ title }) => title),
    },
  });

const changing = action('waiting', {
  kind: 'many',
  letter: undefined,
  many: {
    what: 'entries',
    does: 'change',
    titles: [entries.tax.title, entries.dentist.title, entries.yoga.title],
    change: { date: '2026-12-22', time: '09:00', repeat: null, leadMinutes: 60 },
  },
});

const ended: TActionState[] = ['doing', 'done', 'declined', 'expired', 'refused', 'unknown'];
const snoozed: IEntryView = { ...entries.left, speaksAt: '2026-12-19T01:20:00.000Z' };

/** Every part by its name in the address. */
const SHOWN: Record<string, () => ReactNode> = {
  agenda: () => <AgendaScreen />,
  memory: () => <MemoryScreen />,
  settings: () => <SettingsScreen />,
  panels: () => <Panels />,
  entries: () => (
    <Cards>
      <EntryCard card={{ kind: 'entry', entry: entries.tax }} />
      <EntryCard card={{ kind: 'entry', entry: entries.yoga }} />
      <EntryCard card={{ kind: 'entry', entry: entries.quilt }} />
      <EntryCard card={{ kind: 'entry', entry: entries.gone }} />
      <EntryCard
        card={{
          kind: 'entry',
          entry: entries.left,
          occurrence: 'o1',
          answers: ['done', 'hour', 'tomorrow'],
        }}
      />
      <EntryCard card={{ kind: 'entry', entry: snoozed, occurrence: 'o1', answers: ['done'] }} />
      <PushCard />
    </Cards>
  ),
  letter: () => (
    <Cards>
      <ActionCard card={{ kind: 'action', action: action('waiting') }} />
      <ActionCard
        card={{
          kind: 'action',
          action: action('waiting', { letter: { ...letter, unfamiliar: true } }),
        }}
      />
    </Cards>
  ),
  ended: () => (
    <Cards>
      {ended.map((state) => (
        <ActionCard key={state} card={{ kind: 'action', action: action(state) }} />
      ))}
    </Cards>
  ),
  many: () => (
    <Cards>
      <ActionCard card={{ kind: 'action', action: many('waiting') }} />
      <ActionCard card={{ kind: 'action', action: changing }} />
      <ActionCard card={{ kind: 'action', action: many('done') }} />
      <ActionCard card={{ kind: 'action', action: many('expired') }} />
    </Cards>
  ),
};

function Panels() {
  const panel = useAgendaPanel(true);
  return (
    <div className="dev-desk">
      <main>
        <AgendaScreen />
      </main>
      <aside>
        <AgendaPanel panel={panel} />
        <MemoryPanel />
      </aside>
    </div>
  );
}

function Cards({ children }: { children: ReactNode }) {
  return <div className="dev-cards">{children}</div>;
}

function Shown() {
  const [edited, setEdited] = useState<IEntryView | Partial<IEntryInput>>();
  const [{ desk }] = useState(() =>
    sampleDesk(
      locale,
      {
        ...(asked.get('empty') ? { entries: [], memories: [] } : {}),
        editEntry: setEdited,
      },
      {
        'GET /memories/:id/words': () => ({ items: sampleWords(locale) }),
        'POST /occurrences/:id': () => ({ entry: snoozed }),
        'DELETE /agenda/:id': () => ({ entry: { ...entries.tax, state: 'gone' } }),
        'PATCH /profile': () => ({ profile: sampleDesk(locale).desk.profile }),
        'PUT /memories/:id': () => ({ memory: sampleMemories(locale)['job']! }),
        'POST /actions/:id': () => ({ action: action('done') }),
        'POST /messages': () => ({ rev: 1 }),
      },
    ),
  );
  return (
    <OnDesk desk={desk}>
      {(SHOWN[asked.get('show') ?? ''] ?? (() => null))()}
      {edited ? <EntryDialog entry={edited} onClose={() => setEdited(undefined)} /> : null}
    </OnDesk>
  );
}

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <ProductTheme>
      <Shown />
    </ProductTheme>,
  );
