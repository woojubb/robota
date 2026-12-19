# service-kit

## Purpose

What a small hosted service needs whatever it is about, so that a second service stands on the same parts instead of a copy of them: signing people in by a mailed code and holding their session, the frame of an HTTP API that is served over https only, building and serving its public pages, a mail and its sending, notifications to browsers, cleaning the text people send and reading the text of a page, telling a person's wall clock from the moment it means, the core of an object with a database of its own, a client of the hosted platform's public API, and what the tests and the delivery of such a service need.

## Contract

- A service built on the kit is an outside customer of the platform: the client speaks the public HTTP API with a project key and nothing else. A write is safe to repeat, so a failure of a moment is tried again once, and what still fails is told apart as the platform's refusal or as a platform that could not be reached. A refusal for a limit says which limit it was and when it starts over, as far as the platform said so.
- The results handed back to a run are kept under what the platform takes, and every call that was asked gets an answer, however much the results hold together.
- Codes, ids and tokens are unguessable and drawn without bias. Whatever a service stores or counts them, an address or a network by is a digest made with the service's own secret.
- A code belongs to the request that asked for it and opens a session only together with it, so nobody can guess at somebody else's code or use it up. What an address and a network may ask for is bounded, an address over all networks together too, and a code counts even when its recipient refused the mail. No answer tells whether an address is known.
- Signing in is one step: the account, the session and the used code happen together or not at all. What an account is, and what else happens when somebody signs in, is the service's own and runs inside that step.
- How long a session lasts, and whether using it starts that time again, is one choice of the service that the store and the cookie share. Whatever ends sessions says which ones, so a service can drop what hung on them.
- A service may do something of its own between a right code and the cookie. Only when that has succeeded is anybody signed in, or the session they came with ended; when it fails the next code starts over.
- A write is taken only from the service's own pages, unless its route names what stands in for that: a bearer token that the handler checks, or a token in the path, whose request then arrives without the body a stranger sent.
- A service names its own codes of refusal. An error nobody expected is answered as `unavailable` and logged by its kind, never by its message.
- A session cookie cannot be read by scripts and is bound to the host that set it. Each service names its own; only on a loopback address is it a plain one, because a browser drops a secure one there.
- Text from people is measured in code points and never cut inside one. What goes into html is escaped, and a header of a mail is one line.
- Of a mail that was handed over it is said what is known: taken, refused for good, to be tried again, or unknown. One that may have left is never called refused.
- What a service signs for one purpose is not taken for another, so a link in a mail proves only what it was made for.
- A public page is complete before any script runs, in every language of the service, and loads its own files only. What else a page may do, the service says.
- A notification can be read only by the browser it is for. It goes to the push service that browser chose, only at a public address over https, and is signed so that nobody else can send there in the service's name. A host with its own rules for what may leave it gets the request made and sends it itself; whether the address may be reached is then for that host to judge. That a push service took it never counts as somebody having seen it.
- A time of day is read by the clock of a zone that is always named. What repeats is counted in dates, so it keeps its time of day when the clocks change; a time the clocks skip still comes, and one they show twice counts once. Quiet hours end by the same clock.
- A change of an object is one transaction with a number of its own, and is taken back whole when it fails. What talks to the outside starts only once the change is written, and whoever waits for something newer learns of it then.
- An object has one alarm, set for the part that has to act first. A part that fails is asked again later and later, and never keeps the others from their time.
- The tables of a store are brought up step by step, each step once and whole. Code that is older than the tables refuses them instead of writing to them.
- Reading a page costs a bounded amount of work however the page is built, and says when it stopped before the end.
- A delivery takes one clean commit to one environment. It never takes the live store back to an older schema, changes nothing when what the service asks for first does not hold, and is over only when the new version answers and the service's own check of the live site has passed. A rehearsal goes the same way and delivers nothing.
- The stand-in platform refuses what the platform refuses, so a test that passes on it says something about the real one.

## Invariants

- Nothing here depends on another package at run time, and importing it does nothing, so a service's bundle holds only what the service uses. The web entry alone needs React, the one of the app: it holds what the pages of such services do alike, without a word for people and without a look, and the app hands it the storage it keeps something in.
- The main entry and the stand-in platform run wherever a Worker runs. What needs Node, for tests, a build or a delivery, is an entry that a Worker's bundle fails on instead of taking in.
- No text, limit or rule here belongs to one product.
- The rules of signing in are synchronous and no code, token or network reaches them, only digests, so inside a Durable Object each is one uninterrupted step.
- The tables of signing in, of an object's core and of the counts of a day belong to the store of each service that has them: changing them is a new schema version, with a migration, in every one.

## Non-goals

- No pages and no texts for people: a service draws and writes its own, in its own languages.
- Not a framework: a service takes the parts it needs and composes them itself.
- Not published, and no promise to anyone outside this repository.

## Design decisions

- The package is its source: there is no build, because the bundler, the typecheck and the test runner read it as it is, and a delivery that had to build it first would have one more way to fail. What Node itself runs, in a delivery or a bundler's configuration, is therefore plain JavaScript, and the bundler is handed in.
- One package with entries for code, tests and delivery instead of one for each topic, because every part is small and what is not used drops out of a bundle.
- The limits on codes are fixed here and not parameters, because they guard the same mailboxes and the same guessing whatever the service is about.
- The client is plain `fetch` written from the platform's public contract, not the client of the hosting kit, because a service here stands for any customer and must not lean on what only this repository can see.
