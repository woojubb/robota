# @robota-sdk/agent-platform-robota

## 0.2.0
### Minor Changes

- ff74893: `agent.run@1` checks what a model sends to a function tool against the tool's schema before the run waits for its caller. A call that does not fit is answered inside the run with the field, what is wanted and the choices, so the agent can put it right without a round trip. The caller gets the arguments without fields that are `null` though not required and not nullable, and with undeclared fields kept when allowed, refused by `additionalProperties: false`, or validated by a schema-valued `additionalProperties`. A part that cannot be judged, such as `$ref`, `oneOf`, `allOf` or `pattern`, never refuses a call; calls too large to judge also reach the project. A refusal counts as a model call even though the project does no work. The stand-in agent calls the first function tool with arguments its schema takes.
- a5fd460: A function tool given to `agent.run@1` is always offered to the model. A part of its schema without a single type made the provider leave the whole tool out, and nobody was told. An `enum` or `const` without a `type` now gets the type of its values, a list of types becomes `anyOf`, and an empty schema means any value. A schema that cannot be offered, such as `properties` without a `type` or a `type` beside `anyOf`, is refused with `invalid_request`, which names the tool, the place and what to write instead. The stored request stays as it was sent. A tool of an MCP server is offered too: only what is at fault is left out of its arguments, and its description says what that is.

  A capability may have a `check`, which refuses a complete request. It judges new runs only, so repeating the submission of an existing run still answers with that run.

  `web.withhold` takes up to 600 words instead of 100.
- 69dfd1b: `agent.run@1` takes `history`: what the person and the agent said before `input`, as messages with a role, at most 100 of them and 32,768 characters together. The agent may have begun the conversation, and a run that also names `previousRunId` reads the history after that run's conversation.

  With `web`, a run may look things up: the agent gets `web_search` and `read_page`, at most 8 and 5 times in a run (3 and 2 where the request names no number), each result names its `sources` on its step, and the usage counts `webSearches` and `webPages`. What a search states it was charged adds to the run's `chargeMicroUsd`, and to no units. `read_page` opens only an address that a search of the run returned or that the person wrote. A search that holds one of the words in `web.withhold`, an email address or a phone number is not sent. A deployment offers it to the projects an operator made with `web: 'operator-projects'` on the capability, and gives its executor the search and the page reader as `IWebAccess`; without one such a run fails with `agent.run/web-unsupported`. The stand-in agent has a web of its own, which an input with `[fixture:search]` uses.

  A capability learns which account owns the project that asks, as `ownerId` in `ICapabilityContext`; a project an operator made has none.
- e050496: A run uses no more than what its limits leave. An admission policy also says the `allowance` of a segment, which the executor hands to the capability, and `agent.run@1` and `agent.turn@1` end with `agent.run/unit-limit` or `agent.turn/unit-limit` before a model call that would pass it. `memberRunCap` bounds the runs members start in a day, whatever they use, and a finished run no longer keeps its request. Cancelling a running run only asks it to stop, so it finishes once. A model call that was cancelled, failed or lost its executor counts as an estimate, named in `detail.estimatedUnits`; an executor notes it through the new `spending` of its context. A member's day is counted on their mailbox, so it goes on after the account is deleted and made again, and a ban holds for the mailbox whatever the tag on the address. `result.output` is everything the agent said in the run, and `cut: true` marks an answer that reached its length bound.
- 5a45af1: A hosted run's usage records what its model provider stated it charged, in `detail.chargeMicroUsd`, and how many calls that sum leaves out, in `detail.unstatedCharges`. The host builds the provider: `createProvider` replaces `apiKey`, `baseURL` and `timeoutMs`, and without it the model capabilities are unavailable. `agent.turn@1` fails with `agent.turn/input-too-long` when the model's stated window cannot hold the input, instead of returning the notice as the answer. `@robota-sdk/agent-platform` exports `addUsage`.
- af5fcef: `PlatformClient` bounds the time of every call and makes one that got no answer once more when that is safe: reads, and what names its run (submitting, answering, cancelling, deleting). `pause` in its options passes the time before that second try. An answer that was taken although its receipt was lost, or that another sender was faster with, gives the run back as it is now instead of `run_conflict`. `runToCompletion`, `waitForRun` and `runInProject` take `answer`, which answers what the run asks, and fail with the code `timeout`, no longer `network`, when their own time is over. `deleteEndUserRuns` goes on until there are no more runs to find. A reply that is not JSON, or a deletion that does not say what it deleted, is an error. `isUnanswered` and `MAX_BODY_BYTES` are exported.

  `@robota-sdk/agent-platform-robota/contract` is `agent.run@1` for its callers, without the SDK: its types and limits, `isOver`, `stepsOf`, `askedOf`, `sourcesOf`, `useOf`, `answerWith`, `estimateTokens` and `startAgentRun`, which moved there and takes its options as one object. `@robota-sdk/agent-platform-robota/testing` is a stand-in platform for the tests of a service.

