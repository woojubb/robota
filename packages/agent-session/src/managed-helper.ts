import { modelStepProvider } from '@robota-sdk/agent-core';
import type { TExecutionProvider } from '@robota-sdk/agent-core';

/** Why `auto` mode is refused under a managed provider, and what makes it available. */
export const MANAGED_AUTO_REFUSAL =
  'Auto mode is unavailable under a managed provider: its permission classifier must be built from an explicit model-step helperProvider, and the managed provider must declare isolatesHelperRequests. Configure a helperProvider, or use another permission mode.';

/** A helper serves side requests with chat; a provider that cannot answer model requests is refused. */
export function assertModelStepHelper(helper: TExecutionProvider | undefined): void {
  if (helper !== undefined) modelStepProvider(helper, 'the helper provider');
}
