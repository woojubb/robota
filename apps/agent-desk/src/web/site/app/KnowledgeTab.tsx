import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';

import {
  LIMITS,
  type IAddKnowledgeBody,
  type IKnowledgeDetail,
  type IKnowledgeView,
} from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Ask, Field, Problem } from '../../ui/kit';
import { EntryFields, entryFits } from '../EntryFields';
import type { ITabProps } from './tab-props';
import { afterSaving, useDraft, useDraftNames } from './drafts';
import { pageAddress } from './page-address';
import { readTextFile, type TFileProblem } from './read-text-file';
import { useLoad, useRemovals, useRequest } from './hooks';

const WAYS = ['write', 'file', 'page'] as const;
type TWay = (typeof WAYS)[number];
interface IEntry {
  title: string;
  text: string;
}
/** An entry that is being written, whichever way; the page's address is part of it. */
interface INewEntry extends IEntry {
  way: TWay;
  url: string;
}
/** An entry that is being changed, and which saved one the person began with. */
interface IChangedEntry extends IEntry {
  since: string;
}
const EMPTY = { title: '', text: '', url: '' };
type TAdd = (body: IAddKnowledgeBody) => Promise<IKnowledgeView>;
/** The words of a line and the lines of a text, as they are kept: spaces around them and empty lines aside. */
const wordsOf = (text: string) =>
  text
    .split(/[\r\n\u2028\u2029]+/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .filter(Boolean)
    .join('\n');
const sameEntry = (one: IEntry, other: IEntry) =>
  wordsOf(one.title) === wordsOf(other.title) && wordsOf(one.text) === wordsOf(other.text);
const viewOf = ({ text: _, ...view }: IKnowledgeDetail): IKnowledgeView => view;
/** The drafts of an agent's knowledge: the new entry's, and one for each entry that is being changed. */
const draftOf = (agentId: string, entryId = 'new') => `${agentId}/knowledge/${entryId}`;

export function KnowledgeTab({ agent, onChange }: ITabProps) {
  const { t, many, when } = useWords();
  const path = `/agents/${encodeURIComponent(agent.id)}/knowledge`;
  const { knowledge } = agent;
  // An entry with unsaved changes stays open beside any other, also when one comes back to the page.
  const [opened, setOpened] = useState<readonly string[]>([]);
  const drafts = useDraftNames(draftOf(agent.id, ''));
  const [added, setAdded] = useState<{ title: string; again: boolean }>();
  // A deletion commits later, when the list may have changed since it was asked for.
  const now = useRef(knowledge);
  now.current = knowledge;
  const set = (entries: IKnowledgeView[]) => {
    now.current = entries;
    onChange({ knowledge: entries, knowledgeEntries: entries.length });
  };
  const removals = useRemovals(async (id, leaving) => {
    await call('DELETE', `${path}/${encodeURIComponent(id)}`, { keepalive: leaving });
    set(now.current.filter((entry) => entry.id !== id));
  });
  const chars = knowledge.reduce((total, entry) => total + entry.chars, 0);
  const full = knowledge.length >= LIMITS.knowledgeEntries;
  const lost = drafts.filter(
    (name) =>
      name !== draftOf(agent.id) && !knowledge.some(({ id }) => name === draftOf(agent.id, id)),
  );
  const add: TAdd = async (body) => {
    // What was deleted just now was deleted to make room, so the server has to know of it first.
    if (full && !('url' in body && replacedBy(body.url, knowledge))) await removals.settle();
    return call('POST', path, { body });
  };
  const onAdded = (entry: IKnowledgeView) => {
    const others = now.current.filter(({ id }) => id !== entry.id);
    setAdded({ title: entry.title, again: others.length < now.current.length });
    set([entry, ...others]);
  };

  return (
    <section className="tab">
      <div className="tab-intro">
        <h2>{t('knowledge.title')}</h2>
        <p>{t('knowledge.lede')}</p>
      </div>
      {full && (
        <p className="notice">{t('knowledge.entriesFull', { limit: LIMITS.knowledgeEntries })}</p>
      )}
      <AddKnowledge
        agentId={agent.id}
        knowledge={knowledge}
        full={full}
        add={add}
        onAdded={onAdded}
      />
      <div role="status">
        {added && (
          <p className="notice">
            {t(added.again ? 'knowledge.addedAgain' : 'knowledge.added', { title: added.title })}
          </p>
        )}
      </div>
      {removals.failure && <Problem failure={removals.failure} />}
      {lost.map((name) => (
        <LostEntry key={name} draft={name} add={add} onAdded={onAdded} />
      ))}
      {knowledge.length === 0 ? (
        <p className="empty">{t('knowledge.empty')}</p>
      ) : (
        <>
          <p className="list-head">
            <span>{many('knowledge.entries', knowledge.length)}</span>
            <span>{t('knowledge.used', { chars, maxChars: LIMITS.knowledgeTotalChars })}</span>
          </p>
          <ul className="rows">
            {knowledge.map((entry) => {
              if (removals.removed.includes(entry.id))
                return (
                  <li key={entry.id} className="removed" role="status">
                    <span>{t('knowledge.deleted', { title: entry.title })}</span>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => removals.undo(entry.id)}
                    >
                      {t('agent.undo')}
                    </button>
                  </li>
                );
              const draft = draftOf(agent.id, entry.id);
              const close = () => setOpened((ids) => ids.filter((id) => id !== entry.id));
              if (opened.includes(entry.id) || drafts.includes(draft))
                return (
                  <li key={entry.id} className="editing">
                    <EditEntry
                      path={`${path}/${encodeURIComponent(entry.id)}`}
                      updatedAt={entry.updatedAt}
                      draft={draft}
                      onClose={close}
                      onGone={() => set(now.current.filter(({ id }) => id !== entry.id))}
                      onSaved={(saved) => {
                        set(now.current.map((other) => (other.id === saved.id ? saved : other)));
                        close();
                      }}
                    />
                  </li>
                );
              return (
                <li key={entry.id} className="entry">
                  <div>
                    <h3>{entry.title}</h3>
                    <p>
                      <span>{t('knowledge.size', { count: entry.chars })}</span>
                      {entry.sourceUrl && (
                        <>
                          <Source url={entry.sourceUrl} />
                          <span>{t('knowledge.changed', { when: when(entry.updatedAt) })}</span>
                        </>
                      )}
                    </p>
                    {entry.cut && <p>{t('knowledge.cut', { limit: LIMITS.knowledgeChars })}</p>}
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`${t('knowledge.edit')}: ${entry.title}`}
                      onClick={() => setOpened((ids) => [...ids, entry.id])}
                    >
                      {t('knowledge.edit')}
                    </button>
                    <button
                      type="button"
                      className="text-button danger"
                      aria-label={`${t('agent.delete')}: ${entry.title}`}
                      onClick={() => removals.start(entry.id)}
                    >
                      {t('agent.delete')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function Source({ url }: { url: string }) {
  const { t } = useWords();
  if (!URL.canParse(url) || !/^https?:/u.test(url)) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {t('knowledge.from', { host: new URL(url).host })}
    </a>
  );
}

interface IAddKnowledgeProps {
  agentId: string;
  knowledge: readonly IKnowledgeView[];
  /** There is room for nothing new, but a page can still take the place of its earlier entry. */
  full: boolean;
  add: TAdd;
  onAdded: (entry: IKnowledgeView) => void;
}

const sameAddress = (one: string | undefined, other: string | undefined) =>
  one !== undefined &&
  other !== undefined &&
  URL.canParse(one) &&
  URL.canParse(other) &&
  new URL(one).href === new URL(other).href;
/** The entry that came from this page. */
const replacedBy = (address: string | undefined, knowledge: readonly IKnowledgeView[]) =>
  knowledge.find(({ sourceUrl }) => sameAddress(sourceUrl, address));

function AddKnowledge({ agentId, knowledge, full, add, onAdded }: IAddKnowledgeProps) {
  const { t, when } = useWords();
  const [draft, setDraft] = useDraft<INewEntry>(draftOf(agentId));
  const [chosen, setWay] = useState<TWay>(draft?.way ?? 'write');
  const { title, text, url } = draft ?? EMPTY;
  // What was written before the list was full stays in sight.
  const ways = !full ? WAYS : title || text ? (['write', 'page'] as const) : (['page'] as const);
  const way = ways.find((name) => name === chosen) ?? ways[0];
  const entry = { title, text };
  /** A file that was read while there was text in its place. */
  const [waiting, setWaiting] = useState<IEntry>();
  const write = (part: Partial<INewEntry>) => {
    // The way in use may be the only one there was; with room again, the text stays where it is.
    const next = part.way ?? way;
    setWay(next);
    setDraft((now) => {
      const entry = { ...EMPTY, ...now, ...part, way: next };
      return entry.title || entry.text || entry.url ? entry : undefined;
    });
  };
  const imported = replacedBy(pageAddress(url), knowledge);
  const [problem, setProblem] = useState<ReactNode>();
  const { pending, failure, setFailure, run } = useRequest();

  const send = async (body: IAddKnowledgeBody) => {
    setProblem(undefined);
    const view = await run(() => add(body));
    if (!view) return;
    setDraft(afterSaving(draft));
    onAdded(view);
  };
  const choose = (next: TWay) => {
    setWay(next);
    setDraft((now) => now && { ...now, way: next });
    setProblem(undefined);
    setFailure(undefined);
  };
  const readFile = async (file: File) => {
    const result = await readTextFile(file);
    if ('problem' in result) {
      const words: Record<TFileProblem, string> = {
        type: t('knowledge.fileWrong'),
        empty: t('knowledge.fileEmpty'),
        long: t('knowledge.fileTooLong', { limit: LIMITS.knowledgeChars }),
      };
      setProblem(words[result.problem]);
      return;
    }
    // The file becomes an entry to look over, as if it had been pasted.
    choose('write');
    if (title.trim() || text.trim()) setWaiting(result);
    else write({ ...result, way: 'write' });
  };

  return (
    <form
      className="form add"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (way === 'write' && entryFits(entry))
          void send({ title: entry.title.trim(), text: entry.text.trim() });
        if (way === 'page') {
          const address = pageAddress(url);
          if (address) void send({ url: address });
          else setProblem(t('knowledge.pageWrong'));
        }
      }}
    >
      {ways.length > 1 && (
        <div className="choices" role="radiogroup" aria-label={t('knowledge.ways')}>
          {ways.map((name) => (
            <label key={name} className="choice">
              <input
                type="radio"
                name="way"
                checked={way === name}
                disabled={pending}
                onChange={() => choose(name)}
              />
              {t(`knowledge.${name}`)}
            </label>
          ))}
        </div>
      )}
      {way === 'write' && <EntryFields {...entry} disabled={pending} onChange={write} />}
      {way === 'file' && (
        <Field label={t('knowledge.fileLabel')} hint={t('knowledge.fileHint')}>
          {(props) => (
            <input
              {...props}
              className="input file"
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readFile(file);
              }}
            />
          )}
        </Field>
      )}
      {way === 'page' && (
        <Field
          label={t('knowledge.pageLabel')}
          hint={t('knowledge.pageHint')}
          note={
            imported && (
              <p className="aside">
                {t('knowledge.pageBefore', {
                  title: imported.title,
                  when: when(imported.updatedAt),
                })}
              </p>
            )
          }
        >
          {(props) => (
            <input
              {...props}
              className="input"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="https://"
              value={url}
              disabled={pending}
              onChange={(event) => write({ url: event.target.value })}
            />
          )}
        </Field>
      )}
      {problem && <Problem>{problem}</Problem>}
      {failure && <Problem failure={failure} />}
      {way !== 'file' && (
        <div className="actions">
          <button
            type="submit"
            className="button"
            disabled={pending || (way === 'write' ? !entryFits(entry) : url.trim() === '')}
          >
            {way === 'write'
              ? t(pending ? 'knowledge.adding' : 'knowledge.add')
              : t(pending ? 'knowledge.importing' : 'knowledge.import')}
          </button>
          {(way === 'write' ? title || text : url) && !pending && (
            <button
              type="button"
              className="text-button"
              onClick={() => write(way === 'write' ? { title: '', text: '' } : { url: '' })}
            >
              {t('knowledge.discard')}
            </button>
          )}
        </div>
      )}
      {waiting && (
        <Ask
          title={t('knowledge.replaceTitle')}
          text={t('knowledge.replaceText')}
          stay={t('knowledge.keep')}
          go={t('knowledge.replace')}
          onStay={() => setWaiting(undefined)}
          onGo={() => {
            write(waiting);
            setWaiting(undefined);
          }}
        />
      )}
    </form>
  );
}

interface IEditEntryProps {
  path: string;
  /** Of the entry in the list; another tab, or importing its page again, may have made it newer. */
  updatedAt: string;
  /** The name of its draft. */
  draft: string;
  onClose: () => void;
  onSaved: (entry: IKnowledgeView) => void;
  /** The entry was deleted while there are changes to it here. */
  onGone: () => void;
}

function EditEntry(props: IEditEntryProps) {
  const { path, updatedAt, draft, onClose, onSaved, onGone } = props;
  const { t, when } = useWords();
  const loaded = useLoad(`${path} ${updatedAt}`, (signal) =>
    call<IKnowledgeDetail>('GET', path, { signal }),
  );
  const [changed, setChanged] = useDraft<IChangedEntry>(draft);
  const { pending, failure, run } = useRequest();
  const saved = loaded.data;
  /** What is saved is newer than what these changes were made to. */
  const later = changed && saved && saved.updatedAt !== changed.since ? saved : undefined;
  /** It says the same, so these changes are what was saved, and only the answer did not arrive. */
  const own = changed && later && sameEntry(changed, later) ? later : undefined;
  const newer = own ? undefined : later;
  /** What this page sent last, which may have been saved without it knowing. */
  const sent = useRef<IEntry>(undefined);
  const gone = changed && [loaded.failure, failure].includes('not_found');
  const finish = (view: IKnowledgeView) => {
    setChanged(afterSaving(changed));
    onSaved(view);
  };
  const told = useRef({ onGone, finish });
  told.current = { onGone, finish };
  useEffect(() => {
    if (gone) told.current.onGone();
  }, [gone]);
  useEffect(() => {
    if (own) told.current.finish(viewOf(own));
  }, [own]);
  const entry = changed ?? saved;
  const save = async () => {
    if (!changed) return onClose();
    const view = await run(async () => {
      // Another tab may have saved since this text was begun.
      const now = await call<IKnowledgeDetail>('GET', path);
      const body = { title: changed.title.trim(), text: changed.text.trim() };
      if (now.updatedAt !== changed.since) {
        if (sameEntry(now, body)) return viewOf(now);
        if (!sent.current || !sameEntry(now, sent.current)) {
          loaded.set(() => now);
          return undefined;
        }
      }
      sent.current = body;
      return call<IKnowledgeView>('PUT', path, { body });
    });
    if (view) finish(view);
  };
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!newer) void save();
      }}
    >
      <h3>{t('knowledge.editing')}</h3>
      {newer && (
        <>
          <p className="notice" role="alert">
            {t('knowledge.conflict', { when: when(newer.updatedAt) })}
          </p>
          <section className="saved-entry">
            <h4>{t('knowledge.savedNow')}</h4>
            <p>
              <strong>{newer.title}</strong>
            </p>
            {/* A long one scrolls, also without a mouse. */}
            <p className="saved-text" tabIndex={0}>
              {newer.text}
            </p>
          </section>
          <h4>{t('knowledge.mine')}</h4>
        </>
      )}
      {entry ? (
        <EntryFields
          title={entry.title}
          text={entry.text}
          disabled={pending}
          onChange={(change) =>
            setChanged((now) => ({
              title: now?.title ?? entry.title,
              text: now?.text ?? entry.text,
              ...change,
              since: now?.since ?? saved?.updatedAt ?? updatedAt,
            }))
          }
        />
      ) : (
        !loaded.failure && <p role="status">{t('common.loading')}</p>
      )}
      {loaded.failure && (
        <div className="failed">
          <Problem failure={loaded.failure} />
          <button type="button" className="text-button" onClick={loaded.reload}>
            {t('common.tryAgain')}
          </button>
        </div>
      )}
      {failure && <Problem failure={failure} />}
      <div className="actions">
        {/* Keyed, or the button that was clicked would turn into the one that saves, and save. */}
        {newer ? (
          <Fragment key="choose">
            <button
              type="button"
              className="button"
              onClick={() => setChanged(changed && { ...changed, since: newer.updatedAt })}
            >
              {t('knowledge.keepMine')}
            </button>
            <button
              type="button"
              className="button quiet"
              onClick={() => {
                setChanged(undefined);
                onSaved(viewOf(newer));
              }}
            >
              {t('knowledge.takeSaved')}
            </button>
          </Fragment>
        ) : (
          <Fragment key="save">
            <button
              type="submit"
              className="button"
              disabled={pending || !saved || !changed || !entryFits(changed)}
            >
              {t(pending ? 'agent.saving' : 'agent.save')}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setChanged(undefined);
                onClose();
              }}
            >
              {t(changed ? 'profile.discard' : 'common.cancel')}
            </button>
          </Fragment>
        )}
      </div>
    </form>
  );
}

