/** Everything the assistant remembers, by what it is about, to find, correct, add and delete. */
import { useId, useState } from 'react';

import { MEMORY_TOPICS, type IMemoryView } from '../../shared/contract';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/memory';
import { Button, Icon } from '../ui';
import { AddMemory } from './AddMemory';
import { Fact } from './Fact';
import { findMemories } from './find';
import { RemoveAll } from './RemoveAll';
import { RemoveMemory } from './RemoveMemory';

import './memory.css';

type TOpen = { kind: 'add' } | { kind: 'all' } | { kind: 'one'; memory: IMemoryView };

export function MemoryScreen() {
  const { memories, profile } = useDesk();
  const t = useWords(words);
  const [sought, setSought] = useState('');
  const [open, setOpen] = useState<TOpen>();
  const found = findMemories(memories, sought);
  const close = () => setOpen(undefined);
  const some = memories.length > 0;
  const intro = profile.callMe ? fill(t.introNamed, { name: profile.callMe }) : t.intro;
  return (
    <div className="memory-screen" data-empty={!some || undefined}>
      {!some ? <Icon name="memory" /> : null}
      <p className="memory-intro">{some ? intro : t.empty}</p>
      <div className="memory-top">
        {some ? (
          <div className="memory-search">
            <Icon name="search" />
            <input
              className="pd-input"
              type="search"
              aria-label={t.find}
              placeholder={t.find}
              value={sought}
              onChange={(event) => setSought(event.target.value)}
            />
          </div>
        ) : null}
        <Button kind="main" onClick={() => setOpen({ kind: 'add' })}>
          {t.add}
        </Button>
      </div>
      <p role="status" className={found.length > 0 || !some ? 'hidden-words' : 'memory-none'}>
        {sought.trim() && some
          ? found.length > 0
            ? fill(t.found, { n: found.length })
            : t.foundNone
          : ''}
      </p>
      {MEMORY_TOPICS.map((about) => (
        <Topic
          key={about}
          title={t.topics[about]}
          memories={found.filter((memory) => memory.about === about)}
          onRemove={(memory) => setOpen({ kind: 'one', memory })}
        />
      ))}
      {some && !sought.trim() ? (
        <div className="actions memory-end">
          <Button kind="quiet" onClick={() => setOpen({ kind: 'all' })}>
            {t.removeAll}
          </Button>
        </div>
      ) : null}
      {open?.kind === 'add' ? <AddMemory onClose={close} /> : null}
      {open?.kind === 'all' ? <RemoveAll onClose={close} /> : null}
      {open?.kind === 'one' ? <RemoveMemory memory={open.memory} onClose={close} /> : null}
    </div>
  );
}

function Topic({
  title,
  memories,
  onRemove,
}: {
  title: string;
  memories: readonly IMemoryView[];
  onRemove: (memory: IMemoryView) => void;
}) {
  const heading = useId();
  if (memories.length === 0) return null;
  return (
    <section aria-labelledby={heading} data-place="" tabIndex={-1}>
      <h2 id={heading}>{title}</h2>
      <ul>
        {memories.map((memory) => (
          <Fact key={memory.id} memory={memory} onRemove={() => onRemove(memory)} />
        ))}
      </ul>
    </section>
  );
}
