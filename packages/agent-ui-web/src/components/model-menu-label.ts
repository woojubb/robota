import type { TModelListSnapshot } from '../hooks/session-client-types.js';

type TModelOffer = TModelListSnapshot['groups'][number]['models'][number];

/** The label a model picker shows: the model's label, tagged when it is a preview or deprecated. */
export function modelMenuLabel(model: TModelOffer): string {
  return model.lifecycle === undefined ? model.label : `${model.label} (${model.lifecycle})`;
}
