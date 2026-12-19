# agent-desk server

## Purpose

The server of Robota Front Desk: anyone makes an AI agent that answers for them from knowledge they give it, and shares it by link or embeds it. Every answer is a run on the hosted Robota platform, reached only through its public HTTP API with a project key, as any outside customer would. The service holds the people, their agents and what visitors say; the platform holds the model.

## Contract

- A visitor needs no account. What a visitor holds is an unguessable conversation id and turn id; an owner holds a session. Another owner's agent is indistinguishable from one that does not exist.
- Sign-in never reveals whether an address is known or limited: asking for a code answers the same for every well-formed address, with the name of the request, whether or not a mail goes out. A code belongs to its request and opens a session only together with it, so nobody can guess at a code that somebody else asked for or use it up; a few wrong tries end a code. The code, the request and the requesting network, like a session token, are kept only as digests. A stranger can still use up the day's codes for an address (a few per network, more over all networks together), so the owner may have to wait for the next day to ask; a session that is already open is not affected. One network can ask for only so many codes in all, whichever addresses it names, and is told so openly because that says nothing about an address, so made-up addresses cannot use up the mail of the service; a code is counted even when its recipient refused the mail, and given back only when the service itself could not send. A new code replaces the earlier one only once its mail has gone out.
- Everything is served over https only: plain http is redirected for a read and refused for anything else, and every answer tells a browser to stay on https.
- Every write comes from the service's own pages, and the page-facing headers keep the service from being framed or fed foreign script; the one exception is the embedded chat of a published agent, which any https site may frame.
- A visitor message is counted and its turn opened in one step. Refusal for a full conversation, a used-up day or a turn still open is decided there, so no two requests can both squeeze through.
- The page names each turn, so a message whose answer was lost can be sent again: the same turn comes back, nothing is counted twice, and its run is submitted only if that never happened.
- A turn is advanced by whoever reads it. A turn whose reader went away finishes correctly when it is read later, and two readers racing reach the same state.
- Nothing leaves for the owner without the visitor's decision, and a decision takes effect once: the first one wins, and a message is stored and announced at most once. A decision is acted on only while the run still waits for exactly it, so a late "send" for a run the platform gave up on stores and mails nothing.
- A visitor's words, the platform's own messages and every credential stay out of logs and out of what visitors see; only codes are logged.
- No one network can use up the platform's day, and no owner through the ordinary use of their agents: what a turn is expected to use is held back when it begins and replaced by what the platform reports when it ends, so turns begun together and turns nobody reads count too; a network may use only a share of the day and an owner's agents together a larger one, and one answer reads a bounded amount of search results. An answer under way when a share runs out still gets a first search, a smaller one, and is told to finish; an agent that goes on is stopped, because each further step reads everything before it again. Turns begun together can still pass a share, because holding back all that each might read would turn away a class that asks at once; but by little more than a fixed part of the day, however they are read: after that a turn that has read nothing yet is stopped and its message given back, and one that has is told to finish. A page is read within a fixed amount of work, after which the entry is marked cut. An owner makes only so many agents a day, because every agent costs the store a row.
- No one network or person can use up an agent, the service or an owner's day: asking is counted per network (as a digest) for each agent and for the whole service, and per owner in a count that outlives the account because it is kept under a digest of the address.
- A turn that fails because the service or its model failed is given back to the visitor, a few a day for each network and agent; a card the visitor left to lapse and an empty answer are not. The operator is told once a day for each cause that stops everyone (a spent budget, a refused key) and when failures run on, never for what a visitor caused.
- Deleting an account deletes everything the service holds that came from it, including what visitors said to its agents. The platform keeps its own copy of each run for as long as it keeps runs and offers no way to delete one, so what was said in a run stays there until the platform lets it go. Conversations go after a fixed time that the pages state, or when their owner deletes them; messages left for an owner stay until the owner deletes them, so a left message can outlive the conversation it came from. Counts per network and per address digest are kept for the day they count and a short while more, the code of a network included wherever it was written down; reports are kept for a long while with the agent as it was. A report is taken for an agent that is public or stopped being public recently, a network may keep only a few of them a day, and the address, name, greeting and owner of a deleted agent are kept for a while so that it can still be reported and its owner taken down. A takedown of an owner outlives their account, kept under the digest of the address.

