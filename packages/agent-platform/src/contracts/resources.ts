import type { IUsage } from './index.js';

/** Inclusive UTC dates. Selectors match exact resource names. */
export interface IResourceQuery {
  from: string;
  to: string;
  service?: string;
  action?: string;
}

/** A measured quantity and its own share of provider cost. No customer prices. */
export interface IResourceMeasure {
  service: string;
  action: string;
  unit: string;
  /** Null means no known quantity. A partial quantity includes only the known portion. */
  quantity: number | null;
  quantityIncomplete?: boolean;
  /** Absent if cost belongs to another measure. Null if it belongs here but is unavailable. */
  costMicroUsd?: number | null;
  costIncomplete?: boolean;
}

export type TResourceMeter = (usage: IUsage) => IResourceMeasure[];

/** An application reports one logical operation. The same id always denotes the same observation. */
export interface IResourceEvent {
  id: string;
  at: string;
  service: string;
  action: string;
  unit: string;
  outcome: string;
}

export interface IResourceRow extends IResourceMeasure {
  source: 'platform' | 'application';
  outcome: string;
  observations: number;
}

export interface IResourceReport {
  projectId: string;
  from: string;
  to: string;
  rows: IResourceRow[];
  costMicroUsd: number | null;
  costIncomplete: boolean;
}
