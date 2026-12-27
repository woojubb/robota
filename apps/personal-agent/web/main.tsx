import React from 'react';
import ReactDOM from 'react-dom/client';

import { ProductTheme } from '@robota-sdk/product-design';
import '@robota-sdk/product-design/styles.css';

import { App } from './App.js';
import { createPersonalApi } from './shell/client.js';
import './main.css';

const root = document.getElementById('root');
if (root === null) throw new Error('The page has no #root element');
const wsUrl =
  document.querySelector('meta[name="ws-url"]')?.getAttribute('content')?.trim() ||
  `ws://${window.location.host}`;
const hosted =
  document.querySelector('meta[name="personal-agent-hosted"]')?.getAttribute('content') === 'true';

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ProductTheme>
      <div className="h-dvh w-screen overflow-hidden">
        <App wsUrl={wsUrl} hosted={hosted} api={createPersonalApi()} />
      </div>
    </ProductTheme>
  </React.StrictMode>,
);
