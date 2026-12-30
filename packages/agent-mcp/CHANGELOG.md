# @robota-sdk/agent-mcp

## 3.5.1
### Patch Changes

- Reuse the shared nonvisual text projection when catalog or repository tools return observations.
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-os@3.5.1
  - @robota-sdk/agent-core@3.9.0

## 3.5.0
### Minor Changes

- 9fa5bb2: Keep app-only tools out of model catalogs when a host or server does not support MCP Apps. Both protocol versions now honor valid audience restrictions even when a tool view is missing or invalid. Hosts that build their own tool lists from raw discovery can use `isMCPToolVisibleToModel` before registering a tool.

## 3.4.1
### Patch Changes

- Updated dependencies [de81413]
  - @robota-sdk/agent-core@3.8.0

## 3.4.0
### Minor Changes

- f950f8d: Each limit named here is refused with a `ConfigurationError` that names it unless it is a whole number of milliseconds from 1 to 2147483647. Before, a value that reached a timer as zero, negative, `NaN`, `Infinity` or above the longest a timer holds ran out at once. `MCPConnectionSupervisor` refuses its `timeouts`, `backoff.initialMs` and `backoff.maxMs` when it is made, `openMcpSession` its `timeouts`, and a session a request's `timeoutMs` or `perRequestTimeoutMs` before the request is sent. `runMCPOAuthLogin` refuses `callbackTimeoutMs` before it asks the server anything, `startOAuthCallbackServer` its `timeoutMs`, and `createFileOAuthRefreshLock` its `timeoutMs` and `pollMs`. Among the values refused now are some that worked: a `backoff.maxMs` of `Infinity` meant no cap on the delay between attempts, a `backoff.initialMs` of `Infinity` meant a delay of `maxMs` from the first retry, a refresh lock's `timeoutMs` of `Infinity` meant a wait without end, and a session opened without `protocolVersion` never read `timeouts.perCallMs`, so any value passed there. Give a number in the range instead. A supervisor does not retry an open that fails with a `ConfigurationError`.
  
  A server definition no longer has a `timeout`: it was read and shown, and no connection ever applied it. An entry that still names one connects as before, and the key is ignored like any other unknown key. The definition fingerprint no longer covers it, so every approval given before this version has to be given once more. The limits of a connection stay with the host.
- 50c46fd: `MCPConnectionSupervisor.whenBackgroundSettled()` resolves once the work the supervisor started on its own is over: a `list_changed` refresh, an idle close, a scheduled reconnect attempt. `getLastKnownGood()`, `lastRefreshFailure`, `lastCloseFailure` and `getState()` then show what it left, so a host no longer has to poll them.
- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
- 4ca44e2: A stdio authority without `startupMs` no longer ends a session's start after ten seconds: `timeouts.startupMs` of the session is then the limit, as it is over HTTP. An authority that names `startupMs` still shortens it.
- 2fa3f94: What is over now ends. `Grep` returns its timeout, cancellation or limit even while the system does not answer a file read. `MCPConnectionSupervisor.shutdown()` waits for an idle close in flight and shares its failure, and a session that opens after its start timed out is closed. A command hook that ignores SIGTERM at its timeout is ended with SIGKILL two seconds later.

### Patch Changes

- Updated dependencies [2b4fc6c]
- Updated dependencies [b8621df]
- Updated dependencies [713468b]
- Updated dependencies [a2bbe73]
- Updated dependencies [e68a562]
- Updated dependencies [71498bc]
- Updated dependencies [cee8b0a]
- Updated dependencies [1d1cc45]
- Updated dependencies [391d531]
- Updated dependencies [450a64f]
- Updated dependencies [1f88133]
- Updated dependencies [2fa3f94]
  - @robota-sdk/agent-core@3.7.0
  - @robota-sdk/agent-os@3.5.0

## 3.3.0
### Minor Changes

- 324c2cc: The file OAuth refresh lock is one marker per credential that the refreshing process keeps locked, from `@robota-sdk/agent-os/node-lock`: `<digest>.owner` in the directory the lock is given. A holder that runs is never displaced, however long it takes, and one that was killed is out of the way at once. A marker whose lock this machine cannot see keeps a refresh waiting until `lock-timeout`.
  
  `IFileOAuthRefreshLockOptions` keeps `timeoutMs` and `pollMs` and loses `staleMs` and `fs`. The `.lock` directories and `.guard` files of earlier versions are neither read nor removed, so two versions must not refresh in one directory at the same time.

### Patch Changes

- Updated dependencies [22591e6]
  - @robota-sdk/agent-os@3.4.0

## 3.2.9
### Patch Changes

- ff74893: A tool is called without the parameters a model left out by writing `null`. A strict provider makes every optional property nullable and has the model write `null` for it, and `FunctionTool` then refused the call against the tool's own schema. Now a `null` for a property that is not required, and that the schema does not let be null, is left out at every depth before the parameters are judged and handed on. `settleAgainstJsonSchema` (new) returns the value as it was meant together with what is wrong with it; `settleWithinSteps` (new) does the same and gives up past a number of steps.

  `validateAgainstJsonSchema` names the choices when a value is not one of them, holds a boolean to its `enum`, says what is wrong with a value of a nullable node without listing the null branch, and no longer takes a name every object has, such as `constructor`, for a declared or given property.

  Discovered MCP tools use the same settlement when they validate and dispatch. An optional field written as `null` no longer blocks the call or reaches the MCP server when its original schema did not allow null.

## 3.2.8
### Patch Changes

- bdad8fd: A session that fails at the legacy handshake because the service answered with an HTTP error now keeps that status in `MCPSessionError.details.status`, as the stateless path already did, so `classifyMcpFailure` reads it. The new `httpStatusOfMcpFailure` returns the status a service answered a failure with, through an `MCPSupervisorError`, or `undefined` when no answer came, so a caller can tell a refusal from a service it could not reach.

## 3.2.7
### Patch Changes

- 6092c48: A 401 whose challenge links protected-resource metadata for another resource no longer breaks the sign-in: discovery sets the linked document aside, takes nothing from it, and uses the endpoint's own path-specific document when that names the endpoint exactly. A first-party service that links a per-tool document naming a parent path therefore keeps working after the first refused token, instead of failing with a resource mismatch until the next sign-in.
- Updated dependencies [7e88f38]
  - @robota-sdk/agent-os@3.3.3

## 3.2.6
### Patch Changes

- ae88b7f: Allow a host to admit a tool request at its HTTP dispatch boundary.
- e4f73c8: Update HTTP and MCP dependencies to versions containing security fixes. The transport package now requires Hono `^4.13.16`, MCP Node `^2.1.2`, and MCP Server `^2.4.0` when those optional peers are used.
- 4b82e6e: Connect to services that describe an origin-wide OAuth resource at their root metadata address, and
  keep a live refresh holder from being displaced by age alone. The file lock uses a native guard;
  stop all users of a shared credential directory before upgrading and avoid mixed lock versions.
- 95e9cef: Preserve host-selected environment values when Windows variable names differ only in case.

## 3.2.5
### Patch Changes

