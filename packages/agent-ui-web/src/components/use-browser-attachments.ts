import { useLayoutEffect, useRef, useState } from 'react';
import {
  TEXT_ATTACHMENT_LIMITS as LIMITS,
  isAttachmentText,
  validAttachmentName,
  type ITextAttachment,
} from '@robota-sdk/agent-interface/session';
import { looksBinary } from './composer-attachments.js';

interface ISelectedFile {
  readonly id: number;
  readonly file: File;
  readonly name: string;
}

async function readFile(file: File): Promise<ITextAttachment> {
  try {
    const data = await file.arrayBuffer();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (!isAttachmentText(text)) throw new Error('Non-text bytes');
    return { name: file.name, text };
  } catch {
    throw new Error(`Could not read ${file.name} as UTF-8 text. Remove it and select a text file.`);
  }
}

/** Browser files stay in memory until an explicit send. They never enter the saved draft. */
export function useBrowserAttachments(
  sessionId: string | undefined,
  enabled: boolean,
  connected: boolean,
  connectionEpoch: number | undefined,
) {
  const selection = useRef<readonly ISelectedFile[]>([]);
  const generation = useRef(0);
  const deliveryGeneration = useRef(0);
  const nextId = useRef(0);
  const busy = useRef(false);
  const [files, setFiles] = useState<readonly ISelectedFile[]>([]);
  const [reading, setReading] = useState(false);

  const replace = (next: readonly ISelectedFile[]): void => {
    selection.current = next;
    setFiles(next);
  };

  useLayoutEffect(() => {
    replace([]);
    busy.current = false;
    setReading(false);
    return () => {
      generation.current += 1;
    };
  }, [sessionId, enabled]);
  useLayoutEffect(() => {
    deliveryGeneration.current += 1;
  }, [connected, connectionEpoch]);

  const add = (picked: readonly File[]): string | null => {
    if (!sessionId || !enabled || !connected || busy.current) return null;
    const next = [...selection.current];
    let total = next.reduce((sum, item) => sum + item.file.size, 0);
    let notice: string | null = null;
    for (const file of picked) {
      if (!validAttachmentName(file.name)) {
        notice = 'Choose a file with a valid filename.';
        continue;
      }
      if (looksBinary(file.name, undefined)) {
        notice = 'Attach UTF-8 text files. Images, PDFs and other binary files are unsupported.';
        continue;
      }
      if (file.size > LIMITS.fileBytes) {
        notice = `${file.name} is larger than 64 KB.`;
        continue;
      }
      if (next.length >= LIMITS.count || total + file.size > LIMITS.totalBytes) {
        notice = 'You can send up to 8 text files and 256 KB per message.';
        continue;
      }
      next.push({ id: ++nextId.current, file, name: file.name });
      total += file.size;
    }
    replace(next);
    return notice;
  };

  const remove = (id: number): void => {
    if (!busy.current) replace(selection.current.filter((item) => item.id !== id));
  };

  const send = async (
    submit: (files: readonly ITextAttachment[]) => void,
  ): Promise<string | null> => {
    if (!sessionId || !enabled || !connected || busy.current || selection.current.length === 0)
      return null;
    const at = generation.current;
    const deliveryAt = deliveryGeneration.current;
    busy.current = true;
    setReading(true);
    try {
      const contents = await Promise.all(selection.current.map(({ file }) => readFile(file)));
      if (generation.current === at) {
        if (deliveryGeneration.current !== deliveryAt) {
          return 'Connection changed while reading the files. Send the message again when connected.';
        }
        submit(contents);
        replace([]);
      }
    } catch (error) {
      if (generation.current === at)
        return error instanceof Error ? error.message : 'Could not attach the files.';
    } finally {
      if (generation.current === at) {
        busy.current = false;
        setReading(false);
      }
    }
    return null;
  };

  return { files, reading, add, remove, send };
}
