# agent-server

## Purpose

The server Robota deploys: `@robota-sdk/agent-platform` composed with the Robota capabilities and configured entirely from the environment. It is a reference composition; a deployment with other needs composes the same packages itself instead of changing this app.

## Contract

- The standalone role serves the gateway, the console and an in-process executor; with a database path it keeps its data in SQLite, otherwise in memory.
- The executor role serves only the dispatch endpoint and reaches its data host through the internal token and data URL.
- On Cloudflare the Worker is the gateway and sweeps on a cron trigger, a SQLite-backed Durable Object is the data host, and the executor runs in containers that start on dispatch and sleep when idle for longer than a segment may run; there is more than one, and a dispatch one cannot take moves to another, so a deploy, which replaces them one at a time, leaves one taking runs. Their image holds only the executor and builds reproducibly, so a change outside the executor does not replace them. The container reaches the data host only through an outbound handler, with the executor token, so a compromised executor can claim and settle runs but read nothing else. The Worker serves over https only: it sends a read asked for over http there and refuses anything else, so a key or a password sent in the clear is never used. It answers on two hostnames by role: the API host serves machines with bearer credentials only and no console or sign-in, and the console host serves people with sign-in and management but not the key-based run API, so the session cookie never reaches the API.
- On Cloudflare an operator token can take the data object back to an earlier time, as a whole, which is all the runtime offers; because that undoes what everyone did since, it happens only once the environment and the time are repeated, and it answers with the way back.
- The hosted server lets its model service send a call only to the company the privacy policy names, asked to keep nothing of it, because a fallback would hand what people write to a company they were never told about.
- An agent run looks things up on the web only where the deployment names who searches, and on the hosted server only in projects an operator made, because a search costs money that units do not count and hands its words to companies that people who signed up were never told about. Only the query leaves for a search. A page is asked for over https, as an honest automated reader that does what the site's robots.txt says, and never at an address inside a network, wherever a redirect leads.
- A model call is given up when the model says nothing, not when its answer is long: answers are streamed, and a model silent from the start is asked once more, so a call nobody answers ends with the network's reason within about two minutes instead of holding a person. An answer that is coming in has about three minutes, because one that trickles without end holds a person as much as silence does; a run that makes several calls can take longer.
- Every secret (operator token, internal token, provider key, session secret, connection keyring) comes from the environment and is never logged, and on Cloudflare the Worker refuses to serve while a token, the session secret or the keyring is missing, naming which in its log, because without the session secret nobody signs in and without the keyring the deployment cannot keep a connection's secrets. An executor container reads its values only when it starts, so on Cloudflare one whose values have since changed is restarted, never while another drains, and only a digest of the values it started with is kept.

## Non-goals

- No rules of its own: every platform binding here only composes the packages, so another host composes the same pieces without forking this app.
