/** A visible, manual navigation to a service. Only the service can verify what happened there. */
import { useState, type FormEvent } from 'react';

import { usePlace } from '../app/address';
import { useVisible } from '../app/browser';
import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { words } from '../messages/browser-handoff';
import { Button, Dialog, TextField } from '../ui';
import { checkedAddress } from './browser-destination';
import type { IReadingChoice } from './ReadingHelp';
import { RemoteControl } from './RemoteControl';

import './companions.css';
import './browser-handoff.css';

function Destination({ url, review }: { url: URL; review?: boolean }) {
  return (
    <div className="visit-destination" dir="ltr">
      {/* Start at the origin. Focusing a button can scroll a long address out of view. */}
      <strong data-first={review ? '' : undefined} tabIndex={review ? -1 : undefined}>
        {url.origin}
      </strong>
      <bdi>{url.href}</bdi>
    </div>
  );
}

function Visit({ url, label }: { url: URL; label: string }) {
  return (
    <a
      className="pd-action"
      data-kind="main"
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      {label}
    </a>
  );
}

interface IContinue {
  url: URL;
  draft?: boolean;
  reading?: 'daily' | 'love';
  choice?: IReadingChoice;
}

export function ContinueInBrowser(props: IContinue) {
  const { screen } = usePlace();
  const { person } = useDesk();
  const visible = useVisible();
  return visible && screen === 'talk' ? (
    <Review key={JSON.stringify([person, props.url.href, props.reading])} {...props} />
  ) : null;
}

function Review({ url, draft, reading, choice }: IContinue) {
  const t = useWords(words);
  const [reviewing, setReviewing] = useState(false);
  const close = () => setReviewing(false);
  if (reading) {
    const local = <Visit url={url} label={t.reading} />;
    return (
      <div className="visit-site reading-site">
        <RemoteControl
          url={url}
          reading={reading}
          {...(choice ? { choice } : {})}
          address={<Destination url={url} review />}
          local={local}
        />
        {local}
      </div>
    );
  }
  return (
    <div className="visit-site">
      <Button aria-haspopup="dialog" onClick={() => setReviewing(true)}>
        {t.continue}
        <span aria-hidden="true">↗</span>
      </Button>
      <RemoteControl
        url={url}
        address={
          <>
            {draft ? <strong>{t.draft}</strong> : null}
            <Destination url={url} review />
          </>
        }
        local={<Visit url={url} label={t.visit} />}
      />
      {reviewing ? (
        <Dialog title={t.review} onClose={close}>
          <div className="visit-review">
            {draft ? <strong>{t.draft}</strong> : null}
            <Destination url={url} review />
            <p>{t.verify}</p>
            <ul>
              <li>{t.secrets}</li>
              <li>{t.forms}</li>
              <li>{t.checkout}</li>
            </ul>
            <p>{t.return}</p>
            <div className="actions">
              <Visit url={url} label={t.visit} />
              <Button onClick={close}>{t.cancel}</Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

export function BrowserHandoff() {
  const t = useWords(words);
  const [address, setAddress] = useState('');
  const [link, setLink] = useState<URL>();
  const [wrong, setWrong] = useState(false);

  function prepare(event: FormEvent): void {
    event.preventDefault();
    const checked = checkedAddress(address.trim());
    setWrong(checked === undefined);
    setLink(checked);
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
          onChange={(event) => {
            setAddress(event.target.value);
            setLink(undefined);
            setWrong(false);
          }}
          {...(wrong ? { wrong: t.invalid } : {})}
        />
        <Button type="submit">{t.prepare}</Button>
      </form>
      {link ? (
        <div className="pd-panel card companions-code">
          <Destination url={link} />
          <div className="companions-actions">
            <Visit url={link} label={t.open} />
            <RemoteControl
              url={link}
              address={<Destination url={link} review />}
              local={<Visit url={link} label={t.visit} />}
            />
          </div>
          <p>{t.notice}</p>
        </div>
      ) : null}
    </section>
  );
}
