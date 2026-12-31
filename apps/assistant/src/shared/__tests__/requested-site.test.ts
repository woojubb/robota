import { expect, it } from 'vitest';
import { readingDestination } from '../requested-site';

it('uses only the fixed public term even when a personal detail follows the request', () => {
  const url = readingDestination('Search Naver for my daily fortune. Born 1980-03-04.');
  expect(url?.origin).toBe('https://search.naver.com');
  expect(url?.pathname).toBe('/search.naver');
  expect(url?.search).toBe('?query=%EC%98%A4%EB%8A%98%EC%9D%98+%EC%9A%B4%EC%84%B8');
});

it.each([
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