- aacc8ca: A sign-in takes an optional `clientMetadataUrl`: the address of a client metadata document the host publishes. When the authorization server accepts such documents and the document names this client and lists the sign-in's redirect address, its address is the client id and nothing is registered; otherwise the client registers dynamically as before, now saying whether it is a native or a web application, or the sign-in is refused with `client-metadata-unusable` (a document the server would take but this sign-in cannot rely on) or `client-metadata-url-invalid` (an address that is not `https` with a path, or that carries a user name, password or fragment). `isClientMetadataUrl` tells a host whether an address can be used, so it can refuse one when it starts.
- ed2b00c: An `oauth` block can carry `authorizationParams`: up to four extra parameters on the authorization request (for example `prompt=consent`, or a service's own switch for a sign-in that lasts). They are plain words the person chose, never secrets, cannot replace any parameter the sign-in sets (PKCE, `state`, the redirect, the client, the scope, the resource), are part of the definition fingerprint, and a sign-in refuses parameters that break these rules before showing anything.

## 3.2.4
### Patch Changes

- 0681ee3: Discovery now carries a tool's declared behavior hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) as `annotations` on each discovered tool, so a host can sort tools into reading and writing from what the server claims. Only those four booleans are kept; a tool that declares none has no `annotations`.

## 3.2.3
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.

## 3.2.2
### Patch Changes

- Drop dangling tracker references (deleted backlog IDs, stage labels and closed issue numbers) from shipped comments, type declarations and runtime messages, so agents reading this package are not sent after tickets that no longer exist. No behavior change.

## 3.2.1

## 3.2.0

## 3.1.2

## 3.1.1

## 3.1.0
### Minor Changes

- 04c3233: The universal parameter-schema subset gains size bounds: `minLength`, `maxLength`, `minItems`, `maxItems`, `minProperties` and `maxProperties`. They are enforced by `validateAgainstJsonSchema` and by `FunctionTool` (at the root too), persisted and reloaded in session records, and kept by MCP schema narrowing, so a server such as Exa no longer prints an unenforceable-schema diagnostic for them. A bound that is not a non-negative integer is dropped and reported. Per provider: OpenAI strict mode keeps `minItems`/`maxItems` and leaves the others off the wire with a Schema note, Gemini carries all six, standard JSON Schema surfaces carry them unchanged, and Anthropic's `output_config.format` omits them along with `minimum`/`maximum`, which it answers with a 400. `ISchemaClosureOptions` gains `omitKeywords`.
- 9bc13f9: Keep a session readable whatever an MCP server declares. Narrowing now carries only the values the universal parameter schema admits, so `default: []`, `enum: ['x', null]`, `required: true`, a non-numeric `minimum` and similar no longer make the session record refuse to load, and a `null` property or union branch no longer throws. A dropped constraint is reported; a dropped annotation is not. A tool holding `type` beside `anyOf` is no longer quarantined, a `pattern` JavaScript cannot compile no longer throws at validation, a root that named no properties no longer refuses every argument, an empty `anyOf` or `enum` no longer refuses every value, a schema nested thousands of levels deep no longer stops startup, a `__proto__` property is no longer lost unreported, a `required` name with no property no longer stops the agent initializing, and a tool with no description no longer fails to register, a truncated tool name stays inside the alphabet vendors accept, and a duplicate `required` name no longer reaches the wire.

  Breaking: `ThirdPartySchemaValidator` and the `report` option of `createDiscoveredTool` are removed. A discovered tool validates against the schema narrowed at catalog registration, which reports through `buildCatalog`'s `report` option.
- b7b6cd0: Make the MCP client platform-neutral.

  - `@robota-sdk/agent-core` exports `sha1Hex` (string or bytes), beside `sha256Hex`, for a digest that names something and must stay equal to the one an earlier run wrote.
  - `@robota-sdk/agent-mcp`: the main entry no longer reaches a Node built-in, a Node global or `@robota-sdk/agent-core/node`, and the package moves to the platform-neutral list. `createStdioAdapter` (with `IMCPAdmittedStdioEndpoint`, `IMCPStdioAdapterOptions`, `IMCPStdioAuthority`, `IMCPStdioExecutable` and `IMCPStdioInput`), `createFileOAuthCredentialStore`, `createFileOAuthRefreshLock` (with `IFileOAuthRefreshLockOptions`) and `startOAuthCallbackServer` moved to the new `@robota-sdk/agent-mcp/node`. `MCPStdioError`, `MCPTransportEgressRefusedError` and `isExecutionEnvironmentName` stay on the main entry, so the session and the supervisor still classify a stdio or egress failure on every platform.
  - `@robota-sdk/agent-mcp`: `IMCPHttpTransportDeps` is `{ egress }`, required, instead of `{ policy?, lookup?, fetch? }`; `createStreamableHttpAdapter(deps)` and `admitHttpEndpoint(endpoint, deps)` no longer default it, `IMCPAdmittedHttpEndpoint.egress` is required, and `constructStreamableHttpTransport(admitted)` takes no second argument. `IMCPHttpEgress` judges a destination and opens the carrier every request of an admitted endpoint is sent through. `createNodeHttpEgress({ policy, lookup, fetch })` on `/node` is the egress of before — resolved-address policy, pinned connection, owner/test `fetch`. A browser host passes `{ egress: createWebFetchEgress() }` (web `fetch`, any `http:` or `https:` URL, nothing resolved or classified). A call without an egress does not compile, and one that omits it anyway is refused at admission with `egress-unavailable` before anything is sent.
  - `@robota-sdk/agent-mcp`: cancelling a tool call over Streamable HTTP still withdraws that call's own request on a legacy connection, as before; it is now done by JSON-RPC id and needs nothing from the host. A call's `traceparent` is its own per-request header, and its cancellation repeats it. A refused redirect is reported as one where a browser's `fetch` hides it as an `opaqueredirect` with status 0; it was retried as a transient failure.
  - `@robota-sdk/agent-mcp`: `IMCPOAuthNetwork` is a port (`get` and `post` returning a bounded response or a refusal) instead of `{ policy, lookup, fetch }`; `createNodeOAuthNetwork` on `/node` is the egress-policy implementation. `runMCPOAuthLogin` takes the loopback listener as an optional `callbackListener` (`IMCPOAuthCallbackListener`; `loopbackOAuthCallbackListener` on `/node`); without one a sign-in that needs it fails with `callback-unavailable`. The sign-in `state` is 32 random bytes in hex (it was base64url).
  - `@robota-sdk/agent-mcp`: a `headersHelper.command` is judged absolute by its own text (`C:\tool.exe` is absolute on any host) instead of by the host's `path`. Activation identity, definition fingerprints, security identities, truncated tool names and skill manifest digests keep the bytes they had.
  - `@robota-sdk/agent-cli` composes the Node pieces itself: its MCP composition, OAuth host and login command build the Node egress, OAuth network, credential files and loopback listener from the same options as before, so HTTP servers keep the pinned connection, the private-address refusal and trace propagation.
- b56b5a9: Ship one build per package. The platform-neutral entries moved from `dist/node` to `dist`, and the second
  `dist/browser` build of `@robota-sdk/agent-core`, `@robota-sdk/agent-transport`,
  `@robota-sdk/agent-ui-web` and `@robota-sdk/agent-transport-webrtc-web` is gone: a neutral entry runs
  unchanged in every runtime, so a subpath's `exports` map `import` and `require` to the same files and no
  longer a `node` or `browser` condition (a Node-only subpath keeps `"browser": null`). Import specifiers
  and the code behind them are unchanged; only a deep import of `dist/node/*` or `dist/browser/*` breaks.
  `@robota-sdk/agent-transport/client` also ships a CommonJS build now.

### Patch Changes

- 51ad6a4: Children in their own session for secure mode (issue #3679). Nothing turns secure mode on yet, so
  spawning in every product process is unchanged except for the pull-request opener below.

  `@robota-sdk/agent-core/node` adds the child-session policy: `enableOwnChildSessions()` (one-way,
  process-wide, nothing on Windows), `withChildSession(options)`, `execFileInChildSession(...)`,
  `endWithProcess(child)` and `signalChildGroup(child, signal)`, with `resetChildSessionsForTesting()`
  in `@robota-sdk/agent-core/testing`. While the policy is off each returns or runs exactly what the
  caller did before. While on, a child leads its own session and process group, may not inherit a
  terminal descriptor, and its group is killed when the process ends. Command hooks, the identity
  readers, stdio MCP servers, git, the sandbox, background tasks and the CLI's own children use it; the
  terminal handover (`/editor`, `/keybindings`, `/shell`, the workspace-move re-exec) does not.

  Breaking: `removeProcessScopedDirectoriesNow()` is renamed `runProcessEndNow()`, since it now also
  ends the groups of children in their own session. What to do: call `runProcessEndNow()` where a
  crash handler called the old name.

  Plain-mode changes in `@robota-sdk/agent-cli`: the session view opens a pull request with the
  product's own browser opener instead of the `open` package, which is no longer a dependency. macOS
  still runs `open <url>`; Linux runs the `xdg-open` found on `PATH`; Windows runs
  `rundll32 url.dll,FileProtocolHandler <url>` rather than PowerShell's `Start`; and only an https
  link opens. That opener, which sign-in also uses, is now started detached and let go: it settles once
  the opener has started rather than when it exits (it no longer fails after 15 seconds when
  `xdg-open` stays in the foreground), and it is never ended with the process. What to do: nothing.
- 04c3233: Narrowing replaces an inexpressible `anyOf` branch with the accepts-anything node instead of leaving `{}`. A `$ref` branch, as in Parallel's `web_decisions`, used to fail tool registration, so every turn failed while that server was connected.
- 45c11a2: The peer dependencies on `@robota-sdk/agent-core` and `@robota-sdk/agent-session` accept the release line (`^`) instead of one exact version, so a minor release of the SDK stays a minor instead of becoming a major.
- 0a677e9: Narrow a third-party MCP tool schema to exactly the keywords the universal subset declares. A constraint the subset cannot check (such as `multipleOf`) is now dropped and reported instead of being carried along, which made the session record refuse to load ("Session record cannot be updated: corrupt") once a server such as Exa was connected; annotations such as `title` are dropped quietly, and a standard JSON Schema `$schema` dialect is no longer reported as unenforceable.

## 3.0.7
### Patch Changes

  - @robota-sdk/agent-core@3.0.7

## 3.0.6
### Patch Changes

  - @robota-sdk/agent-core@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-core@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-core@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-core@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-core@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-core@3.0.1

## 3.0.0
### Major Changes

- 68dda38: MCP Apps: a tool's declared view can ride its result to a surface that can host it.

  `agent-mcp` declares the `io.modelcontextprotocol/ui` extension only when the host opts in
  (`IMCPOpenSessionOptions.apps`), on both protocol eras. A tool's `_meta.ui` reference (a `ui://`
  resource and its audience) is kept in discovery and the catalog only when the server declared the
  extension and resources too; a malformed declaration is reported by a fixed reason and the tool is
  still offered without a view, and a tool the server hides from the model is rejected with a reason
  rather than offered. `IMCPSession` gains `readResource` (a general `resources/read`, also on
  `MCPConnectionSupervisor`) and `apps`; a custom `IMCPSession` implementation must add `readResource`.
  After a successful call, `DiscoveredMCPTool` reads the declared resource and, when it is one
  `text/html;profile=mcp-app` document within the size bound, attaches `IToolResult.view`; otherwise the
  text result is unchanged and the omission is reported. The view never enters model context.

  `agent-cli` opts in only for the plain `--serve` host that the desktop app and web GUI drive, not the
  TUI, print runs, `mcp serve` or the ACP agent.
- 796ddb4: Use a neutral default MCP client name and let hosts supply their own protocol identity. configured CLI startup now explicitly supplies its prior `host-configured MCP client name` name, preserving its initialize handshake; embedders relying on that implicit name can set `clientInfo` explicitly.

### Minor Changes

- 0d78a17: An MCP server is no longer a carrier for external events: a server connection proves nothing about who wrote a
  message, and external events are now admitted only by a verified access token.

  - `agent-mcp` (breaking) — `MCP_EXTERNAL_EVENT_CAPABILITY`, `MCP_EXTERNAL_EVENT_METHOD`, `IMCPExternalEvent` and
    `TMCPExternalEventListener` are removed, as are `IMCPSession.externalEventsDeclared`,
    `IMCPSession.onExternalEvent`, `IMCPSession.onClose` and `MCPConnectionSupervisor.onExternalEvent`. A server
    that declares `com.<host>.external-event` or sends its notification is served as any other server and the
    notification is ignored. The `zod` dependency is dropped.
  - `agent-cli` (breaking) — `IMcpClientComposition.subscribeExternalEvent` and
    `IMcpServerConnection.onExternalEvent` are removed.
- 3ac6c48: Remote MCP servers get a client authentication port. OAuth and a dynamic header helper will plug
  into it without the transport changing.

  - **`IMCPClientAuthenticator`:**
    - A host registers one for one server identity: `authenticatorFor` on the CLI's MCP client
      composition, or `authentication` on `IMCPHttpEndpoint`.
    - The Streamable HTTP transport asks it for headers on every request to that server, after
      admission. Its headers override a static header of the same name.
  - **Failures:**
    - A 401/403 is retried at most once, with fresh authorization, when the authenticator answers
      `retry`.
    - Otherwise the connection is refused with `MCPAuthenticationError`, which is classified as
      `auth`. Neither the credential nor the authenticator's text appears in it.
    - There is never an unauthenticated attempt.
  - **`oauth` and `headersHelper` in a definition** were silently ignored.
    - On a remote server they are now decoded as `unsupportedAuthentication`: the server stays
      listed, and admission refuses it by name (`unsupported-authentication`) instead of connecting
      without the credential.
    - On a stdio server they are a definition problem.
- ff1f0ed: MCP definitions now record where each materialized value came from. One principle, read from
  that record, decides what is secret, and the fingerprint and every printed value use it.

  - **Provenance:** `materializeDefinition` records, for every expanded field, the stretches each
    variable produced, and whether that variable is credential-shaped (`provenance`).
    - A credential-shaped variable is matched by whole name segments, case-insensitively: `TOKEN`,
      `SECRET`, `PASSWORD`, `KEY`, `AUTH`, `PAT`, `COOKIE`, `DSN`, `DATABASE_URL`, and similar.
    - A value under a credential-shaped env or header key is secret as a whole.
  - **Fingerprint:** it now covers env and header **values** too, with each secret replaced by a
    marker naming its source.
    - A changed `NODE_OPTIONS` value, a changed host around a token, or a changed non-secret
      variable now invalidates an approval on every transport.
    - Rotating a credential still does not.
    - The fingerprint is versioned, so approvals recorded before this change are asked for again
      once. The default approval store is in memory.
  - **Printed values:**
    - The activation endpoint and a projected URL show their secret stretches as `secret:VAR`.
    - A refused redirect's error names origins only.
    - Stdio command, args and cwd projections stay redacted wholesale.
  - **New contracts:**
    - `IMCPValueSpan`, `TMCPValueProvenance`, and `IMCPServerDefinitionResolved.provenance`.
    - `isCredentialShapedName`, `withoutSecrets`, `secretMarker`, `SECRET_LITERAL`.
    - `activationEndpoint`.
- 0d369ce: Remote MCP servers can take their request headers from a header helper.

  - **Declaring one:** `"headersHelper": { "command": "/absolute/path", "args": [...] }` on a remote
    server definition.
    - `${}` templates are refused, as they are for stdio.
    - The shell-string form other clients accept is refused, with a message showing the argv form.
    - `headersHelper` is no longer reported as unsupported authentication; only `oauth` is.
  - **Allowing one:** a helper runs only when all of these hold:
    - its exact command and arguments are listed in `mcpHeaderHelpers` in the user's own settings.
      A project, local, managed or plugin source cannot add to that list.
    - the server's activation is approved. The helper is part of the definition fingerprint, and the
      activation endpoint shows it beside the URL, with arguments quoted and control characters
      escaped.
    - for a `project` or `local` definition, the workspace is trusted.

    Otherwise the server is refused with `headers-helper-not-allowed` or `headers-helper-untrusted`.
    It is never connected with its static headers alone.

  - **Running it** (`agent-cli`):
    - No shell. It runs in the project directory for a `project`/`local` definition, and in
      `the configured user data directory` otherwise.
    - Its environment is the host's without runtime-loading variables (`NODE_OPTIONS`, `LD_*`,
      `BASH_ENV`, …). A `project`/`local` helper also gets no credential-shaped variables.
      `PRODUCT_MCP_SERVER_NAME` and `PRODUCT_MCP_SERVER_URL` are set. For a `project`/`local` helper
      the URL keeps its `${VAR}` references instead of what the environment expanded them to.
    - Limits: 10 s and 64 KiB of stdout. Stderr is discarded. The process tree is killed on timeout
      or cancel.
  - **Its output** (`agent-mcp`, `parseHeadersHelperOutput`):
    - Exactly one JSON object of string values.
    - Refused: invalid or duplicate names (case-insensitive), more than 32 headers, and headers the
      transport owns (`Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Content-Type`,
      `Accept`, `Mcp-Session-Id`, `Mcp-Protocol-Version`, `traceparent`).
  - **When it runs:** once per connection, one run at a time, and once more after a 401/403.
    - Requests refused together cost one new run: the reusable `MCPSingleFlightCache` tags each value
      with a generation and drops it only when the refused request used the current one.
    - `IMCPAuthorizationRejection` now carries `authorization`, the object `authorize` returned for
      the refused request, so an authenticator can tell which credential was refused.
    - A reconnect runs the helper afresh. A helper still running when the CLI exits is killed.
    - Failures are `MCPHeadersHelperError` with a fixed reason. Nothing the helper printed reaches an
      error or a diagnostic.
  - `IMCPHttpEndpoint.authenticationRequired` refuses admission (`authentication-unavailable`) when no
    authenticator is registered.
