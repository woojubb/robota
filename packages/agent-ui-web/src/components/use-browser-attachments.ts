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

export type TBrowserAttachmentDrafts = Map<string, readonly ISelectedFile[]>;

interface IFileSelection {
  readonly sessionId: string;
  readonly files: readonly ISelectedFile[];
}

const NO_FILES: readonly ISelectedFile[] = [];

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

/** Keep selected browser files in memory by chat and read them only on explicit send. */
export function useBrowserAttachments(
  sessionId: string | undefined,
  enabled: boolean,
  connected: boolean,
  connectionEpoch: number | undefined,
  pageDrafts?: TBrowserAttachmentDrafts,
) {
  const localDrafts = useRef<TBrowserAttachmentDrafts>(new Map());
  const drafts = pageDrafts ?? localDrafts.current;
  const activeRead = useRef<symbol | null>(null);
  const [selection, setSelection] = useState<IFileSelection | null>(null);
  const [reading, setReading] = useState(false);
  const files =
    enabled && selection !== null && selection.sessionId === sessionId ? selection.files : NO_FILES;

  const replace = (chat: string, next: readonly ISelectedFile[]): void => {
    if (next.length === 0) drafts.delete(chat);
    else drafts.set(chat, next);
    setSelection({ sessionId: chat, files: next });
  };

  useLayoutEffect(() => {
    if (!enabled) drafts.clear();
    setSelection(
      enabled && sessionId !== undefined
        ? { sessionId, files: drafts.get(sessionId) ?? NO_FILES }
        : null,
    );
  }, [drafts, sessionId, enabled]);
  useLayoutEffect(() => {
    setReading(false);
    return () => {
      // The browser may finish the old read after a new chat or connection becomes ready.
      activeRead.current = null;
    };
  }, [drafts, sessionId, enabled, connected, connectionEpoch]);

  const add = (picked: readonly File[]): string | null => {
    if (!sessionId || !enabled || !connected || activeRead.current !== null) return null;
    const next = [...(drafts.get(sessionId) ?? NO_FILES)];
    let lastId = next[next.length - 1]?.id ?? 0;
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
      next.push({ id: ++lastId, file, name: file.name });
      total += file.size;
    }
    replace(sessionId, next);
    return notice;
  };

  const remove = (id: number): void => {
    if (!sessionId || !enabled || activeRead.current !== null) return;
    replace(sessionId, (drafts.get(sessionId) ?? NO_FILES).filter((item) => item.id !== id));
  };

  const send = async (
    submit: (files: readonly ITextAttachment[]) => void,
  ): Promise<string | null> => {
    if (!sessionId || !enabled || !connected || activeRead.current !== null) return null;
    const selected = drafts.get(sessionId);
    if (selected === undefined) return null;
    const attempt = Symbol();
    activeRead.current = attempt;
    setReading(true);
    try {
      const contents = await Promise.all(selected.map(({ file }) => readFile(file)));
      if (activeRead.current === attempt) {
        submit(contents);
        replace(sessionId, NO_FILES);
      }
    } catch (error) {
      if (activeRead.current === attempt)
        return error instanceof Error ? error.message : 'Could not attach the files.';
    } finally {
      if (activeRead.current === attempt) {
        activeRead.current = null;
        setReading(false);
      }
    }
    return null;
  };

  return { files, reading, add, remove, send };
}
