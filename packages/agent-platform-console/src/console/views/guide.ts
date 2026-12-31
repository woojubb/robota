/** The API guide: the contract every capability shares, then what each capability says of itself. */
import { codeBlock, codeBlocks, inline, passage, prose } from '../code.js';
import {
  KEY_PLACEHOLDER,
  firstCommand,
  boundsOf,
  guideOf,
  modelsOf,
  slugOf,
  submitCommand,
} from '../description.js';
import { runDiagram } from '../diagram.js';
import { el, facts, link, table } from '../dom.js';
import { ANSWER_TIMEOUT_MS, MAX_RESOURCE_DAYS } from '@robota-sdk/agent-platform/client';
import { REQUEST_ERRORS, RUN_ERRORS, minutes } from '../format.js';
import {
  WEBHOOK_CHECK_JAVASCRIPT,
  WEBHOOK_CHECK_PYTHON,
  usageBody,
  webhookBody,
} from '../samples.js';
import { apiUrl, state } from '../state.js';

interface ISection {
  id: string;
  title: string;
  content: (Node | null)[];
  parts?: ISection[];
}

const words = (text: string): HTMLElement => el('p', {}, ...inline(text));

function sharedSections(): ISection[] {
  const first = state.capabilities[0];
  const capability = first?.id ?? 'capability@1';
  const guided = state.capabilities.find((entry) => guideOf(entry));
  const starter = guided ?? first;
  return [
    {
      id: 'runs',
      title: 'What a run is',
      content: [
        words(
          'Everything here is a run: one piece of work of one capability, under an id you choose. You submit it, it works on its own, and you read it when you want to know.',
        ),
        runDiagram(),
        words(
          'A run may stop to ask you for something, such as the result of one of your tools. Its `status` is then `requires_action` and its `action` says what it needs. Post an answer to `/v1/runs/{id}/answer` and it goes on. While it waits, it does not count as one of your runs at a time.',
        ),
        words(
          `It waits ${minutes(ANSWER_TIMEOUT_MS)} for the answer, until the \`expiresAt\` of its \`action\`, and then fails as \`expired\`. When a person has to approve something and may take longer, do not let the run wait for them. Answer at once that nothing is decided yet, so the run can end, and start a new run when the decision is there. Where the capability continues runs, name the first one as \`previousRunId\` and the new one knows what was asked.`,
        ),
        words(
          'Stopping a run still counts what it used. Check that it belongs to your request before you stop it.',
        ),
        guided
          ? el(
              'p',
              {},
              'In a hurry? ',
              link(
                `#/docs/${slugOf(guided.id)}`,
                `Go to ${guideOf(guided)?.title ?? ''}`,
                'text-link',
              ),
              ' and copy the first command.',
            )
          : null,
      ],
    },
    {
      id: 'authentication',
      title: 'Authentication',
      content: [
        words(
          `Your server calls \`${apiUrl}\` with a project key in the \`Authorization\` header. Issue a key in the project, under API keys. It is shown once. Keep it on your server: whoever holds it can spend the project's allowance.`,
        ),
        codeBlock({
          language: 'bash',
          title: 'Put the key in your shell once',
          source: `export ${KEY_PLACEHOLDER.slice(1)}="your project key"

curl "{{api}}/v1/project/capabilities" \\
  -H "Authorization: Bearer {{key}}"`,
        }),
        words(
          'The commands in this guide read it from there. A project can have several keys, so you can replace one without a gap: issue the new one, switch over, revoke the old one.',
        ),
      ],
    },
    {
      id: 'ids',
      title: 'Run ids and retries',
      content: [
        words(
          'You choose the id: 8 to 64 letters, digits, `-` or `_`. A random one works, and so does one you can work out again, such as the id of the job that needs the run.',
        ),
        words(
          'Save the project, id and original JSON before the first PUT. If the reply is lost, repeat that request while the run is kept. A retry can match after the capability fills in defaults. Retiring the id checks the original fields, including which ones you omitted. JSON object key order does not matter.',
        ),
        link('#/docs/v1-recovery', 'Recover and clean up a run with HTTP v1', 'text-link'),
        words(
          'This command makes a new id and keeps it in `RUN`, where the commands after it find it.',
        ),
        codeBlock({
          title: 'Submit a run',
          language: 'bash',
          source: starter ? firstCommand(starter) : submitCommand({ capability, request: {} }),
        }),
      ],
    },
    {
      id: 'waiting',
      title: 'Waiting for the result',
      content: [
        words(
          'Add `?wait=20` to a read and it is held until the run changes, for up to that many seconds (25 at most). A change is a new step, a question for you, or the end. Read again while `status` is `queued` or `running`.',
        ),
        codeBlock({
          title: 'Read a run',
          language: 'bash',
          source: `curl "{{api}}/v1/runs/$RUN?wait=20" \\
  -H "Authorization: Bearer {{key}}"`,
        }),
        words(
          '`steps` is the public record of the work so far, in order, so you can show progress. `result` appears when the run succeeds, `error` when it fails. To be told instead of asking, use a webhook.',
        ),
      ],
    },
    {
      id: 'v1-recovery',
      title: 'Recover and clean up a run with HTTP v1',
      content: [
        words(
          'Use the same project key scope throughout. Each path below starts at `/v1/runs/{id}`. If a PUT or retirement returns `run_conflict`, stop. Never cancel or delete the run under that id.',
        ),
        table(
          ['Request', 'Send', 'Next step'],
          [
            ['PUT', 'Saved submission', '202 starts a run. A matching retry returns 200.'],
            ['GET ?wait=20', 'No body', 'Read steps for progress. Check status and action.id.'],
            [
              'POST /answer',
              '{ "actionId": id, "answer": value }',
              'If the reply is lost, read again. Resend the saved answer only for the same pending action.',
            ],
            [
              'POST /retire',
              '{ "submission": original }',
              'Repeat with the same proof after a lost reply. If present is false, the id is protected and there is nothing to remove.',
            ],
            [
              'POST /cancel',
              'No body',
              'Only after retirement confirms present is true, if you want to stop. Read until the run ends.',
            ],
            [
              'DELETE',
              'No body',
              'After retirement and saving the terminal result, repeat until stopping is zero.',
            ],
          ],
          'Run requests under /v1/runs/{id}',
        ),
        words(
          'Retirement permanently blocks delayed submissions, even after deletion. DELETE alone allows reuse. Keep cleanup pending until retirement is confirmed.',
        ),
        words(
          'Save each effect and its result together before answering. For an external operation, save its unique key first. After a restart, replay the saved result or check the operation by key. If the outcome is unknown, pause for reconciliation.',
        ),
        words(
          'Run the local recovery examples from a checkout with dependencies installed. They need no project key.',
        ),
        codeBlock({
          title: 'HTTP v1 recovery examples',
          language: 'bash',
          source:
            'pnpm --filter ./packages/agent-platform exec vitest run src/__tests__/v1-recovery.test.ts src/caller/__tests__/caller.test.ts',
        }),
      ],
    },
    {
      id: 'limits',
      title: 'Limits and usage',
      content: [
        words(
          'For `quota_exceeded`, check `error.reason`. A daily allowance starts over at `error.resetsAt`. For `project-runs` or `deployment-runs`, wait for active work to finish. Retry an answer only while its action is still waiting.',
        ),
        words(
          'Retired ids take permanent space. Track unique retirements and ask your operator about capacity before you run out. For `project-retired-ids` or `service-retired-ids`, keep the original request, leave cleanup pending and contact the operator to increase capacity. These limits never reset at midnight.',
        ),
        words(
          'A run that reaches its allowance ends as `failed` and says why in `error.reason`. Check `usage` even after failure or cancellation. A status of `unknown` means some or all of the measurement was unavailable. The run may still report a quantity or an estimate.',
        ),
        words(
          'Your account may have limits of its own over all its projects, on what it uses and on how many runs it starts in a day, and the capacity every account shares can run out. `account` says what yours used and started today, and `sharedUsedUp` names the capabilities nobody can run until 00:00 UTC. What a project has left is the least of all of these.',
        ),
        codeBlock({ title: 'GET /v1/usage', language: 'json', source: usageBody(capability) }),
      ],
    },
    {
      id: 'resources',
      title: 'Usage by service',
      content: [
        words(
          `Open Usage in a project or call \`GET /v1/usage/resources\` with its key. Include both \`from\` and \`to\` as UTC dates, up to ${MAX_RESOURCE_DAYS} days inclusive. Start with all services. Use exact \`service\` and \`action\` values from the returned rows to narrow the report.`,
        ),
        codeBlock({
          title: 'Project usage for a month',
          language: 'bash',
          source: `curl "{{api}}/v1/usage/resources?from=2026-12-01&to=2026-12-31" \\
  -H "Authorization: Bearer {{key}}"`,
        }),
        words(
          'The Console uses `GET /v1/projects/{projectId}/usage/resources` with your account and the same filters. The report counts a run on its UTC finish date. The daily allowance can count parts of a long run on different days.',
        ),
        words(
          'Compare `quantity` only within the same service, action and unit. Check `source` and `outcome` separately. Platform rows describe finished runs. Application rows count logical operations on the UTC date the application observed them. Retrying the same observation adds nothing. An accepted message has no guarantee of delivery. Older records may lack a breakdown, and unreported activity produces no rows.',
        ),
        words(
          'Where `GET /v1/pricing` returns a schedule, use your project key with `GET /v1/usage/quote?month=YYYY-MM` for a gross estimate. The default month is the current UTC month. The schedule lists USD per unit and per million tokens. Keep `grossPicoUsd` and each `amountPicoUsd` as integer strings until display. One dollar is 1,000,000,000,000 pico-USD. Check `unverified` for missing evidence.',
        ),
        words(
          'The signed-in Console uses `GET /v1/account/statement` with the same optional month. The account shares one free credit across current projects and rounds the total to cents once after credit. `PUT /v1/account/budget` takes the current `month`, `version` and an integer `capUsdCents`. For $12.34 send `1234`. Add `projectId` for a narrower gross limit or `recurring: true` to repeat the account limit. Saving a simulation never authorizes collection.',
        ),
        words(
          'The total `costMicroUsd` already includes the known costs for this selection. Divide by 1,000,000 for USD. A row without this field has no separate cost. A value of `null` means unavailable, while `0` is a reported zero. If `costIncomplete` or `quantityIncomplete` is true, only the known part is shown. Provider costs do not set the price of your plan.',
        ),
      ],
    },
    {
      id: 'errors',
      title: 'Errors',
      content: [
        words(
          'A refused request answers with a code to branch on and a message to read: `{ "error": { "code", "message" } }`.',
        ),
        table(
          ['Code', 'Status', 'Meaning', 'What to do'],
          Object.entries(REQUEST_ERRORS).map(([code, [status, meaning, next]]) => [
            el('code', {}, code),
            String(status),
            meaning,
            next,
          ]),
          'Why a request is refused',
        ),
        words(
          'A run that was accepted and then failed is not a refused request. It answers 200 with `status` `failed` and says why in `error.code`, and often more precisely in `error.reason`.',
        ),
        table(
          ['Code', 'Meaning', 'What to do'],
          Object.entries(RUN_ERRORS).map(([code, [meaning, next]]) => [
            el('code', {}, code),
            meaning,
            next,
          ]),
          'Why a run failed',
        ),
      ],
    },
    {
      id: 'webhooks',
      title: 'Webhooks',
      content: [
        words(
          'Give the project an https address under Webhook, and the platform posts its run events there: by default `run.waiting` and `run.finished`. An event names the run and its status, not its result; read the run for that.',
        ),
        codeBlock({
          title: 'What your server receives',
          language: 'json',
          source: webhookBody(capability),
        }),
        words(
          'Events arrive at least once and in order. Keep the last `seq` you handled and skip what is not above it. Answer with a 2xx status within 10 seconds; anything else is sent again, with growing pauses.',
        ),
        words(
          'Each request is signed in the `robota-signature` header with the secret you saw when you saved the webhook. Check it before you trust the body, and check the text exactly as it arrived.',
        ),
        ...codeBlocks([
          { title: 'verify.mjs', language: 'javascript', source: WEBHOOK_CHECK_JAVASCRIPT },
          { title: 'verify.py', language: 'python', source: WEBHOOK_CHECK_PYTHON },
        ]),
      ],
    },
  ];
}

