import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { robotaEnvironment } from '../../products/robota.mjs';
import { workspaceSdkBrowserAliases } from '../../scripts/dev/workspace-sdk-manifests.mjs';

import {
  parsePublicProductConfig,
  productConfigEntries,
  publicProductConfig,
  type IPublicProductConfig,
} from '@robota-sdk/product-config';
import { loadProductConfig } from '@robota-sdk/product-config/node';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {
  defaultClientConditions,
  defineConfig,
  type ConfigEnv,
  type UserConfig,
  type ViteDevServer,
} from 'vite';

/**
 * Clients share the UI, build identity and sandbox policy. Each receives its own entry and
 * relative assets so a desktop file load never needs the CLI's loopback page.
 *
 * The built page carries a strict CSP: it may reach only a loopback WebSocket (its sidecar). The dev
 * server goes without it, because Vite injects an inline HMR preamble the policy would block. The
 * desktop app additionally pins the exact port through a response header. The policy is injected into
 * the HTML entries Vite builds only: `public/app-sandbox.html` is copied verbatim and keeps its own.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  'connect-src ws://127.0.0.1:* ws://localhost:*',
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "frame-src 'self'",
].join('; ');

function installAppSandboxNetworkPolicy(server: Pick<ViteDevServer, 'middlewares'>): void {
  server.middlewares.use((request, response, next) => {
    if (request.url?.split('?')[0] === '/app-sandbox.html') {
      response.setHeader('Connection-Allowlist', '()');
    }
    next();
  });
}

function selectedPublicProductConfig(): IPublicProductConfig {
  // The product generator writes both files at the root of the workspace this file is in. A dependency
  // says nothing about that root: an installed one lies in the package store. Vite keeps this file's
  // own URL when it bundles the config.
  const productDirectory = fileURLToPath(new URL('../../.product', import.meta.url));
  const publicFile = resolve(productDirectory, 'public-config.json');
  const identityFile = resolve(productDirectory, 'identity.json');
  const hasPublic = existsSync(publicFile);
  const hasIdentity = existsSync(identityFile);
  if (hasPublic !== hasIdentity)
    throw new Error(
      'Generated product identity and public configuration must be present together.',
    );
  if (!hasPublic)
    return publicProductConfig(
      loadProductConfig({
        environment: robotaEnvironment({ ...process.env }, process.env.HOME ?? homedir()),
      }),
    );

  const product = parsePublicProductConfig(JSON.parse(readFileSync(publicFile, 'utf8')));
  const projected = product as unknown as Record<string, Record<string, unknown>>;
  const embedded = JSON.parse(readFileSync(identityFile, 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  for (const { section, field, descriptor } of productConfigEntries()) {
    if (descriptor.phase !== 'identity' || descriptor.exposure !== 'public') continue;
    if (
      JSON.stringify(projected[section]?.[field]) !== JSON.stringify(embedded[section]?.[field])
    ) {
      throw new Error('Generated public configuration conflicts with embedded product identity.');
    }
  }
  return product;
}

/** The page's configuration for one product, read from nothing but its arguments. */
export function guiWebConfig(
  product: IPublicProductConfig,
  { command, mode }: Pick<ConfigEnv, 'command' | 'mode'>,
): UserConfig {
  const useWorkspaceSdk = mode === 'workspace-sdk' || mode === 'desktop-workspace-sdk';
  const entry = mode === 'desktop' || mode === 'desktop-workspace-sdk' ? 'desktop' : 'cli-browser';
  return {
    define: { __PRODUCT_PUBLIC_CONFIG__: JSON.stringify(product) },
    base: './',
    // The dev server reads product packages from their TypeScript source (`product-source` export condition), so
    // `pnpm gui:dev` hot-reloads edits to them too and needs no build; `vite build` keeps using their `dist`.
    resolve: {
      alias: useWorkspaceSdk ? workspaceSdkBrowserAliases(new URL('../../', import.meta.url)) : [],
      dedupe: useWorkspaceSdk ? ['react', 'react-dom'] : [],
      conditions:
        command === 'serve' ? ['product-source', ...defaultClientConditions] : [...defaultClientConditions],
    },
    plugins: [
      {
        name: 'workspace-entry',
        transformIndexHtml: {
          order: 'pre',
          handler: (html) => html
            .replace('<html ', `<html data-agent-host="${entry}" `)
            .replace('./src/cli-browser.ts', `./src/${entry}.ts`),
        },
      },
      {
        name: 'app-sandbox-network-policy',
        configureServer: installAppSandboxNetworkPolicy,
        configurePreviewServer: installAppSandboxNetworkPolicy,
      },
      {
        name: 'product-page-title',
        transformIndexHtml: (html) =>
          html.replace(
            '<title></title>',
            `<title>${product.identity.displayName.replace(/[&<>"']/g, (value) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!)}</title>`,
          ),
      },
      react(),
      tailwindcss(),
      {
        name: 'agent-built-page-csp',
        apply: 'build',
        transformIndexHtml: () => [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
            injectTo: 'head-prepend',
          },
        ],
      },
    ],
    build: {
      outDir: `dist/${entry}`,
      emptyOutDir: true,
      // Recent browsers and Electron's bundled Chromium only — no legacy down-transpile.
      target: 'esnext',
      // Fonts stay files: the page's CSP loads fonts from 'self' only, and a `data:` URI is not 'self'.
      assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/u.test(file) ? false : undefined),
    },
    // The dev server pre-bundles dependencies too; the same target keeps it from down-transpiling them.
    optimizeDeps: { esbuildOptions: { target: 'esnext' } },
  };
}

export default defineConfig((env) => guiWebConfig(selectedPublicProductConfig(), env));
