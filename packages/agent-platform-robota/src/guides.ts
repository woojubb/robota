/**
 * What the agent capabilities say about themselves to a person: the guide and the landing page parts
 * their `describe()` returns. A console renders them as they are and knows neither capability. In code,
 * `{{api}}` stands for the deployment's API address and `{{key}}` for a project key.
 */
export interface ICodeSample {
  title?: string;
  language: 'bash' | 'javascript' | 'python' | 'json';
  source: string;
}

/** Text is plain; a blank line starts a paragraph and backticks mark code. */
export interface ICapabilityGuide {
  title: string;
  intro: string;
  steps: { title: string; text: string; code?: ICodeSample[] }[];
}

/** What a landing page shows of a capability: one exchange, and what it takes off the reader's hands. */
export interface ICapabilityLanding {
  headline: string;
  lead: string;
  exchange: ICodeSample[];
  points: { title: string; text: string; code?: ICodeSample[] }[];
}

/** A run id is new each time, so the command can be pasted twice. */
const submit = (capability: string, input: string): ICodeSample => ({
  title: 'Submit',
  language: 'bash',
  source: `RUN="run-$(date +%s)"

curl -X PUT "{{api}}/v1/runs/$RUN" \\
  -H "Authorization: Bearer {{key}}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "capability": "${capability}",
    "request": { "input": "${input}" }
  }'`,
});

const READ: ICodeSample = {
  title: 'Read',
  language: 'bash',
  source: `curl "{{api}}/v1/runs/$RUN?wait=20" \\
  -H "Authorization: Bearer {{key}}"`,
};

const JAVASCRIPT_AGENT = `const api = '{{api}}';
const headers = {
  authorization: \`Bearer \${process.env.ROBOTA_API_KEY}\`,
  'content-type': 'application/json',
};

// What the agent reads about your tool, and the function that runs here.
const tools = [
  {
    name: 'find_order',
    description: 'Look up an order by its number.',
    parameters: {
      type: 'object',
      properties: { number: { type: 'string', description: 'Such as A-1001' } },
      required: ['number'],
    },
  },
];
const functions = {
  find_order: ({ number }) => ({ number, status: 'shipped', arrives: 'Thursday' }),
};

async function call(method, path, body) {
  const request = { method, headers, body: JSON.stringify(body) };
  const response = await fetch(api + path, request);
  const answer = await response.json();
  if (!response.ok) throw new Error(\`\${answer.error.code}: \${answer.error.message}\`);
  return answer;
}

async function runTool(asked) {
  try {
    const output = await functions[asked.name](asked.arguments);
    return { toolCallId: asked.id, output };
  } catch (error) {
    return { toolCallId: asked.id, output: String(error), isError: true };
  }
}

const path = \`/v1/runs/run-\${crypto.randomUUID()}\`;
const request = { input: 'Where is order A-1001?', tools };
let run = await call('PUT', path, { capability: 'agent.run@1', request });
while (['queued', 'running', 'requires_action'].includes(run.status)) {
  if (run.status === 'requires_action') {
    const toolResults = await Promise.all(run.action.request.toolCalls.map(runTool));
    const answer = { actionId: run.action.id, answer: { toolResults } };
    run = await call('POST', \`\${path}/answer\`, answer);
  } else {
    run = await call('GET', \`\${path}?wait=20\`);
  }
}
console.log(run.status === 'succeeded' ? run.result.output : run.error);`;

