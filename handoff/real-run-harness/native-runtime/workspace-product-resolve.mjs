// Resolution hook (see workspace-product-hook.mjs): maps @robota-sdk/agent-product to the workspace
// source; imports made from inside that source resolve as the CLI's own, so agent-core,
// agent-framework and the other SDK packages stay the single published copies the CLI loads.
import { pathToFileURL } from 'node:url';

const PRODUCT = '@robota-sdk/agent-product';
let productManifest;
let productSource;
let cliParent;

export function initialize(data) {
  productManifest = pathToFileURL(`${data.productDir}/package.json`).href;
  productSource = pathToFileURL(`${data.productDir}/src/`).href;
  cliParent = pathToFileURL(data.cliParent).href;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === PRODUCT || specifier.startsWith(`${PRODUCT}/`))
    return nextResolve(specifier, {
      ...context,
      parentURL: productManifest,
      conditions: ['source', ...context.conditions],
    });
  if (context.parentURL?.startsWith(productSource) && specifier.startsWith('@robota-sdk/'))
    return nextResolve(specifier, { ...context, parentURL: cliParent });
  return nextResolve(specifier, context);
}
