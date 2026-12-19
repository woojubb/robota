/**
 * The connectors' routes: the services the person connects the agent to, how each is signed in to, what
 * the agent may do through it, and the settings of the case requests that may propose an action through
 * it. Nothing here returns a token, a code or any text derived from one; a connection's state is a fixed
 * word.
 */
import { answers, get, post, put, takes } from '../base/contract/route.js';
import type { TGoalStatus } from '../goals/contract.js';

export type TConnectorState =
  'not-connected' | 'connecting' | 'connected' | 'needs-sign-in' | 'failed' | 'checking';
export type TToolAccess = 'read' | 'write' | 'blocked';
export type TConnectorKind = 'mail' | 'calendar' | 'files' | 'chat' | 'notes' | 'other';
/** How a service is signed in to; a view that carries none is signed in to with OAuth. */
export type TConnectorAuth = 'oauth' | 'token' | 'none';

export interface IConnectorToolView {
  readonly name: string;
  readonly description?: string;
  /** What the agent treats the tool as: reading is allowed, writing waits for the person. */
  readonly access: TToolAccess;
  /** The person's own decision, when there is one. */
  readonly decision?: TToolAccess;
  /** What the service claims about the tool. */
  readonly hints?: { readonly readOnly?: boolean; readonly destructive?: boolean };
}

/** What came of replacing a connector's token. */
export interface IReplaceTokenAnswer {
  readonly replaced: boolean;
  /** When it was not replaced: the service refused the token, or could not be reached. */
  readonly reason?: 'rejected' | 'unreachable';
  readonly status: IConnectorStatusView;
}

export interface IConnectorStatusView {
  readonly state: TConnectorState;
  /** Why a sign-in failed, as a fixed word. */
  readonly reason?: string;
  /** While connecting: where the person's browser goes to consent. */
  readonly authorizationUrl?: string;
  readonly redirectUri?: string;
  /** While connected: the scope words the service says it granted. */
  readonly scope?: string;
}

export interface IConnectorSyncView {
  /** The goal that keeps the connector in sync; it is also listed with the person's goals. */
  readonly goalId: string;
  readonly everyMinutes: number;
  /** Where the goal stands: a sync the person paused among their goals does not run. */
  readonly status: TGoalStatus;
  readonly lastRunAt?: string;
  readonly nextRunAt?: string;
}

export interface IConnectorView {
  readonly id: string;
  readonly title: string;
  readonly kind: TConnectorKind;
  /** Which protocol adapter reaches it; a view that did not wait for the service carries none. */
  readonly protocol?: string;
  readonly endpoint: string;
  readonly auth?: TConnectorAuth;
  /** The header a token goes in, when it is not the standard one; the name only, never the token. */
  readonly tokenHeader?: string;
  /** What the person registered with the service: public values only, never a secret. */
  readonly oauth?: {
    readonly clientId?: string;
    readonly scopes?: readonly string[];
    readonly authorizationParams?: Readonly<Record<string, string>>;
  };
  /** What the person wrote about what to be asked, in their own words; absent until they write some. */
  readonly attention?: string;
  /** The words that apply while the person has written none. */
  readonly defaultAttention: string;
  readonly status: IConnectorStatusView;
  /** Present while the connector is kept in sync. */
  readonly sync?: IConnectorSyncView;
  readonly tools?: readonly IConnectorToolView[];
  /** Tools the person has allowed case requests to propose; absent on older servers. */
  readonly caseActionTools?: readonly string[];
  /** Revision of the exact scope shown, for ordering the person's changes. */
  readonly caseActionRevision?: string;
  /** The saved setting could not be read and case requests cannot use it. */
  readonly caseActionScopeError?: boolean;
  /** A connector disconnect must finish before case settings can be used. */
  readonly caseActionTransition?: boolean;
  /** A sign-in is still being completed; case settings open again once it settles. */
  readonly caseActionSigningIn?: boolean;
  /** A new allow is being confirmed; the previous choices remain available for revocation. */
  readonly caseActionChangePending?: boolean;
}

/** A service the add form suggests: values to fill in, never a connection. */
export interface ICatalogEntryView {
  readonly title: string;
  readonly endpoint: string;
  readonly kind: TConnectorKind;
  readonly auth: TConnectorAuth;
  readonly tokenHeader?: string;
  /** A client the owner registered with the service for this agent; never its secret. */
  readonly oauth?: {
    readonly clientId?: string;
    readonly scopes?: readonly string[];
    readonly authorizationParams?: Readonly<Record<string, string>>;
  };
  readonly description?: string;
  /** Where the suggestion came from, as a word. */
  readonly source: string;
}

export interface IConnectorCatalogView {
  readonly entries: readonly ICatalogEntryView[];
  /** Whether the public registry answered; `off` when the owner turned it off. */
  readonly registry: 'ok' | 'unreachable' | 'off';
}

export interface IConnectorsListing {
  /** The path on this page's origin that a sign-in returns to. */
  readonly callbackPath: string;
  readonly connectors: readonly IConnectorView[];
}

/** The owner's explicit choice of a service a case may use. */
export interface ICaseConnectorBinding {
  readonly revision: string;
  readonly connectorId?: string;
  readonly error?: boolean;
}

export type TRevocation = 'revoked' | 'partial' | 'unsupported' | 'failed' | 'not-attempted';

