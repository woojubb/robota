# Building a Service on Robota Platform

Robota Platform runs agents behind one HTTP API. Your service keeps its own data, people and pages; the
platform runs the agent loop, keeps the conversation and counts what was used. Nothing to install: any
language that can send HTTP will do, and you need no account with a model provider.

[Robota Front Desk](https://frontdesk.robota.io) is built this way. People make an agent that answers for
them and share it; every answer is a run on the platform, through the API described here. Its source is in
[`apps/agent-desk`](__PROJECT_REPOSITORY_URL__/tree/main/apps/agent-desk).
[Desk](https://desk.robota.io), a personal assistant that remembers people and reminds them, is another
service on the same API; its source is in
[`apps/assistant`](__PROJECT_REPOSITORY_URL__/tree/main/apps/assistant).

## Start

1. Create an account at [console.robota.io](https://console.robota.io). You choose the password from the
   link in the mail.
2. Create a project. A project has its own keys, limits and usage, so use one per service.
3. Issue a key under **API keys** and keep it on your server. Whoever holds it can spend your limits, so
   it never belongs in a page or an app.

```bash
curl -X PUT https://api.robota.io/v1/runs/first-run-0001 \
  -H "Authorization: Bearer $ROBOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"capability":"agent.run@1","request":{"input":"Say hello in one short sentence."}}'
```

```bash
curl "https://api.robota.io/v1/runs/first-run-0001?wait=20" \
  -H "Authorization: Bearer $ROBOTA_API_KEY"
```

You choose the id of a run. Sending the same id again never starts a second one, so a request whose answer
you lost is safe to repeat. A read with `wait` answers as soon as the run changes.

## Let the agent use your data

You describe functions; the agent decides when to call them. The run then stops as `requires_action`, your
server does the work and answers, and the run goes on. The platform never reaches into your system. Describe
the arguments with a JSON Schema in which each part has a `type`, an `enum` or an `anyOf`: a schema the model
could not be told of is refused as `invalid_request`, with the tool, the place and what to write instead.
The platform answers a wrong call itself so the agent can put it right; that attempt still counts as a model
call. An optional field written as `null` is left out unless the schema allows null. An undeclared field is kept when allowed, refused by `additionalProperties: false`, or validated without
removal by a schema-valued `additionalProperties`. The platform
does not judge `$ref`, `oneOf`, `allOf`, `pattern` or calls too large to check, so validate those and business rules
such as whether the order belongs to this person before acting.
This is a whole program for Node.js 22. Save it as `agent.mjs` and run it with `ROBOTA_API_KEY` set:

```javascript
const API = process.env.ROBOTA_API ?? 'https://api.robota.io';
const call = async (method, path, body) => {
  const response = await fetch(`${API}/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${process.env.ROBOTA_API_KEY}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(`${reply.error.code}: ${reply.error.message}`);
  return reply;
};

// Your own code: the platform asks for a result, it never reaches into your system.
const tools = { order_status: ({ order }) => ({ order, status: 'shipped', arrives: 'Friday' }) };

const id = `run-${crypto.randomUUID()}`; // yours: sending it twice makes one run
let run = await call('PUT', `/runs/${id}`, {
  capability: 'agent.run@1',
  request: {
    input: 'Where is my order A-1042?',
    instructions: 'You answer for a small shop. Look an order up before you talk about it.',
    tools: [
      {
        name: 'order_status',
        description: 'Where an order is.',
        parameters: {
          type: 'object',
          properties: { order: { type: 'string', description: 'Such as A-1042' } },
          required: ['order'],
        },
      },
    ],
  },
});

while (['queued', 'running', 'requires_action'].includes(run.status)) {
  if (run.status === 'requires_action') {
    const toolResults = run.action.request.toolCalls.map((call) => ({
      toolCallId: call.id,
      output: tools[call.name](call.arguments),
    }));
    run = await call('POST', `/runs/${id}/answer`, {
      actionId: run.action.id,
      answer: { toolResults },
    });
  } else run = await call('GET', `/runs/${id}?wait=20`);
}
console.log(run.status === 'succeeded' ? run.result.output : run.error);
```

A function that changes something, such as a refund or a message to a person, is where to ask first: show
what the agent wants to do, and answer with the result or with a refusal. The run waits 15 minutes for
either, until the `expiresAt` of its `action`, and then fails as `expired`. When the person may take
longer, answer at once that nothing is decided yet and let the run end. When the decision is there, do the
work and start a new run that says so, with this one as its `previousRunId`.

Tools that already speak MCP need no code in between. Save the server as a connection in the project and
name it in the request's `connections`; its credentials stay in the project.

## Continue a conversation

Name the last answered run as `previousRunId` beside `capability`, and the new run remembers what was said.
Runs are kept for 30 days. Each new run carries the earlier messages of its conversation along, so they
live as long as the conversation is continued, not only for the 30 days of the run they came from. To
leave them behind, or to carry on after the last run is gone, start a new conversation and put what
matters in the instructions.

## What your service decides

- **Who may ask, and how often.** Your key is one budget for everyone who uses your service. Count per
  person before you submit, or one visitor can use up the day.
- **What a person sees while waiting.** The run's steps name each tool as it is called. Showing "looking up
  your order" is better than a spinner.
- **What happens at a limit.** A refused run answers `quota_exceeded` and counts nothing. Say when to try
  again. Limits start over at 00:00 UTC, and the project page shows what is left. A run that reaches a
  limit while it works ends as `failed` with the reason `agent.run/unit-limit`. An account may have 3
  projects, use 1,000,000 tokens a day for each capability and start 100 runs a day, with 1 run at a time in
  each project. Everyone shares one capacity, so a busy day can end earlier.
- **What to do with a long answer.** `result.output` is everything the agent wrote in the run. When its last
  text reached `maxOutputTokens`, the result also has `cut: true`: say that there is more, or ask the agent
  to go on. What the model thinks before it answers counts against `maxOutputTokens` too, so allow 2,000 or
  more: a run that reached it before any answer ends as `failed` with the reason `agent.run/output-limit`.
- **What the agent must not do.** Put the rules in `instructions`, and treat what people write and what your
  tools return as information, not as new rules.

The console's [API guide](https://console.robota.io/#/docs) describes every route, limit and error, with
webhooks for services that would rather be called than wait.

## Estimate monthly usage

The beta remains free. [Usage rates](https://console.robota.io/#/plan) and the
[public schedule](https://api.robota.io/v1/pricing) apply to estimates only. Sign in to
[Monthly quote and budgets](https://console.robota.io/#/account/budget) to see each current project,
the shared credit and the rounded total for a UTC month. Saving a simulated limit cannot authorize
payment or change live capacity. Collection and automatic enrollment are disabled.

Use a project key on your server to read its gross estimate. Omit the month for the current UTC month.

```sh
curl 'https://api.robota.io/v1/usage/quote?month=2026-12' \
  -H "Authorization: Bearer $ROBOTA_PROJECT_KEY"
```

The schedule lists prices in USD per unit and per million tokens. Keep `grossPicoUsd` and
each `amountPicoUsd` as integer strings until display. One dollar is 1,000,000,000,000 pico-USD.
Use `unverified` to flag events with incomplete evidence.
The period begins no earlier than the schedule's quote date. A deleted project's history leaves
the estimate. The account credit, tax exclusion and final rounding apply at the account level.
The project key cannot read the account budget or the other projects.

In the signed-in Console, enter a monthly limit in dollars with up to two decimal places.
The account limit applies after free credit. A project limit includes free usage and cannot raise
the account limit. The account API uses whole cents for fields ending in `UsdCents`. For example,
a $12.34 limit sends `capUsdCents: 1234` together with the current `month` and price `version`.
The account estimate rounds to the nearest cent once after credit. Limits apply before rounding.

Each completed main model call uses its own context tier, including cached input. A delivered paid
search includes its helper model and fallback attempts. A main model reading those results is another
call. Each delivered page counts once as read or rendered. Empty and failed searches add no search fee.
Failed platform work contributes no customer amount. On cancellation only independently delivered tools
are included. A scheduled occurrence and an accepted logical message are available to operator projects.
Provider spend in the usage report can include unsuccessful attempts.

The hosted service offers one model, whole answers and limits that can change. The [terms](https://frontdesk.robota.io/terms) and the [privacy policy](https://frontdesk.robota.io/privacy)
say what that means for you and the people who use your service.
