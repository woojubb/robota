import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/chat.css';
import '../styles/visitor.css';
import en from '../messages/en.json?chat';
import ko from '../messages/ko.json?chat';
import { VisitorPage } from './VisitorPage';

const slug = /^\/a\/([^/]+)/u.exec(location.pathname)?.[1] ?? '';
const embedded = new URLSearchParams(location.search).get('embed') === '1';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <VisitorPage slug={decodeURIComponent(slug)} embedded={embedded} messages={{ en, ko }} />
  </StrictMode>,
);
