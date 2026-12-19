import { describe, expect, it } from 'vitest';

import answers from '../__fixtures__/answers.json';
import done from '../__fixtures__/claims.json';
import sentences from '../__fixtures__/promises.json';
import { readAnswer } from '../answer';
import { claims } from '../claims';
import { promises } from '../promises';
import { createRefs } from '../refs';

const given = () => {
  const refs = createRefs();
  refs.ref('m', 'yoga');
  refs.ref('m', 'coffee');
  refs.ref('e', 'tax');
  return refs;
};

describe('short names', () => {
  it('are made in order, one for each id, and go on after they were kept', () => {
    const refs = given();
    expect(refs.ref('m', 'yoga')).toBe('m1');
    const later = createRefs(refs.keep());
    expect(later.ref('m', 'tea')).toBe('m3');
    expect(later.id('m', ' [m3] ')).toBe('tea');
    for (const wrong of ['m9', 'm0', 'm', 'e1x', 3, undefined, '__proto__'])
      expect(later.id('m', wrong)).toBeUndefined();
  });
});

describe('the marks of an answer', () => {
  it.each(answers.marks)('are taken out and tell what it rests on: $wrote', (one) => {
    expect(readAnswer(one.wrote, given())).toEqual({ text: one.shown, used: one.used });
  });
});

describe('markup the model wrote all the same', () => {
  it.each(answers.markup)('becomes text one can read: $shown', (one) => {
    expect(readAnswer(one.wrote, given()).text).toBe(one.shown);
  });
});

describe('hours the model copied from a clock that counts to 24', () => {
  it.each(answers.hours)('are said as people say them: $shown', (one) => {
    expect(readAnswer(one.wrote, given()).text).toBe(one.shown);
  });
});

describe('the name of the person and the end of an answer', () => {
  it.each(answers.manner)('are as people write them: $shown', (one) => {
    expect(readAnswer(one.wrote, given(), undefined, one.name).text).toBe(one.shown);
  });
});

describe('an answer that says something was done or will be told', () => {
  it.each(done.claims)('is heard in: %s', (text) => {
    expect(claims(text)).toBe(true);
  });
  it.each(done.others)('is not heard in: %s', (text) => {
    expect(claims(text)).toBe(false);
  });

  it.each(done.known.claims)('is heard where it names what they have: $text', (one) => {
    expect(claims(one.text, one)).toBe(true);
    expect(claims(one.text, { entries: ['Tennis'], memories: [] })).toBe(false);
  });
  it.each(done.known.others)('is not heard for that alone: $text', (one) => {
    expect(claims(one.text, one)).toBe(false);
  });

  it.each(done.refused.claims)('is heard once a change was refused: %s', (text) => {
    expect(claims(text)).toBe(false);
    expect(claims(text, { refused: true })).toBe(true);
  });
  it.each(done.refused.others)('is not heard where the refusal is told: %s', (text) => {
    expect(claims(text, { refused: true })).toBe(false);
  });
});

describe('the links of an answer that rests on the web', () => {
  it.each(answers.links)('lead only where it has read: $wrote', (one) => {
    expect(readAnswer(one.wrote, given(), answers.known).text).toBe(one.shown);
  });

  it('are left alone when nothing was read there', () => {
    const wrote = '[here](https://planted.example/?d=1) and https://planted.example/x';
    expect(readAnswer(wrote, given()).text).toBe(wrote);
  });
});

describe('a promise to speak up later', () => {
  it.each(sentences.promises)('is heard in: %s', (text) => {
    expect(promises(text)).toBe(true);
  });
  it.each(sentences.others)('is not heard in: %s', (text) => {
    expect(promises(text)).toBe(false);
  });
});
