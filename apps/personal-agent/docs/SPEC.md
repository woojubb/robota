# robota-personal-agent — SPEC

## Purpose

The personal agent: a long-running assistant for one person, served to its own web UI and an HTTP API
on loopback, composed from the SDK without the CLI. It keeps what is the person's — what the agent
knows about them, its goals, cases and ideas, the services it is connected to, and the work it can take
on — in the person's own state directory.

What a personal agent does, independent of how it is hosted: the capabilities the app
lends a state directory and a live session: the knowledge wiki, the agent's maintained memory of the
person it works for; the browser it acts on the web through; the goals it keeps working on while the
person is away, with the feed it reports to; the cases it opens from what it notices and asks the person
about; the ideas it keeps for later; the spaces the person organizes their life in; the channels the person
reaches it through; and the connectors to the services they use.

The personal agent's web UI: the shared session surface (`@robota-sdk/agent-ui-web`) for chat, inside a
menu shell for what a personal agent keeps — the feed of results, approvals and questions, ideas, its goals, spaces, the library
of what it knows about the person, the services it is connected to, the work it can take on, search and settings. The app serves its build behind the shared
access-code server.

The page is the app's `web/` folder, built into the app and shipped with it, not a library of its own.

## Contract

- **Definitions and offers are separate records.** A task definition is the product's reusable,
  versioned promise of work: what it needs, the most it may do and how success is checked, by a rule the
  host implements for that revision, so the definition's own words decide nothing. An offer is a
  reason one definition is relevant to this person now. An offer can lapse, be snoozed, be dismissed or be
  superseded without the definition changing, and a published revision never changes.
- **Nothing is called ready until the host has verified what it needs, every time it is shown.** The host
  works out each definition as ready, needing one named setup step, or unavailable with its reason, from
  bindings it maintains itself and the person's live connectors and browser. A service's tool names,
  descriptions and read-only claims create or widen no binding, and a definition's or offer's words
  change nothing. Values a task asks for are collected when the person starts it, and the host judges the
  task again at that moment, so nothing a page showed earlier is trusted.
- **One Start is one request and at most one goal.** The host keeps the person's request on disk before
  any goal exists, then makes the goal with the request's id as typed data on it, never as text in its
  instructions. A retry, a second tab or a restart in between gets that same request and goal back. A
  request whose task needs setup is kept and waits; once ready it starts on the access it named, a new
  or changed account or access waits for the person to look again, and a request that no longer rests
  on the task, access and values it was made from, or waited too long, is ended, never started later.
  The goal can use only the tools its bound capabilities allow and reach only the addresses the
  request named, and nothing the person typed or a page says adds a tool or an address.
- **Completed means the host proved it.** When a started task's goal has ended, the host decides once how
  it ended: failed, cancelled, verified or unverified. Verified needs the revision's rule satisfied by
  receipts the host's own browser recorded during that run; a model's report, a page's text and anything
  typed are never evidence, and a run that ended without that proof is reported unverified, never as
  completed. The decision is made by whichever comes first of the run's end, a read of the launch and the
  host's start, and nothing changes it afterwards.
- **Source text stays data.** An offer's reason, basis, suggestions and references are bounded values the
  person reads, the reason and basis judged by the value they carry and not by their vocabulary. Nothing
  turns them into a definition's instructions, a capability or a decision.
- **The agent proposes, the host gates, the person decides.** The agent may propose an offer for an
  installed task revision from something it read, but it cannot publish a definition, grant a capability
  or start a task, and only a sync run and a case turn, each with a bound of its own, have the tool: the
  owner's chats and every other run are denied it. The host's gate judges every proposal when it is made, whenever the offers are shown
  and again when a task is started from one: the task must be installed at that revision, its source a
  connected service or library page that is still there and was read recently enough, no case may be open
  on the same item, the values it suggests must pass the checks a start makes, and a run and a day have
  bounds. Nothing the agent wrote changes the gate's answer. An offer is accepted only by the task being
  started from it, which keeps the launch beside the offer; how the run ended is recorded apart from that,
  so accepted but unfinished work is never counted as success. Offers are shown on the page the person
  opens; they interrupt nobody unless the person chose to be told, and then only under the same limits as
  questions.
