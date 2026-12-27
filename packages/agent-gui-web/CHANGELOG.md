# @robota-sdk/agent-cli-web

## 3.1.0
### Minor Changes

- 2e16ded: Find each product by task. Use the new workspace navigation to return to a conversation or check ongoing work. Review open questions and approvals in the personal Feed, see plans beside a Desk conversation, and follow guest messages from the Front Desk inbox. Paired access keeps device control and approval status visible on small screens.

## 3.0.12
### Patch Changes

  - @robota-sdk/agent-ui-web@3.2.1

## 3.0.11
### Patch Changes

- Updated dependencies [0ea29ac]
  - @robota-sdk/agent-ui-web@3.2.0

## 3.0.10
### Patch Changes

  - @robota-sdk/agent-ui-web@3.1.2

## 3.0.9
### Patch Changes

  - @robota-sdk/agent-ui-web@3.1.1

## 3.0.8
### Patch Changes

- Updated dependencies [bc8de21]
- Updated dependencies [a2d36ea]
- Updated dependencies [b56b5a9]
  - @robota-sdk/agent-ui-web@3.1.0

## 3.0.7
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.7

## 3.0.6
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.6

## 3.0.5
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.5

## 3.0.4
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.4

## 3.0.3
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.3

## 3.0.2
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.2

## 3.0.1
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.1

## 3.0.0
### Patch Changes

- e8d70ac: A first run finds a provider, instead of a dead end. `robota --serve` (and the daemon it starts) no
  longer refuses when no provider is configured: it starts in setup mode, and the GUI's conversation area
  shows a "Connect a model provider to start" panel with a "Set up provider" button in place of the
  composer. Answering it configures and swaps in the first provider live, with no restart. A startup
  failure now says why — `robota daemon start --json` and the desktop app's fatal screen report the
  child's own reason instead of a generic "readiness channel closed", and the fatal screen gets a Try
  again button. `trust status --json` and the desktop trust dialog list only sources whose state trust
  would actually change, instead of naming one this platform could not determine; the dialog shows one
  sentence and a collapsed Details section. `robota --serve --open` in an untrusted folder now asks at
  the terminal (trust it, start Restricted, or quit) when someone is there to ask, instead of refusing
  outright.
- fbb287d: Show a finished MCP tool call's app in an opaque frame with a source-bound JSON-RPC bridge. App callbacks use the session's view authority and permission prompt. Session changes and frame disposal reject pending local requests.

  Hosts can provide a sandbox URL through `SessionSurface`. The web GUI serves a separate sandbox document with content restrictions and `Connection-Allowlist` enforcement. App execution requires Chromium 158 or newer and native network isolation; other browsers and hosts without the response policy show an unavailable message and retain the text result. A surface without a sandbox URL never reads the app document.
- 7d9cc66: Connect the desktop to an owner-bound remote task through scoped TLS credentials, durable replay protection, current company authority and a separate native operator approval channel. Keep remote credentials and local filesystem capabilities outside the renderer's remote task connection.
- Updated dependencies [7b72344]
- Updated dependencies [9ecffed]
- Updated dependencies [6ae3f28]
- Updated dependencies [9721162]
- Updated dependencies [57f57f5]
- Updated dependencies [9721162]
- Updated dependencies [6e6b06b]
- Updated dependencies [227ff3a]
- Updated dependencies [f8a8a4d]
- Updated dependencies [29486da]
- Updated dependencies [e8d70ac]
- Updated dependencies [09e7e21]
- Updated dependencies [0ba247b]
- Updated dependencies [fbb287d]
- Updated dependencies [c207a31]
- Updated dependencies [1e3f91a]
- Updated dependencies [df02568]
- Updated dependencies [c402d98]
- Updated dependencies [7d9cc66]
  - @robota-sdk/agent-ui-web@3.0.0

## 3.0.0-beta.106
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.106

## 3.0.0-beta.105
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.105

## 3.0.0-beta.104
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.104

## 3.0.0-beta.103
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.102

## 3.0.0-beta.101
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.101

## 3.0.0-beta.100
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.100

## 3.0.0-beta.99
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.99

## 3.0.0-beta.98
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.98

## 3.0.0-beta.97
### Patch Changes

- Updated dependencies [c207a31]
  - @robota-sdk/agent-ui-web@3.0.0-beta.97

