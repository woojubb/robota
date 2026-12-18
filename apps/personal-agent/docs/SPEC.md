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

A channel is any messenger, plugged in as an adapter of one contract: the adapter declares what its
platform can carry and reports each sender as the platform authenticated them, and everything it
delivers is untrusted. Only the owner's verified sender ids on a channel get a turn or a reply. An
approval goes out as a structured action where the platform has one and as a pointer to the feed
where it does not, and only the owner's structured action answers it; text is never an approval.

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

## Non-goals

- No hosted catalog, recommendation service or third-party intermediary.

The browser does not hold reads. Opening a page, following a link or submitting a GET form sends
whatever the URL carries, and whatever the agent types the page's own scripts can read; the tools tell
the agent to keep the person's information out of URLs and never to type passwords or card numbers,
and what may leave at all is an egress policy's decision, not the browser's. The host's address
checks narrow what the browser can reach but do not stand in for a network boundary: a name can
resolve differently for the browser than for the check.

## Design decisions

- The source is one folder per feature, with what several features share in `base`, which may not import a
  feature. A feature's tools, stores and routes then sit together and can be changed without reading the
  others, and a dependency the layer table does not allow fails a test instead of surfacing in review. Node
  is allowed only in named places. A file that still breaks either rule is listed beside the test with what
  removes it, and the list can only shrink.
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
- A managed unit takes its host's requests on a loopback channel it binds before any process of its user can exist, and runs non-dumpable, because everything the agent starts (the browser, a page it renders) is that same user: such a process could otherwise take the port and answer for the agent, read its memory and environment, or freeze it, so only a request the host signed for this start counts, a unit that cannot show it is protected answers that it takes no live change, and because closing its listeners cannot be undone, a stop that fails from then on ends the unit for its host to restart instead of leaving it running deaf.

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
