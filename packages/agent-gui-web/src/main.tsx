import React from 'react';
import { ProductTheme } from '@robota-sdk/product-design';
import ReactDOM from 'react-dom/client';

import type { IWebProductIdentity } from '@robota-sdk/agent-ui-web/client';
declare const __PRODUCT_PUBLIC_CONFIG__: IWebProductIdentity;

import { App } from './App.js';
import { ErrorBoundary } from './error-boundary.js';
import type { IGuiHost } from './gui-host.js';
import { requireRootElement } from './root-element.js';
import './main.css';

export const buildIdentity = __PRODUCT_PUBLIC_CONFIG__;

export function mountWorkspace(host: IGuiHost, product: IWebProductIdentity): void {
  ReactDOM.createRoot(requireRootElement(document)).render(
    <React.StrictMode>
      <ErrorBoundary>
        <ProductTheme>
          <div className="workspace">
            <App host={host} product={product} />
          </div>
        </ProductTheme>
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