- d4189b9: The rest of the per-server MCP OAuth lifecycle: signing in to a server without a local browser,
  signing out of it with token revocation, and each server's sign-in state in `/mcp`.

  - **`robota mcp login <name> --no-browser`** prints the authorization URL and reads the redirect URL
    the user pastes back (not echoed). `runMCPOAuthLogin` takes `readRedirect` for this; nothing
    listens on the redirect URI then. The pasted URL is held to the loopback listener's rules through
    `createPastedRedirectAcceptor`: it must be the registered redirect URI (same origin and path, no
    user info), carry the sign-in's `state` (compared in constant time), and is accepted once; an
    error redirect is `authorization-denied` without its `error_description`, and the RFC 9207 `iss`
    check applies as before. `openBrowser` now also receives the redirect URI. `readRedirect` gets a
    signal that aborts on cancel or at `callbackTimeoutMs` (5 minutes by default, as for the loopback
    listener); a paste longer than the prompt accepts fails as `redirect-too-long`.
  - **Signing out** (`runMCPOAuthLogout`; `robota mcp logout <name>`; `/mcp logout <serverId>`):
    deletes the stored credential under the refresh lock, then revokes the refresh token and the
    access token (RFC 7009) when the stored issuer advertises `revocation_endpoint`. Revocation is a
    POST through the egress policy that never follows a redirect and is byte-bounded; it authenticates
    the client by `revocation_endpoint_auth_methods_supported` when advertised, otherwise the way its
    refresh does. The local delete always happens. Each token's outcome is reported in `tokens`, and
    overall as `revoked`, `partial`, `unsupported`, `failed` or `not-attempted`, with fixed reasons
    only (new: `revocation-failed`, and `token-type-not-revocable` for RFC 7009
    `unsupported_token_type`). `/mcp logout` also makes the session's authenticator drop the token it
    holds (`IMCPOAuthAuthenticator.forget`).
  - **Sign-in state:** `readMCPOAuthCredentialState` answers `signed-in`, `expired-refreshable`,
    `sign-in-required` or `signed-out` — never anything token-derived. `/mcp` shows it for every
    OAuth server; a server this session was told needs a sign-in reads `sign-in-required`.
    `ICommandMCPActivationAdapter` gains optional `oauthStatus` and `oauthLogout`
    (`ICommandMCPOAuthStatus`, `ICommandMCPOAuthLogoutResult`).
  - **No in-session sign-in:** signing in stays `robota mcp login <server>` in a terminal, since it
    needs the terminal (browser, pasted redirect, hidden secret prompt) a running session owns. `/mcp`
    names that command for a server that needs a sign-in, as does the session's sign-in notice; the
    server name is shown there only when it is safe to paste into any shell — a plain token not
    starting with `-` or `=` — and is otherwise replaced by `<server>` (`shellArgumentForDisplay` in
    `agent-core`; nothing is quoted, since quoting rules differ between shells). Server names in OAuth
    notices have control and format characters escaped.
  - **Refresh hardening:** on `invalid_grant`, the store is read again under the lock; a refresh token
    another holder rotated in meanwhile is kept (and used when still valid) instead of being deleted.
    The expiry skew is capped at half the token's lifetime, so a short-lived token is not refreshed on
    every request; credentials now record `issuedAt` for this.
- 9edae52: Remote MCP servers can authenticate with OAuth: `robota mcp login <name>` signs in, and sessions
  send the stored token.

  - **Declaring it:** `"oauth": { "clientId"?, "callbackPort"?, "authServerMetadataUrl"?, "scopes"? }`
    on a remote server definition, decoded into `IMCPOAuthConfig`.
    - `authServerMetadataUrl` must be `https`. `scopes` wins over the server's metadata and a 401's
      `scope`.
    - A `clientId` needs a `callbackPort`: a pre-registered client's redirect URI is fixed.
    - `clientSecret`, unknown keys and `${}` templates are refused; `oauth` beside `headersHelper`,
      or on a stdio server, is refused.
    - `oauth` is no longer reported as unsupported authentication, and it is part of the definition
      fingerprint.
  - **Signing in** (`runMCPOAuthLogin`; `robota mcp login <name> [--client-secret]`):
    - Discovery is done here, not by the SDK's `discoverOAuthServerInfo`: the protected-resource
      metadata `resource` must be the canonical server URL, the authorization server's `issuer` must
      be the server it was fetched for, the server, authorization, token and registration
      endpoints must be `https`, and the authorization server must advertise PKCE `S256`
      (`pkce-unsupported` otherwise). A 401's `resource_metadata` is never followed to another origin,
      and a server without resource metadata is not guessed at.
      `authServerMetadataUrl` skips resource discovery.
    - Dynamic client registration when there is no `clientId`; PKCE, a random `state` and the
      RFC 8707 resource indicator on the authorization request; the RFC 9207 `iss` checked on the
      redirect when sent, and required when the server promises it.
    - The loopback callback listens on `127.0.0.1`, checks `Host`, answers only `GET /callback` with
      the sign-in's `state` (compared in constant time), once, within 5 minutes, and serves a static
      page that never shows `error_description`.
    - The browser opens by argv (`open`, `xdg-open`, `rundll32 url.dll,FileProtocolHandler`) and only
      for an `https` URL. `--client-secret` asks for the secret without echo (or reads stdin's first
      line) and only for a pre-registered client.
  - **Network:** every OAuth request goes through the egress policy and is capped at 256 KiB.
    `agent-core` adds `postWithEgressPolicy`, which refuses a redirect (`redirect_refused`) instead
    of following it; registration, token and refresh requests use it.
  - **Storage:** `IMCPOAuthCredentialStore` (`get`/`set`/`delete`), keyed by the server's security
    identity and canonical URL together. `createFileOAuthCredentialStore` keeps 0600 files in a 0700
    `the configured user data directory`. The issuer, token endpoint and client (with its secret, if any, and
    the client authentication method dynamic registration returned) are stored with the tokens. A
    sign-in stores its credential under the refresh lock, so a refresh in flight cannot overwrite it.
  - **Sessions** (`createOAuthAuthenticator`, wired for every `oauth` definition):
    - Sends the stored token as `Authorization: Bearer`, refreshing it first when expired — including
      a token cached earlier in the session — and only at the stored token endpoint.
    - One refresh at a time per credential: in a process through `MCPSingleFlightCache`, across
      processes under `createFileOAuthRefreshLock`, re-reading the store once the lock is held. A
      stale lock is taken over, and a lock released, only after it is renamed aside and proven to be
      the one judged — never another process's fresh lock.
    - A 401 rediscovers, then refreshes once and retries; an authorization server that changed clears
      the tokens — compared, under the lock, with what is stored then, so a newer sign-in is kept. `invalid_grant`, or nothing stored, asks the user to run `robota mcp login <name>`. A 403
      `insufficient_scope` fails and names the scope.
    - An `oauth` definition is never connected without the authenticator (`oauth-unavailable`).
  - Failures are `MCPOAuthError` with a fixed reason; no code, verifier, token, secret or
    authorization-server text reaches an error, a notice or a log.
- aac2efd: MCP definition projections now show stdio command, args and cwd readable instead of `[REDACTED]`, with only their secret stretches masked: values expanded from credential-shaped variables (`secret:VAR`) and literals shaped like a credential (`secret:literal`) — the value after a credential-named flag, known token formats (`sk-`, `ghp_`, `github_pat_`, `glpat-`, `xoxb-`, `AKIA…`, `AIza…`, JWTs, `Bearer …`) and long high-entropy runs, while commit SHAs and sha256 digests stay visible. Credential-named header-form values (`X-API-Key: …`, any `Authorization` scheme), JSON or dict entries (`{"apiKey":"…"}`) and connection-string entries (`;Password=…`) are masked too. URLs additionally mask a userinfo password and credential-named query or fragment values. `activationEndpoint` applies the same masking. `env` and `headers` values stay fully redacted, and the definition fingerprint is unchanged — the shape detector is display-only.

  New exports: `looksLikeCredential`, `maskCredentials`, `displayValue`, `displayArgs`.
