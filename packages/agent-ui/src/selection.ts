/** The selectable part of a question, independent of its presentation and transport. */
export interface IActionSelectionInput {
  readonly options: readonly { readonly value: string }[];
  readonly minSelect?: number;
  readonly maxSelect?: number;
  readonly default?: { readonly values?: readonly string[] };
}

/** An immutable selection. Submit its values only when the minimum has been met. */
export interface IActionSelection {
  readonly min: number;
  readonly values: readonly string[];
  readonly canSubmit: boolean;
  has(value: string): boolean;
  toggle(value: string): IActionSelection;
}

/** Defaults and answers follow option order. A full checklist keeps the person's choices. */
export function createActionSelection(input: IActionSelectionInput): IActionSelection {
  const offered = new Set(input.options.map((option) => option.value));
  const order = [...offered];
  const min = input.minSelect ?? 1;
  const max = input.maxSelect ?? 1;
  const defaults = new Set(input.default?.values);

  function selection(ticks: ReadonlySet<string>): IActionSelection {
    const current: IActionSelection = {
      min,
      values: Object.freeze(order.filter((value) => ticks.has(value))),
      canSubmit: ticks.size >= min && ticks.size <= max,
      has: (value) => ticks.has(value),
      toggle(value) {
        if (!offered.has(value)) return current;
        const next = new Set(ticks);
        if (!next.delete(value)) {
          if (next.size >= max) return current;
          next.add(value);
        }
        return selection(next);
      },
    };
    return Object.freeze(current);
  }

  return selection(new Set(order.filter((value) => defaults.has(value)).slice(0, max)));
}
