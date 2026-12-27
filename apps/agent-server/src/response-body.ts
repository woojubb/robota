/** The body as far as it may be read, and whether there is more of it. */
export async function bodyOf(
  answer: Response,
  most: number,
): Promise<{ bytes: Uint8Array; more: boolean }> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of answer.body ?? []) {
    parts.push(part);
    size += part.byteLength;
    if (size > most) break;
  }
  return { bytes: Buffer.concat(parts).subarray(0, most), more: size > most };
}