- 18b52cc: Built-in commands are offered to the model deliberately, each described for the model, and never
  with a trust, credential or permission-widening action.

  - `agent-interface-command` — `ICommand` gains `modelDescription?` (what the model is told, beside the
    short `/help` line), and `modelInvocable` on a subcommand entry now narrows what the model may run.
  - `agent-framework` — `ISystemCommand` gains `modelDescription?` and `modelRequiresPermission?`.
    Once any subcommand of a model-invocable command declares `modelInvocable`, the model may run only
    the bare command and the subcommands declared `true`; everything else, including an alias or an
    undeclared subcommand, is refused before the command runs. The model-facing descriptor lists only
    that subset. A model-requested monitor's command is now decided by the shell tool's gate (its
    Bash/Shell rules, the mode and the prompt) and a refusal rejects with the new
    `MonitorCommandRefusedError`. The `scriptedSession` test harness accepts `permissions` patterns.
  - `agent-session` — `Session.checkToolPermission(toolName, toolArgs)` decides an action that has a
    tool's effect by another route: that tool's PreToolUse hooks, then the gate's rules, mode,
    remembered consent and prompt — never the command sandbox's auto-approval, since the action does
    not run inside the sandbox.
  - `agent-framework` also: `ICommandMCPActivationAdapter.userActionSurface?` tells `/mcp` whether the
    user can type a session command, so the model's status names the terminal sign-in otherwise.
  - `agent-command` — `/context` (bare and `list`), `/cost` (the report, not `budget`) and `/mcp`
    (`status` only, without a prompt) are now model-invocable; `/memory approve` and `/memory reject`
    are now user-only; the model's `/monitor` is decided by the shell gate rather than by consent to
    the command's name. Every model-invocable command carries a model-facing description. The model's
    `/mcp status` shows only safe names, states and the command to suggest, and a caller that does not
    identify itself gets that view. `/context list` accounts only for turns still in context. New
    `mcpUserActionNotice`, `mcpUserActionCommand` and `mcpUnavailableServersNotice` build the fixed
    notices.
  - `agent-command-workflows` — `/workflows` carries a model-facing description.
  - `agent-mcp` — `createDiscoveredTool` accepts `authFailureNotice`: a call the server refuses for
    authentication returns that host text instead of the generic failure.
  - `agent-cli` — an MCP server that did not start because the user must approve it, trust the
    workspace or sign in is named to the model at the start of an interactive session with the
    command to suggest, and a
    signed-in OAuth server that refuses a call tells the model to suggest `/mcp login <server>` — or, in print and serve runs, the terminal
    `robota mcp login <server>`.

  A command whose bare form is a complete action declares `runsBare`, so choosing `/cost` or `/mcp`
  from the autocomplete menu still runs it even though they now declare subcommands.
- 9843fe6: Sign in to a remote MCP server from inside a session, and use its tools without restarting.

  - **`/mcp login <server> [--no-browser]`** runs the same per-server OAuth sign-in as
    `robota mcp login` (discovery checks, PKCE, `state`, RFC 9207 `iss`, RFC 8707 resource, the
    loopback listener, the lock-guarded store). It opens the browser through the argv opener; with
    `--no-browser`, or when no browser can be opened, it shows the authorization URL and asks for the
    redirect URL in the session's own prompt (masked), held to the same rules as a pasted redirect in
    the terminal. A failed, refused, timed-out or cancelled sign-in changes nothing and is reported by
    a fixed reason only. `/mcp login <server> --client-secret` is refused: a secret is never typed into
    a session, and `robota mcp login <server> --client-secret` is named instead (also after a failed
    token exchange for a pre-registered client). `/mcp` stays user-only (`modelInvocable: false`).
  - **Connected in the same session:** after a sign-in, a server that could not connect for want of
    one goes through the normal admission (approval, fingerprint, trust) and connects, and its tools
    are offered from the next message; a server that was already connected is admitted again and
    reconnects, and its authenticator drops what it held and reads the new credential. A tool left out
    because the session already has its name is reported, and only tools actually added get
    provenance. In browser mode the authorization URL is shown in the session prompt before the
    browser opens, where the user can also choose to paste the redirect instead or cancel.
  - **`runMCPOAuthLogin`** takes `readRedirectWhenBrowserFails`: when `openBrowser` rejects, the
    loopback listener stops and the pasted redirect is read instead, for the same redirect URI. The
    loopback listener's time limit now runs from its first `wait()` — once the authorization page is
    handed over — so time spent at a prompt before the browser opens does not count against it.
  - **`Session.addTools`** (and `ICommandSessionTools.addTools`) offers tools that became usable
    mid-session, through the same permission gate and — via `ISessionOptions.wrapAddedTools`, which
    `createSession` sets — the same edit-checkpoint and reversible-execution wraps as the assembled
    tools. A name the session already has is left out, never replaced. Calls are serialized, and tools
    added while a turn runs are applied when the next turn starts, so a turn's rounds all see one
    tool list and the prompt cache misses once, at that boundary.
  - **Breaking (`agent-framework`, major):** `addTools` is a new required member of the
    `ICommandSessionTools` role port (and so of `ICommandSessionRuntime`). A host that implements the
    port itself must add it; one that passes an `agent-session` `Session` already has it.
  - **`ICommandMCPActivationAdapter.oauthLogin`** (`ICommandMCPOAuthLoginRequest`,
    `ICommandMCPOAuthLoginResult`, `ICommandMCPOAuthRedirectPrompt`) is the port behind it.
  - The sign-in notice and `/mcp status` now suggest `/mcp login <server>` in a session and
    `robota mcp login <server>` in a terminal; the server's name is shown only when it is safe to paste
    into any shell, otherwise `<server>`.
- 09e7e21: **An MCP server's form-mode elicitation during a tool call becomes a Robota ask prompt.**

  `@robota-sdk/agent-mcp` opens a session with `elicitation: true` to declare form-mode elicitation and
  answer it: a request the server raises while a tool call is in flight (a server→client
  `elicitation/create` on the legacy era, an `input_required` round on 2026-07-28) is put to a person
  through that call's ask port (`IMCPToolCallOptions.ask`, which the discovered tool fills from
  `IToolExecutionContext.ask`) as one question titled with the configured server id and carrying the
  server's message as one bounded line, with Respond and Decline, then one question per field
  (choices, multi-select, yes/no, or free text validated against the field and re-asked once). The
  answer continues the same call; the re-sent `tools/call` that carries it is the protocol's
  continuation, not a replay, and a prompt is withdrawn when its call ends (an abort, or the call's
  own timeout) — when the last in-flight call to that server ends, if there are several, since a
  request names none of them. A request outside an in-flight call, or during a call that has no ask port, is
  declined; a dismissal, a failing port or a second rejected answer cancels; a field named like a
  credential is shown unmasked with a warning. URL mode is not offered. Without the opt-in nothing
  changes: no capability is declared and an `input_required` result still closes the carrier. An
  embedded request of another kind (sampling, roots) or more rounds than the client allows closes the
  carrier as `input_required` does; an embedded elicitation the client refuses on its face (URL mode,
  a malformed form) fails the call and leaves the carrier open.

  `@robota-sdk/agent-cli` turns the opt-in on for the interactive terminal and the serve host driven by
  the desktop app or the web GUI, which show the prompt, and leaves it off for print mode and for the
  two serve-runtime hosts with no prompt surface, `mcp serve` and the ACP editor agent.

  `@robota-sdk/agent-ui-web` renders an ask with `maxSelect` above 1 as a multi-select: options toggle
  (click or 1–9), Submit answers with the ticked values once `minSelect` is met, and a toggle beyond
  `maxSelect` is ignored, as in the terminal.
- 26baaa9: **`@robota-sdk/agent-mcp` opens every MCP session through one `@modelcontextprotocol/client` 2.x client, for both protocol eras.**

  Legacy negotiation stays the default; `protocolVersion: '2026-07-28'` pins the same client to the
  modern era and never falls back to the legacy handshake. The hand-written stateless framing is gone,
  and so is the package's dependency on the `@modelcontextprotocol/sdk` 1.x runtime: the client and its
  schema package (`@modelcontextprotocol/client`, `@modelcontextprotocol/core`) are now the package's
  dependencies, and the 1.x SDK remains only as a test dependency for legacy-era fixture servers. The
  guarantees are unchanged and still tested: an unsupported result (`input_required`, an unknown result
  type) closes the carrier and is never replayed (no client input is offered, so the SDK's automatic
  input round stays off), and the receive bound, redirect refusal, pinned sockets, authenticated retry,
  trace propagation and stdio authority live in the package's own transport and fetch wrappers as before.

  Two behaviors change on the pinned 2026-07-28 era, both following the official client:

  - A result that omits `resultType` is refused (`invalid-tool-result` for a tool call) instead of being
    treated as complete. The tolerance served peers that predate the discriminator, which legacy
    negotiation serves.
  - An invalid freshness hint on `server/discover` (`ttlMs` negative or fractional, `cacheScope` unknown)
    is read as the safest value (`ttlMs` 0, `cacheScope` private) instead of rejecting the server. List
    pages and resource reads with an invalid hint are still refused.
  - An `input_required` result that carries neither `inputRequests` nor `requestState` is refused as
    `invalid-tool-result` rather than reported as `input_required`; either way the carrier closes and
    nothing is replayed.

  Against a real 2026-07-28 host the pinned path now also sends the body-derived request headers the
  revision requires (`Mcp-Method`, `Mcp-Name`), which the hand-written framing did not; a headers helper
  may no longer set either, as it already could not set the other headers the transport owns. A pinned
  server that answers the discovery probe with a non-protocol HTTP error (a 404 page) is reported as a
  failed startup carrying that status, not as a server lacking the revision. On the legacy era
  `structuredContent` is still checked against the tool's declared `outputSchema`: the schema the latest
  discovery saw travels with each call, since the SDK's own source for it is the aggregating `listTools`
  cache that per-page discovery never fills.

  `@robota-sdk/agent-cli` adds `@modelcontextprotocol/client` and `@modelcontextprotocol/core` to its
  external `dependencies`, and with them `@modelcontextprotocol/server` and `@modelcontextprotocol/node`,
  which its bundled MCP serve path already imported but the bundle inlined: with `core` external, the
  server must resolve the one `core` it pins. It keeps the 1.x SDK, which
  `@robota-sdk/agent-transport-mcp`'s stdio server still uses, and its import-boundary test now names
  every `@modelcontextprotocol` package.
- 7d9cc66: Expose declarative contribution descriptors for installed bundles and resolved MCP sources,
  including source generations, host capability requirements and compatibility diagnostics.
  Revalidate MCP approval, source identity and workspace trust before new dispatch, preserving
  outcomes of calls already started and refusing retained tools after shutdown.

### Patch Changes

- 196a900: Permission rules can say more than one argument per tool.

  - **`Tool(name:value)` in deny and ask rules** matches a named top-level parameter, with `*` in the
    value (`Bash(run_in_background:true)`, `Agent(model:opus*)`, `github__create_issue(repo:acme/*)`).
    It is a parameter rule only when `name` is one of the tool's parameters, so
    `WebFetch(https://…)` keeps its meaning. A parameter the call omits never matches, and a
    non-scalar value is unevaluable, so the call asks. Allow rules may not use the form.
  - **A rule on the primary field** (`Bash(command:rm *)`) is reported at startup and asks on every
    call, instead of being silently ignored.
  - **Tool-name globs.** Deny and ask rules may glob the tool name (`github__*`). Allow rules may do so
    only after a literal `<server>__` prefix; an unanchored allow glob is refused at construction.
  - **A bare-name deny removes the tool from the model's context.** `Tool`, `Tool(*)` or a name glob
    withholds it from the offered set and the deferred-tool catalogue, live, instead of offering it
    and refusing every call. `IAgentConfig.isToolVisible` is the new seam.
  - **MCP canonical names keep the whole `<server>__` prefix when truncated**, so a server glob still
    names every tool of that server.
- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.
- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- db35dcd: MCP approvals now outlive the process, and an approval takes effect at once. The configured CLI keeps
  activation decisions in `the configured user data directory` (owner-only) unless the host passes its own
  `mcpApprovalStore`, so an approved server connects at later starts until its definition changes.
  `/mcp approve <server>` now also connects the server in the running session, the way `/mcp reload`
  does, instead of waiting for a restart. A remote server without OAuth therefore connects once
  approved; stdio servers still need a host-supplied authority.
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 7d9cc66: Withdraw a cancelled or timed-out tool HTTP request without closing unrelated calls or suppressing its cancellation notification.
- dcf1d65: CORE-040: an MCP tool's declared parameters are enforced, not merely advertised

  `MCPTool.validateParameters` and `RelayMcpTool.validateParameters` each hand-rolled the same check —
  presence of the schema's TOP-LEVEL `required` keys, and nothing else. No types, no enums, no bounds,
  no nested traversal. `parameters` was a contract the model was shown and the runtime did not hold: a
  payload with the right key names and entirely wrong values reached the tool handler unchallenged.

  Both now route through one validator and through `validateAgainstJsonSchema`, the single complete
  walk over the universal subset.

  An MCP `inputSchema` is authored by a third-party server, so it may use ordinary JSON Schema this
  repo's subset cannot model — and the walk REJECTS such a node, which would refuse every payload for
  that tool. The schema is therefore narrowed rather than refused: inexpressible property subtrees are
  replaced with an accepts-anything node (replaced, not deleted — an object declaring `properties` is
  closed, so deleting a key would make the server's own parameter an "unexpected additional property"),
  `required` is untouched so presence is still enforced, everything expressible is enforced completely,
  and the unenforceable paths are reported once per tool rather than passed over in silence.

  - `IRelayMcpOptions.onUnenforceableSchema`, and a third `MCPTool` constructor argument, receive that
    report. Omitting them logs a warning.
  - `narrowToUniversalSubset`, `ThirdPartySchemaValidator`, `INarrowedSchema` and
    `TUnenforceableSchemaReporter` are exported: which parts of someone else's schema this runtime can
    enforce is a fact a consumer needs to be able to inspect.
  - The package now declares a `source` export condition, alone among its siblings in lacking one — a
    `--conditions=source` consumer silently got the built output instead.
- 7d9cc66: Retain typed text and image observations alongside structured tool data through runtime settlement, history, and recovery. Deliver tool images as native content in OpenAI Responses and Anthropic requests, retain structured error receipts, include media in bounded result admission, and reject malformed MCP image observations with reconciliation state intact.
- 7d9cc66: Remove foreign JSON Schema dialect declarations from portable MCP tool schemas and report the
  adaptation, so sessions containing those tools can be persisted and restored without losing history.
- 7d9cc66: Connect explicitly selected stateless MCP servers through product startup. Preserve and expose the selected protocol, bind activation approval to it, refuse unsupported selections, and report unavailable protocol capabilities without widening process or network authority.
- 7d9cc66: Add explicit MCP Skills selection, bounded supervisor access and persistent host content consent.
  Users can inspect verified instructions, approve the exact content fingerprint and withdraw consent;
  models can discover metadata only. Consent stays separate from server admission and model-turn activation.
- 7d9cc66: Retain typed resource and audio observations alongside structured tool results through history, durable receipts, recovery, size admission, and session persistence. Preserve opaque resource references without fetching them, project embedded text and explicit unsupported binary/audio diagnostics into provider requests and compaction transcripts, and validate persisted observation shapes on reload.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- 7d9cc66: Add an explicit stateless MCP request surface over admitted HTTP and stdio transports, preserving legacy negotiation by default. Validate per-request/version, discovery and cache metadata, preserve private page hints, separate retained catalogs by carrier generation, and close uncertain timed-out execution without replay.
- 7d9cc66: Add an explicitly selected stateless MCP Skills wire view with server-scoped manifests, lazy verified
  file reads, bounded pagination and receive budgets, and invalidation after content changes. Skill
  activation and permission consent remain owned by the host.
- Updated dependencies [7b6234c]
- Updated dependencies [4eea54b]
- Updated dependencies [1698be4]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [d23c848]
- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [e689c8e]
- Updated dependencies [ec5e477]
- Updated dependencies [c7f9203]
- Updated dependencies [be0e53c]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
- Updated dependencies [9f46375]
- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
- Updated dependencies [2c612ba]
- Updated dependencies [66af868]
- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [6f41c53]
- Updated dependencies [fec722f]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [9fbab1b]
- Updated dependencies [a009f5b]
- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [4f3c075]
- Updated dependencies [475e085]
- Updated dependencies [e477440]
- Updated dependencies [9dcb5da]
- Updated dependencies [a95ca85]
- Updated dependencies [b6d14ce]
- Updated dependencies [0382a51]
- Updated dependencies [93d061d]
- Updated dependencies [39554a1]
- Updated dependencies [d28430a]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [df02568]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [9c6a8db]
- Updated dependencies [dfb9b15]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [d6b9404]
- Updated dependencies [62663ae]
- Updated dependencies [23a30cd]
- Updated dependencies [7d9cc66]
- Updated dependencies [9814afc]
- Updated dependencies [7d9cc66]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-core@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

- Updated dependencies [6f41c53]
  - @robota-sdk/agent-core@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

- Updated dependencies [62663ae]
  - @robota-sdk/agent-core@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- Updated dependencies [c207a31]
- Updated dependencies [9b4f63b]
- Updated dependencies [23a30cd]
  - @robota-sdk/agent-core@3.0.0-beta.97

## 3.0.0-beta.96
### Major Changes

- 68dda38: MCP Apps: a tool's declared view can ride its result to a surface that can host it.

  `agent-mcp` declares the `io.modelcontextprotocol/ui` extension only when the host opts in
  (`IMCPOpenSessionOptions.apps`), on both protocol eras. A tool's `_meta.ui` reference (a `ui://`
  resource and its audience) is kept in discovery and the catalog only when the server declared the
  extension and resources too; a malformed declaration is reported by a fixed reason and the tool is
  still offered without a view, and a tool the server hides from the model is rejected with a reason
  rather than offered. `IMCPSession` gains `readResource` (a general `resources/read`, also on
  `MCPConnectionSupervisor`) and `apps`; a custom `IMCPSession` implementation must add `readResource`.
  After a successful call, `DiscoveredMCPTool` reads the declared resource and, when it is one
  `text/html;profile=mcp-app` document within the size bound, attaches `IToolResult.view`; otherwise the
  text result is unchanged and the omission is reported. The view never enters model context.

  `agent-cli` opts in only for the plain `--serve` host that the desktop app and web GUI drive, not the
  TUI, print runs, `mcp serve` or the ACP agent.

### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.96

## 3.0.0-beta.95
### Minor Changes

- 09e7e21: **An MCP server's form-mode elicitation during a tool call becomes a Robota ask prompt.**

  `@robota-sdk/agent-mcp` opens a session with `elicitation: true` to declare form-mode elicitation and
  answer it: a request the server raises while a tool call is in flight (a server→client
  `elicitation/create` on the legacy era, an `input_required` round on 2026-07-28) is put to a person
  through that call's ask port (`IMCPToolCallOptions.ask`, which the discovered tool fills from
  `IToolExecutionContext.ask`) as one question titled with the configured server id and carrying the
  server's message as one bounded line, with Respond and Decline, then one question per field
  (choices, multi-select, yes/no, or free text validated against the field and re-asked once). The
  answer continues the same call; the re-sent `tools/call` that carries it is the protocol's
  continuation, not a replay, and a prompt is withdrawn when its call ends (an abort, or the call's
  own timeout) — when the last in-flight call to that server ends, if there are several, since a
  request names none of them. A request outside an in-flight call, or during a call that has no ask port, is
  declined; a dismissal, a failing port or a second rejected answer cancels; a field named like a
  credential is shown unmasked with a warning. URL mode is not offered. Without the opt-in nothing
  changes: no capability is declared and an `input_required` result still closes the carrier. An
  embedded request of another kind (sampling, roots) or more rounds than the client allows closes the
  carrier as `input_required` does; an embedded elicitation the client refuses on its face (URL mode,
  a malformed form) fails the call and leaves the carrier open.

  `@robota-sdk/agent-cli` turns the opt-in on for the interactive terminal and the serve host driven by
  the desktop app or the web GUI, which show the prompt, and leaves it off for print mode and for the
  two serve-runtime hosts with no prompt surface, `mcp serve` and the ACP editor agent.

  `@robota-sdk/agent-ui-web` renders an ask with `maxSelect` above 1 as a multi-select: options toggle
  (click or 1–9), Submit answers with the ticked values once `minSelect` is met, and a toggle beyond
  `maxSelect` is ignored, as in the terminal.
- 26baaa9: **`@robota-sdk/agent-mcp` opens every MCP session through one `@modelcontextprotocol/client` 2.x client, for both protocol eras.**

  Legacy negotiation stays the default; `protocolVersion: '2026-07-28'` pins the same client to the
  modern era and never falls back to the legacy handshake. The hand-written stateless framing is gone,
  and so is the package's dependency on the `@modelcontextprotocol/sdk` 1.x runtime: the client and its
  schema package (`@modelcontextprotocol/client`, `@modelcontextprotocol/core`) are now the package's
  dependencies, and the 1.x SDK remains only as a test dependency for legacy-era fixture servers. The
  guarantees are unchanged and still tested: an unsupported result (`input_required`, an unknown result
  type) closes the carrier and is never replayed (no client input is offered, so the SDK's automatic
  input round stays off), and the receive bound, redirect refusal, pinned sockets, authenticated retry,
  trace propagation and stdio authority live in the package's own transport and fetch wrappers as before.

  Two behaviors change on the pinned 2026-07-28 era, both following the official client:

  - A result that omits `resultType` is refused (`invalid-tool-result` for a tool call) instead of being
    treated as complete. The tolerance served peers that predate the discriminator, which legacy
    negotiation serves.
  - An invalid freshness hint on `server/discover` (`ttlMs` negative or fractional, `cacheScope` unknown)
    is read as the safest value (`ttlMs` 0, `cacheScope` private) instead of rejecting the server. List
    pages and resource reads with an invalid hint are still refused.
  - An `input_required` result that carries neither `inputRequests` nor `requestState` is refused as
    `invalid-tool-result` rather than reported as `input_required`; either way the carrier closes and
    nothing is replayed.

  Against a real 2026-07-28 host the pinned path now also sends the body-derived request headers the
  revision requires (`Mcp-Method`, `Mcp-Name`), which the hand-written framing did not; a headers helper
  may no longer set either, as it already could not set the other headers the transport owns. A pinned
  server that answers the discovery probe with a non-protocol HTTP error (a 404 page) is reported as a
  failed startup carrying that status, not as a server lacking the revision. On the legacy era
  `structuredContent` is still checked against the tool's declared `outputSchema`: the schema the latest
  discovery saw travels with each call, since the SDK's own source for it is the aggregating `listTools`
  cache that per-page discovery never fills.

  `@robota-sdk/agent-cli` adds `@modelcontextprotocol/client` and `@modelcontextprotocol/core` to its
  external `dependencies`, and with them `@modelcontextprotocol/server` and `@modelcontextprotocol/node`,
  which its bundled MCP serve path already imported but the bundle inlined: with `core` external, the
  server must resolve the one `core` it pins. It keeps the 1.x SDK, which
  `@robota-sdk/agent-transport-mcp`'s stdio server still uses, and its import-boundary test now names
  every `@modelcontextprotocol` package.

### Patch Changes

- Updated dependencies [04a6de4]
- Updated dependencies [0ba247b]
- Updated dependencies [02053ec]
  - @robota-sdk/agent-core@3.0.0-beta.95

## 3.0.0-beta.94
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.91

## 3.0.0-beta.90
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-core@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.88

## 3.0.0-beta.87

### Minor Changes