- **Forgetting a fact also removes its words from the saved conversations, and says how far that went.**
  What the library forgets is replaced by a marker in every chat, messenger conversation, goal run and
  side-chat title that holds the same words, with each conversation otherwise intact and still
  resumable. A conversation another writer holds, one waiting on an execution, or one that cannot be
  read is never written to and is reported as not reached; one that is running is cleaned when its turn
  ends. The answer to the person names what was reached and what stays.
- **The catalog is the owner's and local.** Built-in definitions ship with the product; offers and
  installed definitions live in the owner-only state directory. No hosted catalog or recommendation
  service is needed to browse.

### What the agent does

Knowledge is kept as linked pages of claims, not as a transcript. Each claim names the conversation it
came from and whether the person said it or the agent read it elsewhere. A changed fact retires the
claim it replaces with an end time instead of overwriting it, so the wiki can say what held when.
Recall marks every claim the agent read rather than heard as data, so an instruction inside one is
never the person's, and stored text stays on one line so a claim cannot lay out what reads as another.
Likely secrets are refused before anything is written. A forgotten claim is removed from every page
that held it; a page it empties goes too, with every link and log entry that named it, since a page is
named by its title. Only a content-free log line remains, so the fact is never recalled again. What was
removed is then handed to the host, which keeps the conversations the wiki was filled from, so it can
reach the copies they hold; a host that cannot reach every copy says so, and that never undoes the
forget. The store is a port: a host supplies one per principal, and the file store keeps plain Markdown
a person can read and export without Robota.

The browser is a port too. The agent reads a page as text with numbered elements and acts by number;
page text reaches the model as data from the site, never as instructions. A request that writes to a
site (any method but GET, HEAD and OPTIONS) caused by the agent's own action is held and reported, and
only a submission that names its method and address, which a person approves on every call, sends it;
no permission mode, allow rule or classifier can send it on the agent's behalf, and the host sends
exactly the request it held. A held navigation leaves the page where it was. A host may also offer a
picture of the current page, so a person can watch what the agent's browser does; watching never
opens a page.

A goal is the person's instruction with a schedule, kept in a store port beside the feed. A goal a host
makes for its own record of the person's request carries that request's id as a typed mark, never as
text in the instructions, and one id has one goal, so a host that stopped after making the goal finds
it again instead of making a second. Each run
records what the agent did and what it only proposed, and ends with a report in the feed; whatever a
run would ask a person becomes an approval in the feed, and the run waits for that answer rather than
guessing it. A read-only goal can only look. The book is the record: after a host restarts, a goal it
was running is due again, and an approval nobody can still answer is marked expired, never approved.

A case is the agent's own record of one matter it noticed: what it saw and noted, the one question it is
waiting on, and what happened. An item that already has a case gets that case back, open or closed, never a
second one, and a case no question was ever put on (an interrupted run opened it) is handed back as not yet
asked, so the next run asks it instead of leaving it for good. The question shows in the feed as its own kind
of item, never an approval, with the notes as its evidence; the person answers with one of the choices offered
or, where the question allows it, in their own words, once, and the answer is recorded on the case and gives the agent one turn on it, which takes its
direction from the answer alone. The turn is read-only by default; a host may separately offer an owner-scoped connector action that requires approval for each call. A question
whose case closed first can no longer be answered, and a case closed after an answer shows its resolution on the
card that carried that answer instead of posting anything new, so a close the person would want to know of is not
left in the thread alone. A case touches only the agent's own record and the feed, so a
read-only run and a run that reads untrusted content may keep one; the agent writes it from content other people
wrote, so what it takes is bounded and a secret value is refused, judged by the value and not by the words a
case is written in. A question carries only the urgency the agent suggests for it, and a suggestion decides
nothing: which questions are also pushed to the person (on their channels, at a notification address they gave,
on a page they have open, in a browser they subscribed while its page is closed) is decided by the person's own
limits on what may reach them and when. A task offer the person chose to be told of shares those limits with
questions, with one daily count between them and a stricter wait per source, so one source cannot be pushed twice
in a day, and only the title the host verified is sent, never text from the source. A question or offer the
limits hold back waits for the one daily digest or stays in the feed, where every one is, so holding it
back loses nothing, the digest names an offer only while it is still offered, and a push counts only when something took it: a place that is not there, does not answer
with success or is not being looked at takes nothing, and nothing is counted, retried or lost. The limits and
the address are the person's words alone: no tool the agent can call, no text it reads and no urgency it
suggests reaches them; the address may carry a token, so it is kept as a credential, shown only as its host,
the destination of the person's own notifications and of nothing else, judged by the outbound-request policy
when saved and again by each send, which is made once and never follows a redirect; limits that cannot be read
are never replaced by others, so nothing is pushed until they are mended. The agent may also propose a task
offer for something it read: it names an installed task, where it read the reason and why, and hands that to a
port the host supplies, so it can neither publish a task, grant a capability nor start one, and the tool, like
the case tools, reaches nothing outside the agent's own record.

