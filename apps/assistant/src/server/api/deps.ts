/** What the API stands on: the directory, the people's objects and the Worker's configuration. */
import type { ILimiter, IMail } from '@robota-sdk/service-kit';

import type { IDirectoryObject, IPersonObject, TRemote } from '../objects';

export interface IApiDeps {
  directory: TRemote<IDirectoryObject>;
  person(id: string): TRemote<Pick<IPersonObject, 'open' | 'request'>>;
  /** Signs codes, sessions and stop links; at least 32 characters. */
  secret: string;
  /** Opens the live check's own account; without it there is no such route. */
  checkToken?: string;
  signUp: boolean;
  codesFrom: string;
  sendCode?: (mail: IMail) => Promise<void>;
  limiters: { signIn?: ILimiter; mail?: ILimiter; say?: ILimiter; api?: ILimiter };
  showCodes: boolean;
  show(code: string): void;
  now(): number;
  log(event: string, detail: Record<string, unknown>): void;
}