const PYTHON_AGENT = `import json, os, urllib.error, urllib.request, uuid

API = "{{api}}"
HEADERS = {
    "Authorization": f"Bearer {os.environ['ROBOTA_API_KEY']}",
    "Content-Type": "application/json",
    "User-Agent": "my-agent/1.0",
}

# What the agent reads about your tool, and the function that runs here.
TOOLS = [
    {
        "name": "find_order",
        "description": "Look up an order by its number.",
        "parameters": {
            "type": "object",
            "properties": {"number": {"type": "string", "description": "Such as A-1001"}},
            "required": ["number"],
        },
    }
]
FUNCTIONS = {
    "find_order": lambda args: {**args, "status": "shipped", "arrives": "Thursday"},
}

def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(API + path, data, HEADERS, method=method)
    try:
        with urllib.request.urlopen(request) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(error.read().decode())

def run_tool(asked):
    try:
        output = FUNCTIONS[asked["name"]](asked["arguments"])
        return {"toolCallId": asked["id"], "output": output}
    except Exception as error:
        return {"toolCallId": asked["id"], "output": repr(error), "isError": True}

path = f"/v1/runs/run-{uuid.uuid4()}"
request = {"input": "Where is order A-1001?", "tools": TOOLS}
run = call("PUT", path, {"capability": "agent.run@1", "request": request})
while run["status"] in ("queued", "running", "requires_action"):
    if run["status"] == "requires_action":
        results = [run_tool(asked) for asked in run["action"]["request"]["toolCalls"]]
        answer = {"actionId": run["action"]["id"], "answer": {"toolResults": results}}
        run = call("POST", path + "/answer", answer)
    else:
        run = call("GET", path + "?wait=20")
print(run["result"]["output"] if run["status"] == "succeeded" else run.get("error"))`;