export interface IDisconnectView {
  readonly removed: boolean;
  readonly revocation: TRevocation;
}

export interface IDisconnectAnswer {
  readonly outcome: IDisconnectView;
  /** How many library claims were forgotten, when the person asked to forget what was pulled. */
  readonly forgotten?: number;
}

/** What the person types to add a service; a sign-in is made later, from the service's own row. */
export interface INewConnector {
  readonly title: string;
  readonly kind: TConnectorKind;
  readonly endpoint: string;
  readonly auth?: TConnectorAuth;
  readonly tokenHeader?: string;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly authorizationParams?: Readonly<Record<string, string>>;
}

/** What a sign-in takes: the page's own address for an OAuth sign-in, the token or the secret that goes with the service. */
export interface IConnectInput {
  readonly origin?: string;
  readonly clientSecret?: string;
  readonly token?: string;
}

export interface IReplaceTokenInput {
  readonly token: string;
}

export interface IAttentionInput {
  readonly text: string;
}

export interface IConnectorSyncInput {
  /** How often to look again, in minutes, or null to stop keeping the service in sync. */
  readonly everyMinutes: number | null;
}

export interface IToolDecisionInput {
  readonly decision: TToolAccess | null;
}

/** Disconnecting or removing a service may also forget what was pulled from it into the library. */
export interface IDisconnectInput {
  readonly forgetPulled?: boolean;
}

/** One change of the case-request settings of a service: open them, fence them, reset them, or allow or disallow one tool. */
export type TCaseActionChange =
  | { readonly open: true }
  | { readonly fence: string }
  | { readonly reset: true; readonly revision: string }
  | { readonly tool: string; readonly allowed: boolean; readonly revision: string };

/** What a service installed from outside asks for: where it is, how it is signed in to, and the read-only tools that must be there. */
export interface IProvisionRequest {
  readonly title: string;
  readonly endpoint: string;
  readonly auth: 'none' | 'token';
  readonly token?: string;
  readonly tokenHeader?: string;
  readonly readTools: readonly string[];
}

/** How a provisioning request stands: waiting, installed or failed, and why it failed. */
export interface IProvisionAnswer {
  readonly operation: {
    readonly connectorId: string;
    readonly state: 'pending' | 'installed' | 'failed' | 'removed';
    readonly reason?: string;
  };
}

export interface ICatalogQuery {
  readonly query: string;
}

export interface IConnectorRefresh {
  readonly refresh: boolean;
}

export const CONNECTOR_ROUTES = {
  list: get('connectors', answers<IConnectorsListing>()),
  create: post(
    'connectors',
    answers<{ readonly connector: IConnectorView }>(),
    takes<INewConnector>(),
  ),
  catalog: get('connectors/catalog', answers<IConnectorCatalogView>(), takes<ICatalogQuery>()),
  caseActionSummary: get('connectors/case-actions/summary', answers<IConnectorsListing>()),
  fence: post(
    'connectors/case-actions/fence',
    answers<{
      readonly fenced: readonly string[];
      readonly connectors: readonly IConnectorView[];
      readonly callbackPath: string;
    }>(),
  ),
  // A key is part of the path; without one the request is refused in words.
  provisionedWithoutKey: get('connectors/provision', answers<IProvisionAnswer>()),
  provisionWithoutKey: put('connectors/provision', answers<IProvisionAnswer>()),
  provisioned: get('connectors/provision/:key', answers<IProvisionAnswer>()),
  provision: put(
    'connectors/provision/:key',
    answers<IProvisionAnswer>(),
    takes<IProvisionRequest>(),
  ),
  one: get(
    'connectors/:connectorId',
    answers<{ readonly connector: IConnectorView }>(),
    takes<IConnectorRefresh>(),
  ),
  caseActions: get(
    'connectors/:connectorId/case-actions',
    answers<{ readonly connector: IConnectorView }>(),
  ),
  pulled: get('connectors/:connectorId/pulled', answers<{ readonly count: number }>()),
  attention: put(
    'connectors/:connectorId/attention',
    answers<{ readonly connector: IConnectorView }>(),
    takes<IAttentionInput>(),
  ),
  // An OAuth sign-in returns to this agent's page, so it needs the started agent to know its address.
  connect: post(
    'connectors/:connectorId/connect',
    answers<{ readonly status: IConnectorStatusView }>(),
    takes<IConnectInput>(),
    { needsAgent: true },
  ),
  token: post(
    'connectors/:connectorId/token',
    answers<IReplaceTokenAnswer>(),
    takes<IReplaceTokenInput>(),
  ),
  disconnect: post(
    'connectors/:connectorId/disconnect',
    answers<IDisconnectAnswer>(),
    takes<IDisconnectInput>(),
  ),
  remove: post(
    'connectors/:connectorId/remove',
    answers<IDisconnectAnswer>(),
    takes<IDisconnectInput>(),
  ),
  sync: post(
    'connectors/:connectorId/sync',
    answers<{ readonly connector: IConnectorView }>(),
    takes<IConnectorSyncInput>(),
  ),
  decide: post(
    'connectors/:connectorId/tools/:tool',
    answers<{ readonly connector: IConnectorView }>(),
    takes<IToolDecisionInput>(),
  ),
  changeCaseActions: post(
    'connectors/:connectorId/case-actions',
    answers<{ readonly connector: IConnectorView }>(),
    takes<TCaseActionChange>(),
  ),
};
