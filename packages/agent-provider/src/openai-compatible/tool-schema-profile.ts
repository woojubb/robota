import { PERMISSIVE_TOOL_SCHEMA_PROFILE } from '@robota-sdk/agent-core';

import type { TToolSchemaProjectionProfileBase } from '@robota-sdk/agent-core';

/**
 * Standard JSON Schema passes through, with the two containers the OpenAI wire refuses bare
 * declared: an array states its items and an object states its properties.
 */
export const OPENAI_WIRE_TOOL_SCHEMA_PROFILE: TToolSchemaProjectionProfileBase = {
  ...PERMISSIVE_TOOL_SCHEMA_PROFILE,
  arraysDeclareItems: true,
  objectsDeclareProperties: true,
};
