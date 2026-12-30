/** The size of text once written as UTF-8, which is how bodies and stored records are measured. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** A single JSON member adds its quoted key, a colon and two braces to the value on the wire. */
export function bodyLimit(maxBytes: number, envelope?: string): number {
  return envelope === undefined
    ? maxBytes
    : maxBytes + utf8Length(`{${JSON.stringify(envelope)}:}`);
}
