/** Fills `{name}` placeholders; one without a value stays as it is. */
export function fill(
  template: string,
  values: Readonly<Record<string, string | number | undefined>>,
): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) => String(values[key] ?? whole));
}