- 7d9cc66: Expose declarative contribution descriptors for installed bundles and resolved MCP sources,
  including source generations, host capability requirements and compatibility diagnostics.
  Revalidate MCP approval, source identity and workspace trust before new dispatch, preserving
  outcomes of calls already started and refusing retained tools after shutdown.

### Patch Changes

- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 7d9cc66: Withdraw a cancelled or timed-out tool HTTP request without closing unrelated calls or suppressing its cancellation notification.
- 7d9cc66: Retain typed text and image observations alongside structured tool data through runtime settlement, history, and recovery. Deliver tool images as native content in OpenAI Responses and Anthropic requests, retain structured error receipts, include media in bounded result admission, and reject malformed MCP image observations with reconciliation state intact.
- 7d9cc66: Remove foreign JSON Schema dialect declarations from portable MCP tool schemas and report the
  adaptation, so sessions containing those tools can be persisted and restored without losing history.
- 7d9cc66: Connect explicitly selected stateless MCP servers through product startup. Preserve and expose the selected protocol, bind activation approval to it, refuse unsupported selections, and report unavailable protocol capabilities without widening process or network authority.
- 7d9cc66: Add explicit MCP Skills selection, bounded supervisor access and persistent host content consent.
  Users can inspect verified instructions, approve the exact content fingerprint and withdraw consent;
  models can discover metadata only. Consent stays separate from server admission and model-turn activation.
- 7d9cc66: Retain typed resource and audio observations alongside structured tool results through history, durable receipts, recovery, size admission, and session persistence. Preserve opaque resource references without fetching them, project embedded text and explicit unsupported binary/audio diagnostics into provider requests and compaction transcripts, and validate persisted observation shapes on reload.
- 7d9cc66: Retain registered tool source attribution in observations and preserve ordered outcome receipts independently of conversation summaries.
- 7d9cc66: Add an explicit stateless MCP request surface over admitted HTTP and stdio transports, preserving legacy negotiation by default. Validate per-request/version, discovery and cache metadata, preserve private page hints, separate retained catalogs by carrier generation, and close uncertain timed-out execution without replay.
- 7d9cc66: Add an explicitly selected stateless MCP Skills wire view with server-scoped manifests, lazy verified
  file reads, bounded pagination and receive budgets, and invalidation after content changes. Skill
  activation and permission consent remain owned by the host.
- Updated dependencies
- Updated dependencies [66af868]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
- Updated dependencies [7d9cc66]
  - @robota-sdk/agent-core@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.86

## 3.0.0-beta.85

### Patch Changes

- db35dcd: MCP approvals now outlive the process, and an approval takes effect at once. The `__PRODUCT_CLI_NAME__` CLI keeps
  activation decisions in `$PRODUCT_USER_STATE_DIR/mcp-approvals.json` (owner-only) unless the host passes its own
  `mcpApprovalStore`, so an approved server connects at later starts until its definition changes.
  `/mcp approve <server>` now also connects the server in the running session, the way `/mcp reload`
  does, instead of waiting for a restart. A remote server without OAuth therefore connects once
  approved; stdio servers still need a host-supplied authority.
- Updated dependencies [41cca13]
- Updated dependencies [ada3841]
- Updated dependencies [5093a30]
- Updated dependencies [94b2c87]
- Updated dependencies [3ab2eca]
  - @robota-sdk/agent-core@3.0.0-beta.85

## 3.0.0-beta.84

### Patch Changes

- Updated dependencies [9f46375]
- Updated dependencies [9c6a8db]
  - @robota-sdk/agent-core@3.0.0-beta.84

## 3.0.0-beta.83

### Minor Changes

- 0d78a17: An MCP server is no longer a carrier for external events: a server connection proves nothing about who wrote a
  message, and external events are now admitted only by a verified access token.

  - `agent-mcp` (breaking) — `MCP_EXTERNAL_EVENT_CAPABILITY`, `MCP_EXTERNAL_EVENT_METHOD`, `IMCPExternalEvent` and
    `TMCPExternalEventListener` are removed, as are `IMCPSession.externalEventsDeclared`,
    `IMCPSession.onExternalEvent`, `IMCPSession.onClose` and `MCPConnectionSupervisor.onExternalEvent`. A server
    that declares `com.__PRODUCT_DISPLAY_NAME__.external-event` or sends its notification is served as any other server and the
    notification is ignored. The `zod` dependency is dropped.
  - `agent-cli` (breaking) — `IMcpClientComposition.subscribeExternalEvent` and
    `IMcpServerConnection.onExternalEvent` are removed.

### Patch Changes

- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.

- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- Updated dependencies [e689c8e]
- Updated dependencies [be0e53c]
- Updated dependencies [8bd5fac]
- Updated dependencies [57280bf]
- Updated dependencies [5033dd9]
- Updated dependencies [18c0d5c]
- Updated dependencies [dbd888d]
- Updated dependencies [1887e54]
  - @robota-sdk/agent-core@3.0.0-beta.83

## 3.0.0-beta.82

### Patch Changes

- Updated dependencies [c7f9203]
  - @robota-sdk/agent-core@3.0.0-beta.82

## 3.0.0-beta.81

### Minor Changes

- 18b52cc: Built-in commands are offered to the model deliberately, each described for the model, and never
  with a trust, credential or permission-widening action.

  - `agent-interface-command` — `ICommand` gains `modelDescription?` (what the model is told, beside the
    short `/help` line), and `modelInvocable` on a subcommand entry now narrows what the model may run.
  - `agent-framework` — `ISystemCommand` gains `modelDescription?` and `modelRequiresPermission?`.
    Once any subcommand of a model-invocable command declares `modelInvocable`, the model may run only
    the bare command and the subcommands declared `true`; everything else, including an alias or an
    undeclared subcommand, is refused before the command runs. The model-facing descriptor lists only
    that subset. A model-requested monitor's command is now decided by the shell tool's gate (its
    Bash/Shell rules, the mode and the prompt) and a refusal rejects with the new
    `MonitorCommandRefusedError`. The `scriptedSession` test harness accepts `permissions` patterns.
  - `agent-session` — `Session.checkToolPermission(toolName, toolArgs)` decides an action that has a
    tool's effect by another route: that tool's PreToolUse hooks, then the gate's rules, mode,
    remembered consent and prompt — never the command sandbox's auto-approval, since the action does
    not run inside the sandbox.
  - `agent-framework` also: `ICommandMCPActivationAdapter.userActionSurface?` tells `/mcp` whether the
    user can type a session command, so the model's status names the terminal sign-in otherwise.
  - `agent-command` — `/context` (bare and `list`), `/cost` (the report, not `budget`) and `/mcp`
    (`status` only, without a prompt) are now model-invocable; `/memory approve` and `/memory reject`
    are now user-only; the model's `/monitor` is decided by the shell gate rather than by consent to
    the command's name. Every model-invocable command carries a model-facing description. The model's
    `/mcp status` shows only safe names, states and the command to suggest, and a caller that does not
    identify itself gets that view. `/context list` accounts only for turns still in context. New
    `mcpUserActionNotice`, `mcpUserActionCommand` and `mcpUnavailableServersNotice` build the fixed
    notices.
  - `agent-command-workflows` — `/workflows` carries a model-facing description.
  - `agent-mcp` — `createDiscoveredTool` accepts `authFailureNotice`: a call the server refuses for
    authentication returns that host text instead of the generic failure.
  - `agent-cli` — an MCP server that did not start because the user must approve it, trust the
    workspace or sign in is named to the model at the start of an interactive session with the
    command to suggest, and a
    signed-in OAuth server that refuses a call tells the model to suggest `/mcp login <server>` — or, in print and serve runs, the terminal
    `__PRODUCT_CLI_NAME__ mcp login <server>`.

  A command whose bare form is a complete action declares `runsBare`, so choosing `/cost` or `/mcp`
  from the autocomplete menu still runs it even though they now declare subcommands.

- 9843fe6: Sign in to a remote MCP server from inside a session, and use its tools without restarting.

  - **`/mcp login <server> [--no-browser]`** runs the same per-server OAuth sign-in as
    `__PRODUCT_CLI_NAME__ mcp login` (discovery checks, PKCE, `state`, RFC 9207 `iss`, RFC 8707 resource, the
    loopback listener, the lock-guarded store). It opens the browser through the argv opener; with
    `--no-browser`, or when no browser can be opened, it shows the authorization URL and asks for the
    redirect URL in the session's own prompt (masked), held to the same rules as a pasted redirect in
    the terminal. A failed, refused, timed-out or cancelled sign-in changes nothing and is reported by
    a fixed reason only. `/mcp login <server> --client-secret` is refused: a secret is never typed into
    a session, and `__PRODUCT_CLI_NAME__ mcp login <server> --client-secret` is named instead (also after a failed
    token exchange for a pre-registered client). `/mcp` stays user-only (`modelInvocable: false`).
  - **Connected in the same session:** after a sign-in, a server that could not connect for want of
    one goes through the normal admission (approval, fingerprint, trust) and connects, and its tools
    are offered from the next message; a server that was already connected is admitted again and
    reconnects, and its authenticator drops what it held and reads the new credential. A tool left out
    because the session already has its name is reported, and only tools actually added get
    provenance. In browser mode the authorization URL is shown in the session prompt before the
    browser opens, where the user can also choose to paste the redirect instead or cancel.
  - **`runMCPOAuthLogin`** takes `readRedirectWhenBrowserFails`: when `openBrowser` rejects, the
    loopback listener stops and the pasted redirect is read instead, for the same redirect URI. The
    loopback listener's time limit now runs from its first `wait()` — once the authorization page is
    handed over — so time spent at a prompt before the browser opens does not count against it.
  - **`Session.addTools`** (and `ICommandSessionTools.addTools`) offers tools that became usable
    mid-session, through the same permission gate and — via `ISessionOptions.wrapAddedTools`, which
    `createSession` sets — the same edit-checkpoint and reversible-execution wraps as the assembled
    tools. A name the session already has is left out, never replaced. Calls are serialized, and tools
    added while a turn runs are applied when the next turn starts, so a turn's rounds all see one
    tool list and the prompt cache misses once, at that boundary.
  - **Breaking (`agent-framework`, major):** `addTools` is a new required member of the
    `ICommandSessionTools` role port (and so of `ICommandSessionRuntime`). A host that implements the
    port itself must add it; one that passes an `agent-session` `Session` already has it.
  - **`ICommandMCPActivationAdapter.oauthLogin`** (`ICommandMCPOAuthLoginRequest`,
    `ICommandMCPOAuthLoginResult`, `ICommandMCPOAuthRedirectPrompt`) is the port behind it.
  - The sign-in notice and `/mcp status` now suggest `/mcp login <server>` in a session and
    `__PRODUCT_CLI_NAME__ mcp login <server>` in a terminal; the server's name is shown only when it is safe to paste
    into any shell, otherwise `<server>`.

### Patch Changes

- Updated dependencies [3038eb7]
- Updated dependencies [02b7452]
- Updated dependencies [ec5e477]
  - @robota-sdk/agent-core@3.0.0-beta.81

## 3.0.0-beta.80

### Major Changes

- 796ddb4: Use a neutral default MCP client name and let hosts supply their own protocol identity. __PRODUCT_DISPLAY_NAME__ CLI startup now explicitly supplies its prior `__PRODUCT_DISPLAY_NAME__-agent-mcp` name, preserving its initialize handshake; embedders relying on that implicit name can set `clientInfo` explicitly.

