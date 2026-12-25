import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { canonicalDirectory } from '@robota-sdk/agent-local-host';

/**
 * A fresh temporary directory in the one spelling the product, Git and a workspace identity give it.
 * Windows names its temporary directory by an 8.3 short name (`RUNNER~1`), which the JavaScript
 * `realpathSync` keeps, so a directory that is compared with any of them is made here.
 */
export function makeCanonicalTempDir(prefix: string): string {
  return canonicalDirectory(mkdtempSync(join(tmpdir(), prefix)));
}