## 3.0.0-beta.96
### Patch Changes

- fbb287d: Show a finished MCP tool call's app in an opaque frame with a source-bound JSON-RPC bridge. App callbacks use the session's view authority and permission prompt. Session changes and frame disposal reject pending local requests.

  Hosts can provide a sandbox URL through `SessionSurface`. The web GUI serves a separate sandbox document with content restrictions and `Connection-Allowlist` enforcement. App execution requires Chromium 158 or newer and native network isolation; other browsers and hosts without the response policy show an unavailable message and retain the text result. A surface without a sandbox URL never reads the app document.
- Updated dependencies [fbb287d]
  - @robota-sdk/agent-ui-web@3.0.0-beta.96

## 3.0.0-beta.95
### Patch Changes

- Updated dependencies [09e7e21]
- Updated dependencies [0ba247b]
  - @robota-sdk/agent-ui-web@3.0.0-beta.95

## 3.0.0-beta.94
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.94

## 3.0.0-beta.93
### Patch Changes

- Updated dependencies [c402d98]
  - @robota-sdk/agent-ui-web@3.0.0-beta.93

## 3.0.0-beta.92
### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-ui-web@3.0.0-beta.92

## 3.0.0-beta.91
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.91

## 3.0.0-beta.90
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.90

## 3.0.0-beta.89
### Patch Changes

  - @robota-sdk/agent-ui-web@3.0.0-beta.89

## 3.0.0-beta.88

### Patch Changes

- @robota-sdk/agent-ui-web@3.0.0-beta.88

## 3.0.0-beta.87

### Patch Changes

- 7d9cc66: Connect the desktop to an owner-bound remote task through scoped TLS credentials, durable replay protection, current company authority and a separate native operator approval channel. Keep remote credentials and local filesystem capabilities outside the renderer's remote task connection.
- Updated dependencies [7d9cc66]
  - @robota-sdk/agent-ui-web@3.0.0-beta.87

## 3.0.0-beta.86

### Patch Changes

- @robota-sdk/agent-ui-web@3.0.0-beta.86

## 3.0.0-beta.85

### Patch Changes

- @robota-sdk/agent-ui-web@3.0.0-beta.85

## 3.0.0-beta.84

### Patch Changes

- e8d70ac: A first run finds a provider, instead of a dead end. `__PRODUCT_CLI_NAME__ --serve` (and the daemon it starts) no
  longer refuses when no provider is configured: it starts in setup mode, and the GUI's conversation area
  shows a "Connect a model provider to start" panel with a "Set up provider" button in place of the
  composer. Answering it configures and swaps in the first provider live, with no restart. A startup
  failure now says why — `__PRODUCT_CLI_NAME__ daemon start --json` and the desktop app's fatal screen report the
  child's own reason instead of a generic "readiness channel closed", and the fatal screen gets a Try
  again button. `trust status --json` and the desktop trust dialog list only sources whose state trust
  would actually change, instead of naming one this platform could not determine; the dialog shows one
  sentence and a collapsed Details section. `__PRODUCT_CLI_NAME__ --serve --open` in an untrusted folder now asks at
  the terminal (trust it, start Restricted, or quit) when someone is there to ask, instead of refusing
  outright.
- Updated dependencies [29486da]
- Updated dependencies [e8d70ac]
  - @robota-sdk/agent-ui-web@3.0.0-beta.84

## 3.0.0-beta.83

### Patch Changes

- Updated dependencies [7b72344]
- Updated dependencies [9ecffed]
- Updated dependencies [6ae3f28]
- Updated dependencies [9721162]
- Updated dependencies [57f57f5]
- Updated dependencies [9721162]
- Updated dependencies [6e6b06b]
- Updated dependencies [227ff3a]
- Updated dependencies [f8a8a4d]
  - @robota-sdk/agent-ui-web@3.0.0-beta.83

## 3.0.0-beta.82

### Patch Changes

- @robota-sdk/agent-ui-web@3.0.0-beta.82

## 3.0.0-beta.81

### Patch Changes

- @robota-sdk/agent-ui-web@3.0.0-beta.81

## 3.0.0-beta.80

### Patch Changes

- Updated dependencies [1e3f91a]
  - @robota-sdk/agent-ui-web@3.0.0-beta.80
