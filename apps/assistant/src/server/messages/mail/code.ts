import { buildMail, fill, type IMail } from '@robota-sdk/service-kit';

import type { TLocale } from '../../../shared/contract';
import { words } from './index';

export function composeCode(input: {
  to: string;
  from: string;
  code: string;
  locale: TLocale;
}): IMail {
  const { code } = words[input.locale];
  return buildMail(input.to, input.from, fill(code.subject, { code: input.code }), {
    paragraphs: [code.intro, input.code],
    after: [code.validity],
  });
}