export function agentRunGuide(bounds: {
  defaultModelCalls: number;
  maxModelCalls: number;
}): ICapabilityGuide {
  return {
    title: 'Run an agent',
    intro:
      'The model reads your question, calls tools, reads what they return and goes on until it answers. You can select a saved tool profile, give it your own functions, connect remote MCP servers or run without tools.',
    steps: [
      {
        title: 'Ask a question',
        text: 'Choose an id and put the question under it. The platform accepts the run and answers at once.\n\nThen read the run. `wait=20` holds the request until the run changes, for up to 20 seconds. Read again while `status` is `queued` or `running`.\n\n`output` is everything the agent wrote in the run, in order, also beside its tool calls; each text alone is a `message` step. When the last one reached `maxOutputTokens`, the result also has `"cut": true` and the text stops there.',
        code: [
          submit('agent.run@1', 'Name three uses for a paper clip.'),
          READ,
          {
            title: 'The finished run, shortened',
            language: 'json',
            source: `{
  "id": "run-1766102400",
  "status": "succeeded",
  "steps": [
    { "type": "message", "text": "Hold pages together, reset a router, mark a page." }
  ],
  "result": {
    "output": "Hold pages together, reset a router, mark a page.",
    "modelCalls": 1
  },
  "usage": {
    "units": 46,
    "detail": { "promptTokens": 33, "completionTokens": 13 },
    "status": "reported"
  }
}`,
          },
        ],
      },
      {
        title: 'Use a saved agent profile',
        text: 'Open Agent tools in your project, choose Add agent profile and name it `morning`. Enable City weather and Daily fortune and save. Select `morning` in the Playground or send its name as `agentProfile` with a new run. Each new run uses the settings saved in that project at submission. A waiting run keeps its selection. Revoking web access stops further lookups.\n\n`weather_forecast` covers today and tomorrow in supported Korean cities where the host offers forecasts. It uses the city area and reports the available hours in Korean time. Where the host offers observations, `weather_observation` reports measured conditions and the observation time. A missing observation is an error even if a forecast exists. `daily_fortune` generates a playful reading locally using the profile time zone (default `Asia/Seoul`). For web tools, follow “Check web access before a run” to review provider charges and enable the project.\n\nUse a profile on its own without `builtins` or `web`. You can still supply your own functions under distinct names. Built-in tools run on the server and need no tool results from your program.',
        code: [
          {
            title: 'Request body for a saved profile',
            language: 'json',
            source: `{
  "capability": "agent.run@1",
  "request": {
    "agentProfile": "morning",
    "input": "Will it rain in Seoul today? Add a playful daily fortune."
  }
}`,
          },
        ],
      },
      {
        title: 'Give the agent your tool',
        text: 'A tool is a name, a description and a JSON Schema for its arguments. The function itself stays in your program. When the agent wants it, the run stops as `requires_action` and lists the calls; your program runs them and posts one result for each, and the agent goes on. The arguments you get fit your schema, because a call that does not is answered on the platform and the agent puts it right.\n\nThis is a whole program. Save it, set `ROBOTA_API_KEY` to a project key, and run it with `node agent.mjs` (Node 22) or `python3 agent.py`. Then replace `find_order` with a function of yours.',
        code: [
          { title: 'agent.mjs', language: 'javascript', source: JAVASCRIPT_AGENT },
          { title: 'agent.py', language: 'python', source: PYTHON_AGENT },
        ],
      },
      {
        title: 'Continue the conversation',
        text: 'Name a run that succeeded as `previousRunId` and the new run starts from its conversation. Keep one id for each conversation: the last run in it.\n\nThe messages carry over. `instructions`, `agentProfile`, `tools` and `connections` belong to one run, so send them again when the next one needs them.',
        code: [
          {
            title: 'A follow-up question',
            language: 'bash',
            source: `curl -X PUT "{{api}}/v1/runs/$RUN-next" \\
  -H "Authorization: Bearer {{key}}" \\
  -H "Content-Type: application/json" \\
  -d @- <<JSON
{
  "capability": "agent.run@1",
  "previousRunId": "$RUN",
  "request": { "input": "Which of them would you do first?" }
}
JSON`,
          },
        ],
      },
      {
        title: 'Connect an MCP server',
        text: 'In the project, open Connections and add the server under a name, such as `catalog`, with its address and credential. A run that lists the name in `connections` can use its tools. The platform calls them itself, so your program does nothing for them, and the credential never appears in a request.\n\nA call that may destroy something waits for you first. The run stops as `requires_action` with a call that carries a `server`; answer it with a decision instead of an output. The connection sets which calls wait.',
        code: [
          {
            title: 'A run that may use the server',
            language: 'json',
            source: `{
  "capability": "agent.run@1",
  "request": {
    "input": "Remove the discontinued items from the catalog.",
    "connections": ["catalog"]
  }
}`,
          },
          {
            title: 'What the waiting run asks',
            language: 'json',
            source: `{
  "toolCalls": [
    {
      "id": "call_2",
      "name": "catalog__delete_item",
      "arguments": { "sku": "B-204" },
      "server": "catalog"
    }
  ]
}`,
          },
          {
            title: 'Your decision, posted to /answer',
            language: 'json',
            source: `{
  "actionId": "the id of the action",
  "answer": {
    "toolResults": [
      { "toolCallId": "call_2", "approve": false, "reason": "Ask a person first." }
    ]
  }
}`,
          },
        ],
      },
      {
        title: 'Limits, failures and safe retries',
        text: `Repeat a request that timed out exactly as it was, with the same id. The same id and body return the run that already exists, so the work is not done twice. Use a new id when you want it done again.

\`quota_exceeded\` on submission means nothing was started. Check \`error.reason\`, wait for active work to finish or for the daily allowance to reset at \`error.resetsAt\`, then resend the saved request. This holds for an answer too: the run keeps waiting until the \`expiresAt\` of its action. Runs you start are counted by the day as well, also those that fail.

A model call counts also when it does not finish. Cancelled, it counts its prompt and the most it could have written; lost on the way, its prompt. Such units are an estimate, which \`usage.detail.estimatedUnits\` names.

A run that ends as \`failed\` names the cause in \`error.reason\`. \`agent.run/model-overloaded\`, \`agent.run/model-rate-limit\`, \`agent.run/model-service-unavailable\` and \`agent.run/model-network\` pass with time, so start again with a new id. \`agent.run/mcp-unavailable\` means a server you named did not answer. \`agent.run/unit-limit\` means the next model call would have used more than what was left of a daily limit when the run started or was last answered, so it was not made. The steps show the work so far, and \`usage\` what it used. Start a new run after 00:00 UTC, or give the agent less to read. \`agent.run/output-limit\` means the model reached \`maxOutputTokens\` before it wrote any of its answer. What it thinks before it answers counts against that too, so allow 2,000 or more.

An agent makes at most \`maxModelCalls\` model calls, ${bounds.defaultModelCalls} unless you set it and ${bounds.maxModelCalls} at most. The last one is made without tools, so the agent answers with what it has.`,
        code: [
          {
            title: 'A failed run, shortened',
            language: 'json',
            source: `{
  "status": "failed",
  "error": {
    "code": "failed",
    "message": "The model call failed",
    "reason": "agent.run/model-overloaded"
  },
  "usage": { "units": 212, "status": "reported" }
}`,
          },
        ],
      },
      {
        title: 'Check web access before a run',
        text: `In Agent tools, add a profile named \`research\`. Choose Web search and Read pages. On hosts that offer it, Read-only browser requires Read pages. To enable these tools, select “Allow web access for this project” and save. All project keys can now request those tools directly. Search providers receive queries and public sites receive requests. The shared service pays provider charges. A lookup may require several provider attempts. Leave consent off to keep web access disabled.

From your backend, use the run’s project key to read \`GET /v1/project/capabilities\`. Find \`agent.run@1\` in \`capabilities\` and check \`access.web\`. Read \`allowed\` on \`search\`, \`readPage\` and \`browser\` separately. One saved profile must allow the full request. Use \`agentProfile\` to select it by name or request \`web\` directly. Direct requests use the first matching profile by name. Set an unused bound to zero. Request browser views explicitly with \`web.browser\` when using \`web\`.

For member projects, one run can perform one search and read two public pages, including browser views and work after a pause. Check \`defaultPerRun\` and \`maxPerRun\` for your project and \`GET /v1/usage\` for quotas. Put a short public search phrase or a public HTTPS link in the current input. Keep personal data and credentials out of it. Use source links from tool result steps.

Check \`usage.detail\` for search costs and counts. \`webLookupSearches\` counts web lookups and \`webBrowserPages\` counts browser views. \`webChargeMicroUsd\` reports known search charges in millionths of a dollar. \`webUnstatedCharges\` counts calls with unknown charges. The total charge already includes reported search costs. An unreported charge is unknown. To revoke access, clear consent on all relevant profiles and save. A run that loses its selected permission stops with \`agent.run/web-revoked\`.

For HTTP 403, check \`error.reason\`. A missing grant or an operator-only tool gives \`project_restricted\`. A disabled tool gives \`deployment_disabled\`. If the executor is unavailable, discovery reports \`capability_unavailable\` as a reason. A submission then returns HTTP 503 with that value in \`error.code\`. Treat \`not_reported\` or missing access data as unconfirmed. On HTTP 400, check the request and per-run bounds. On HTTP 429, check the quota and reset time.

If hosted lookup is unavailable, omit \`web\`. Follow “Give the agent your tool” and replace \`find_order\` with a function such as \`search_catalog\` in \`request.tools\`. Validate queries before sending them anywhere. Return source URLs with the tool output. An approved MCP connection can also provide tools.`,
        code: [
          {
            title: 'Check web access',
            language: 'bash',
            source: `curl "{{api}}/v1/project/capabilities" \\
  -H "Authorization: Bearer {{key}}"`,
          },
          {
            title: 'Request body for one web search',
            language: 'json',
            source: `{
  "capability": "agent.run@1",
  "request": {
    "input": "Search for 'ocean news' and cite the sources.",
    "web": { "searches": 1, "pages": 2 }
  }
}`,
          },
        ],
      },
      {
        title: 'Decide and resume each call',
        text: 'For writes, check the signed-in user, project, target and version. Your app can ask, refuse or use an explicit automatic choice within its permissions. Tool arguments grant no authority. Bind the decision to that run, action, call and exact operation. Check again before acting. Stop if the run was cancelled or the action changed or expired.\n\nIn this example the app completed return `a` and the customer declined return `b`. Only call `c` has a `server`, so Console executes it after approval. The app chooses the error labels. Keep private preferences and tickets in your app.\n\nSave an operation key before an external write. If its outcome is unknown, look it up by key and wait. Save each confirmed result and post one complete answer. If delivery remains uncertain, read the run again. Resend the saved batch only for that same pending action with any outstanding permission still valid. Run the local example from a checkout with dependencies installed.',
        code: [
          {
            title: 'Saved answer for a mixed action',
            language: 'json',
            source: `{
  "actionId": "act_returns",
  "answer": {
    "toolResults": [
      { "toolCallId": "a", "output": { "returnId": "R4" } },
      { "toolCallId": "b", "output": { "status": "declined" }, "isError": true },
      { "toolCallId": "c", "approve": true }
    ]
  }
}`,
          },
          {
            title: 'Run the approval and recovery examples locally',
            language: 'bash',
            source:
              'pnpm --filter ./packages/agent-platform-robota exec vitest run application-tools',
          },
        ],
      },
    ],
  };
}

