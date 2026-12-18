# agent-desk server

## Purpose

The server of Robota Desk: anyone makes an AI agent that answers for them from knowledge they give it, and shares it by link or embeds it. Every answer is a run on the hosted Robota platform, reached only through its public HTTP API with a project key, as any outside customer would. The service holds the people, their agents and what visitors say; the platform holds the model.

## Contract

- A visitor needs no account. What a visitor holds is an unguessable conversation id and turn id; an owner holds a session. Another owner's agent is indistinguishable from one that does not exist.
- Sign-in never reveals whether an address is known or limited: asking for a code answers the same for every well-formed address, with the name of the request, whether or not a mail goes out. A code belongs to its request and opens a session only together with it, so nobody can guess at a code that somebody else asked for or use it up; five wrong tries end a code. The code, the request and the requesting network, like a session token, are kept only as digests. A stranger can still use up the day's codes for an address (a few per network, more over all networks together), so the owner may have to wait for the next day to ask; a session that is already open is not affected.
- Every write comes from the service's own pages, and the page-facing headers keep the service from being framed or fed foreign script; the one exception is the embedded chat of a published agent, which any https site may frame.
- A visitor message is counted and its turn opened in one step. Refusal for a full conversation, a used-up day or a turn still open is decided there, so no two requests can both squeeze through.
- The page names each turn, so a message whose answer was lost can be sent again: the same turn comes back, nothing is counted twice, and its run is submitted only if that never happened.
- A turn is advanced by whoever reads it. A turn whose reader went away finishes correctly when it is read later, and two readers racing reach the same state.
- Nothing leaves for the owner without the visitor's decision, and a decision takes effect once: the first one wins, and a message is stored and announced at most once. A decision is acted on only while the run still waits for exactly it, so a late "send" for a run the platform gave up on stores and mails nothing.
- A visitor's words, the platform's own messages and every credential stay out of logs and out of what visitors see; only codes are logged.
- Deleting an account deletes everything the service holds that came from it, including what visitors said to its agents. The platform keeps its own copy of each run for as long as it keeps runs and offers no way to delete one, so what was said in a run stays there until the platform lets it go. Conversations go after a fixed time that the pages state; messages left for an owner stay until the owner deletes them, so a left message can outlive the conversation it came from.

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
- A new agent offers to pass messages on: handing a question to the owner when the agent does not know is half of what the service is for, and nothing leaves without the visitor's confirmation.
- A turn nobody has touched for a while is given up on, so a visitor who vanished cannot wedge a conversation.
- The public pages are complete HTML in each language, built from the same components the script then takes over, because a search engine, a link preview and a slow phone read them before any script runs. Each language has an address of its own; only an address that names none follows the browser.
- The mail binding is optional so the service runs locally; a sign-in code can be printed instead of mailed, only on a loopback address and only when asked for.
