# service-kit

## Purpose

What a small hosted service needs whatever it is about, so that a second service stands on the same parts instead of a copy of them: the secrets of signing people in by a mailed code and the cookie that holds a session, what keeps an HTTP service on https and counts who asks, a mail, cleaning the text people send and reading the text of a page, a client of the hosted platform's public API, and what the tests of such a service need.

## Contract

- A service built on the kit is an outside customer of the platform: the client speaks the public HTTP API with a project key and nothing else. A write is safe to repeat, so a failure of a moment is tried again once, and what still fails is told apart as the platform's refusal or as a platform that could not be reached.
- The results handed back to a run are kept under what the platform takes, and every call that was asked gets an answer, however much the results hold together.
- Codes, ids and tokens are unguessable and drawn without bias. Whatever a service stores or counts them, an address or a network by is a digest made with the service's own secret.
- A session cookie cannot be read by scripts and is bound to the host that set it. Each service names its own; only on a loopback address is it a plain one, because a browser drops a secure one there.
- Text from people is measured in characters as people count them and never cut inside one. What goes into html is escaped, and a header of a mail is one line.
- Reading a page costs a bounded amount of work however the page is built, and says when it stopped before the end.
- The stand-in platform refuses what the platform refuses, so a test that passes on it says something about the real one.

## Invariants

- Nothing here depends on another package at run time, and importing it does nothing, so a service's bundle holds only what the service uses.
- The main entry and the stand-in platform run wherever a Worker runs. What needs Node is an entry that a Worker's bundle fails on instead of taking in.
- No text, limit or rule here belongs to one product.

## Non-goals

- No pages and no texts for people: a service writes its own, in its own languages.
- Not a framework: a service takes the parts it needs and composes them itself.
- Not published, and no promise to anyone outside this repository.

## Design decisions

- The package is its source: there is no build, because the bundler, the typecheck, the test runner and Node each read it as it is, and a delivery that had to build it first would have one more way to fail.
- One package with entries for code and tests instead of one for each topic, because every part is small and what is not used drops out of a bundle.
- The client is plain `fetch` written from the platform's public contract, not the client of the hosting kit, because a service here stands for any customer and must not lean on what only this repository can see.
