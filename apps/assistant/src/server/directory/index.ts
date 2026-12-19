/** The one object that knows who there is: addresses, sign-in, and what is counted over everybody. */
import { DurableObject } from 'cloudflare:workers';

import type { IEnv } from '../env';

export class Directory extends DurableObject<IEnv> {}
