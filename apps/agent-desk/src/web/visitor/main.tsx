import '@robota-sdk/product-design/styles.css';
import { ProductTheme } from '@robota-sdk/product-design';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/chat.css';
import '../styles/visitor.css';
import en from '../messages/en.json?chat';
import ko from '../messages/ko.json?chat';
import { readSlug, VisitorPage } from './VisitorPage';

const embedded = new URLSearchParams(location.search).get('embed') === '1';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ProductTheme>
      <VisitorPage slug={readSlug(location.pathname)} embedded={embedded} messages={{ en, ko }} />
    </ProductTheme>
  </StrictMode>,
);
