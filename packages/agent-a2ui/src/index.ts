import { A2UI_MIME_TYPE, dataOf, list } from './data.js';
import { ActionMessageSchema, AgentToRendererMessageSchema } from '@a2ui/web_core/v1_0';

import type { ActionMessage, AgentToRendererMessage } from '@a2ui/web_core/v1_0';

export type { ActionMessage, AgentToRendererMessage } from '@a2ui/web_core/v1_0';

export const A2UI_EXTENSION = 'https://a2ui.org/a2a-extension/a2ui/v1.0';
export { A2UI_MIME_TYPE };
export const A2UI_BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

/** Include the supported catalog IDs on each turn that can display UI. */
export function a2uiRendererMetadata(catalogIds: readonly string[] = [A2UI_BASIC_CATALOG]) {
  return { a2uiRendererCapabilities: { '1.0': { supportedCatalogIds: [...catalogIds] } } };
}

export interface IA2UIDataPart<T> {
  data: T[];
  metadata: { mimeType: typeof A2UI_MIME_TYPE };
}

/** Validate v1 wire envelopes. A renderer must also validate against its own catalog. */
export function parseA2UI(input: unknown): AgentToRendererMessage[] {
  return list(input).map((value) => AgentToRendererMessageSchema.parse(value));
}

export function toA2UIPart(
  messages: readonly AgentToRendererMessage[],
): IA2UIDataPart<AgentToRendererMessage> {
  return { data: parseA2UI(messages), metadata: { mimeType: A2UI_MIME_TYPE } };
}

export function toA2UIActionPart(action: ActionMessage): IA2UIDataPart<ActionMessage> {
  return { data: [ActionMessageSchema.parse(action)], metadata: { mimeType: A2UI_MIME_TYPE } };
}

/** Ignore other modalities. Accept both JSON and the reference client's decoded data parts. */
export function readA2UIPart(part: unknown): AgentToRendererMessage[] | undefined {
  const data = dataOf(part);
  return data === undefined ? undefined : parseA2UI(data);
}

export function readA2UIActions(part: unknown): ActionMessage[] | undefined {
  const data = dataOf(part);
  return data === undefined
    ? undefined
    : list(data).map((value) => ActionMessageSchema.parse(value));
}
