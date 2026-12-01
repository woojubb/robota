// Runs the native-runtime provider's unit tests against agent-core SOURCE instead of the published
// version the package pins, so a provider change that needs a new SDK export can be tested before the
// SDK release. Usage: ROBOTA_REPO=<checkout> npx vitest run --config <this file>
import { defineConfig } from 'vitest/config';
const W = `${process.env.ROBOTA_REPO}/packages`;
export default defineConfig({
  root: `${W}/agent-provider-native-runtime`,
  resolve: { alias: { '@robota-sdk/agent-core': `${W}/agent-core/src/index.ts` } },
  test: { environment: 'node' },
});
