import { expect, it } from 'vitest';
import { readingDestination, readingFocus, readingURL } from '../requested-site';

it('uses only the fixed public term even when a personal detail follows the request', () => {
  const url = readingDestination('Search Naver for my daily fortune. Born 1980-03-04.');
  expect(url?.origin).toBe('https://search.naver.com');
  expect(url?.pathname).toBe('/search.naver');
  expect(url?.search).toBe('?query=%EC%98%A4%EB%8A%98%EC%9D%98+%EC%9A%B4%EC%84%B8');
});

it('distinguishes sentence punctuation from a different hostname', () => {
  expect(readingDestination('Check my daily fortune on Naver. Focus on love.')?.href).toBe(
    readingURL().href,
  );
  expect(readingDestination('Check my daily fortune on naver.com.')?.href).toBe(readingURL().href);
});

it.each([
  'Search naver.com.example.org for my fortune',
  'Search naver.example for my fortune',
  'Do not search Naver for my fortune',
  'My love life today',
  'Compare an investment fortune and Naver',
  'Search Naver for a job',
  'Search Naver for tomorrow’s fortune',
  'Search Naver for my fortune on https://other.example/',
  'Search https://www.naver.com.example.org for my fortune',
  'Search Naver for my fortune @my-service',
  'Search anaver for my fortune',
  'A novel about Naver and a fortune',
])('creates no extra destination for %s', (message) => {
  expect(readingDestination(message)).toBeUndefined();
});

it('only carries the public topic and the requested section into a guided reading', () => {
  const request =
    '\ub124\uc774\ubc84 \ud648\ud398\uc774\uc9c0 \uac00\uc11c \uc624\ub298\uc758 \uc6b4\uc138\ub77c\uace0 \uce58\uace0 \ub0b4 \uc6b4\uc138\uc880 \ubd10\uc918. \uc560\uc815\uc6b4 \ud2b9\ud788 \uc54c\uace0\uc2f6\ub2e4';
  expect(readingFocus(request.normalize('NFD'))).toBe('love');
  expect(readingFocus('Search Naver for my horoscope, especially romance')).toBe('love');
  expect(readingFocus('Search Naver for my fortune')).toBe('daily');
  expect(readingDestination(request)?.href).toBe(readingURL().href);
  const first = readingURL();
  first.searchParams.set('other', 'private');
  expect(readingURL().searchParams.size).toBe(1);
  expect(readingURL().searchParams.get('query')).toBe('\uc624\ub298\uc758 \uc6b4\uc138');
});
