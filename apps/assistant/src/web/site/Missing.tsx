import { staticPath } from '../../shared/static-pages';
import { useLocale } from '../app/words';
import { Frame } from './Frame';
import { Line, Moment } from './Line';
import { useSiteWords } from './words';

/** The answer to an address that leads nowhere, with the way on as what comes next. */
export function Missing() {
  const locale = useLocale();
  const { missing, example } = useSiteWords();
  return (
    <Frame page="missing">
      <div className="missing page">
        <Line>
          <Moment time={example.now} state="now">
            <h1>{missing.title}</h1>
            <p>{missing.text}</p>
          </Moment>
          <Moment state="next">
            <a href={staticPath('landing', locale)}>{missing.home}</a>
          </Moment>
        </Line>
      </div>
    </Frame>
  );
}