### Patch Changes

- 404aaa1: Accounts prove their email address. With `accountMail` on the gateway, sign-up takes only the address and the password is chosen from the mailed link; a forgotten password is replaced the same way. People delete their account and their projects, and an operator removes an account. `memberDailyCap` bounds what members use for free in a day, per account and together, and `runRetentionDays` deletes finished runs after that many days. A capability can describe a `guide`, which the console shows with working programs, and `consoleLinks` gives the console its terms, privacy policy, contact and an example service.
- b12313b: A word in `web.withhold` counts as a word: "Kim" no longer stops a search for "kimchi", nor a house number one for a year that holds it. A word of a script that does not show where a name ends, such as Korean, still counts wherever it stands, and two withheld words written as one are found. In the parameters of a function tool, a `$ref` inside `default`, `examples`, `enum` or `const` is taken as data. The description of an MCP tool says how many left-out arguments it does not name, and when only the first names are shown.
- Updated dependencies [a5fd460]
- Updated dependencies [69dfd1b]
- Updated dependencies [ae5e0ab]
- Updated dependencies [e050496]
- Updated dependencies [404aaa1]
- Updated dependencies [8229f6a]
- Updated dependencies [e050496]
- Updated dependencies [5a45af1]
- Updated dependencies [c171ce3]
- Updated dependencies [af5fcef]
- Updated dependencies [8f697c4]
- Updated dependencies [ff74893]
  - @robota-sdk/agent-platform@0.2.0
  - @robota-sdk/agent-product@4.0.0
  - @robota-sdk/agent-core@3.5.0
  - @robota-sdk/agent-mcp@3.2.9

## 0.1.1
### Patch Changes

- 93e2d49: An agent run's model calls go through the SDK's one call path, and its units are counted from attested usage only. A reply whose token counts no adapter attested reports unknown units instead of reported ones.
- f56a304: A hosted run counts units from the usage its model call's adapter stated completely, read from the call's result rather than from an event.
- Updated dependencies [fbabeec]
- Updated dependencies [a3c0812]
- Updated dependencies [ff498d0]
- Updated dependencies [403330d]
- Updated dependencies [31f81c8]
- Updated dependencies [9bb5735]
- Updated dependencies [4e30f66]
- Updated dependencies [5d6e754]
- Updated dependencies [9b556d7]
- Updated dependencies [2eb6bee]
- Updated dependencies [8d30918]
- Updated dependencies [1da535b]
- Updated dependencies [837e5b1]
- Updated dependencies [a7c7a06]
- Updated dependencies [a7c7a06]
- Updated dependencies [a425bdf]
- Updated dependencies [bdf4381]
- Updated dependencies [763c1d1]
- Updated dependencies [9ef73d1]
- Updated dependencies [a142b23]
- Updated dependencies [718f858]
- Updated dependencies [8c18842]
- Updated dependencies [d143817]
- Updated dependencies [0253725]
- Updated dependencies [262abd6]
- Updated dependencies [6421668]
- Updated dependencies [ea77d8a]
- Updated dependencies [93e2d49]
- Updated dependencies [2603e05]
- Updated dependencies [409f7ae]
- Updated dependencies [0f9843e]
- Updated dependencies [70e8bb2]
- Updated dependencies [07ee16f]
- Updated dependencies [f26dadb]
- Updated dependencies [6198e54]
- Updated dependencies [045a116]
- Updated dependencies [ae4f3fe]
- Updated dependencies [74e7c11]
- Updated dependencies [74e7c11]
- Updated dependencies [6171f8e]
- Updated dependencies [0253725]
- Updated dependencies [2fb094c]
- Updated dependencies [f56a304]
- Updated dependencies [f56a304]
- Updated dependencies [834462c]
- Updated dependencies [fef4f94]
- Updated dependencies [9b6be09]
- Updated dependencies [1f6eb7a]
- Updated dependencies [95e7fa9]
- Updated dependencies [0f0272c]
- Updated dependencies [37709a4]
- Updated dependencies [8be37ac]
- Updated dependencies [b116aa0]
- Updated dependencies [d1b5e3f]
- Updated dependencies [78a49ef]
- Updated dependencies [073bb9f]
- Updated dependencies [488ecc3]
  - @robota-sdk/agent-provider@3.4.0
  - @robota-sdk/agent-core@3.4.0
  - @robota-sdk/agent-product@3.10.0
