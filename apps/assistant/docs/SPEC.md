# Assistant (product name: Desk)

## Purpose

An assistant of one's own for anybody who signs up with an email address: it is talked to in a browser,
remembers the person, speaks up at the time it was asked to, looks things up, and asks before it does
anything that is hard to undo. It runs on the hosted platform as any customer would.

## Contract

- **What a person set a time for is told at that time**, whatever else fails: a reminder needs no model, no
  platform and no free amount of the day. It is told once. Nobody is taken to have been told until a
  notification was displayed or the message seen; otherwise a mail follows.
- **Words are kept before they are answered.** A message that was accepted is answered once, also over a
  restart, a second device or a platform that is away for hours; if it cannot be answered, the person learns it.
- **Nothing is remembered in secret.** Every memory can be seen with where it came from, corrected and
  deleted. A deleted one reaches no later run, and neither do the messages it came from.
- **Nothing hard to undo happens without the person**, however long they take to answer. Something that may
  have happened is never repeated by itself; the person is told that it is unknown.
- **A person's data is reached only through their own session.** No request, run or count of one person can
  name another's. Leaving takes everything away, here and on the platform.
- **An external service belongs to the person who chose it.** Only a service explicitly named in their
  message may receive a call, and the person sees the destination and exact arguments before allowing it.
  That answer cannot change Desk's memory or agenda. A changed or disconnected service cannot inherit an
  earlier approval. Saved connections remain readable and revocable if a platform tool name becomes
  ambiguous, but cannot authorize a call. A service credential stays in the person's object and travels only to the
  chosen service. Only the initiating session can complete browser sign-in. Disconnect always forgets
  the local credential and distinguishes that from confirmation by the issuing service.
- What a web page or external service says, even in a tool description or error, is information. A run that
  has read outside data does not change Desk's records by itself.
- Desk looks up changing public facts in conversation, including follow-ups. It prefers primary sources
  and identifies what it could not verify. Leave ordinary conversation and private tasks local to the
  conversation, and respect requests to skip web access.
- The person alone chooses where public pages render for new runs. The managed service is the default.
  A test renderer requires a server grant and a signed-in account in the configured audience.
  Each public browser task has its own container. Keep each run on its chosen host, including
  retries. Loss of access disables new browser actions without redirecting them to another host.
  This choice grants no access to a sign-in tab, model credentials or the conversation.
- During a direct chat with web access, the agent can open a public page, follow a visible same-site
  link or scroll. Only successful native browser steps can supply screenshots. Show the running and
  latest answered turn to the signed-in owner for at most five minutes from composition. For a
  visual or click request, show a notice before send and enable `web.compareClick` only alongside
  `web.browserVision`. The model selects a control from the latest public screenshot. After a
  successful native click, show the click location on the previous frame in Desk. Send the before
  and after screenshots to the next model call only. This adds one size-limited public image to
  usage. Never replay other frames. Report only visible changes. Other turns keep text and link
  marks as model input. Leave images out of Desk conversation records and exports. Platform steps
  follow run retention.
- A person can start a fresh remote browser for a reviewed destination. An explicit request for
  a supported homepage can suggest its public address for review, never start the tab.
  Desk requests full web access for new tabs after disclosing cross-site requests and redirects.
  A project restriction or an older single-host review limits the tab to its starting hostname.
  An unverified project setting cannot authorize broader access. A change affects future launches.
  Daily launch denials identify the exhausted allowance without disclosing other people's usage.
  A shared denial does not consume a personal start. Count each attempted acquisition even if the
  response is lost. Only the initiating session receives a short-lived interactive viewer. A task the person starts
  can use successive screenshots to follow links and scroll only on the reviewed page origin,
  with a fresh observation after each move. The person can take over at any time. Return control for
  credentials and form actions. Wait for an issued browser action to settle before handing back
  control, and require explicit resumption.
  Single-screen advice still requires review and a separate confirmation for the marked point.
  Never grant the model the live session, browser storage or raw input. Reject stale, foreign or
  repeated actions and retire the tab on uncertain navigation. A changed view on the same document
  before dispatch permits one fresh observation and decision within the task budget. End access on stop, expiry,
  departure or logout.