export const AGENT_RUN_LANDING: ICapabilityLanding = {
  headline: 'Run AI agents behind one HTTP API',
  lead: 'Send a question and describe your tools. The platform calls the model, stops when it needs one of your functions, goes on with what you return, and keeps the conversation.',
  exchange: [
    {
      title: 'You send',
      language: 'bash',
      source: `curl -X PUT {{api}}/v1/runs/run-0001 \\
  -H "Authorization: Bearer {{key}}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "capability": "agent.run@1",
    "request": {
      "input": "Name three uses for a paper clip."
    }
  }'`,
    },
    {
      title: 'You read',
      language: 'json',
      source: `{
  "id": "run-0001",
  "status": "succeeded",
  "result": {
    "output": "Hold pages, reset a router, mark a spot.",
    "modelCalls": 1
  },
  "usage": { "units": 46, "status": "reported" }
}`,
    },
  ],
  points: [
    {
      title: 'The agent loop, with your tools',
      text: 'Describe a function with a JSON Schema. When the agent wants it, the run stops and gives you the name and the arguments. You run it where your data is and post what it returned. While it waits, the run holds nothing and costs nothing.',
      code: [
        {
          title: 'The run asks',
          language: 'json',
          source: `{
  "status": "requires_action",
  "action": {
    "id": "act_1",
    "request": {
      "toolCalls": [
        {
          "id": "call_1",
          "name": "find_order",
          "arguments": { "number": "A-1001" }
        }
      ]
    }
  }
}`,
        },
        {
          title: 'You answer',
          language: 'json',
          source: `{
  "actionId": "act_1",
  "answer": {
    "toolResults": [
      {
        "toolCallId": "call_1",
        "output": {
          "status": "shipped",
          "arrives": "Thursday"
        }
      }
    ]
  }
}`,
        },
      ],
    },
    {
      title: 'Conversations that continue',
      text: 'Name an earlier run and the new one starts from its conversation. You store one id, not a transcript.',
      code: [
        {
          title: 'The next question',
          language: 'json',
          source: `{
  "capability": "agent.run@1",
  "previousRunId": "run-0001",
  "request": {
    "input": "Which of them would you do first?"
  }
}`,
        },
      ],
    },
    {
      title: 'MCP servers, with approval',
      text: 'Define a server once in the project. Its credential is sealed and never shown again, and runs refer to the server by name. The platform calls its tools for you, and a call that may destroy something waits for your decision.',
      code: [
        {
          title: 'A run that may use it',
          language: 'json',
          source: `{
  "capability": "agent.run@1",
  "request": {
    "input": "Remove the discontinued items.",
    "connections": ["catalog"]
  }
}`,
        },
        {
          title: 'Your decision on one call',
          language: 'json',
          source: `{
  "toolCallId": "call_2",
  "approve": false,
  "reason": "Ask a person first."
}`,
        },
      ],
    },
  ],
};

