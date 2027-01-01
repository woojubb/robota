/** One thing that was said, with what belongs to it. */
import { oneLine } from '@robota-sdk/service-kit/web';
import { memo, useState } from 'react';

import type {
  IBrowserPreview,
  IEntryInput,
  IItem,
  INamedMemory,
  TCard,
} from '../../shared/contract';
import {
  READING_CONTEXT_MS,
  readingBirthInput,
  readingDestination,
  readingFocus,
  readingURL,
} from '../../shared/requested-site';
import { ActionCard } from '../actions';
import { McpCard } from '../actions/McpCard';
import { EntryCard } from '../agenda';
import { addressOf } from '../app/address';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { ContinueInBrowser } from '../connections/BrowserHandoff';
import { previewDestination, personDestination } from '../connections/browser-destination';
import { words } from '../messages/thread';
import { PushCard } from '../push';
import { Button, Icon } from '../ui';
import { BrowserPreview } from './BrowserPreview';
import { OutLink, Said } from './Said';

const SOURCES_FIRST = 4;

function Memories({ label, memories }: { label: string; memories: readonly INamedMemory[] }) {
  return (
    <p className="did">
      <Icon name="memory" />
      {label}
      {memories.map(({ id, text }) => (
        <a key={id} href={addressOf('memory')} title={text}>
          <bdi>{text}</bdi>
        </a>
      ))}
    </p>
  );
}

function Sources({ sources }: { sources: NonNullable<IItem['sources']> }) {
  const t = useWords(words);
  const [all, setAll] = useState(false);
  const shown = all ? sources : sources.slice(0, SOURCES_FIRST);
  const left = sources.length - shown.length;
  return (
    <>
      <ul className="sources" aria-label={t.sources}>
        {shown.map(({ title, url }, index) => (
          <li key={`${index} ${url}`}>
            <OutLink href={url} name={title || url} />
          </li>
        ))}
      </ul>
      {left > 0 ? (
        <Button kind="quiet" onClick={() => setAll(true)}>
          {fill(t.moreSources, { count: left })}
        </Button>
      ) : null}
    </>
  );
}

function ReadingCard({ item, card }: { item: IItem; card: Extract<TCard, { kind: 'reading' }> }) {
  const { items } = useDesk();
  const manual = <ContinueInBrowser url={readingURL()} reading={card.focus} />;
  if (
    card.datePos === undefined ||
    card.datePos >= item.pos ||
    item.who !== 'assistant' ||
    item.cause !== 'answer'
  )
    return manual;
  const latest = items.findLast(
    (one) => one.who === 'person' || one.cards?.some((c) => c.kind === 'reading'),
  );
  if (latest?.id !== item.id || latest.pos !== item.pos) return manual;
  // The person can take a message back. Resolve only this card's own visible reference.
  const source = items.findLast((one) => one.pos === card.datePos);
  if (source?.who !== 'person' || source.cause !== 'said') return manual;
  const birth = readingBirthInput(source.text);
  if (!birth || birth.date > new Date().toISOString().slice(0, 10)) return manual;
  const expires = Math.min(Date.parse(item.at), Date.parse(source.at)) + READING_CONTEXT_MS;
  return (
    <ContinueInBrowser
      key={source.id}
      url={readingURL()}
      reading={card.focus}
      choice={{ ...birth, readingAt: item.pos, readingId: item.id, expires }}
    />
  );
}

function Cards({ item }: { item: IItem }) {
  return item.cards?.map((card) => {
    if (card.kind === 'reading') return <ReadingCard key="reading" item={item} card={card} />;
    if (card.kind === 'entry')
      return <EntryCard key={`${card.entry.id} ${card.occurrence ?? ''}`} card={card} />;
    if (card.kind === 'action') return <ActionCard key={card.action.id} card={card} />;
    if (card.kind === 'mcp') return <McpCard key={card.approval.id} approval={card.approval} />;
    return card.kind === 'push' ? <PushCard key="push" /> : null;
  });
}

/** The words that asked for it, as the title of an entry the person can finish. */
function entryFrom(asked: string): Partial<IEntryInput> {
  return { kind: 'remind', title: oneLine(asked) };
}

interface IItemProps {
  item: IItem;
  guided?: boolean;
  preview?: IBrowserPreview;
  /** What the person had said before it, when it promises something the agenda does not hold. */
  asked?: string;
  onPutOnAgenda: (entry: Partial<IEntryInput>) => void;
}

function Assistant({ item, preview, asked = '', onPutOnAgenda }: IItemProps) {
  const t = useWords(words);
  const { text, noted = [], sources = [] } = item;
  // What was just made stands below as new.
  const used = (item.used ?? []).filter(({ id }) => !noted.some((one) => one.id === id));
  return (
    <>
      <span className="hidden-words">{t.find.assistant}: </span>
      {used.length > 0 ? <Memories label={t.fromMemory} memories={used} /> : null}
      {sources.length > 0 ? (
        <p className="did">
          <Icon name="globe" />
          {t.fromWeb}
        </p>
      ) : null}
      {preview ? <BrowserPreview key={preview.turn} preview={preview} /> : null}
      {text ? <Said text={text} /> : null}
      {sources.length > 0 ? <Sources sources={sources} /> : null}
      {item.cut ? <p className="remark">{t.cut}</p> : null}
      <Cards item={item} />
      {noted.length > 0 ? <Memories label={t.noted} memories={noted} /> : null}
      {item.notOnAgenda ? (
        <p className="remark">
          {t.notOnAgenda}
          <Button kind="quiet" onClick={() => onPutOnAgenda(entryFrom(asked))}>
            {t.putOnAgenda}
          </Button>
        </p>
      ) : null}
      {item.unchanged ? <p className="remark">{t.unchanged}</p> : null}
      {item.undelivered ? <p className="remark">{t.undelivered}</p> : null}
    </>
  );
}

export function Mine({ text }: { text: string }) {
  const t = useWords(words);
  return (
    <p className="mine">
      <span className="hidden-words">{t.mine} </span>
      {text}
    </p>
  );
}

export const Item = memo(function Item(props: IItemProps) {
  const t = useWords(words);
  if (props.item.who !== 'person') return <Assistant {...props} />;
  const { text } = props.item;
  const sent = props.item.cause === 'said' && !props.guided;
  const reading = sent ? readingDestination(text) : undefined;
  const url = reading ?? (sent ? personDestination(text) : undefined);
  const frames = props.preview?.frames;
  const fromPreview =
    url &&
    Array.isArray(frames) &&
    frames.some((frame) => frame && previewDestination(frame)?.href === url.href);
  return (
    <>
      <button
        type="button"
        className="schedule-message"
        title={t.putOnAgenda}
        aria-haspopup="dialog"
        aria-label={fill(t.scheduleOne, { text })}
        onClick={() => props.onPutOnAgenda(entryFrom(text))}
      >
        <Icon name="calendar" />
      </button>
      {url && !fromPreview ? (
        <div className="mine-with-site">
          <Mine text={text} />
          <ContinueInBrowser url={url} {...(reading ? { reading: readingFocus(text) } : {})} />
        </div>
      ) : (
        <Mine text={text} />
      )}
    </>
  );
});
