/** The first page: one promise and one field for an address, and what the assistant does, told on its line of time. */
import { Action, ProductMark } from '@robota-sdk/product-design';

import { useState } from 'react';

import { LIMITS, type ISessionView } from '../../shared/contract';
import { fill } from '../app/words';
import { Icon } from '../ui/Icon';
import { Flight } from '../ui/Flight';
import { APP, Frame } from './Frame';
import { Line, Moment, Said } from './Line';
import { Morning, SearchResults } from './Morning';
import { SignInForm } from './SignInForm';
import { useSession } from './session';
import { Filled, useSiteWords } from './words';

interface IEntryProps {
  session: ISessionView | undefined;
  onSignedIn: () => void;
  resumes?: boolean;
}

/** The field for the address, or the way in for somebody who is signed in, on the same spot. */
function Entry({ session, onSignedIn, resumes = false }: IEntryProps) {
  const { frame, hero } = useSiteWords();
  const signedIn = session?.signedIn === true;
  return (
    <div className="stack entry">
      <div data-away={signedIn ? '' : undefined}>
        <SignInForm closed={session?.signUp === false} resumes={resumes} onSignedIn={onSignedIn} />
      </div>
      {signedIn ? (
        <div>
          <a className="pd-action" data-pd-variant="primary" href={APP}>
            {frame.open}
          </a>
          <p>{hero.welcome}</p>
        </div>
      ) : null}
    </div>
  );
}

const examples = ['agenda', 'memory', 'globe'] as const;

export function Preview() {
  const {
    hero: { day, examples: labels },
    morning: { remembers, looks },
  } = useSiteWords();
  const [scene, choose] = useState<(typeof examples)[number]>('agenda');
  return (
    <>
      <div className="preview-picks" role="group" aria-label={day.label}>
        {examples.map((name) => (
          <Action
            key={name}
            label={labels[name]}
            variant="ghost"
            icon={<Icon name={name} />}
            aria-pressed={scene === name}
            onClick={() => choose(name)}
          />
        ))}
      </div>
      <div className="preview-scenes" aria-live="polite">
        <div aria-hidden={scene !== 'agenda'}>
          <Line label={day.label}>
            <Moment time={day.yesterday}>
              <Said>{day.said}</Said>
            </Moment>
            <Moment>
              <p>{day.answer}</p>
            </Moment>
            <Moment time="14:00" state="due">
              <p>{day.told}</p>
            </Moment>
            <Moment time="15:00" state="next">
              <p>{day.next}</p>
            </Moment>
            <Moment time="19:00" state="next">
              <p>{day.later}</p>
            </Moment>
          </Line>
        </div>
        <div aria-hidden={scene !== 'memory'}>
          <Line label={labels.memory}>
            <Moment time="10:12">
              <Said>{remembers.said}</Said>
            </Moment>
            <Moment>
              <p className="note">
                {remembers.from} · {remembers.used.join(' · ')}
              </p>
              <p>{remembers.answer}</p>
            </Moment>
          </Line>
        </div>
        <div aria-hidden={scene !== 'globe'}>
          <Line label={labels.globe}>
            <Moment time="10:13">
              <Said>{looks.query}</Said>
            </Moment>
            <SearchResults />
          </Line>
        </div>
      </div>
    </>
  );
}

function Hero(props: IEntryProps) {
  const { brand, hero } = useSiteWords();
  const { day } = hero;
  return (
    <section className="hero page two">
      <div className="hero-words">
        <h1>
          {hero.title.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </h1>
        <p className="lede">{hero.lede}</p>
        <Entry {...props} />
      </div>
      <div className="preview">
        <Flight />
        <div className="preview-window">
          <div className="preview-title" aria-hidden="true">
            <ProductMark size={24} />
            <b>{brand}</b>
            <span>{day.label}</span>
          </div>
          <Preview />
        </div>
      </div>
    </section>
  );
}

function Free() {
  const { free } = useSiteWords();
  const { messages, searches, letters } = free.amounts;
  return (
    <section className="free">
      <div className="page two">
        <div className="words">
          <h2>{free.title}</h2>
          <p>{free.text}</p>
          <p className="note">{free.note}</p>
        </div>
        <Line>
          <Moment time={free.at}>
            <p>{free.filled}</p>
            <dl className="amounts">
              {[messages, searches, letters].map((row) => (
                <div key={row.what}>
                  <dt>
                    {row.what}
                    {'note' in row ? <small>{fill(String(row.note), LIMITS)}</small> : null}
                  </dt>
                  <dd>{fill(row.amount, LIMITS)}</dd>
                </div>
              ))}
            </dl>
          </Moment>
          <Moment time="20:40">
            <p>{free.used}</p>
          </Moment>
          <Moment time="21:00" state="due">
            <p>{free.told}</p>
            <p className="note">{free.always}</p>
          </Moment>
        </Line>
      </div>
    </section>
  );
}

function Questions() {
  const { questions } = useSiteWords();
  const credits = {
    met: <a href="https://api.met.no/weatherapi/locationforecast/2.0/documentation">MET Norway</a>,
    license: <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>,
    kma: <a href="https://www.data.go.kr/data/15084084/openapi.do">{questions.kma}</a>,
  };
  return (
    <section className="questions page">
      <div className="two">
        <div className="words">
          <h2>{questions.title}</h2>
        </div>
        <span className="passing" />
      </div>
      <dl>
        {questions.list.map(({ q, a }) => (
          <div className="two" key={q}>
            <dt>{q}</dt>
            <dd>
              <Filled text={a} parts={credits} />
            </dd>
          </div>
        ))}
      </dl>
      <div className="two">
        <span />
        <span className="passing" />
      </div>
    </section>
  );
}

/** The page ends where the conversation goes on: at now, with what comes next below it. */
function End(props: IEntryProps) {
  const { end, example } = useSiteWords();
  return (
    <section className="end">
      <div className="page two">
        <h2>{end.title}</h2>
        <Line>
          <Moment time={example.now} state="now">
            <Entry {...props} />
          </Moment>
          <Moment state="next">
            <p>
              {end.next} <b>{end.first}</b>
            </p>
          </Moment>
        </Line>
      </div>
    </section>
  );
}

export function Landing({ onSignedIn }: { onSignedIn: () => void }) {
  const session = useSession();
  const entry = { session, onSignedIn };
  return (
    <Frame page="landing" signedIn={session?.signedIn === true}>
      <Hero {...entry} resumes />
      <Morning />
      <Free />
      <Questions />
      <End {...entry} />
    </Frame>
  );
}