interface ILostEntryProps {
  /** The name of its draft. */
  draft: string;
  add: TAdd;
  onAdded: (entry: IKnowledgeView) => void;
}

/** What was written to an entry that somebody deleted meanwhile: it can become a new one, or go. */
function LostEntry({ draft, add, onAdded }: ILostEntryProps) {
  const { t } = useWords();
  const [entry, setEntry] = useDraft<IEntry>(draft);
  const { pending, failure, run } = useRequest();
  if (!entry) return null;
  const { title, text } = entry;
  const send = async () => {
    const view = await run(() => add({ title: title.trim(), text: text.trim() }));
    if (!view) return;
    setEntry(afterSaving(entry));
    onAdded(view);
  };
  return (
    <form
      className="form lost"
      onSubmit={(event) => {
        event.preventDefault();
        if (entryFits(entry)) void send();
      }}
    >
      <p className="notice">{t('knowledge.lost')}</p>
      <EntryFields
        title={title}
        text={text}
        disabled={pending}
        onChange={(change) => setEntry((now) => now && { ...now, ...change })}
      />
      {failure && <Problem failure={failure} />}
      <div className="actions">
        <button type="submit" className="button" disabled={pending || !entryFits(entry)}>
          {t(pending ? 'knowledge.adding' : 'knowledge.addLost')}
        </button>
        <button type="button" className="text-button" onClick={() => setEntry(undefined)}>
          {t('knowledge.drop')}
        </button>
      </div>
    </form>
  );
}
