import { requestWorkspaceRootBroker } from '@robota-sdk/agent-local-host';
import {
  TEST_BROKER_TIMEOUT_MS,
  startTestBrokerProcess,
  startTestWorkspaceRootBroker,
} from '@robota-sdk/agent-local-host/testing';

import { createBrokeredWorkspaceTrust, launchCliBroker } from '../../startup/workspace-root-broker-composition.js';

import type { BrokeredWorkspaceTrustService, TWorkspaceRootBrokerRequest, TWorkspaceRootBrokerResponse } from '@robota-sdk/agent-local-host';
import type { ITestBrokerProcess } from '@robota-sdk/agent-local-host/testing';
import type { ICliRuntimeContext } from '../../product/runtime-context.js';

/** Run the broker the CLI launches in another process, so synchronous project operations can use IPC. */
export function startTestBroker(endpoint: string, lockDirectory: string, history: string): Promise<ITestBrokerProcess> {
  const { args } = launchCliBroker({ endpoint, lockDirectory, historyFile: history });
  return startTestBrokerProcess(args);
}

/**
 * Run this runtime's broker before its commands ask for one: they attach to it, so the test neither
 * waits for a start of the product's own nor leaves a detached broker behind. `close` it before the
 * runtime's state is removed.
 */
export function startTestRuntimeBroker(runtime: ICliRuntimeContext): Promise<ITestBrokerProcess> {
  const { userRoot, userPaths } = runtime.layout;
  return startTestWorkspaceRootBroker({ userRoot, historyFile: userPaths.workspaceTrust }, launchCliBroker);
}

/** One request to a broker in another process, which takes as long as it needs: its answer or its end settles it. */
export function askTestBroker(endpoint: string, request: TWorkspaceRootBrokerRequest): Promise<TWorkspaceRootBrokerResponse> {
  return requestWorkspaceRootBroker(endpoint, request, undefined, { timeoutMs: 0 });
}

/**
 * The CLI's trust service for a test's own requests: a slow broker ends none of them. Its project
 * operations block the test, so they have a limit, which is the bound on a hang.
 */
export function openTestTrust(runtime: ICliRuntimeContext): Promise<BrokeredWorkspaceTrustService> {
  return createBrokeredWorkspaceTrust(runtime, { requestTimeoutMs: TEST_BROKER_TIMEOUT_MS });
}