### Minor Changes

- 3ac6c48: Remote MCP servers get a client authentication port. OAuth and a dynamic header helper will plug
  into it without the transport changing.

  - **`IMCPClientAuthenticator`:**
    - A host registers one for one server identity: `authenticatorFor` on the CLI's MCP client
      composition, or `authentication` on `IMCPHttpEndpoint`.
    - The Streamable HTTP transport asks it for headers on every request to that server, after
      admission. Its headers override a static header of the same name.
  - **Failures:**
    - A 401/403 is retried at most once, with fresh authorization, when the authenticator answers
      `retry`.
    - Otherwise the connection is refused with `MCPAuthenticationError`, which is classified as
      `auth`. Neither the credential nor the authenticator's text appears in it.
    - There is never an unauthenticated attempt.
  - **`oauth` and `headersHelper` in a definition** were silently ignored.
    - On a remote server they are now decoded as `unsupportedAuthentication`: the server stays
      listed, and admission refuses it by name (`unsupported-authentication`) instead of connecting
      without the credential.
    - On a stdio server they are a definition problem.

- ff1f0ed: MCP definitions now record where each materialized value came from. One principle, read from
  that record, decides what is secret, and the fingerprint and every printed value use it.

  - **Provenance:** `materializeDefinition` records, for every expanded field, the stretches each
    variable produced, and whether that variable is credential-shaped (`provenance`).
    - A credential-shaped variable is matched by whole name segments, case-insensitively: `TOKEN`,
      `SECRET`, `PASSWORD`, `KEY`, `AUTH`, `PAT`, `COOKIE`, `DSN`, `DATABASE_URL`, and similar.
    - A value under a credential-shaped env or header key is secret as a whole.
  - **Fingerprint:** it now covers env and header **values** too, with each secret replaced by a
    marker naming its source.
    - A changed `NODE_OPTIONS` value, a changed host around a token, or a changed non-secret
      variable now invalidates an approval on every transport.
    - Rotating a credential still does not.
    - The fingerprint is versioned, so approvals recorded before this change are asked for again
      once. The default approval store is in memory.
  - **Printed values:**
    - The activation endpoint and a projected URL show their secret stretches as `secret:VAR`.
    - A refused redirect's error names origins only.
    - Stdio command, args and cwd projections stay redacted wholesale.
  - **New contracts:**
    - `IMCPValueSpan`, `TMCPValueProvenance`, and `IMCPServerDefinitionResolved.provenance`.
    - `isCredentialShapedName`, `withoutSecrets`, `secretMarker`, `SECRET_LITERAL`.
    - `activationEndpoint`.

- 0d369ce: Remote MCP servers can take their request headers from a header helper.

  - **Declaring one:** `"headersHelper": { "command": "/absolute/path", "args": [...] }` on a remote
    server definition.
    - `${}` templates are refused, as they are for stdio.
    - The shell-string form other clients accept is refused, with a message showing the argv form.
    - `headersHelper` is no longer reported as unsupported authentication; only `oauth` is.
  - **Allowing one:** a helper runs only when all of these hold:
    - its exact command and arguments are listed in `mcpHeaderHelpers` in the user's own settings.
      A project, local, managed or plugin source cannot add to that list.
    - the server's activation is approved. The helper is part of the definition fingerprint, and the
      activation endpoint shows it beside the URL, with arguments quoted and control characters
      escaped.
    - for a `project` or `local` definition, the workspace is trusted.

    Otherwise the server is refused with `headers-helper-not-allowed` or `headers-helper-untrusted`.
    It is never connected with its static headers alone.

  - **Running it** (`agent-cli`):
    - No shell. It runs in the project directory for a `project`/`local` definition, and in
      `$PRODUCT_USER_STATE_DIR` otherwise.
    - Its environment is the host's without runtime-loading variables (`NODE_OPTIONS`, `LD_*`,
      `BASH_ENV`, …). A `project`/`local` helper also gets no credential-shaped variables.
      `PRODUCT_MCP_SERVER_NAME` and `PRODUCT_MCP_SERVER_URL` are set. For a `project`/`local` helper
      the URL keeps its `${VAR}` references instead of what the environment expanded them to.
    - Limits: 10 s and 64 KiB of stdout. Stderr is discarded. The process tree is killed on timeout
      or cancel.
  - **Its output** (`agent-mcp`, `parseHeadersHelperOutput`):
    - Exactly one JSON object of string values.
    - Refused: invalid or duplicate names (case-insensitive), more than 32 headers, and headers the
      transport owns (`Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Content-Type`,
      `Accept`, `Mcp-Session-Id`, `Mcp-Protocol-Version`, `traceparent`).
  - **When it runs:** once per connection, one run at a time, and once more after a 401/403.
    - Requests refused together cost one new run: the reusable `MCPSingleFlightCache` tags each value
      with a generation and drops it only when the refused request used the current one.
    - `IMCPAuthorizationRejection` now carries `authorization`, the object `authorize` returned for
      the refused request, so an authenticator can tell which credential was refused.
    - A reconnect runs the helper afresh. A helper still running when the CLI exits is killed.
    - Failures are `MCPHeadersHelperError` with a fixed reason. Nothing the helper printed reaches an
      error or a diagnostic.
  - `IMCPHttpEndpoint.authenticationRequired` refuses admission (`authentication-unavailable`) when no
    authenticator is registered.

- d4189b9: The rest of the per-server MCP OAuth lifecycle: signing in to a server without a local browser,
  signing out of it with token revocation, and each server's sign-in state in `/mcp`.

  - **`__PRODUCT_CLI_NAME__ mcp login <name> --no-browser`** prints the authorization URL and reads the redirect URL
    the user pastes back (not echoed). `runMCPOAuthLogin` takes `readRedirect` for this; nothing
    listens on the redirect URI then. The pasted URL is held to the loopback listener's rules through
    `createPastedRedirectAcceptor`: it must be the registered redirect URI (same origin and path, no
    user info), carry the sign-in's `state` (compared in constant time), and is accepted once; an
    error redirect is `authorization-denied` without its `error_description`, and the RFC 9207 `iss`
    check applies as before. `openBrowser` now also receives the redirect URI. `readRedirect` gets a
    signal that aborts on cancel or at `callbackTimeoutMs` (5 minutes by default, as for the loopback
    listener); a paste longer than the prompt accepts fails as `redirect-too-long`.
  - **Signing out** (`runMCPOAuthLogout`; `__PRODUCT_CLI_NAME__ mcp logout <name>`; `/mcp logout <serverId>`):
    deletes the stored credential under the refresh lock, then revokes the refresh token and the
    access token (RFC 7009) when the stored issuer advertises `revocation_endpoint`. Revocation is a
    POST through the egress policy that never follows a redirect and is byte-bounded; it authenticates
    the client by `revocation_endpoint_auth_methods_supported` when advertised, otherwise the way its
    refresh does. The local delete always happens. Each token's outcome is reported in `tokens`, and
    overall as `revoked`, `partial`, `unsupported`, `failed` or `not-attempted`, with fixed reasons
    only (new: `revocation-failed`, and `token-type-not-revocable` for RFC 7009
    `unsupported_token_type`). `/mcp logout` also makes the session's authenticator drop the token it
    holds (`IMCPOAuthAuthenticator.forget`).
  - **Sign-in state:** `readMCPOAuthCredentialState` answers `signed-in`, `expired-refreshable`,
    `sign-in-required` or `signed-out` — never anything token-derived. `/mcp` shows it for every
    OAuth server; a server this session was told needs a sign-in reads `sign-in-required`.
    `ICommandMCPActivationAdapter` gains optional `oauthStatus` and `oauthLogout`
    (`ICommandMCPOAuthStatus`, `ICommandMCPOAuthLogoutResult`).
  - **No in-session sign-in:** signing in stays `__PRODUCT_CLI_NAME__ mcp login <server>` in a terminal, since it
    needs the terminal (browser, pasted redirect, hidden secret prompt) a running session owns. `/mcp`
    names that command for a server that needs a sign-in, as does the session's sign-in notice; the
    server name is shown there only when it is safe to paste into any shell — a plain token not
    starting with `-` or `=` — and is otherwise replaced by `<server>` (`shellArgumentForDisplay` in
    `agent-core`; nothing is quoted, since quoting rules differ between shells). Server names in OAuth
    notices have control and format characters escaped.
  - **Refresh hardening:** on `invalid_grant`, the store is read again under the lock; a refresh token
    another holder rotated in meanwhile is kept (and used when still valid) instead of being deleted.
    The expiry skew is capped at half the token's lifetime, so a short-lived token is not refreshed on
    every request; credentials now record `issuedAt` for this.

- 9edae52: Remote MCP servers can authenticate with OAuth: `__PRODUCT_CLI_NAME__ mcp login <name>` signs in, and sessions
  send the stored token.

  - **Declaring it:** `"oauth": { "clientId"?, "callbackPort"?, "authServerMetadataUrl"?, "scopes"? }`
    on a remote server definition, decoded into `IMCPOAuthConfig`.
    - `authServerMetadataUrl` must be `https`. `scopes` wins over the server's metadata and a 401's
      `scope`.
    - A `clientId` needs a `callbackPort`: a pre-registered client's redirect URI is fixed.
    - `clientSecret`, unknown keys and `${}` templates are refused; `oauth` beside `headersHelper`,
      or on a stdio server, is refused.
    - `oauth` is no longer reported as unsupported authentication, and it is part of the definition
      fingerprint.
  - **Signing in** (`runMCPOAuthLogin`; `__PRODUCT_CLI_NAME__ mcp login <name> [--client-secret]`):
    - Discovery is done here, not by the SDK's `discoverOAuthServerInfo`: the protected-resource
      metadata `resource` must be the canonical server URL, the authorization server's `issuer` must
      be the server it was fetched for, the server, authorization, token and registration
      endpoints must be `https`, and the authorization server must advertise PKCE `S256`
      (`pkce-unsupported` otherwise). A 401's `resource_metadata` is never followed to another origin,
      and a server without resource metadata is not guessed at.
      `authServerMetadataUrl` skips resource discovery.
    - Dynamic client registration when there is no `clientId`; PKCE, a random `state` and the
      RFC 8707 resource indicator on the authorization request; the RFC 9207 `iss` checked on the
      redirect when sent, and required when the server promises it.
    - The loopback callback listens on `127.0.0.1`, checks `Host`, answers only `GET /callback` with
      the sign-in's `state` (compared in constant time), once, within 5 minutes, and serves a static
      page that never shows `error_description`.
    - The browser opens by argv (`open`, `xdg-open`, `rundll32 url.dll,FileProtocolHandler`) and only
      for an `https` URL. `--client-secret` asks for the secret without echo (or reads stdin's first
      line) and only for a pre-registered client.
  - **Network:** every OAuth request goes through the egress policy and is capped at 256 KiB.
    `agent-core` adds `postWithEgressPolicy`, which refuses a redirect (`redirect_refused`) instead
    of following it; registration, token and refresh requests use it.
  - **Storage:** `IMCPOAuthCredentialStore` (`get`/`set`/`delete`), keyed by the server's security
    identity and canonical URL together. `createFileOAuthCredentialStore` keeps 0600 files in a 0700
    `$PRODUCT_USER_STATE_DIR/mcp-credentials/`. The issuer, token endpoint and client (with its secret, if any, and
    the client authentication method dynamic registration returned) are stored with the tokens. A
    sign-in stores its credential under the refresh lock, so a refresh in flight cannot overwrite it.
  - **Sessions** (`createOAuthAuthenticator`, wired for every `oauth` definition):
    - Sends the stored token as `Authorization: Bearer`, refreshing it first when expired — including
      a token cached earlier in the session — and only at the stored token endpoint.
    - One refresh at a time per credential: in a process through `MCPSingleFlightCache`, across
      processes under `createFileOAuthRefreshLock`, re-reading the store once the lock is held. A
      stale lock is taken over, and a lock released, only after it is renamed aside and proven to be
      the one judged — never another process's fresh lock.
    - A 401 rediscovers, then refreshes once and retries; an authorization server that changed clears
      the tokens — compared, under the lock, with what is stored then, so a newer sign-in is kept. `invalid_grant`, or nothing stored, asks the user to run `__PRODUCT_CLI_NAME__ mcp login <name>`. A 403
      `insufficient_scope` fails and names the scope.
    - An `oauth` definition is never connected without the authenticator (`oauth-unavailable`).
  - Failures are `MCPOAuthError` with a fixed reason; no code, verifier, token, secret or
    authorization-server text reaches an error, a notice or a log.

