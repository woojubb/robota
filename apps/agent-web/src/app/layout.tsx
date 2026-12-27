import { ProductTheme } from '@robota-sdk/product-design';
import '@robota-sdk/product-design/styles.css';
import { loadWebProductConfig } from '../lib/product-config';

import type { Metadata } from 'next';
import type { ReactElement, ReactNode } from 'react';
import './globals.css';

export function generateMetadata(): Metadata {
  const { identity } = loadWebProductConfig({ ...process.env });
  return {
    title: `${identity.displayName} Remote`,
    description: `Browser remote client for a ${identity.displayName} session`,
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>): ReactElement {
  return (
    <html lang="en" className="h-full" data-pd-palette="graphite">
      <body>
        {/* /remote (the only route this app hosts) already renders its own `main`
            landmark — `RemoteClient` owns it in every state, including `ConversationView`'s own once
            a conversation starts. A `main` here too would nest one `main` inside another, which a
            shared root layout has no way to know is safe for a given route. Layout stays a plain,
            unlandmarked wrapper. */}
        <ProductTheme>{children}</ProductTheme>
      </body>
    </html>
  );
}
