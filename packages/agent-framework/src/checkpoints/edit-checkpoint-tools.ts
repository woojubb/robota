import { DelegatingTool } from '../tools/delegating-tool.js';

import type { IEditCheckpointRecorder } from './edit-checkpoint-types.js';
import type {
  IToolExecutionContext,
  IToolResult,
  IToolSchema,
  IToolWithEventService,
  TToolParameters,
} from '@robota-sdk/agent-core';

const CHECKPOINTED_TOOL_NAMES = new Set(['Write', 'Edit']);

export function isCheckpointedFileTool(toolName: string): boolean {
  return CHECKPOINTED_TOOL_NAMES.has(toolName);
}

export function wrapEditCheckpointTools(
  tools: readonly IToolWithEventService[],
  recorder: IEditCheckpointRecorder,
): IToolWithEventService[] {
  return tools.map((tool) =>
    isCheckpointedFileTool(tool.getName())
      ? new EditCheckpointToolWrapper(tool, recorder)
      : tool,
  );
}

class EditCheckpointToolWrapper extends DelegatingTool {
  readonly schema: IToolSchema;

  constructor(
    delegate: IToolWithEventService,
    private readonly recorder: IEditCheckpointRecorder,
  ) {
    super(delegate);
    this.schema = delegate.schema;
  }

  async execute(parameters: TToolParameters, context: IToolExecutionContext): Promise<IToolResult> {
    const filePath = extractFilePath(parameters);
    if (filePath) {
      await this.recorder.captureFile(filePath);
    }
    return this.inner.execute(parameters, context);
  }
}

function extractFilePath(parameters: TToolParameters): string | undefined {
  if (!parameters || typeof parameters !== 'object') return undefined;
  const value = parameters.filePath;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
