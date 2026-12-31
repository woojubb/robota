import '@robota-sdk/product-design/styles.css';
import '@robota-sdk/product-design/workspace.css';
/** Brings the first page to life. It arrives complete, in the language of the address or the browser. */
import { StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';

import { LOCALES } from '../../shared/contract';
import { LocaleContext } from '../app/words';
import '../styles/tokens.css';
import '../styles/base.css';
import 'virtual:site-fonts.css';
import { APP } from './Frame';
import { Landing } from './Landing';
import './site.css';
import './line.css';
import './landing.css';

const root = document.getElementById('root');
const locale = LOCALES.find((name) => name === document.documentElement.lang);
if (root && locale)
  hydrateRoot(
    root,
    <StrictMode>
      <LocaleContext value={locale}>
        <Landing onSignedIn={() => location.assign(APP)} />
      </LocaleContext>
    </StrictMode>,
  );
