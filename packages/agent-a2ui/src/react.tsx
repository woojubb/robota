import { A2uiSurface } from '@a2ui/react';
import { MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { ActionMessageSchema } from '@a2ui/web_core/v1_0';
import { useSyncExternalStore } from 'react';

import { dataOf, list, parseMessage } from './data.js';

import type { ActionMessage, AgentToRendererMessage } from './index.js';
import type { ComponentProps, ReactElement } from 'react';

const allowed = new Set([
  'Text',
  'Button',
  'Row',
  'Column',
  'Card',
  'Divider',
  'TextField',
  'CheckBox',
]);
const reserved = new Set(['__proto__', 'prototype', 'constructor']);

function inspect(value: unknown, depth = 0): void {
  if (!value || typeof value !== 'object') return;
  if (depth > 48) throw new Error('A2UI data is too deeply nested.');
  for (const [key, child] of Object.entries(value)) {
    if (reserved.has(key) || key === 'call' || key === '@call')
      throw new Error('Unsupported A2UI expression.');
    if (
      (key === 'path' || key === '@path') &&
      typeof child === 'string' &&
      child.split('/').some((segment) => reserved.has(segment))
    )
      throw new Error('Invalid A2UI data path.');
    inspect(child, depth + 1);
  }
}

function checkPolicy(message: AgentToRendererMessage): void {
  if ('callRendererFunction' in message || 'agentFunctionResponse' in message) {
    throw new Error('A2UI function calls are disabled.');
  }
  if ('createSurface' in message) {
    const { catalogId, sendDataModel } = message.createSurface;
    if ((catalogId && catalogId !== basicCatalog.id) || sendDataModel) {
      throw new Error('Unexpected catalog or automatic data sharing.');
    }
  }
  const components =
    'createSurface' in message
      ? message.createSurface.components
      : 'updateComponents' in message
        ? message.updateComponents.components
        : undefined;
  if (components) {
    for (const component of components as unknown[]) {
      if (
        !component ||
        typeof component !== 'object' ||
        !('component' in component) ||
        typeof component.component !== 'string' ||
        !allowed.has(component.component) ||
        ('@catalogId' in component && component['@catalogId'] !== basicCatalog.id) ||
        ('catalogId' in component && component.catalogId !== basicCatalog.id)
      ) {
        throw new Error('Unsupported A2UI component.');
      }
    }
  }
}

export interface IA2UIOptions {
  /** A user action reaches only this local callback. The host owns authorization and transport. */
  onAction: (event: ActionMessage) => void;
  allowedActions: readonly string[];
}

/** Create one isolated renderer per trusted conversation boundary. */
export function createA2UIRenderer(options: IA2UIOptions): IA2UIRenderer {
  const actions = new Set(options.allowedActions);
  const processor = new MessageProcessor(
    [basicCatalog],
    (action) => {
      if (actions.has(action.name)) {
        options.onAction(ActionMessageSchema.parse({ version: '1.0', action }));
      }
    },
    {
      validationConfig: {
        ...STRICT_VALIDATION,
        allowOrphanComponents: true,
        allowDanglingReferences: true,
        allowMissingRoot: true,
      },
    },
  );
  const listeners = new Set<() => void>();
  let surfaces = [...processor.getSurfaces().values()];
  let disposed = false;
  const refresh = () => {
    surfaces = [...processor.getSurfaces().values()];
    for (const listener of listeners) listener();
  };
  function apply(input: unknown) {
    if (disposed) throw new Error('This A2UI renderer is closed.');
    const rejected: number[] = [];
    const errors: unknown[] = [];
    for (const [index, value] of list(input).entries()) {
      try {
        inspect(value);
        const message = parseMessage(value);
        checkPolicy(message);
        const failures = processor.processMessagesWithErrors([message]);
        if (failures.length) throw new Error('Invalid A2UI surface update.');
      } catch (error) {
        rejected.push(index);
        errors.push(error);
      }
    }
    refresh();
    if (errors.length)
      throw new AggregateError(errors, 'Rejected A2UI messages at indices ' + rejected.join(', '));
  }
  return {
    apply,
    applyPart(part) {
      const data = dataOf(part);
      if (data === undefined) return false;
      apply(data);
      return true;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => surfaces,
    dispose() {
      if (disposed) return;
      disposed = true;
      processor.dispose();
      surfaces = [];
      for (const listener of listeners) listener();
      listeners.clear();
    },
  };
}

export interface IA2UIRenderer {
  /** Applies valid messages in order and then reports rejected indices in an AggregateError. */
  apply(input: unknown): void;
  /** Returns false for other modalities. */
  applyPart(part: unknown): boolean;
  subscribe(listener: () => void): () => void;
  snapshot(): readonly ComponentProps<typeof A2uiSurface>['surface'][];
  dispose(): void;
}

export function A2UISurfaces({ renderer }: { renderer: IA2UIRenderer }): ReactElement {
  const surfaces = useSyncExternalStore(renderer.subscribe, renderer.snapshot);
  return (
    <>
      {surfaces.map((surface) => (
        <A2uiSurface key={surface.id} surface={surface} />
      ))}
    </>
  );
}