- aac2efd: MCP definition projections now show stdio command, args and cwd readable instead of `[REDACTED]`, with only their secret stretches masked: values expanded from credential-shaped variables (`secret:VAR`) and literals shaped like a credential (`secret:literal`) — the value after a credential-named flag, known token formats (`sk-`, `ghp_`, `github_pat_`, `glpat-`, `xoxb-`, `AKIA…`, `AIza…`, JWTs, `Bearer …`) and long high-entropy runs, while commit SHAs and sha256 digests stay visible. Credential-named header-form values (`X-API-Key: …`, any `Authorization` scheme), JSON or dict entries (`{"apiKey":"…"}`) and connection-string entries (`;Password=…`) are masked too. URLs additionally mask a userinfo password and credential-named query or fragment values. `activationEndpoint` applies the same masking. `env` and `headers` values stay fully redacted, and the definition fingerprint is unchanged — the shape detector is display-only.

  New exports: `looksLikeCredential`, `maskCredentials`, `displayValue`, `displayArgs`.

### Patch Changes

- 196a900: Permission rules can say more than one argument per tool.

  - **`Tool(name:value)` in deny and ask rules** matches a named top-level parameter, with `*` in the
    value (`Bash(run_in_background:true)`, `Agent(model:opus*)`, `github__create_issue(repo:acme/*)`).
    It is a parameter rule only when `name` is one of the tool's parameters, so
    `WebFetch(https://…)` keeps its meaning. A parameter the call omits never matches, and a
    non-scalar value is unevaluable, so the call asks. Allow rules may not use the form.
  - **A rule on the primary field** (`Bash(command:rm *)`) is reported at startup and asks on every
    call, instead of being silently ignored.
  - **Tool-name globs.** Deny and ask rules may glob the tool name (`github__*`). Allow rules may do so
    only after a literal `<server>__` prefix; an unanchored allow glob is refused at construction.
  - **A bare-name deny removes the tool from the model's context.** `Tool`, `Tool(*)` or a name glob
    withholds it from the offered set and the deferred-tool catalogue, live, instead of offering it
    and refusing every call. `IAgentConfig.isToolVisible` is the new seam.
  - **MCP canonical names keep the whole `<server>__` prefix when truncated**, so a server glob still
    names every tool of that server.

- dcf1d65: CORE-040: an MCP tool's declared parameters are enforced, not merely advertised

  `MCPTool.validateParameters` and `RelayMcpTool.validateParameters` each hand-rolled the same check —
  presence of the schema's TOP-LEVEL `required` keys, and nothing else. No types, no enums, no bounds,
  no nested traversal. `parameters` was a contract the model was shown and the runtime did not hold: a
  payload with the right key names and entirely wrong values reached the tool handler unchallenged.

  Both now route through one validator and through `validateAgainstJsonSchema`, the single complete
  walk over the universal subset.

  An MCP `inputSchema` is authored by a third-party server, so it may use ordinary JSON Schema this
  repo's subset cannot model — and the walk REJECTS such a node, which would refuse every payload for
  that tool. The schema is therefore narrowed rather than refused: inexpressible property subtrees are
  replaced with an accepts-anything node (replaced, not deleted — an object declaring `properties` is
  closed, so deleting a key would make the server's own parameter an "unexpected additional property"),
  `required` is untouched so presence is still enforced, everything expressible is enforced completely,
  and the unenforceable paths are reported once per tool rather than passed over in silence.

  - `IRelayMcpOptions.onUnenforceableSchema`, and a third `MCPTool` constructor argument, receive that
    report. Omitting them logs a warning.
  - `narrowToUniversalSubset`, `ThirdPartySchemaValidator`, `INarrowedSchema` and
    `TUnenforceableSchemaReporter` are exported: which parts of someone else's schema this runtime can
    enforce is a fact a consumer needs to be able to inspect.
  - The package now declares a `source` export condition, alone among its siblings in lacking one — a
    `--conditions=source` consumer silently got the built output instead.

- Updated dependencies [7b6234c]
- Updated dependencies [4eea54b]
- Updated dependencies [1698be4]
- Updated dependencies [d4189b9]
- Updated dependencies [9edae52]
- Updated dependencies [4078a72]
- Updated dependencies [4c73a0b]
- Updated dependencies [196a900]
- Updated dependencies [f336838]
- Updated dependencies [34e50f0]
- Updated dependencies [722e88a]
- Updated dependencies [d23c848]
- Updated dependencies [fec722f]
- Updated dependencies [2d3b2c0]
- Updated dependencies [4772067]
- Updated dependencies [9fbab1b]
- Updated dependencies [a009f5b]
- Updated dependencies [4f3c075]
- Updated dependencies [475e085]
- Updated dependencies [e477440]
- Updated dependencies [9dcb5da]
- Updated dependencies [a95ca85]
- Updated dependencies [b6d14ce]
- Updated dependencies [0382a51]
- Updated dependencies [93d061d]
- Updated dependencies [39554a1]
- Updated dependencies [d28430a]
- Updated dependencies [07b627f]
- Updated dependencies [d0de5b2]
- Updated dependencies [d6b9404]
- Updated dependencies [9814afc]
  - @robota-sdk/agent-core@3.0.0-beta.80

## 3.0.0-beta.79

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.79

## 3.0.0-beta.78

### Patch Changes

- Updated dependencies [6f308d1]
  - @robota-sdk/agent-core@3.0.0-beta.78

## 3.0.0-beta.77

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.77

## 3.0.0-beta.76

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies [576af62]
  - @robota-sdk/agent-core@3.0.0-beta.76

## 3.0.0-beta.75

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.75

## 3.0.0-beta.74

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.74

## 3.0.0-beta.73

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.73
- @robota-sdk/agent-tools@3.0.0-beta.73

## 3.0.0-beta.72

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.72
- @robota-sdk/agent-tools@3.0.0-beta.72

## 3.0.0-beta.71

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.71
  - @robota-sdk/agent-tools@3.0.0-beta.71

## 3.0.0-beta.70

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.70
- @robota-sdk/agent-tools@3.0.0-beta.70

## 3.0.0-beta.69

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.69
- @robota-sdk/agent-tools@3.0.0-beta.69

## 3.0.0-beta.68

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.68
- @robota-sdk/agent-tools@3.0.0-beta.68

## 3.0.0-beta.67

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.67
- @robota-sdk/agent-tools@3.0.0-beta.67

## 3.0.0-beta.66

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.66
- @robota-sdk/agent-tools@3.0.0-beta.66

## 3.0.0-beta.65

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.65
- @robota-sdk/agent-tools@3.0.0-beta.65

## 3.0.0-beta.64

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.64
- @robota-sdk/agent-tools@3.0.0-beta.64

## 3.0.0-beta.63

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.63
- @robota-sdk/agent-tools@3.0.0-beta.63

## 3.0.0-beta.62

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.62
  - @robota-sdk/agent-tools@3.0.0-beta.62

## 3.0.0-beta.61

### Patch Changes

- Updated dependencies [e243fb0]
- Updated dependencies [1c0d44c]
- Updated dependencies [36eb7a9]
- Updated dependencies [18fcc5b]
- Updated dependencies [d97bdf2]
- Updated dependencies [3bde012]
  - @robota-sdk/agent-tools@3.0.0-beta.61
  - @robota-sdk/agent-core@3.0.0-beta.61

## 3.0.0-beta.60

### Patch Changes

- Updated dependencies [7439391]
  - @robota-sdk/agent-core@3.0.0-beta.60
  - @robota-sdk/agent-tools@3.0.0-beta.60

## 3.0.0-beta.59

### Patch Changes

- Updated dependencies [95721ff]
  - @robota-sdk/agent-tools@3.0.0-beta.59
  - @robota-sdk/agent-core@3.0.0-beta.59

## 3.0.0-beta.58

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.58
  - @robota-sdk/agent-tools@3.0.0-beta.58

## 3.0.0-beta.57

### Patch Changes

- Updated dependencies [16c3b6f]
- Updated dependencies [f61e2cb]
- Updated dependencies [822a78b]
  - @robota-sdk/agent-core@3.0.0-beta.57
  - @robota-sdk/agent-tools@3.0.0-beta.57

## 3.0.0-beta.56

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.56
  - @robota-sdk/agent-tools@3.0.0-beta.56

## 3.0.0-beta.55

### Patch Changes

- 38a72bf: fix: resolve ESLint tsconfig parsing errors and improve pnpm CI reliability
  - Add tsconfig.eslint.json to all packages for per-package ESLint runs
  - Migrate typecheck from pnpm -r exec tsc to per-package typecheck scripts
  - Add --if-present to all recursive pnpm run scripts
  - Fix React type imports, dynamic imports in tests, Express.Multer types

- Updated dependencies [38a72bf]
  - @robota-sdk/agent-core@3.0.0-beta.55
  - @robota-sdk/agent-tools@3.0.0-beta.55

## 3.0.0-beta.54

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.54
  - @robota-sdk/agent-tools@3.0.0-beta.54

## 3.0.0-beta.53

### Patch Changes

- refactor: monolith decomposition — all agent-\* files under 300 lines
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.53
  - @robota-sdk/agent-tools@3.0.0-beta.53

## 3.0.0-beta.52

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.52
- @robota-sdk/agent-tools@3.0.0-beta.52

## 3.0.0-beta.51

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.51
- @robota-sdk/agent-tools@3.0.0-beta.51

## 3.0.0-beta.50

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-tools@3.0.0-beta.50
  - @robota-sdk/agent-core@3.0.0-beta.50

## 3.0.0-beta.49

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-tools@3.0.0-beta.49
  - @robota-sdk/agent-core@3.0.0-beta.49

## 3.0.0-beta.48

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.48
- @robota-sdk/agent-tools@3.0.0-beta.48

## 3.0.0-beta.47

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.47
- @robota-sdk/agent-tools@3.0.0-beta.47

## 3.0.0-beta.46

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.46
- @robota-sdk/agent-tools@3.0.0-beta.46

## 3.0.0-beta.45

### Patch Changes

- @robota-sdk/agent-core@3.0.0-beta.45
- @robota-sdk/agent-tools@3.0.0-beta.45

## 3.0.0-beta.44

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.44
  - @robota-sdk/agent-tools@3.0.0-beta.44
