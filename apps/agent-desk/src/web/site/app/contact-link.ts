const MAIL = /^[^\s@<>"?&]+@[^\s@<>"?&]+\.[^\s@<>"?&.]{2,}$/u;
const PHONE = /^\+?[\d\s().-]{7,24}$/u;

/** What tapping a contact does: write to it or call it, or nothing when it is neither. */
export function contactLink(contact: string): string | undefined {
  const value = contact.trim();
  if (MAIL.test(value)) return `mailto:${value}`;
  const digits = value.replace(/[^\d+]/gu, '');
  if (PHONE.test(value) && digits.replace('+', '').length >= 7) return `tel:${digits}`;
  return undefined;
}
