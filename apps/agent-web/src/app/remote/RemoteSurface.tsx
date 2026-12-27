'use client';

import dynamic from 'next/dynamic';
import { useMemo, type ReactElement } from 'react';
import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
import type { IPublicProductConfig } from '@robota-sdk/product-config';

const RemoteClient = dynamic(
  () =>
    import('@/remote-client/components/RemoteClient').then((module) => ({
      default: module.RemoteClient,
    })),
  { ssr: false, loading: () => <main className="pairing-guide">Loading remote client…</main> },
);

export function RemoteSurface({ product }: { product: IPublicProductConfig }): ReactElement {
  const cryptoContext = useMemo(
    () => createIdentityContext(product.crypto.namespace),
    [product.crypto.namespace],
  );
  return (
    <div className="remote-viewport">
      <RemoteClient
        product={product}
        cryptoContext={cryptoContext}
        credentialDatabase={product.storage.browserCredentialDatabase}
      />
    </div>
  );
}