function capabilitySections(): ISection[] {
  return state.capabilities.flatMap((capability) => {
    const guide = guideOf(capability);
    if (!guide) return [];
    const id = slugOf(capability.id);
    const bounds = boundsOf(capability);
    const models = modelsOf(capability);
    return [
      {
        id,
        title: guide.title,
        content: [
          el(
            'p',
            { class: 'muted' },
            el('code', {}, capability.id),
            ` counts in ${capability.unit}s`,
            capability.available ? '' : ' and is not available right now',
          ),
          ...prose(guide.intro),
        ],
        parts: [
          ...guide.steps.map((step, index) => ({
            id: `${id}-${index + 1}`,
            title: step.title,
            content: passage(step),
          })),
          ...(bounds.length + models.length > 0
            ? [
                {
                  id: `${id}-bounds`,
                  title: 'Bounds',
                  content: [
                    facts([
                      ...models
                        .slice(0, 12)
                        .map((model, index): [string, Node] => [
                          index === 0 ? (models.length === 1 ? 'model' : 'models') : '',
                          el('code', {}, model),
                        ]),
                      ...bounds.map(([name, value]): [string, string] => [
                        name,
                        value.toLocaleString('en-US'),
                      ]),
                    ]),
                  ],
                },
              ]
            : []),
        ],
      },
    ];
  });
}

