import type { Tools } from '../managers/tool-manager';
import type { IToolWithEventService } from '../abstracts/abstract-tool-types';
import type { IToolExecutionContext, IToolResult, TToolParameters } from '../interfaces/tool';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import {
  isSnapshotableUniversalValue,
  isUniversalValueEqual,
} from '../utils/universal-value-equal';

export function registerAdmittedTool(tools: Tools, tool: IToolWithEventService): void {
  tools.addResultTool(
    tool.schema,
    async (parameters, context) => {
      if (!context) throw new Error('[AGENT] Missing ToolExecutionContext for tool execution');
      return executeWithToolAdmission(tool, parameters, context);
    },
    tool.provenance,
  );
}

/** The registration boundary covers standard and custom tools, including replacement tools. */
export async function executeWithToolAdmission(
  tool: IToolWithEventService,
  parameters: TToolParameters,
  context: IToolExecutionContext,
): Promise<IToolResult> {
  const { beforeToolEffect, ...bodyContext } = context;
  if (!beforeToolEffect) return tool.execute(parameters, context);
  // Hooks may retain the dispatch input. The admitted body must not share that reference while
  // the journal is waiting for acknowledgement.
  if (!isSnapshotableUniversalValue(parameters))
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_INVALID',
      'Tool parameters cannot be represented for effect admission',
    );
  const ownedParameters = structuredClone(parameters);
  if (!isUniversalValueEqual(parameters, ownedParameters))
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_INVALID',
      'Tool parameters changed while preparing effect admission',
    );
  const ownedContext = { ...bodyContext, parameters: ownedParameters };
  if (tool.executeWithAdmission)
    return tool.executeWithAdmission(ownedParameters, ownedContext, beforeToolEffect);
  await beforeToolEffect(ownedParameters);
  ownedContext.signal?.throwIfAborted();
  return tool.execute(ownedParameters, ownedContext);
}
