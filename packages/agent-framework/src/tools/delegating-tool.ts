import type {
  IEventService,
  IParameterValidationResult,
  IToolExecutionContext,
  IToolResult,
  IToolSchema,
  IToolWithEventService,
  TToolParameters,
} from '@robota-sdk/agent-core';

/** Execution policies share the underlying tool's identity, validation and event service. */
export abstract class DelegatingTool implements IToolWithEventService {
  constructor(protected readonly inner: IToolWithEventService) {}

  abstract readonly schema: IToolSchema;

  abstract execute(
    parameters: TToolParameters,
    context?: IToolExecutionContext,
  ): Promise<IToolResult>;

  get provenance() {
    return this.inner.provenance;
  }

  getName(): string {
    return this.inner.getName();
  }

  getDescription(): string {
    return this.inner.getDescription();
  }

  validate(parameters: TToolParameters): boolean {
    return this.inner.validate(parameters);
  }

  validateParameters(parameters: TToolParameters): IParameterValidationResult {
    return this.inner.validateParameters(parameters);
  }

  setEventService(eventService: IEventService | undefined): void {
    this.inner.setEventService(eventService);
  }
}