function discovery(): ISection {
  return {
    id: 'discovery',
    title: 'What runs here',
    content: [
      words(
        '`GET /v1/capabilities` lists the capabilities this service offers and gives example requests. This public list is the same for everyone.',
      ),
      words(
        'Send `GET /v1/project/capabilities` from your server with a project key. Check `available` for executor availability and `access` for options that the capability reports for your project. If `access` is missing, permissions are unknown. The service checks them again when you submit.',
      ),
      table(
        ['Capability', 'Counted in', 'Now'],
        state.capabilities.map((capability) => [
          el('code', {}, capability.id),
          `${capability.unit}s`,
          capability.available ? 'available' : 'unavailable',
        ]),
        'Capabilities',
      ),
    ],
  };
}

const anchor = (id: string): string => `guide-${id}`;

function contents(sections: ISection[]): HTMLElement {
  const entry = (section: ISection): HTMLElement =>
    el(
      'li',
      {},
      el(
        'a',
        { href: `#/docs/${section.id}`, class: 'pd-nav-item', data: { section: section.id } },
        section.title,
      ),
      section.parts ? el('ol', {}, ...section.parts.map(entry)) : null,
    );
  const list = el('ol', {}, ...sections.map(entry));
  // Open beside the text on a wide screen, folded above it on a narrow one; CSS places it.
  const wide = matchMedia('(min-width: 56.25rem)');
  const node = el(
    'details',
    { class: 'contents', open: wide.matches },
    el('summary', {}, 'Contents'),
    list,
  );
  wide.addEventListener('change', () => (node.open = wide.matches));
  list.onclick = () => {
    if (!wide.matches) node.open = false;
  };
  return el('nav', { attrs: { 'aria-label': 'Contents' } }, node);
}