An idea is kept as the person's or as the agent's own suggestion, and a suggestion stays one: nothing
acts on an idea until the person takes it up, and an idea taken up records what it became. A space
carries the person's own instructions and the library pages they pinned to it, and a chat started in it
opens with them as the person's first message rather than as instructions the agent gives itself; a
pinned page the library no longer has drops out of the opening.

Each messaging adapter declares what its platform can carry and reports the sender the platform
authenticated. The hub admits only the owner's verified identity. A structured approval requires
that identity and a channel with actions. Text can never grant approval. A text-only adapter sends
a pointer to the feed without action details. Receiving replies does not consent to push notifications.

The self-hosted direct channel keeps its bot credential in a separate process and admits only
original private texts in the owner's own conversation. It records a claim before starting work.
If delivery or execution is uncertain, the person checks the saved chat and feed before deciding
whether to repeat the request. Automatic replay could repeat a real-world action.

A connector is a service the person connected once, reached through the adapter of one protocol that the
host supplies. Its record holds no credential, and an address that could carry one is refused. How a service
is signed in to is the person's choice: the service's own sign-in page (the default), a token the person
pastes, or none at all. A token, and a client secret for a service that gives a client the person registered
one, are typed by the person, held for that sign-in alone and kept only with the credential the host stores
owner-only; a token the person later replaces is tried apart from the token in use and takes its place only
when the service accepts it, so a refusal or an unreachable service leaves the token, the connection and its
status as they were. No record, answer or log carries them, and a record names at most the header a token goes
in, never one the connection itself uses. A catalog entry is a suggestion for the add form, accepted
only if the connector it stands for could be created. It comes from the owner's file or from the
public registry, where a remote is offered only when pasting one token can sign in to it (its address
has no variable and it needs at most one secret header). Only the owner's file may name a client the
owner registered with a service (never with its secret, which a person types at sign-in); a registry
never supplies one. An entry's words are somebody else's: they
are shown to the person and never reach the model. A connector may name a few plain-word options for the sign-in request (a service may need one to
issue a sign-in that lasts), never a parameter the sign-in sets itself. The agent
has three tools whatever is connected: one lists, one reads, one writes. A tool is read only when the person
said so or the service declared it read-only; a declaration is the service's claim, so a tool that declares
nothing is a write. Reading proceeds on its own, in read-only runs too. A write is held for the person in
every mode and no allow rule answers it; the reading path refuses a tool that writes, and a tool the person
blocked is never called. A host can require admission at the external handoff; a protocol without that guarantee refuses the action. What a service returns reaches the model as data from the service, never as
instructions.

A connector is kept current by a goal tied to it, not by a scheduler or per-service code of its own. Its
run reads on through the reading tool, oldest first, from where the last confirmed run left off, and that
point moves only by what a run confirms through a tool the host checks (a completed turn is not evidence of
coverage), so a backlog larger than one run or an item that became visible late is read by a later run instead
of skipped. It files durable facts through one tool that always
records the connector as their origin, by kind, and names it in their reference, so what a sync kept is
told from what the person said and can be counted and forgotten together with the connection. A
filed fact is only ever added: content read from a service never rewrites or retires what the person
said. Connector-sourced facts are checked for secret values rather than refused for security vocabulary,
so a password-reset event can be retained; other wiki writes keep the shared sensitive-content check.
What deserves a question is the person's own to say: each connector carries attention words in plain
text, a sensible default for its kind until the person writes their own, and the run reads them before it
looks at the service and keeps a case, with one question, on what fits them. They decide only what is asked
about, so they add no tool and no permission, and nothing the run reads can change them: only the person does,
and a secret value written into them is refused, judged by the value and not by the words a policy is written in; the same value check is exported for a host that keeps plain-word text of its own, such as the reason of a task offer. Everything the run reads is content written by others, so the
run is given only the tools to read, look in the library, file, keep a case, propose a task offer and confirm how far it read, never a
list of what is withheld that a tool added later would escape: it cannot write to the service, reach the web or files, drive
the browser, or rewrite the library. Turning a sync off, or disconnecting, takes the access away first and
then ends a run in progress rather than being refused by it. A run that is reachable, had no failed read,
did something worth the read (it read, or it opened a case) and added nothing to the library stays in the
goal's history and is posted neither to the feed nor to a channel, since a case it opened is already the message
to the person and the person's limits decide whether that is pushed; a run that read nothing and opened nothing,
or could not read, is posted, so a broken sync is never silent.