export const AGENT_TURN_GUIDE: ICapabilityGuide = {
  title: 'Ask a model once',
  intro:
    'One question, one answer: no tools and no conversation to continue. It fits a summary, a rewrite or a classification. For anything that needs your data while it works, run an agent.',
  steps: [
    {
      title: 'Ask and read',
      text: 'Submit the text under an id you choose, then read the run until `status` is `succeeded`, `failed` or `cancelled`. Put the task in `instructions` and the material in `input` when they come from different places.',
      code: [
        submit('agent.turn@1', 'Say hello in one sentence.'),
        READ,
        {
          title: 'The finished run, shortened',
          language: 'json',
          source: `{
  "status": "succeeded",
  "result": { "output": "Hello, it is good to meet you." },
  "usage": { "units": 21, "status": "reported" }
}`,
        },
      ],
    },
    {
      title: 'Failures and retries',
      text: 'Repeat a request that timed out with the same id and body: it returns the run that already exists. A run that ends as `failed` names the cause in `error.reason`; start again with a new id. `agent.turn/unit-limit` means the text alone would use more than what is left of a daily limit: send less, or wait for 00:00 UTC. `agent.turn/output-limit` means the model reached `maxOutputTokens` before it wrote any of its answer. What it thinks before it answers counts against that too, so allow 2,000 or more.\n\nWhen the answer reached `maxOutputTokens`, the result also has `"cut": true` and `output` stops there.',
    },
  ],
};