- What was given out with the address the service had before goes on working: an embedded button, its frame and every open page are answered there as they were. A person who opens a page there is led to the same page at the service's own address, never for good, because another service takes the former address over. Nothing the service writes or shows names the former address as its own.

## Invariants

- The store holds every rule that must hold at the moment of writing and is synchronous, so inside the Durable Object each method is one uninterrupted step.
- Secrets reach the store only as digests.
- The API never writes SQL and never calls the platform; the chat never reads the request.
- Counting is exact next to the data; the edge rate limits in front of it are only approximate.

## Non-goals

- No accounts for visitors, no payments, no actions in the world for an agent: it answers and may pass a message on.
- No search index and no embedding model: an agent's knowledge is small enough to search in memory.
- No per-agent model choice or tool configuration.

## Design decisions

- One Durable Object holds all data, because the service is small and exact cross-owner counting and one-step rules are worth more than sharding.
- Search runs in memory for each question and reads the whole knowledge when it fits, because a missed passage costs more than an extra one and most agents are that small. Hangul, Han and Kana match as character pairs so a noun still matches with a particle attached.
- Page text is extracted by a small tokenizer used in production and in tests alike, so one implementation runs everywhere and what is tested is what runs.
- Every turn is a run of its own and the conversation's words travel in its input, instead of continuing the earlier run. Continuing carries every passage ever looked up into every later model call, so a long conversation would cost more with each turn; sending only what was said (as quoted lines naming their author) keeps the cost of a turn bounded and keeps a visitor from passing text off as the agent's earlier words.
- Messages are counted per owner as well as per agent, in a row that survives deleting an agent, so deleting an agent and making another does not reset a day's allowance.
- The visitor sees the card before anything leaves, so only a contact that cannot be an answer (nothing, or "not provided") is refused; what kind of contact it is, is the visitor's to judge.
- A new agent offers to pass messages on: handing a question to the owner when the agent does not know is half of what the service is for, and nothing leaves without the visitor's confirmation.
- Whatever is read from a page keeps what the page shows apart apart (the cells of a table, neighbouring elements, a price and the mark beside it), because a price glued to the number before it is a wrong answer. A table's header words go in front of its values only when the table is plain enough for them to be right, because wrong header words state false facts and none state nothing; reading stops once an entry's limit is passed, so a page cannot cost more than the entry may hold.
- The agent reads the whole knowledge when it fits and otherwise the best passages even when no word tells them apart, because an agent that finds nothing about its own subject is worse than one that reads a little too much.
- The data can be put back as it was at a time, or the restore taken back by its bookmark, behind two steps, because the one Durable Object has no other way back from a mistake. A restore also lifts what was taken down since and brings back what was deleted since, so it is for mistakes, not for undoing one thing.
- A turn nobody has touched for a while is given up on, so a visitor who vanished cannot wedge a conversation.
- The public pages are complete HTML in each language, built from the same components the script then takes over, because a search engine, a link preview and a slow phone read them before any script runs. Each language has an address of its own; only an address that names none follows the browser.
- The embed script is told the address that answered it instead of reading it from its own tag, because a script that was redirected still sees the address it was first asked at, while its frame belongs where the redirect led. It is told the service's own address as well, because a page may keep it until the former address redirects, and the chat it opens there then speaks from the new one.
- At the former address the frame of an embedded button is answered, not redirected, because a website may allow scripts and frames from that address alone, and a copy of the script from before the move listens only to the address it came from.
- The mail binding is optional so the service runs locally; a sign-in code can be printed instead of mailed, only on a loopback address and only when asked for.