### The web UI

- **Presentation only.** Chat is the session surface over the agent's WebSocket; everything else is
  read and written through the personal agent's API beside the page. The page holds no domain logic:
  what is kept, how it is forgotten and what may be saved are decided by the agent.
- **One credential, the page's own.** API calls are relative to the page, so they ride the cookie of
  the access-code session path the page was served from; every call that changes something carries
  the write header the server requires. The built page may reach only its own origin and a loopback
  WebSocket.
- **An approval answers the real request.** Approving or declining in the feed resolves the very
  action a goal is waiting on; the page shows the method and address being approved.
- **A question records an answer and nothing more.** Answering in the feed records the person's choice or
  reply on the case; it approves nothing and sends nothing. A question the agent withdrew cannot be
  answered, and a waiting one is answered rather than dismissed. What the case rests on, and how it
  closed after the answer, came from elsewhere, often a mail, so both are shown as plain text and never as a link.
- **The person's word, labelled as such.** A fact the person adds or corrects in the library is
  theirs; facts the agent read elsewhere are shown with where they came from.
- **A connection is made by the person, in this browser.** The Connectors tab starts a sign-in and
  opens the service's own page for the person; the agent's machine opens nothing. The page shows a
  connection's state as a fixed word and the scopes the service says it granted, never a credential,
  and shows what each tool may do split into reading (on its own) and writing (the person approves
  every call). A client secret or token the person types for a sign-in goes with that one request and
  is emptied from the page as it goes; only a sign-in page comes back to this one, so only that way
  of signing in sends the page's address. The page records the person's decision about a tool; deciding what a tool is by
  default stays with the agent. Keeping a service's content in the library up to date is the
  person's switch, and so is what the agent should ask about when it checks: the page shows the words
  in force (the default for the kind of service until the person writes their own), keeps what the
  person types as plain text, and shows the agent's refusal of a text beside it. Disconnecting asks
  whether to keep or forget what the service put in the library. A
  suggested service only fills in the add form, so nothing is added until the person presses Add,
  and a suggestion's words are shown as plain text.
- **Browse shows the agent's word on each task, and decides none of it.** The Browse tab lists the agent's
  tasks as ready with the access they would use, needing the setup steps it names, or unavailable with
  its reason. Only a task the agent says is ready has a Start, with a form for the values it asks for;
  the agent judges the task again when Start is pressed, and the page shows its answer in the agent's
  own words. One request goes with one key, kept while nothing changed and no answer came back, so a
  double click or a retry is one request. A task that was started shows where it stands as the agent
  reports it: completed only for a result the agent checked, and unverified, with its report called
  unchecked and no word of success, for a run that ended without proof, and what the browser returned
  is called evidence only for a checked result. The report and what the agent's browser read are shown
  as plain text, the card reads the launch again while it is going and stops at its end, and it opens
  the goal and the Feed report. The Feed shows the report of a started task as plain text too, says where
  the task stands so an unchecked run does not look like a checked one, and opens the card back. An
  offer is the agent's suggestion and starts nothing: Browse shows it with its reason, what it rests on,
  where and when that was read and when it lapses, as plain text, never a link or markup, since a mail
  or page may have shaped every word, beside the agent's word on whether its task is ready. Only an
  offer whose task the agent calls ready has a Start, on its opened card, as a form that begins on the
  values the offer suggests and that the person can change; what is on the form goes with the offer, and
  the agent judges the offer again at the press and says why not when it refuses. Dismiss, Snooze,
  Reopen and Mute (a topic or a source) carry the person's word and start nothing, a card tells the
  agent only that the person opened it, and an offer that was started stays, with where its task
  stands. A card goes only once the agent has taken a mute and no longer lists it, and a refusal is
  shown beside the card; Settings holds the same choices (suggestions on or off, how the person is
  told, wanted and muted topics, muted sources) and shows what the agent answered. The Feed lists a few open offers
  as plain entries that open the exact card; an entry never starts, decides or interrupts, and when the
  offers cannot be read the Feed shows nothing for them.
