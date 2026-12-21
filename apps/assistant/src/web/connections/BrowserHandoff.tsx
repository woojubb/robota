/** A visible, manual navigation to a service; never a claim that Desk has connected. */
import { useState, type FormEvent } from 'react';

import { useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, TextField } from '../ui';

import './companions.css';

function checkedAddress(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.'))
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export function BrowserHandoff() {
  const t = useWords(words);
  const [address, setAddress] = useState('');
  const [link, setLink] = useState('');
  const [wrong, setWrong] = useState(false);

  function prepare(event: FormEvent): void {
    event.preventDefault();
    const checked = checkedAddress(address.trim());
    setWrong(checked === undefined);
    setLink(checked ?? '');
  }

  return (
    <section className="companions">
      <h2>{t.title}</h2>
      <p>{t.intro}</p>
      <form onSubmit={prepare} noValidate>
        <TextField
          label={t.address}
          type="url"
          value={address}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => { setAddress(event.target.value); setLink(''); setWrong(false); }}
          {...(wrong ? { wrong: t.invalid } : {})}
        />
        <Button type="submit">{t.prepare}</Button>
      </form>
      {link ? (
        <div className="companions-code">
          <a className="button" data-kind="main" href={link} target="_blank" rel="noopener noreferrer">
            {t.open}
          </a>
          <p>{t.notice}</p>
        </div>
      ) : null}
    </section>
  );
}
