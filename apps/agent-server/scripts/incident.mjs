// What the canary says on the incidents issue, and when. A failure is told every time. A notice, which
// is nothing broken but something the operator should hear, is told once a day.
const NEEDS_THE_OWNER = [
  [
    /\/model-billing\b/,
    'The budget at the model provider is spent: no run can call a model until the operator ends the cause at the provider.',
  ],
  [
    /\/model-authentication\b/,
    'The model provider refused its key: no run can call a model until the key is replaced.',
  ],
  [
    /\bpaused\b/,
    'Robota Front Desk is paused: nobody gets an answer there. It pauses when the platform cannot call its model, for a spent budget or a refused key, and tries again by itself.',
  ],
];

/** Whether a run failed only because the model provider's budget is spent, which no code changes. */
export const isSpentBudget = (error) => /\/model-billing\b/.test(error.message);

/** The text for what failed, or undefined when nothing did. What only the owner can end comes first. */
export function incidentOf(failures) {
  if (failures.length === 0) return undefined;
  const lines = failures.map(({ what, error }) => `${what} failed: ${error.message}`);
  const owner = NEEDS_THE_OWNER.filter(([sign]) => lines.some((line) => sign.test(line))).map(
    ([, text]) => text,
  );
  return [...owner, ...lines].join('\n\n');
}

/** Of a backup's room, how much may be taken before the operator hears of it. */
const BACKUP_NOTICE = 0.8;

/** What to give notice of: `guide` is what came of the question, `backup` how much of its room is taken. */
export function noticesOf({ guide, backup }) {
  const notices = [];
  if (guide === 'service_daily_limit')
    notices.push(
      'Robota Front Desk used up its whole day: visitors are refused until 00:00 UTC. Raise its limits if that is not a flood.',
    );
  if (backup > 1)
    notices.push(
      'The directory can no longer be exported: it is larger than a backup may be. Find the accounts with the most projects, keys and connections.',
    );
  else if (backup >= BACKUP_NOTICE)
    // In steps, so that it is told again when it has grown, not whenever a key is made.
    notices.push(
      `A backup of the directory takes ${Math.floor(backup * 20) * 5} % of the room it has; past that it cannot be exported.`,
    );
  return notices;
}

/** Comments on the incidents issue what is due. */
export async function tell(
  { failures, notices },
  env,
  { fetch: doFetch = fetch, now = new Date() } = {},
) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID, INCIDENTS_ISSUE } =
    env;
  const problem = incidentOf(failures);
  if (problem) console.error(problem);
  for (const notice of notices) console.log(notice);
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !INCIDENTS_ISSUE) return;
  const comments = `https://api.github.com/repos/${GITHUB_REPOSITORY}/issues/${INCIDENTS_ISSUE}/comments`;
  const headers = {
    authorization: `Bearer ${GITHUB_TOKEN}`,
    accept: 'application/vnd.github+json',
  };
  let due = notices;
  if (notices.length > 0) {
    const day = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
    // When the issue cannot be read, telling twice is better than not telling.
    const told = await doFetch(`${comments}?since=${day}&per_page=100`, { headers })
      .then((response) => (response.ok ? response.json() : []))
      .catch(() => []);
    due = notices.filter((notice) => !told.some(({ body }) => body?.includes(notice)));
  }
  if (!problem && due.length === 0) return;
  const said = [...(problem ? [problem] : []), ...due].join('\n\n');
  const run = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const response = await doFetch(comments, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ body: `**Canary, ${now.toISOString()}:** ${said}\n\nRun: ${run}` }),
  });
  if (!response.ok) console.error(`The incidents issue refused the report: ${response.status}`);
}
