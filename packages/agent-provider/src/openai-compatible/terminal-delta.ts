/** Providers decide which frames are terminal and whether a missing delta is acceptable. */
export function hasOnlyEmptyDeltaFields(delta: object): boolean {
  return Object.entries(delta).every(
    ([field, value]) =>
      field === 'role' ||
      value == null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0),
  );
}
