# @robota-sdk/agent-local-host

## 3.3.0
### Minor Changes

- 0e61326: The workspace-root broker releases a checkpoint writer when its client disconnects, even if the process id is reused. The synchronous client now uses `holdWriter` on a dedicated connection in place of a one-shot `acquireWriter` request. If the CLI reports that an older broker cannot hold checkpoint writers, end the process started with `--internal-root-broker` and rerun the command.
- d3e5340: Share the trust prompt's spelling of invisible characters with desktop folder labels, missing-folder messages and window titles. Opening a recent folder still uses the exact path.

## 3.2.1
### Patch Changes

- 1b3d629: A workspace-root broker start can name the shared directory its broker lives in and receive the sweep of left-over directories it begins. On Windows, a broker that closes also ends the connections it accepted while closing, so its pipe name is free when it reports that it closed. `SyncWorkspaceRootBrokerClient` no longer accepts a `stop` request, whose end it cannot await.
- A request to the workspace-root broker, and the broker itself, take how long the other side may stay silent; ten seconds stays the default. The trust service, the workspace fence, a broker start, the opening of a native owner and what a native owner shell asks take it too, and pass it to every request they make, the ones that block their caller included.

  The broker checks the silence limit before opening a connection. Zero disables that limit. Other values, the launcher's `startMs` and the `handshakeTimeoutMs` and `closeFlushTimeoutMs` of `RuntimeCustody` must be whole milliseconds from 1 to 2147483647.
- 27cf95b: The workspace-root broker accepts a `stop` request, answered once it has closed. The handle `startWorkspaceRootBroker` returns reports `closed`, and its check timers can be supplied.
- 6b06d2b: A supervised session that was too busy to read a control request which had arrived in time answers it instead of hanging up, and a client reads a reply that has arrived before it gives up on it. On Windows, where a pipe is looked at every 10 ms, what arrived since the last look can still be missed. `session list --format json` marks a session whose control did not answer in time with `timedOut: true`; its control still reads `unavailable`.
- 8a2d7c9: On Windows a request to a background session waits for a free control pipe until its caller's deadline, and a session that is there but offers none in time is out of time instead of unavailable, in a listing too. Without a deadline the wait has its two seconds as before.

  The search for a workspace's daemon (`proveWorkspaceDaemon`) is the exception: it waits for a free pipe as long as the whole search may take, five seconds by default, and then ends as timed out. It gave up after two seconds and reported an unproven registration.

  An API request to the loopback GUI server is no longer cut off when its handler takes more than ten seconds: the limit on a silent client ends with the body. `startLoopbackGuiServer` takes that limit as `bodyTimeoutMs`.

  A failed runtime start waits for the end of the process it killed until the caller's deadline when that is later than its two seconds, and a broker start looks at an endpoint left behind for as long as `requestTimeoutMs` says.
- 022b6c4: `openNativeSecureOwner` takes `deadline`, until which a runtime may answer, start and admit its owner, in place of the limit each of those steps has of its own. That includes opening the link. Asking the workspace broker and waiting for another start keep their own limits. Without a deadline every limit is what it was.
- dc2fce5: A deadline the caller gives now also ends the handshake in `openRegisteredOwnerLink` and `openRegisteredSpawnerLink`, the owner's barrier in `openPreparedOwnerLink`, the whole proof of a workspace daemon and the wait for the exit of a runtime that is stopped. `proveWorkspaceDaemon` and `createWorkspaceDaemonProver` take `deadline` in place of `timeoutMs`. Without a deadline every limit is what it was. What undoes a failed operation, such as ending the runtime a start left behind, says `cleanup` beside the deadline: it has at least its default time, however little is left of the deadline, and until the deadline when that is later. `withinDeadline` is the rule for callers with waits of their own.
- 27ecffb: On Windows a trusted folder that is opened through its 8.3 short name (`C:\Users\RUNNER~1\...`) is recognised as the folder it is, for trust, project settings and plugins, output styles and the workspace daemon.
- 67cad7e: A secure runtime writes the reason it refused to start before exiting, and reports a failed exchange to its launcher before closing the pair. The reason could previously be lost if the launcher saw the close first or the process exited with the message still queued.
- 427ce8c: `startPlainRuntime` resolves to `{ id, eventPort? }` instead of the id: a runtime that was handed event grants reports the loopback port it serves them on, so a launcher can leave the choice of a free one to it.

  A background session or daemon that is ready no longer gives up after ten seconds when the command that started it is slow to answer: it waits for as long as that command is there, and so does a secure one for the environment its launcher admits. A certified launch lists the runtime it started under its caller's deadline, and reports one that did not answer on its control in time as that, not as having no live registration.
- 6ec7837: On Windows a background session or daemon goes on after the command that started it returns, one whose process is gone is listed as dead, a refused attach ends at once, and the saved sessions of a folder are found when it is opened through its 8.3 short name.
- 60a5220: On Windows a background session's control reads what has already arrived before it says that the other side is out of time, as it does on macOS and Linux. A request or an answer that came within the last ten milliseconds could be taken for none.
- 9ccbb5f: On Windows, a file or a session another session or device sends is accepted once you approve it. Before, every one was refused. What arrives is kept in directories made private to your account, wherever the state directory lies; one that is already there and open to another account is refused by name. `assertWindowsPrivatePath` takes `inheritedAccess` for a directory that is private by what it inherits.

## 3.2.0
### Minor Changes

- ffbfe84: `startLoopbackGuiServer` takes `publicOrigin`, `port` and `accessCode`, so a product can publish its GUI through a TLS reverse proxy on the same host: the public host joins the loopback names it accepts, the cookie is Secure over https, and a kept access code survives restarts. The server still listens on loopback only.

## 3.1.0
### Minor Changes

- b70c658: `startLoopbackGuiServer` accepts an optional `api` handler. A product composition root uses it to serve its own JSON API under the session path's `api/`. The handler is reached only by the browser holding the access cookie, and a request that changes something must also carry the `x-robota-api` header, which a cross-site form cannot set.

## 3.0.3
### Patch Changes

- Updated dependencies [9e86321]
  - @robota-sdk/agent-node-lock@3.2.1
  - @robota-sdk/agent-core@3.2.1
  - @robota-sdk/agent-keyring@3.2.1
  - @robota-sdk/agent-remote-pairing@3.2.1

## 3.0.2
### Patch Changes

- Updated dependencies [ffaf7d5]
- Updated dependencies [384a855]
  - @robota-sdk/agent-keyring@3.2.0
  - @robota-sdk/agent-core@3.2.0
  - @robota-sdk/agent-node-lock@3.2.0
  - @robota-sdk/agent-remote-pairing@3.2.0
