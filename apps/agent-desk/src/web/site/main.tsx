import '@robota-sdk/product-design/styles.css';
import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';

import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/chat.css';
import '../styles/site.css';
import './leaving';
import { openingLocale, savedLocale, Site } from './Site';

const root = document.getElementById('root')!;
const site = (
  <StrictMode>
    <Site />
  </StrictMode>
);
// A public page arrives finished, in the language the server could tell. When this browser remembers
// another choice, the page is drawn anew in its place.
const locale = openingLocale(location.pathname, location.search, savedLocale());
if (root.hasChildNodes() && document.documentElement.lang === locale) hydrateRoot(root, site);
else createRoot(root).render(site);
