import {
  TEXT_ATTACHMENT_LIMITS as LIMITS,
  isAttachmentText,
  validAttachmentName,
  type ITextAttachment,
} from '@robota-sdk/agent-interface/session';

const utf8 = new TextEncoder();

export function readTextAttachments(files: unknown): readonly ITextAttachment[] {
  if (!Array.isArray(files) || files.length < 1 || files.length > LIMITS.count) {
    throw new Error(`Attach between 1 and ${LIMITS.count} text files.`);
  }
  let total = 0;
  return files.map((file: unknown) => {
    if (typeof file !== 'object' || file === null || !('name' in file) || !('text' in file)) {
      throw new Error('Invalid text attachment.');
    }
    const { name, text } = file;
    if (typeof name !== 'string' || !validAttachmentName(name)) {
      throw new Error('An attachment must have a valid filename.');
    }
    if (typeof text !== 'string' || text.length > LIMITS.fileBytes || !isAttachmentText(text)) {
      throw new Error('Each attachment must be UTF-8 text and at most 64 KB.');
    }
    const bytes = utf8.encode(text).byteLength;
    if (bytes > LIMITS.fileBytes) throw new Error('A text attachment is larger than 64 KB.');
    total += bytes;
    if (total > LIMITS.totalBytes) throw new Error('Attachments cannot total more than 256 KB.');
    return { name, text };
  });
}
