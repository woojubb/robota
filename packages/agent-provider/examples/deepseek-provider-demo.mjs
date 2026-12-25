#!/usr/bin/env node
/**
 * Offline DeepSeek definition and built-in default-composition verification.
 *
 * Usage (from this package): node examples/deepseek-provider-demo.mjs
 * Prerequisites: a built `@robota-sdk/agent-provider` (`pnpm --filter @robota-sdk/agent-provider build`).
 * On the source, without a build: node --conditions=source --import tsx examples/deepseek-provider-demo.mjs
 * This creates definitions only: no provider instances, environment-key resolution or requests.
 * Actual CLI wiring is covered by agent-cli/src/__tests__/product-assembly-equivalence.test.ts
 * ("offers the same provider surface"), not by inspecting generated bundle chunks.
 */
import { createDeepSeekProviderDefinition } from '@robota-sdk/agent-provider/deepseek';
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';

const PASS = 'YES ✓';
const FAIL = 'NO ✗';
let allPassed = true;

function check(label, condition) {
  const result = condition ? PASS : FAIL;
  if (!condition) allPassed = false;
  console.log(`  ${label}: ${result}`);
}

// ── Scenario 1: createDeepSeekProviderDefinition() public SDK API ─────────────
console.log(
  '\n=== Scenario 1: createDeepSeekProviderDefinition() returns correct definition ===\n',
);

const def = createDeepSeekProviderDefinition();

console.log(`  type: ${def.type}`);
console.log(`  displayName: ${def.displayName}`);
console.log(`  defaults.model: ${def.defaults?.model}`);
console.log(`  defaults.apiKey: ${def.defaults?.apiKey}`);
console.log(`  defaults.baseURL: ${def.defaults?.baseURL}`);
console.log(`  requiresApiKey: ${def.requiresApiKey}`);
console.log(`  modelCatalog.entries: ${def.modelCatalog?.map((e) => e.id).join(', ')}`);

check('type === "deepseek"', def.type === 'deepseek');
check('displayName === "DeepSeek"', def.displayName === 'DeepSeek');
check('defaults.model === "deepseek-flash"', def.defaults?.model === 'deepseek-flash');
check(
  'defaults.apiKey references DEEPSEEK_API_KEY',
  def.defaults?.apiKey?.includes('DEEPSEEK_API_KEY'),
);
check(
  'defaults.baseURL === "https://api.deepseek.com"',
  def.defaults?.baseURL === 'https://api.deepseek.com',
);
check('requiresApiKey === true', def.requiresApiKey === true);

const entries = def.modelCatalog ?? [];
const activeIds = entries.filter((e) => e.lifecycle === 'active').map((e) => e.id);
const offeredIds = entries.map((e) => e.id);

check('model catalog has active deepseek-flash', activeIds.includes('deepseek-flash'));
check('model catalog has active deepseek-v4-pro', activeIds.includes('deepseek-v4-pro'));
check('discontinued deepseek-chat is not offered', !offeredIds.includes('deepseek-chat'));
check('discontinued deepseek-reasoner is not offered', !offeredIds.includes('deepseek-reasoner'));

// ── Scenario 2: DeepSeek in the public built-in default composition ────────────
console.log('\n=== Scenario 2: DeepSeek is in the built-in default definitions ===\n');

const defs = createDefaultProviderDefinitions();
const deepseekDef = defs.find((d) => d.type === 'deepseek');
const allTypes = defs.map((d) => d.type);

console.log(`  provider types in built-in defaults: ${allTypes.join(', ')}`);

check('default definitions is an array', Array.isArray(defs));
check('deepseek entry present in default definitions', !!deepseekDef);
check('deepseek keeps its original position in the default list', allTypes[5] === 'deepseek');
check('deepseek displayName === "DeepSeek"', deepseekDef?.displayName === 'DeepSeek');

// ── Summary ───────────────────────────────────────────────────────────────────
console.log();
if (allPassed) {
  console.log('PASS — DeepSeek definition and built-in default composition verified offline.');
  process.exit(0);
} else {
  console.log('FAIL — one or more scenarios did not pass.');
  process.exit(1);
}
