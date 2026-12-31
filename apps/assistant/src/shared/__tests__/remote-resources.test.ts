import { expect, it } from 'vitest';

import { remoteResourceHosts } from '../remote-browser';

it('scopes the layout dependencies to the reviewed home or search page', () => {
  expect(remoteResourceHosts(new URL('https://www.naver.com/'))).toEqual([
    'ssl.pstatic.net',
    'pm.pstatic.net',
    's.pstatic.net',
  ]);
  expect(remoteResourceHosts(new URL('https://search.naver.com/search.naver?query=a+b'))).toEqual([
    'ssl.pstatic.net',
    'search.pstatic.net',
  ]);
});

it.each([
  'http://www.naver.com/',
  'https://m.naver.com/',
  'https://www.naver.com.example.org/',
  'https://www.naver.com/?q=search',
  'https://www.naver.com/login',
  'https://search.naver.com/',
  'https://search.naver.com/search.naver?',
  'https://search.naver.com/search.naver?query=a&query=b',
  'https://search.naver.com/search.naver?query=abc&redirect=other',
  'https://search.naver.com/search.naver?query=hello#section',
  'https://user@search.naver.com/search.naver?query=x',
  'https://search.naver.com.example.org/search.naver?query=x',
  'https://search.naver.com:8080/search.naver?query=x',
])('grants no additional hosts for %s', (address) => {
  expect(remoteResourceHosts(new URL(address))).toEqual([]);
});
