import { requestWorkspaceRootBroker } from './workspace-root-broker.js';
import { workspaceRootBrokerEndpoint } from './workspace-root-broker-process.js';

import type {
  IWorkspaceRootBrokerRequestOptions,
  TWorkspaceRootBrokerRequest,
  TWorkspaceRootBrokerResponse,
} from './workspace-root-broker.js';

// What a native owner shell asks the live broker of its user-state root once the person has answered
// its own question. The product's own status request already started that broker before the person was
// asked, so none of these launches a process: the shell's executable is not the product's binary.

/** `limit` is how long the broker may stay silent, here and in what the shell asks below. */
const ask = (
  userRoot: string,
  request: TWorkspaceRootBrokerRequest,
  limit: IWorkspaceRootBrokerRequestOptions | undefined,
): Promise<TWorkspaceRootBrokerResponse> =>
  requestWorkspaceRootBroker(workspaceRootBrokerEndpoint(userRoot), request, undefined, limit);

/** Only the shell that showed the person the folder and heard the answer calls this. */
export async function approvePreparedCandidate(
  userRoot: string,
  folder: string,
  candidate: string,
  limit?: IWorkspaceRootBrokerRequestOptions,
): Promise<boolean> {
  const response = await ask(userRoot, { op: 'approve', candidate, root: folder }, limit);
  return response.status === 'trusted';
}

export async function prepareRestrictedRoot(
  userRoot: string,
  root: string,
  limit?: IWorkspaceRootBrokerRequestOptions,
): Promise<string | undefined> {
  const response = await ask(userRoot, { op: 'prepare', root }, limit);
  return response.status === 'prepared' ? response.candidate : undefined;
}

/** Promote the root shown to the person into a live Restricted choice without granting project reads. */
export async function retainRestrictedRoot(
  userRoot: string,
  root: string,
  candidate: string,
  limit?: IWorkspaceRootBrokerRequestOptions,
): Promise<string | undefined> {
  const response = await ask(userRoot, { op: 'retainRestricted', root, candidate }, limit);
  return response.status === 'restricted-held' ? response.hold : undefined;
}

export async function assertRestrictedRoot(
  userRoot: string,
  root: string,
  hold: string,
  limit?: IWorkspaceRootBrokerRequestOptions,
): Promise<string> {
  const response = await ask(userRoot, { op: 'assertRestricted', root, hold }, limit);
  if (response.status !== 'restricted-root') {
    throw new Error('The Restricted folder changed after approval.');
  }
  return response.tag;
}

export async function releaseRestrictedRoot(
  userRoot: string,
  hold: string,
  limit?: IWorkspaceRootBrokerRequestOptions,
): Promise<void> {
  const response = await ask(userRoot, { op: 'releaseRestricted', hold }, limit);
  if (response.status !== 'released') {
    throw new Error('The Restricted folder hold could not be released.');
  }
}
