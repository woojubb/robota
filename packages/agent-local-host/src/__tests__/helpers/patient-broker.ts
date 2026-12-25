import {
  requestWorkspaceRootBroker as request,
  startWorkspaceRootBroker as start,
} from '../../workspace-root-broker.js';

import type {
  IWorkspaceRootBroker,
  IWorkspaceRootBrokerOptions,
  TWorkspaceRootBrokerRequest,
  TWorkspaceRootBrokerResponse,
} from '../../workspace-root-broker.js';

/** The broker and its client without a limit on silence: an answer or a closed connection ends a request. */
export const startWorkspaceRootBroker = (
  endpoint: string,
  lockDirectory?: string,
  historyFile?: string,
  options: IWorkspaceRootBrokerOptions = {},
): Promise<IWorkspaceRootBroker> =>
  start(endpoint, lockDirectory, historyFile, { requestTimeoutMs: 0, ...options });

export const requestWorkspaceRootBroker = (
  endpoint: string,
  asked: TWorkspaceRootBrokerRequest,
  version?: number,
): Promise<TWorkspaceRootBrokerResponse> => request(endpoint, asked, version, { timeoutMs: 0 });
