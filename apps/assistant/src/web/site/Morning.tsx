/** One morning of the conversation as the application shows it, and beside each scene what is promised there. */
import type { ReactNode } from 'react';

import { LIMITS } from '../../shared/contract';
import { fill } from '../app/words';
import { Drawn, Line, Moment, Said } from './Line';
import { useSiteWords } from './words';

function Scene({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="scene two">
      <div className="words">
        <h3>{title}</h3>
        <p>{fill(text, LIMITS)}</p>
      </div>
      <Line>{children}</Line>
    </div>
  );
}

function Speaks() {
  const { brand, example, morning } = useSiteWords();
  const { title, text, push, told } = morning.speaks;
  return (
    <Scene title={title} text={text}>
      <Moment time="9:00" state="due">
        <div className="push">
          <b>{brand}</b>
          <span>{example.now}</span>
          <p>{push}</p>
        </div>
        <p>{told}</p>
        <div className="actions">
          <Drawn variant="primary">{example.done}</Drawn>
          <Drawn>{example.hour}</Drawn>
          <Drawn>{example.tomorrow}</Drawn>
        </div>
      </Moment>
    </Scene>
  );
}

function Remembers() {
  const { example, morning } = useSiteWords();
  const { title, text, said, from, used, answer, list, facts } = morning.remembers;
  return (
    <Scene title={title} text={text}>
      <Moment time="10:12">
        <Said>{said}</Said>
      </Moment>
      <Moment time="10:12">
        <p className="note">
          {from}{' '}
          {used.map((memory) => (
            <u key={memory}>{memory}</u>
          ))}
        </p>
        <p>{answer}</p>
        <div className="pd-panel card facts">
          <p>{list}</p>
          <ul>
            {facts.map((fact) => (
              <li key={fact.text}>
                <span>
                  {fact.text}
                  <small>{fact.from}</small>
                </span>
                <span className="note">
                  <span>{example.correct}</span> <span>{example.delete}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Moment>
    </Scene>
  );
}

export function SearchResults() {
  const { did, found } = useSiteWords().morning.looks;
  return (
    <Moment time="10:13">
      <p className="note">{did}</p>
      <ol className="found">
        {found.map((place) => (
          <li key={place.text}>
            {place.text}
            <u>{place.source}</u>
          </li>
        ))}
      </ol>
    </Moment>
  );
}

function Looks() {
  const { title, text, said } = useSiteWords().morning.looks;
  return (
    <Scene title={title} text={text}>
      <Moment time="10:13">
        <Said>{said}</Said>
      </Moment>
      <SearchResults />
    </Scene>
  );
}

function Asks() {
  const { asks } = useSiteWords().morning;
  return (
    <Scene title={asks.title} text={asks.text}>
      <Moment time="10:20">
        <Said>{asks.said}</Said>
      </Moment>
      <Moment time="10:20" state="due">
        <p>{asks.answer}</p>
        <div className="pd-panel card letter" data-asks="">
          <p>{asks.check}</p>
          <dl>
            <dt>{asks.toLabel}</dt>
            <dd>{asks.to}</dd>
            <dt>{asks.subjectLabel}</dt>
            <dd>{asks.subject}</dd>
          </dl>
          <p>{asks.body}</p>
          <div className="actions">
            <Drawn variant="primary">{asks.send}</Drawn>
            <Drawn>{asks.edit}</Drawn>
            <Drawn variant="quiet">{asks.decline}</Drawn>
          </div>
        </div>
      </Moment>
    </Scene>
  );
}

export function Morning() {
  const { morning } = useSiteWords();
  return (
    <section className="morning">
      <div className="page">
        <div className="scene two">
          <div className="words">
            <h2>{morning.title}</h2>
            <p>{morning.lede}</p>
          </div>
          <Line>{null}</Line>
        </div>
        <Speaks />
        <Remembers />
        <Looks />
        <Asks />
      </div>
    </section>
  );
}
