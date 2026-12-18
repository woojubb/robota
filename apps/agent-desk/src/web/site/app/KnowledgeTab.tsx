import { useRef, useState, type ReactNode } from 'react';

import {
  LIMITS,
  type IAddKnowledgeBody,
  type IKnowledgeDetail,
  type IKnowledgeView,
} from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Field, Problem } from '../../ui/kit';
import { EntryFields, entryFits } from '../EntryFields';
import type { ITabProps } from './AgentPage';
import { pageAddress } from './page-address';
import { readTextFile, type TFileProblem } from './read-text-file';
import { useLoad, useRemovals, useRequest } from './hooks';

const WAYS = ['write', 'file', 'page'] as const;
type TWay = (typeof WAYS)[number];
const EMPTY = { title: '', text: '' };

export function KnowledgeTab({ agent, onChange }: ITabProps) {
  const { t, many } = useWords();
  const path = `/agents/${encodeURIComponent(agent.id)}/knowledge`;
  const { knowledge } = agent;
  const [editing, setEditing] = useState<string>();
  const [added, setAdded] = useState<IKnowledgeView>();
  const set = (entries: IKnowledgeView[]) =>
    onChange({ knowledge: entries, knowledgeEntries: entries.length });
  // A deletion commits later, when the list may have changed since it was asked for.
  const now = useRef(knowledge);
  now.current = knowledge;
  const removals = useRemovals(async (id, leaving) => {
    await call('DELETE', `${path}/${encodeURIComponent(id)}`, { keepalive: leaving });
    set(now.current.filter((entry) => entry.id !== id));
  });
  const chars = knowledge.reduce((total, entry) => total + entry.chars, 0);
  const full = knowledge.length >= LIMITS.knowledgeEntries;

  return (
    <section className="tab">
      <div className="tab-intro">
        <h2>{t('knowledge.title')}</h2>
        <p>{t('knowledge.lede')}</p>
      </div>
      {full ? (
        <p className="notice">{t('knowledge.entriesFull', { limit: LIMITS.knowledgeEntries })}</p>
      ) : (
        <AddKnowledge
          path={path}
          onAdded={(entry) => {
            set([entry, ...now.current]);
            setAdded(entry);
          }}
        />
      )}
      <div role="status">
        {added && <p className="notice">{t('knowledge.added', { title: added.title })}</p>}
      </div>
      {removals.failure && <Problem failure={removals.failure} />}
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
              if (editing === entry.id)
                return (
                  <li key={entry.id} className="editing">
                    <EditEntry
                      path={`${path}/${encodeURIComponent(entry.id)}`}
                      onClose={() => setEditing(undefined)}
                      onSaved={(saved) => {
                        set(now.current.map((other) => (other.id === saved.id ? saved : other)));
                        setEditing(undefined);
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
                      {entry.sourceUrl && <Source url={entry.sourceUrl} />}
                    </p>
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`${t('knowledge.edit')}: ${entry.title}`}
                      onClick={() => setEditing(entry.id)}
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
  path: string;
  onAdded: (entry: IKnowledgeView) => void;
}

function AddKnowledge({ path, onAdded }: IAddKnowledgeProps) {
  const { t } = useWords();
  const [way, setWay] = useState<TWay>('write');
  const [entry, setEntry] = useState(EMPTY);
  const [url, setUrl] = useState('');
  const [problem, setProblem] = useState<ReactNode>();
  const { pending, failure, setFailure, run } = useRequest();

  const add = async (body: IAddKnowledgeBody) => {
    setProblem(undefined);
    const view = await run(() => call<IKnowledgeView>('POST', path, { body }));
    if (!view) return;
    setEntry(EMPTY);
    setUrl('');
    onAdded(view);
  };
  const choose = (next: TWay) => {
    setWay(next);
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
    setEntry(result);
    choose('write');
  };

  return (
    <form
      className="form add"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (way === 'write' && entryFits(entry))
          void add({ title: entry.title.trim(), text: entry.text.trim() });
        if (way === 'page') {
          const address = pageAddress(url);
          if (address) void add({ url: address });
          else setProblem(t('knowledge.pageWrong'));
        }
      }}
    >
      <div className="choices" role="radiogroup" aria-label={t('knowledge.ways')}>
        {WAYS.map((name) => (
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
      {way === 'write' && <EntryFields {...entry} disabled={pending} onChange={setEntry} />}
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
        <Field label={t('knowledge.pageLabel')} hint={t('knowledge.pageHint')}>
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
              onChange={(event) => setUrl(event.target.value)}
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
        </div>
      )}
    </form>
  );
}

interface IEditEntryProps {
  path: string;
  onClose: () => void;
  onSaved: (entry: IKnowledgeView) => void;
}

function EditEntry({ path, onClose, onSaved }: IEditEntryProps) {
  const { t } = useWords();
  const loaded = useLoad(path, (signal) => call<IKnowledgeDetail>('GET', path, { signal }));
  const [changed, setChanged] = useState<{ title: string; text: string }>();
  const { pending, failure, run } = useRequest();
  const entry = changed ?? loaded.data;
  const save = async () => {
    if (!changed) return onClose();
    const body = { title: changed.title.trim(), text: changed.text.trim() };
    const saved = await run(() => call<IKnowledgeView>('PUT', path, { body }));
    if (saved) onSaved(saved);
  };
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3>{t('knowledge.editing')}</h3>
      {entry ? (
        <EntryFields
          title={entry.title}
          text={entry.text}
          disabled={pending}
          onChange={setChanged}
        />
      ) : (
        !loaded.failure && <p role="status">{t('common.loading')}</p>
      )}
      {loaded.failure && <Problem failure={loaded.failure} />}
      {failure && <Problem failure={failure} />}
      <div className="actions">
        <button
          type="submit"
          className="button"
          disabled={pending || !changed || !entryFits(changed)}
        >
          {t(pending ? 'agent.saving' : 'agent.save')}
        </button>
        <button type="button" className="text-button" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