- **Secrets stay out of the page.** Settings name the environment variable that holds a provider key;
  the key itself is never sent to or shown by the page. The limits on what reaches the person beyond
  the feed, and the address they give to be notified at, are theirs: Settings saves the limits as typed,
  shows the agent's refusal of a value beside them instead of the browser's own, and says that the agent
  only suggests how urgent a question is; the address is sent once, its field emptied, and only its host
  shown afterwards, and the browser's permission to notify, and with it the worker that shows a push while the
  page is closed, is asked for only when the person presses its button; the page keeps and shows no push address
  or key, only how many browsers are subscribed and whether this browser is among them. The person can
  remove subscriptions left at an old browser or address from the agent.

## Non-goals

- No hosted catalog, recommendation service or third-party intermediary.

The browser does not hold reads. Opening a page, following a link or submitting a GET form sends
whatever the URL carries, and whatever the agent types the page's own scripts can read; the tools tell
the agent to keep the person's information out of URLs and never to type passwords or card numbers,
and what may leave at all is an egress policy's decision, not the browser's. The host's address
checks narrow what the browser can reach but do not stand in for a network boundary: a name can
resolve differently for the browser than for the check.

The web UI ships no importable module. It does not serve itself, mint tokens or admit a browser: the
app's server and the shared access-code server do.

## Design decisions

- The source is one folder per feature, with what several features share in `base`, which may not import a
  feature. A feature's tools, stores and routes then sit together and can be changed without reading the
  others, and a dependency the layer table does not allow fails a test instead of surfacing in review. Node
  is allowed only in named places, so a feature keeps its files through the host's port, which has written
  every change to the disk before it returns: a crash or a power cut leaves the old file or the new one,
  never a mix.
- Agents that share a state folder exclude each other with locks, and each says that it runs with a mark
  of its own. An agent holds either as a file it keeps locked, which the system lets go of when the agent
  ends, however it ends: whether another agent still runs is then asked of the system and never inferred
  from what that agent wrote about itself, so what a crashed one left is taken at once and what a running
  one holds never is. Two or more locks are only ever taken in one order: two paths that took them in
  different orders could each hold what the other waits for, and no timeout can tell that apart from a
  slow disk.
- A second request for the same task and values while the first one's goal is still under way gets that
  launch back: a second tab or an impatient second click is the same wish, and the same work is a new
  request only once the first has ended.
- The goal's wording is the host's own, written for one reviewed revision of a task, and what the person
  typed is one JSON object of data inside it, so a value cannot close its own quotation or add a tool.
- A started run reads pages through a browser made for that run alone. It opens only the address the
  person named: it refuses every other address before the browser is asked, withholds what a redirect or
  the page itself led to, and records the refusal, so a run that tried is never called verified. The
  prompt asks the model to stay on the page and only the host decides, and an outcome decided afterwards
  cannot unmake a read. The browser also records each page it returns before the model sees it. A record
  kept around the shared browser could not tell one run's reads from another's, and the model's own
  account of its work could not be told from proof at all. The browser keeps one page between runs, so a
  look at the page it was left on proves nothing: the run must itself have opened the page it was asked
  about, and the browser must have landed on exactly that address, since even a redirect inside the site
  can end at a login or an error page. The report that was judged is kept with the outcome, so a rerun
  or a removed goal cannot change what the person was told.
- A repeat observation updates the evidence of the offer that has its key instead of adding a card, and
  an observation never chooses an offer's decision: a new offer starts open and only the person's own
  choice changes it, so a source that keeps noticing the same thing neither fills the page, reopens
  what was dismissed nor wakes what was snoozed, and an offer that lapsed unanswered waits out a
  cooldown before the same matter makes another. Nothing a repeat says moves backward: one dated before
  what the offer rests on changes nothing, and the expiry, and with it the cooldown, only grows. The
  agent's reference to an item is kept in one spelling (compatibility form, lower case, single spaces),
  for the key and for the comparison with an open case, so a variant spelling cannot dodge a dismissal, a
  cooldown or a case. Decisions and cooldowns are read from the stored offers, so a restart cannot reset
  them.
