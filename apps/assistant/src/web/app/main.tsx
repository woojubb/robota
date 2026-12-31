import '@robota-sdk/product-design/styles.css';
import '@robota-sdk/product-design/workspace.css';
import { ProductTheme } from '@robota-sdk/product-design';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../styles/fonts.css';
import '../styles/tokens.css';
import '../styles/base.css';
import { App } from './App';

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <ProductTheme>
        <App />
      </ProductTheme>
    </StrictMode>,
  );
