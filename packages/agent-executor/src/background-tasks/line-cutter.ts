/**
 * The longest piece of one line, in UTF-16 code units. A command may never end a line, and a string
 * can neither grow without end nor be paged. This is about what one read of a pipe brings.
 */
export const MAX_LINE_PIECE_LENGTH = 64 * 1024;

/**
 * Cuts a stream of text into lines, and a line longer than the maximum into pieces of it. Where it
 * cuts depends on the text alone, never on how the text was divided into pushes.
 */
export interface ILineCutter {
  /** `text` holds whole characters, as a decoder gives them. */
  push(text: string): void;
  /** What is held of the line that has not ended yet; never longer than one piece. */
  unfinished(): string;
  /** Take the unfinished line as it stands, if there is one. */
  flush(): void;
}

/** `take` gets each piece without its newline; `endsLine` says that one followed it. */
export function createLineCutter(take: (piece: string, endsLine: boolean) => void): ILineCutter {
  let line = '';

  const release = (endsLine: boolean): void => {
    const piece = line;
    line = '';
    take(piece, endsLine);
  };

  // Cuts only once more of the line has come, so a line of exactly the maximum stays whole.
  const extend = (text: string): void => {
    let from = 0;
    while (line.length + text.length - from > MAX_LINE_PIECE_LENGTH) {
      let end = from + MAX_LINE_PIECE_LENGTH - line.length;
      if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
      line += text.slice(from, end);
      from = end;
      release(false);
    }
    line += text.slice(from);
  };

  return {
    push(text: string): void {
      let from = 0;
      for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', from)) {
        extend(text.slice(from, at));
        release(true);
        from = at + 1;
      }
      extend(text.slice(from));
    },
    unfinished: () => line,
    flush(): void {
      if (line.length > 0) release(false);
    },
  };
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}