/** Marks the section being read: the last one whose heading has passed the top of the page. */
function follow(nav: HTMLElement, article: HTMLElement): void {
  const headings = [...article.querySelectorAll<HTMLElement>('[data-anchor]')];
  let current: string | undefined;
  let waiting = false;
  const mark = () => {
    waiting = false;
    if (!article.isConnected) {
      removeEventListener('scroll', later);
      return;
    }
    const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
    const passed = headings.filter((heading) => heading.getBoundingClientRect().top < 120);
    const id = (atEnd ? headings.at(-1) : (passed.at(-1) ?? headings[0]))?.dataset.anchor;
    if (id === current) return;
    current = id;
    for (const item of nav.querySelectorAll<HTMLAnchorElement>('a[data-section]')) {
      const here = item.dataset.section === id;
      if (here) {
        item.setAttribute('aria-current', 'true');
        const box = item.closest('details');
        // Only the list scrolls, never the page under the reader.
        if (box && box.scrollHeight > box.clientHeight)
          box.scrollTop = item.offsetTop - box.clientHeight / 2;
      } else item.removeAttribute('aria-current');
    }
  };
  const later = () => {
    if (!waiting) requestAnimationFrame(mark);
    waiting = true;
  };
  addEventListener('scroll', later, { passive: true });
  requestAnimationFrame(mark);
}

export function guide(): HTMLElement {
  const sections = [...sharedSections(), ...capabilitySections(), discovery()];
  const render = (section: ISection, level: 2 | 3): HTMLElement =>
    el(
      'section',
      {},
      el(
        level === 2 ? 'h2' : 'h3',
        { id: anchor(section.id), tabIndex: -1, data: { anchor: section.id } },
        section.title,
      ),
      ...section.content,
      ...(section.parts ?? []).map((part) => render(part, 3)),
    );
  const article = el(
    'article',
    { class: 'guide' },
    el('h1', {}, 'API guide'),
    el(
      'p',
      { class: 'lead' },
      'Submit a run, read it, answer it when it asks. The API commands use your project key from the shell.',
    ),
    ...sections.map((section) => render(section, 2)),
  );
  const nav = contents(sections);
  follow(nav, article);
  return el('section', { class: 'with-contents', data: { page: 'guide' } }, nav, article);
}

/** Goes to a section of the guide already on the page. */
export function showSection(id: string | undefined): void {
  const heading = id ? document.getElementById(anchor(id)) : null;
  if (!heading) {
    scrollTo(0, 0);
    return;
  }
  heading.scrollIntoView();
  heading.focus({ preventScroll: true });
}