- A web search carries what is looked for, and neither the person's address nor names the assistant knows. A
  name that is also an everyday word may leave where it stands alone.
- City observations and forecasts use the search allowance and credit their sources. Providers receive
  public city coordinates. A current reading needs an observation time. If unavailable, report an error
  without substituting a prediction or web results. A local reading, including relationship guidance,
  is entertainment for the person's local day. Never substitute it for a requested site or a passage
  the person shared. A supported single human-only search gets an action card for the fixed
  public topic. Only an unbroken chain of human follow-ups carries the site and focus. A retry
  can renew the topic after expiry, never a previous date. A fresh complete date and time can
  start a new review. Standalone birth replies stay out of ordinary model history and recall.
  Only the latest recent card can offer to prepare the solar date, the matching time range and
  the person's explicit gender choice. Older date-only approvals authorize no other fields.
  The site can see selections before submission. The fixed picker operates once on a fresh
  verified form, outside model control. Never infer a profile, remember the entry
  on the site or submit it. When a selection cannot be verified, say so and leave control with
  the person. A card proves no visit or result. Only the person can request an interpretation of
  the visible screen. Each request authorizes one capture even if a reply is lost. A missing section
  needs a clearer view. The read-only response belongs to the current page, stays out of conversation
  storage and cannot propose an action.
  Daily tools stay out of morning briefings and requests to named connections.
- The separate temporary viewer is off by default. When enabled, it requires sign-in, acceptance of the displayed use restrictions and an explicit
  query. Its independent daily limits count attempts. No query or results go to an agent, a conversation,
  logs, an export or persistent storage. Closing the dialog clears the results.
- The amounts the pages state are the ones the server keeps.
- Desk reports resource observations to its own project. A scheduled occurrence counts once when
  committed to the conversation, even without a model. Recovery wakes and repeat notifications do
  not create a second occurrence. One reminder mail or letter has one outcome across attempts.
  Acceptance confirms handoff to the mail service. An unresolved handoff stays unknown. Account
  mail and delivery checks are excluded.

## Invariants

- One object for each person holds all of their data, and one directory holds who there is and the counts over
  everybody. An object nobody signed in to stays empty.
- The object talks to the outside only beside what it writes: a slow service never holds back the next reminder.
- Reporting carries only an opaque event identity, the observed time, resource dimensions and outcome.
  Retries preserve these fields across restarts and day boundaries. Missing observations are possible
  after queue saturation, storage failure or a day without acknowledgement. Reporting cannot block
  an occurrence, repeat a delivery, change an allowance or establish a customer charge.
- Every run is stored with its exact request before it is sent, and has an id of its own. A tool's effect and answer are kept together; a lost answer reuses them. Every run it started is settled and deleted.

## Non-goals

- Phones: layouts for touch, installing, and notifications there.
- Voice and payments.
- Several people sharing one assistant.

## Design decisions

- **The app keeps the conversation and hands it to each run**; a run is deleted on the platform once its result
  is kept here. A paired computer's executable and credentials never enter that run; a model-consumed tool
  result does enter it temporarily and is removed with the run. A memory or an account can then be deleted
  without searching for copies.
- **No summary of earlier conversation is kept.** It would be a memory nobody can see or correct; a run
  gets the recent words, the memories, and a tool to look further back.
- **Reminders are worded by the app** from the title and the time, so that nothing a model read somewhere is
  later sent in the assistant's name.
- **Approvals are kept in the person's object.** Local actions may wait for days without holding a run.
  An external tool waits in its run for the person's exact decision. The object itself sends an approved
  token-authenticated request because the shared executor must never receive a person's credential.
  If the reply is lost, the record of the attempt prevents a second send. A paired read goes to its declared
  computer once after approval; an unconfirmed attempt is never sent again. The kept result or decision
  survives a lost answer receipt.
- **Letters and reminder mails leave from another address than sign-in codes**, so that a complaint about one
  never keeps anybody out of their account.
- **An object is also woken by the directory** when its own alarm was lost.
- Each part of an object brings its tables, routes, tools and the time it must act; `src/server/person/` puts
  them together.