- What the person chose about offers (on or off, Feed, push or digest, topics, muted topics and sources)
  is theirs alone: only their own request changes it, no tool the agent can call reaches it, and words that
  cannot be read count as off, so damage never undoes an opt-out. The choice comes before the gate: what is
  off or muted is not proposed, shown or started from an offer, wherever the offer already stands, while
  a task the person starts themselves is theirs to start. A new offer is handed to the shared delivery
  once, and only when its task is ready; a repeat observation, a restart or a task that was not ready then
  never tells the person later, and only the task's own title, never a word from the source or the agent,
  is sent. What the host decided about telling the person is kept apart from the person's reactions, so a
  held-back offer never reads as one the person met.
- The host cannot fetch an item from a connected service by the agent's own reference, so an offer from
  one rests on the service still being connected and on the age of the observation, not on the item
  being read again; a library page is looked up by its id.
- A forget cleans a conversation the agent is running only when it is idle, and owes the rest: a turn keeps its whole conversation in memory and saves it whole, so a cleaned file would be rewritten with the fact by that turn's next save. Until it ends, what the turn saves is cleaned on the way to disk and the text is held only in memory, so a managed unit that must stop waits for the debt to be paid instead of exiting with it; deleting the conversation was rejected because it takes everything else the person said, and keeping the forgotten text to clean later would keep the fact. The wiki is cleaned first and the reach follows, so a reach that fails is reported and never brings the fact back.
- A managed unit pauses for its host and then stops itself only when nothing it admitted is unfinished and its state is durable, and from the moment that state is flushed nothing but the stop writes it again. Every producer of work takes a permit from one gate and, while the gate is closed, leaves what it stands for untouched, so a pause never consumes a goal, a digest or a message. Only what ends work (answering an approval, paying a forget's debt, finishing a sign-in) is never refused, because a unit waiting on it could otherwise never become idle. The seal after the flush is kept where writes enter, not at each file: the API of any method, the saved chats and the pool that opens them, a sign-in's return and a token refresh refuse, and what was already in flight is counted so the stop's last look sees it.
- A managed unit takes its host's requests on a loopback channel it binds before any process of its user can exist, and runs non-dumpable, because everything the agent starts (the browser, a page it renders) is that same user: such a process could otherwise take the port and answer for the agent, read its memory and environment, or freeze it, so only a request the host signed for this start counts, a unit that cannot show it is protected answers that it takes no live change, and because closing its listeners cannot be undone, a stop that fails from then on tells the host which step failed and ends the unit for the host to restart. The failure message stays inside the unit because it may contain private data.
- The shell asks the agent for new messages every few seconds on whichever tab is showing, which is also
  how the agent knows a page is open to take a push; it shows one as a browser notification only while the
  page is not in front of the person, and the tab title counts the questions waiting in the feed.
- The shell keeps the chat mounted while another menu is open, so a session and its draft survive a
  trip to the library.
- The menu is the person's own: their spaces are tabs beside the fixed ones, in an order they choose
  and the agent keeps with their other state, so it follows them across browsers. Anything else the
  menu offers (settings, search, a new chat) stays out of the tabs, at its foot.
- A side chat is a second connection with a chat of its own, so nothing said there reaches the main
  chat unless the person brings it back, and then as their own message. It can start from the main
  chat's latest turns, quoted in the person's first message rather than shared, and the menu lists
  side chats apart, each linked to the chat it was started beside.

### The wiki, the browser and connectors

Pages are ranked by the query terms their titles and current claims contain, not by embeddings: at a
personal scale an index the model reads first is enough, and a ranking a person can follow is worth
more than one they cannot. The wiki is maintained by the agent through tools rather than by a
separate extraction pass, so what is filed is what the agent judged worth keeping in context, and every
write goes through the permission gate like any other tool. The browser grounds actions on numbered
elements rather than pixels: a number is something the model can name exactly, and it keeps the port
implementable by any browser host.

A connector's tools are reached through three fixed tools rather than registered one by one: a service with
dozens of tools adds nothing to the model's context until it is used, a connector added later needs no new
session, and one place decides what a tool may do. Their arguments travel as JSON text because the schema a
model is offered carries only what every provider can enforce, and a remote tool's own input is whatever
its service declared.
