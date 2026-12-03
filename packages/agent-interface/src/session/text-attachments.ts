/** A UTF-8 file selected and sent by the person who wrote this prompt. */
export interface ITextAttachment {
  readonly name: string;
  readonly text: string;
}

export const TEXT_ATTACHMENT_LIMITS = Object.freeze({
  count: 8,
  fileBytes: 64 * 1024,
  totalBytes: 256 * 1024,
});

/** A filename is display data. Local paths and hidden control characters do not cross the wire. */
export function validAttachmentName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name.trim() !== '' && name.length <= 180 && !/[\\/\u0000-\u001f\u007f]/u.test(name);
}

export function isAttachmentText(text: string): boolean {
  // Keep tabs, line endings, and form feeds. Reject common binary control bytes and lone surrogates.
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u0008\u000b\u000e-\u001f\u007f\ud800-\udfff]/u.test(text);
}
