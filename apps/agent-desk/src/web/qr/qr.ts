/**
 * QR codes for short web addresses: byte mode, error correction level M, versions 1 to 4, which holds
 * up to 62 bytes. Written here because the page may load nothing from elsewhere.
 */
interface IVersion {
  /** Data bytes in each block; every block has the same number of correction bytes. */
  blocks: readonly number[];
  correction: number;
  /** Center of the one alignment pattern, from version 2 on. */
  alignment?: number;
}
const VERSIONS: readonly IVersion[] = [
  { blocks: [16], correction: 10 },
  { blocks: [28], correction: 16, alignment: 18 },
  { blocks: [44], correction: 26, alignment: 22 },
  { blocks: [32, 32], correction: 18, alignment: 26 },
];
/** Mode and length in front of the text take a byte and a half; the end mark takes the other half. */
const OVERHEAD_BYTES = 2;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
export const MAX_QR_BYTES = 62;

export type TQrMatrix = readonly (readonly boolean[])[];

// Arithmetic over GF(256) with the polynomial QR codes use.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power += 1) {
  EXP[power] = value;
  EXP[power + 255] = value;
  LOG[value] = power;
  value = value < 128 ? value << 1 : (value << 1) ^ 0x11d;
}
const multiply = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

/** The Reed-Solomon correction bytes of one block. */
function correctionOf(data: readonly number[], count: number): number[] {
  let generator = [1];
  for (let power = 0; power < count; power += 1) {
    const next = new Array<number>(generator.length + 1).fill(0);
    generator.forEach((factor, index) => {
      next[index]! ^= factor;
      next[index + 1]! ^= multiply(factor, EXP[power]!);
    });
    generator = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  for (let index = 0; index < data.length; index += 1) {
    const lead = rest[index]!;
    generator.forEach((factor, offset) => {
      rest[index + offset]! ^= multiply(factor, lead);
    });
  }
  return rest.slice(data.length);
}

/** The text as data bytes, filled up to the version's size. */
function dataBytes(text: Uint8Array, size: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit -= 1) bits.push((value >> bit) & 1);
  };
  push(0b0100, 4);
  push(text.length, 8);
  for (const byte of text) push(byte, 8);
  push(0, 4);
  const bytes: number[] = [];
  for (let at = 0; at < bits.length; at += 8)
    bytes.push(bits.slice(at, at + 8).reduce((value, bit) => (value << 1) | bit, 0));
  for (let pad = 0xec; bytes.length < size; pad ^= 0xec ^ 0x11) bytes.push(pad);
  return bytes;
}

function codewords(text: Uint8Array, { blocks, correction }: IVersion): number[] {
  const data = dataBytes(text, sum(blocks));
  let from = 0;
  const parts = blocks.map((length) => data.slice(from, (from += length)));
  const checks = parts.map((part) => correctionOf(part, correction));
  const interleave = (lists: number[][]) =>
    lists[0]!.flatMap((_, index) => lists.map((list) => list[index]!));
  return [...interleave(parts), ...interleave(checks)];
}

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** The fifteen format bits for level M and a mask, with their own correction. */
function formatBits(mask: number): number {
  let rest = mask << 10;
  for (let bit = 14; bit >= 10; bit -= 1) if ((rest >> bit) & 1) rest ^= 0x537 << (bit - 10);
  return ((mask << 10) | rest) ^ 0x5412;
}

/** How hard a pattern is to read; the mask with the lowest value is used. */
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let total = 0;
  let dark = 0;
  const lines = [...grid, ...grid.map((_, column) => grid.map((row) => row[column]!))];
  for (const line of lines) {
    let run = 1;
    for (let at = 1; at <= size; at += 1) {
      if (at < size && line[at] === line[at - 1]) run += 1;
      else {
        if (run >= 5) total += run - 2;
        run = 1;
      }
    }
    const marks = line.map((cell) => (cell ? '1' : '0')).join('');
    for (let at = 0; at + 11 <= size; at += 1) {
      const part = marks.slice(at, at + 11);
      if (part === '10111010000' || part === '00001011101') total += 40;
    }
  }
  for (let row = 0; row < size; row += 1)
    for (let column = 0; column < size; column += 1) {
      const cell = grid[row]![column]!;
      if (cell) dark += 1;
      if (
        row + 1 < size &&
        column + 1 < size &&
        cell === grid[row]![column + 1] &&
        cell === grid[row + 1]![column] &&
        cell === grid[row + 1]![column + 1]
      )
        total += 3;
    }
  const percent = (dark * 100) / (size * size);
  return total + Math.floor(Math.abs(percent - 50) / 5) * 10;
}

/** The code as rows of dark and light modules, without the quiet border it needs around it. */
export function encodeQr(text: string): TQrMatrix {
  const bytes = new TextEncoder().encode(text);
  const index = VERSIONS.findIndex(({ blocks }) => bytes.length + OVERHEAD_BYTES <= sum(blocks));
  const version = VERSIONS[index];
  if (!version) throw new RangeError(`A QR code here holds ${MAX_QR_BYTES} bytes`);
  const size = 21 + index * 4;
  const grid: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const fixed: boolean[][] = grid.map((row) => [...row]);
  const set = (row: number, column: number, dark: boolean) => {
    if (row < 0 || column < 0 || row >= size || column >= size) return;
    grid[row]![column] = dark;
    fixed[row]![column] = true;
  };
  /** Concentric squares around a center: the corner eyes and the small alignment one. */
  const rings = (row: number, column: number, radius: number, light: number) => {
    for (let dr = -radius; dr <= radius; dr += 1)
      for (let dc = -radius; dc <= radius; dc += 1) {
        const distance = Math.max(Math.abs(dr), Math.abs(dc));
        set(row + dr, column + dc, distance !== light && distance !== 4);
      }
  };
  for (let at = 0; at < size; at += 1) {
    set(6, at, at % 2 === 0);
    set(at, 6, at % 2 === 0);
  }
  rings(3, 3, 4, 2);
  rings(3, size - 4, 4, 2);
  rings(size - 4, 3, 4, 2);
  if (version.alignment) rings(version.alignment, version.alignment, 2, 1);

  const drawFormat = (mask: number) => {
    const bits = formatBits(mask);
    for (let bit = 0; bit < 15; bit += 1) {
      const dark = ((bits >> bit) & 1) === 1;
      // Beside the top left eye, around the timing lines.
      if (bit < 6) set(bit, 8, dark);
      else if (bit < 8) set(bit + 1, 8, dark);
      else if (bit === 8) set(8, 7, dark);
      else set(8, 14 - bit, dark);
      // Again beside the two other eyes.
      if (bit < 8) set(8, size - 1 - bit, dark);
      else set(size - 15 + bit, 8, dark);
    }
    set(size - 8, 8, true);
  };
  drawFormat(0);

  const words = codewords(bytes, version);
  let bit = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    const upward = ((size - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (fixed[row]![column]) continue;
        grid[row]![column] = (((words[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1) === 1;
        bit += 1;
      }
    }
  }

  let best: { score: number; grid: boolean[][] } | undefined;
  MASKS.forEach((flips, mask) => {
    drawFormat(mask);
    const masked = grid.map((row, r) =>
      row.map((dark, c) => (fixed[r]![c] ? dark : dark !== flips(r, c))),
    );
    const score = penalty(masked);
    if (!best || score < best.score) best = { score, grid: masked };
  });
  return best!.grid;
}
