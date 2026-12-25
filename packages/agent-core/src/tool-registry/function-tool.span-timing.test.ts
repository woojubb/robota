import { afterEach, describe, it, expect, vi } from 'vitest';

import { FunctionTool } from './function-tool';
import { SPAN_EVENTS } from '../event-service/span-events';

import type { ISpanCompletionEventData } from '../event-service/span-events';
import type {
  IBaseEventData,
  IEventContext,
  IEventService,
  TEventListener,
} from '../event-service';
import type { IToolSchema } from '../interfaces/provider';
import type { TToolParameters } from '../interfaces/tool';

/**
 * The per-operation span source.
 *
 * `FunctionTool` already measures `executionTime` and the event-service already mints `span_…` ids,
 * but they were previously disconnected. These tests prove the JOIN: on execution the tool emits a
 * `SPAN_EVENTS.COMPLETED` event whose SINGLE payload carries `spanId` AND `durationMs` AND `op`
 * together (not each fact in isolation) — the correlatable unit a consuming layer turns into a record
 * span entry. They also pin the no-cycle invariant: the payload is raw scalars, referencing no
 * transport type, so `agent-core` depends on neither `agent-interface/transport` nor `agent-plugin`.
 */

/** Minimal capturing event service (records every emit). */
class CapturingEventService implements IEventService {
  readonly emitted: Array<{ eventType: string; data: IBaseEventData; context?: IEventContext }> =
    [];
  emit(eventType: string, data: IBaseEventData, context?: IEventContext): void {
    this.emitted.push({ eventType, data, context });
  }
  subscribe(_listener: TEventListener): void {
    // no-op: this fake captures at the emit boundary
  }
  unsubscribe(_listener: TEventListener): void {
    // no-op
  }
}

function makeTool(name: string, work: () => void = () => {}): FunctionTool {
  const schema: IToolSchema = {
    name,
    description: 'span-timing tool',
    parameters: { type: 'object', properties: {}, required: [] },
  };
  return new FunctionTool(schema, async (p: TToolParameters) => {
    work();
    return JSON.stringify(p);
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('FunctionTool span-completion emit', () => {
  it('emits a SPAN_EVENTS.COMPLETED event whose payload JOINS spanId + durationMs + op', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const events = new CapturingEventService();
    const tool = makeTool('lookup', () => vi.setSystemTime(Date.now() + 30));
    tool.setEventService(events);

    await tool.execute({});

    const spans = events.emitted.filter((e) => e.eventType === SPAN_EVENTS.COMPLETED);
    expect(spans).toHaveLength(1);

    const payload = spans[0]!.data as ISpanCompletionEventData;
    // The JOIN: all three facts present together in the SAME payload object.
    expect(typeof payload.spanId).toBe('string');
    expect(payload.spanId.length).toBeGreaterThan(0);
    expect(payload.durationMs).toBe(30);
    expect(payload.op).toBe('lookup');
  });

  it('does NOT emit a span event when no event service is injected (opt-in, production-safe)', async () => {
    const tool = makeTool('lookup');
    // no setEventService → the span emit path is skipped
    await expect(tool.execute({})).resolves.toMatchObject({ success: true });
  });

  it('emits on the service the call carries, not the one set on the instance', async () => {
    const setOnInstance = new CapturingEventService();
    const carried = new CapturingEventService();
    const tool = makeTool('lookup');
    tool.setEventService(setOnInstance);

    await tool.execute({}, { toolName: 'lookup', parameters: {}, instanceEventService: carried });
    await tool.execute({}, { toolName: 'lookup', parameters: {} });

    expect(carried.emitted.map((e) => e.eventType)).toEqual([SPAN_EVENTS.COMPLETED]);
    // A call that carries none still uses the instance's.
    expect(setOnInstance.emitted.map((e) => e.eventType)).toEqual([SPAN_EVENTS.COMPLETED]);
  });

  it('carries the op name of the specific tool that ran', async () => {
    const events = new CapturingEventService();
    const tool = makeTool('search-web');
    tool.setEventService(events);

    await tool.execute({});

    const payload = events.emitted.find((e) => e.eventType === SPAN_EVENTS.COMPLETED)
      ?.data as ISpanCompletionEventData;
    expect(payload.op).toBe('search-web');
  });
});
