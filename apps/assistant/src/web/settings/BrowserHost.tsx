import { useWords } from '../app/words';
import { words } from '../messages/settings';
import { Select } from './controls';
import { Row } from './Row';
import { useSetting } from './use-setting';

/** Changing the renderer affects future public page actions only. */
export function BrowserHost() {
  const { browser: t } = useWords(words);
  const { profile, change, ...kept } = useSetting();
  const { browserHost, testBrowserAllowed } = profile;
  const unavailable = browserHost === 'test' ? t.paused : t.restricted;
  return (
    <Row
      title={t.server}
      note={t.scope}
      below={
        <div className="pd-notice setting-hint" id="browser-host-note">
          <p>{testBrowserAllowed ? t.notice : unavailable}</p>
        </div>
      }
      {...kept}
    >
      {() => (
        <Select
          label={t.server}
          hideLabel
          aria-describedby="browser-host-note"
          value={browserHost}
          disabled={!testBrowserAllowed && browserHost !== 'test'}
          onChange={({ target }) => {
            if (target.value === 'managed' || target.value === 'test')
              change({ browserHost: target.value });
          }}
        >
          <option value="managed">{t.managed}</option>
          <option value="test" disabled={!testBrowserAllowed}>{t.test}</option>
        </Select>
      )}
    </Row>
  );
}
