import type { Part } from '@a2a-js/sdk';

export function serviceUrl(value: string): URL {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
  ) {
    throw new Error('Use a clean HTTPS service URL or HTTP on loopback.');
  }
  return url;
}

export function textOf(parts: Part[]): string {
  return parts
    .map(({ content }) => {
      if (content?.$case !== 'text') throw new Error('Expected A2A text parts.');
      return content.value;
    })
    .join('');
}
