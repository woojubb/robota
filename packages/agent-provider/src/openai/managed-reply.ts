import type { IToolCall } from '@robota-sdk/agent-core';

const invalid = (): never => {
  throw new Error('Incomplete managed model response');
};
const LIMIT = 1024 * 1024;

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

/** Validate the original wire fields. The normal SDK parser can supply a missing ID or arguments. */
export class ManagedReply {
  private readonly parts = new Map<number, IToolCall>();
  private bytes = 0;
  private reason?: 'stop' | 'tool_calls' | 'length' | 'content_filter';
  private done = false;

  get finishReason(): string {
    return this.reason ?? invalid();
  }

  /** SDK JSON parsing needs one complete body. Bound its allocation even on a chunked reply. */
  async json(response: Response): Promise<string> {
    if (!response.body) return invalid();
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const chunks: string[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.byteLength;
        if (bytes > 16 * LIMIT) {
          await reader.cancel();
          return invalid();
        }
        chunks.push(decoder.decode(item.value, { stream: true }));
      }
      chunks.push(decoder.decode());
    } finally {
      reader.releaseLock();
    }
    const json = chunks.join('');
    this.accept(JSON.parse(json), false);
    return json;
  }

  private tool(raw: unknown, index: number, streaming: boolean): void {
    if (!Number.isSafeInteger(index) || index < 0 || index >= 128) invalid();
    const piece = object(raw);
    if (piece.type !== undefined && piece.type !== 'function') invalid();
    if (!streaming && piece.type !== 'function') invalid();
    const call = this.parts.get(index) ?? {
      id: '',
      type: 'function',
      function: { name: '', arguments: '' },
    };
    const fn = piece.function === undefined && streaming ? {} : object(piece.function);
    for (const [value, previous] of [
      [piece.id, call.id],
      [fn.name, call.function.name],
    ] as const) {
      if (
        value !== undefined &&
        (typeof value !== 'string' || value.length > 256 || (previous && previous !== value))
      )
        invalid();
    }
    if (typeof piece.id === 'string') call.id = piece.id;
    if (typeof fn.name === 'string') call.function.name = fn.name;
    if (fn.arguments !== undefined) {
      if (typeof fn.arguments !== 'string') return invalid();
      this.bytes += Buffer.byteLength(fn.arguments);
      if (this.bytes > LIMIT) invalid();
      call.function.arguments += fn.arguments;
    }
    this.parts.set(index, call);
  }

  accept(value: unknown, streaming: boolean): void {
    const frame = object(value);
    if (this.done || frame.error || !Array.isArray(frame.choices)) return invalid();
    if (streaming && frame.choices.length === 0 && frame.usage) return;
    if (this.reason || frame.choices.length !== 1) invalid();
    const choice = object(frame.choices[0]);
    if (choice.index !== 0) invalid();
    const msg = object(streaming ? choice.delta : choice.message);
    if ((!streaming || msg.role !== undefined) && msg.role !== 'assistant') invalid();
    if (msg.function_call !== undefined && msg.function_call !== null) invalid();
    if (msg.tool_calls !== undefined && msg.tool_calls !== null) {
      if (!Array.isArray(msg.tool_calls)) return invalid();
      msg.tool_calls.forEach((raw, index) => {
        const slot = streaming ? object(raw).index : index;
        if (typeof slot !== 'number') return invalid();
        this.tool(raw, slot, streaming);
      });
    }
    if (streaming && (choice.finish_reason === null || choice.finish_reason === undefined)) return;
    if (
      choice.finish_reason !== 'stop' &&
      choice.finish_reason !== 'tool_calls' &&
      choice.finish_reason !== 'length' &&
      choice.finish_reason !== 'content_filter'
    )
      return invalid();
    this.reason = choice.finish_reason;
    if ((this.reason === 'tool_calls') !== this.parts.size > 0) invalid();
    const ids = new Set<string>();
    for (let index = 0; index < this.parts.size; index++) {
      const call = this.parts.get(index);
      if (!call || !call.id.trim() || !call.function.name.trim() || ids.has(call.id))
        return invalid();
      ids.add(call.id);
      object(JSON.parse(call.function.arguments));
    }
    this.done = !streaming;
  }

  complete(): IToolCall[] {
    if (!this.done || !this.reason) return invalid();
    return Array.from({ length: this.parts.size }, (_, index) => this.parts.get(index)!);
  }

  /** Forward live SSE bytes. A tool result is usable only after both finish_reason and [DONE]. */
  stream(): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let pending = '';
    let data: string[] = [];
    let dataSize = 0;
    const line = (raw: string): void => {
      if (!raw) {
        if (!data.length) return;
        const event = data.join('\n');
        data = [];
        dataSize = 0;
        if (event === '[DONE]') {
          if (!this.reason || this.done) invalid();
          this.done = true;
        } else {
          this.accept(JSON.parse(event), true);
        }
      } else if (raw.startsWith('data:')) {
        dataSize += raw.length;
        if (dataSize > LIMIT) invalid();
        data.push(raw.slice(5).replace(/^ /u, ''));
      } else if (!raw.startsWith(':')) invalid();
    };
    const consume = (text: string, final = false): void => {
      pending += text;
      let start = 0;
      for (let i = 0; i < pending.length; i++) {
        const c = pending[i];
        if (c !== '\r' && c !== '\n') continue;
        if (c === '\r' && i + 1 === pending.length && !final) break;
        line(pending.slice(start, i));
        if (c === '\r' && pending[i + 1] === '\n') i++;
        start = i + 1;
      }
      pending = pending.slice(start);
      if (pending.length > LIMIT || (final && (pending || data.length || !this.done))) invalid();
    };
    return new TransformStream({
      transform: (chunk, controller) => {
        consume(decoder.decode(chunk, { stream: true }));
        controller.enqueue(chunk);
      },
      flush: () => consume(decoder.decode(), true),
    });
  }
}
