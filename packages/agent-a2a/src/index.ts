import {
  A2A_PROTOCOL_VERSION,
  AgentCard,
  CancelTaskRequest,
  GetTaskRequest,
  SendMessageRequest,
  SubscribeToTaskRequest,
  TaskState,
} from '@a2a-js/sdk';
import {
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  RestTransportFactory,
} from '@a2a-js/sdk/client';

import { serviceUrl, textOf } from './shared.js';

import type { Client } from '@a2a-js/sdk/client';
import type { Message, StreamResponse, Task, TaskStatus } from '@a2a-js/sdk';

export interface IA2AConnectionOptions {
  /** An optional card path on the configured origin. Discovery is always anonymous. */
  cardPath?: string;
  /** Pin the endpoint before sending credentials. The token is obtained per request. */
  auth?: { endpoint: string; token: () => string | Promise<string> };
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

export interface IA2ASendOptions {
  signal?: AbortSignal;
  contextId?: string;
  taskId?: string;
  messageId?: string;
  returnImmediately?: boolean;
}

export type TA2AState =
  | 'submitted'
  | 'working'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'input-required'
  | 'rejected'
  | 'auth-required';

export interface IA2ATask {
  kind: 'task';
  id: string;
  contextId: string;
  state: TA2AState;
  text: string;
}

export type TA2AReply =
  IA2ATask | { kind: 'message'; text: string; contextId: string; messageId: string };
export type TA2AEvent =
  | TA2AReply
  | { kind: 'status'; id: string; contextId: string; state: TA2AState; text: string }
  | {
      kind: 'artifact';
      id: string;
      contextId: string;
      artifactId: string;
      append: boolean;
      lastChunk: boolean;
      text: string;
    };

export interface IA2AAgent {
  /** The connected reference client for structured parts, task lists and protocol extensions. */
  readonly client: Client;
  readonly name: string;
  readonly streaming: boolean;
  readonly skills: readonly { id: string; name: string; description: string }[];
  send(text: string, options?: IA2ASendOptions): Promise<TA2AReply>;
  stream(text: string, options?: IA2ASendOptions): AsyncIterable<TA2AEvent>;
  get(id: string, signal?: AbortSignal): Promise<IA2ATask>;
  cancel(id: string, signal?: AbortSignal): Promise<IA2ATask>;
  subscribe(id: string, signal?: AbortSignal): AsyncIterable<TA2AEvent>;
}

function stateOf(status: TaskStatus | undefined): TA2AState {
  switch (status?.state) {
    case TaskState.TASK_STATE_SUBMITTED:
      return 'submitted';
    case TaskState.TASK_STATE_WORKING:
      return 'working';
    case TaskState.TASK_STATE_COMPLETED:
      return 'completed';
    case TaskState.TASK_STATE_FAILED:
      return 'failed';
    case TaskState.TASK_STATE_CANCELED:
      return 'canceled';
    case TaskState.TASK_STATE_INPUT_REQUIRED:
      return 'input-required';
    case TaskState.TASK_STATE_REJECTED:
      return 'rejected';
    case TaskState.TASK_STATE_AUTH_REQUIRED:
      return 'auth-required';
    default:
      throw new Error('Invalid A2A task status.');
  }
}

function taskOf(task: Task): IA2ATask {
  if (!task.id || !task.contextId) throw new Error('Invalid A2A task identifiers.');
  return {
    kind: 'task',
    id: task.id,
    contextId: task.contextId,
    state: stateOf(task.status),
    text: task.artifacts.length
      ? task.artifacts.map((a) => textOf(a.parts)).join('\n')
      : textOf(task.status?.message?.parts ?? []),
  };
}

function replyOf(result: Message | Task): TA2AReply {
  if ('id' in result) return taskOf(result);
  if (!result.messageId || !result.parts.length) throw new Error('Invalid A2A message.');
  return {
    kind: 'message',
    text: textOf(result.parts),
    contextId: result.contextId,
    messageId: result.messageId,
  };
}

async function* events(
  stream: AsyncIterable<StreamResponse>,
  enabled: boolean,
): AsyncIterable<TA2AEvent> {
  if (!enabled) throw new Error('This agent does not advertise A2A streaming.');
  for await (const { payload } of stream) {
    if (!payload) throw new Error('Empty A2A stream event.');
    if (payload.$case === 'message' || payload.$case === 'task') {
      yield replyOf(payload.value);
    } else if (payload.$case === 'statusUpdate') {
      const { taskId, contextId, status } = payload.value;
      yield {
        kind: 'status',
        id: taskId,
        contextId,
        state: stateOf(status),
        text: textOf(status?.message?.parts ?? []),
      };
    } else {
      const { taskId, contextId, artifact, append, lastChunk } = payload.value;
      if (!artifact?.artifactId) throw new Error('Invalid A2A artifact.');
      yield {
        kind: 'artifact',
        id: taskId,
        contextId,
        artifactId: artifact.artifactId,
        append,
        lastChunk,
        text: textOf(artifact.parts),
      };
    }
  }
}

function request(text: string, options: IA2ASendOptions): SendMessageRequest {
  if (!text.trim()) throw new Error('A2A requires a non-empty message.');
  return SendMessageRequest.fromJSON({
    message: {
      messageId: options.messageId ?? crypto.randomUUID(),
      role: 'ROLE_USER',
      contextId: options.contextId,
      taskId: options.taskId,
      parts: [{ text, mediaType: 'text/plain' }],
    },
    configuration: {
      acceptedOutputModes: ['text/plain'],
      returnImmediately: options.returnImmediately,
    },
  });
}

/** Discover an A2A service at a trusted origin and delegate text using its preferred supported binding. */
export async function connectA2A(
  origin: string,
  options: IA2AConnectionOptions = {},
): Promise<IA2AAgent> {
  const base = serviceUrl(origin);
  if (base.pathname !== '/')
    throw new Error('Pass the service origin and use cardPath for custom discovery.');
  const transport = options.fetch ?? fetch;
  const auth = options.auth;
  const pinned = auth && serviceUrl(auth.endpoint);
  const discovery: typeof fetch = (input, init) => {
    const url = serviceUrl(input instanceof Request ? input.url : input.toString());
    if (url.origin !== base.origin)
      throw new Error('A2A discovery must stay on the configured origin.');
    return transport(input, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: options.signal,
    });
  };
  const discoveryResult = await new DefaultAgentCardResolver({ fetchImpl: discovery }).resolve(
    base.origin,
    options.cardPath,
  );
  const card = AgentCard.fromJSON(discoveryResult);
  if (!card.name.trim() || !card.capabilities) throw new Error('Invalid A2A Agent Card.');
  if (card.capabilities.extensions.some((extension) => extension.required)) {
    throw new Error('This agent requires an unsupported A2A extension.');
  }
  const selected = card.supportedInterfaces.find((entry) => {
    if (
      entry.protocolVersion !== A2A_PROTOCOL_VERSION ||
      !['JSONRPC', 'HTTP+JSON'].includes(entry.protocolBinding)
    )
      return false;
    const url = serviceUrl(entry.url);
    return pinned ? url.href === pinned.href : url.origin === base.origin;
  });
  if (!selected) throw new Error('No trusted A2A 1.0 JSON-RPC or HTTP+JSON endpoint.');
  const endpoint = serviceUrl(selected.url);
  const fetchImpl: typeof fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input.toString());
    const rest =
      selected.protocolBinding === 'HTTP+JSON' &&
      target.pathname.startsWith(endpoint.pathname.replace(/\/+$/u, '') + '/');
    if (target.origin !== endpoint.origin || (!rest && target.pathname !== endpoint.pathname)) {
      throw new Error('A2A request left the configured endpoint.');
    }
    const headers = new Headers(init?.headers);
    if (auth) headers.set('Authorization', 'Bearer ' + (await auth.token()));
    return transport(input, { ...init, headers, redirect: 'error', credentials: 'omit' });
  };
  const factory = new ClientFactory({
    transports: [
      new JsonRpcTransportFactory({ fetchImpl }),
      new RestTransportFactory({ fetchImpl }),
    ],
  });
  const client = await factory.createFromAgentCard({ ...card, supportedInterfaces: [selected] });
  const streaming = card.capabilities?.streaming === true;
  return {
    client,
    name: card.name,
    streaming,
    skills: card.skills.map(({ id, name, description }) => ({ id, name, description })),
    async send(text, options = {}) {
      return replyOf(await client.sendMessage(request(text, options), { signal: options.signal }));
    },
    stream(text, options = {}) {
      return events(
        client.sendMessageStream(request(text, options), { signal: options.signal }),
        streaming,
      );
    },
    async get(id, signal) {
      return taskOf(await client.getTask(GetTaskRequest.fromJSON({ id }), { signal }));
    },
    async cancel(id, signal) {
      return taskOf(await client.cancelTask(CancelTaskRequest.fromJSON({ id }), { signal }));
    },
    subscribe(id, signal) {
      return events(
        client.resubscribeTask(SubscribeToTaskRequest.fromJSON({ id }), { signal }),
        streaming,
      );
    },
  };
}
