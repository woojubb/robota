import { describe, expect, it } from 'vitest';

import { filterSessionSummaries, sessionActivity, type ISearchableSession } from './index.js';

const rows: ISearchableSession[] = [
  {
    id: 'release-1',
    name: 'Work',
    title: 'Schedule rollout',
    preview: 'Ready',
    live: true,
    activity: 'working',
  },
  { id: 'draft-2', name: 'Café', preview: 'Release the file', live: true, activity: 'needs-input' },
  { id: 'stored-3', name: 'Release', preview: '', live: false, activity: 'working' },
  {
    id: 'unknown-4',
    title: 'Release',
    preview: '',
    live: true,
    activity: 'needs-input',
    authorship: 'unverified',
  },
];

describe('session summary search', () => {
  it('matches each public field independently and keeps host ordering and row identity', () => {
    expect(filterSessionSummaries(rows, { query: ' RELEASE ' })).toEqual(rows);
    expect(filterSessionSummaries(rows, { query: 'schedule' })[0]).toBe(rows[0]);
    expect(filterSessionSummaries(rows, { query: 'cafe\u0301' })).toEqual([rows[1]]);
    expect(filterSessionSummaries(rows, { query: 'work schedule' })).toEqual([]);
    expect(filterSessionSummaries(rows, { query: '  ' })).toEqual(rows);
  });

  it('intersects matching summaries with reliable live activity only', () => {
    expect(filterSessionSummaries(rows, { query: 'release', activity: 'needs-input' })).toEqual([
      rows[1],
    ]);
    expect(filterSessionSummaries(rows, { query: '', activity: 'working' })).toEqual([rows[0]]);
    expect(filterSessionSummaries(rows, { query: 'café', activity: 'working' })).toEqual([]);
    expect(sessionActivity({ ...rows[0], live: false })).toBeUndefined();
    expect(sessionActivity({ id: 'old', live: true, preview: '' })).toBeUndefined();
    expect(sessionActivity({ ...rows[0], activity: 'idle' })).toBe('idle');
  });
});
