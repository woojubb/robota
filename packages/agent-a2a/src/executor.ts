import { Message, Role, Task, TaskArtifactUpdateEvent, TaskStatusUpdateEvent } from '@a2a-js/sdk';
import {
  ContentTypeNotSupportedError,
  RequestMalformedError,
  UnsupportedOperationError,
} from '@a2a-js/sdk/errors';
import { AgentEvent, DefaultRequestHandler } from '@a2a-js/sdk/server';

import { textOf } from './shared.js';

import type { SendMessageRequest, StreamResponse } from '@a2a-js/sdk';
import type { AgentExecutor, ExecutionEventBus, ServerCallContext } from '@a2a-js/sdk/server';

export interface IA2ARunContext {
  readonly principal: string;
  readonly taskId: string;
  readonly contextId: string;
  readonly messageId: string;
  readonly signal: AbortSignal;
}

type TOutput = string | AsyncIterable<string>;
export type TA2ARun = (text: string, context: IA2ARunContext) => TOutput | Promise<TOutput>;

function validate(request: SendMessageRequest): void {
  const message = request.message;
  if (!message?.messageId || message.role !== Role.ROLE_USER || !message.parts.length) {
    throw new RequestMalformedError('Expected a user message with an ID and text.');
  }
  if (message.taskId) throw new UnsupportedOperationError('Send a new task in the same context.');
  if (
    message.parts.some(
      (part) =>
        part.content?.$case !== 'text' ||
        (part.mediaType && part.mediaType.split(';')[0].trim().toLowerCase() !== 'text/plain'),
    )
  ) {
    throw new ContentTypeNotSupportedError('Only plain text is supported.');
  }
  if (!textOf(message.parts).trim()) throw new RequestMalformedError('Empty user message.');
  const modes = request.configuration?.acceptedOutputModes;
  if (modes?.length && !modes.includes('text/plain')) {
    throw new ContentTypeNotSupportedError('Only plain text is supported.');
  }
}

/** Reject invalid input before the SDK allocates or mutates a task. */
export class TextRequestHandler extends DefaultRequestHandler {
  override async sendMessage(
    request: SendMessageRequest,
    context: ServerCallContext,
  ): Promise<Message | Task> {
    validate(request);
    return super.sendMessage(request, context);
  }

  override async *sendMessageStream(
    request: SendMessageRequest,
    context: ServerCallContext,
  ): AsyncGenerator<StreamResponse, void, undefined> {
    validate(request);
    yield* super.sendMessageStream(request, context);
  }
}

export function textExecutor(run: TA2ARun): AgentExecutor {
  const active = new WeakMap<ExecutionEventBus, () => void>();
  return {
    async execute({ taskId, contextId, userMessage, context }, bus) {
      const controller = new AbortController();
      const { signal } = controller;
      const status = (state: string) =>
        bus.publish(
          AgentEvent.statusUpdate(
            TaskStatusUpdateEvent.fromJSON({
              taskId,
              contextId,
              status: { state, timestamp: new Date().toISOString() },
            }),
          ),
        );
      active.set(bus, () => {
        controller.abort();
        status('TASK_STATE_CANCELED');
      });
      bus.publish(
        AgentEvent.task(
          Task.fromJSON({
            id: taskId,
            contextId,
            status: { state: 'TASK_STATE_WORKING', timestamp: new Date().toISOString() },
            history: [Message.toJSON(userMessage)],
          }),
        ),
      );
      try {
        const principal = context.user?.userName;
        if (!principal) throw new Error('Missing A2A principal.');
        const output = await run(textOf(userMessage.parts), {
          taskId,
          contextId,
          messageId: userMessage.messageId,
          signal,
          principal,
        });
        const artifactId = crypto.randomUUID();
        let append = false;
        const publish = (text: string, lastChunk: boolean) => {
          bus.publish(
            AgentEvent.artifactUpdate(
              TaskArtifactUpdateEvent.fromJSON({
                taskId,
                contextId,
                append,
                lastChunk,
                artifact: { artifactId, parts: [{ text, mediaType: 'text/plain' }] },
              }),
            ),
          );
          append = true;
        };
        if (signal.aborted) return;
        if (typeof output === 'string') {
          publish(output, true);
        } else {
          for await (const text of output) {
            if (signal.aborted) return;
            if (text) publish(text, false);
          }
          if (signal.aborted) return;
          publish('', true);
        }
        status('TASK_STATE_COMPLETED');
      } catch {
        if (!signal.aborted) status('TASK_STATE_FAILED');
      } finally {
        active.delete(bus);
      }
    },
    async cancelTask(_taskId, bus) {
      const cancel = active.get(bus);
      if (!cancel) throw new UnsupportedOperationError('Task is no longer running.');
      active.delete(bus);
      cancel();
    },
  };
}
