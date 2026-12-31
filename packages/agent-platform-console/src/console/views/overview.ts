/**
 * A project's first page. Until something ran, it walks a newcomer to the first run: a key, a command
 * that already contains it, and the run appearing. Afterwards it is the dashboard.
 */
import type { IProjectView, IRunView, IUsageView } from '@robota-sdk/agent-platform/client';
import { codeBlock } from '../code.js';
import { firstCommand, guideOf } from '../description.js';
import { el, instant, link, poll, table } from '../dom.js';
import { count, effectiveLimits, leftToday, runsStarted, untilReset } from '../format.js';
import { icon } from '../icons.js';
import { client, guard, state } from '../state.js';
import { isFinished, runDuration, runUsage, statusBadge, timeline, unitOf } from '../timeline.js';
import { issueFirstKey, secretLine, starter } from './keys.js';

const PAGE = 15;

export async function overview(project: IProjectView): Promise<HTMLElement> {
  const [usage, page] = await Promise.all([
    client.projectUsage(project.id),
    client.listRuns(project.id, { limit: PAGE }),
  ]);
  return page.runs.length === 0
    ? firstRun(
        project,
        usage,
        (await client.listKeys(project.id)).some((key) => !key.revokedAt),
      )
    : dashboard(project, usage, page.runs, page.next);
}

function firstRun(project: IProjectView, usage: IUsageView, hasKey: boolean): HTMLElement {
  const capability = starter();
  const ended = capability && leftToday(usage, capability.id).ended;
  const command = el('div', {});
  const showCommand = (secret?: string) =>
    command.replaceChildren(
      ...(capability
        ? [
            codeBlock(
              { language: 'bash', title: 'Shell', source: firstCommand(capability) },
              secret,
            ),
          ]
        : []),
    );
  showCommand();
  const keyStep = el('div', {});
  const issue = el(
    'button',
    { type: 'button', ...(hasKey ? { class: 'secondary' } : {}) },
    hasKey ? 'Issue another key' : 'Issue a key',
  );
  issue.onclick = () =>
    void guard(async () => {
      issue.disabled = true;
      const secret = await issueFirstKey(project, issue);
      if (!secret) return;
      keyStep.replaceChildren(
        el('p', {}, 'Copy it now and keep it on your server. It is not shown again.'),
        secretLine(secret),
      );
      showCommand(secret);
      commandHelp.textContent = 'It already contains your key. Paste it into a terminal.';
    });
  keyStep.append(
    el(
      'p',
      {},
      hasKey
        ? 'This project already has a key. If you lost it, issue another and revoke the old one under API keys.'
        : 'Your server sends this key with every request. Keep it private to this project.',
    ),
    issue,
  );
  const commandHelp = el(
    'p',
    {},
    hasKey
      ? 'It reads your key from ROBOTA_API_KEY. Paste it into a terminal.'
      : 'It will contain your key once you issue one.',
  );
  const watched = el(
    'div',
    {},
    el('p', { class: 'muted waiting-line' }, 'Waiting for the first run.'),
  );
  const step = (title: string, ...content: Node[]) => el('li', {}, el('h3', {}, title), ...content);
  const node = el(
    'div',
    { class: 'first-run' },
    el(
      'header',
      { class: 'row between' },
      el('h2', {}, 'Get your first answer'),
      link(`#/projects/${project.id}/playground`, 'Use the playground', 'button secondary'),
    ),
    ended
      ? el(
          'p',
          { class: 'error' },
          `${ended} A run is refused until 00:00 UTC, in ${untilReset(new Date())}.`,
        )
      : null,
    el(
      'ol',
      { class: 'steps' },
      step('Issue a key', keyStep),
      step('Run this command', commandHelp, command),
      step('Watch the run', watched),
    ),
  );
  let seen: string | undefined;
  poll(node, 2_500, async () => {
    const run: IRunView | undefined = seen
      ? await client.getProjectRun(project.id, seen, 20)
      : (await client.listRuns(project.id, { limit: 1 })).runs[0];
    if (!run) return 2_500;
    seen = run.id;
    watched.replaceChildren(
      el(
        'p',
        {},
        link(`#/projects/${project.id}/runs/${run.id}`, run.id, 'text-link mono'),
        ' ',
        statusBadge(run),
      ),
      timeline(run),
    );
    if (!isFinished(run)) return run.status === 'requires_action' ? 5_000 : 300;
    const guide = capability && guideOf(capability);
    watched.append(
      el(
        'div',
        { class: 'row' },
        link(`#/projects/${project.id}/playground`, 'Try it in the playground', 'button'),
        guide ? link('#/docs', 'Read the guide', 'button secondary') : null,
      ),
    );
    return false;
  });
  return node;
}

function meters(project: IProjectView, usage: IUsageView): HTMLElement {
  const { account, dailyRunLimit } = usage;
  const used = usage.admitted ?? usage.capabilities;
  const starts = runsStarted({ capabilities: used }).toLocaleString('en-US');
  // What a person runs here: the capabilities that explain themselves, and any used today.
  const shown = state.capabilities.filter(
    (capability) => used[capability.id] !== undefined || guideOf(capability) !== undefined,
  );
  const ids = new Set([...shown.map((capability) => capability.id), ...Object.keys(used)]);
  return el(
    'section',
    { class: 'today' },
    el(
      'dl',
      { class: 'project-metrics pd-panel' },
      el(
        'div',
        {},
        el('dt', {}, icon('usage'), 'Project runs'),
        el(
          'dd',
          {},
          dailyRunLimit !== undefined
            ? `${starts} of ${dailyRunLimit.toLocaleString('en-US')}`
            : starts,
        ),
      ),
      el(
        'div',
        {},
        el('dt', {}, icon('concurrent'), 'Concurrent limit'),
        el(
          'dd',
          {},
          (usage.maxConcurrentRuns ?? effectiveLimits(project).maxConcurrentRuns).toLocaleString(
            'en-US',
          ),
        ),
      ),
      el('div', {}, el('dt', {}, icon('clock'), 'Reset time'), el('dd', {}, '00:00 UTC')),
    ),
    el(
      'ul',
      { class: 'meters' },
      ...[...ids].map((id) => {
        const { units, runs } = used[id] ?? { units: 0, runs: 0 };
        const left = leftToday(usage, id);
        const share = left.ended ? 1 : 1 - left.units / left.of;
        const bar = el('span', { class: left.ended ? 'bar full' : 'bar' });
        const everywhere = account?.capabilities[id]?.units ?? 0;
        bar.style.width = `${share * 100}%`;
        return el(
          'li',
          {},
          el('div', {}, el('code', {}, id), el('span', { class: 'muted' }, count(runs, 'run'))),
          el(
            'div',
            {
              class: 'meter',
              attrs: {
                role: 'meter',
                'aria-label': `${id} daily allowance used or unavailable`,
                'aria-valuemin': '0',
                'aria-valuemax': String(left.of),
                'aria-valuenow': String(left.of - left.units),
              },
            },
            bar,
          ),
          el(
            'div',
            {},
            el(
              'span',
              {},
              `${left.units.toLocaleString('en-US')} of ${count(left.of, unitOf(id))} left`,
            ),
            el('span', { class: 'muted' }, `${units.toLocaleString('en-US')} used here`),
          ),
          left.ended ? el('div', { class: 'error' }, left.ended) : null,
          account?.dailyUnitLimit !== undefined
            ? el(
                'div',
                { class: 'muted' },
                `Your account used ${everywhere.toLocaleString('en-US')} of ${account.dailyUnitLimit.toLocaleString('en-US')} over all its projects.`,
              )
            : null,
        );
      }),
    ),
    el(
      'p',
      { class: 'muted' },
      'Runs waiting for your input do not count toward the concurrent limit.',
      account?.dailyRunLimit !== undefined
        ? ` Your account started ${runsStarted(account).toLocaleString('en-US')} of ${count(account.dailyRunLimit, 'run')} today.`
        : null,
    ),
  );
}

function dashboard(
  project: IProjectView,
  usage: IUsageView,
  first: IRunView[],
  firstNext: string | undefined,
): HTMLElement {
  let runs = first;
  let next = firstNext;
  const list = el('div', {});
  const today = el('div', {}, meters(project, usage));
  const older = el('button', { type: 'button', class: 'secondary' }, 'Show older runs');
  const draw = () => {
    list.replaceChildren(
      table(
        ['Run', 'Status', 'Capability', 'Took', 'Used', 'Submitted'],
        runs.map((run) => [
          link(`#/projects/${project.id}/runs/${run.id}`, run.id, 'text-link mono'),
          statusBadge(run),
          el('code', {}, run.capability),
          runDuration(run),
          runUsage(run),
          instant(run.createdAt),
        ]),
        'Recent runs',
        true,
      ),
    );
    older.hidden = next === undefined;
  };
  older.onclick = () =>
    void guard(async () => {
      older.disabled = true;
      try {
        const page = await client.listRuns(project.id, {
          limit: PAGE,
          ...(next ? { before: next } : {}),
        });
        runs = [...runs, ...page.runs];
        next = page.next;
        draw();
      } finally {
        older.disabled = false;
      }
    });
  draw();
  const node = el(
    'div',
    { class: 'project-overview' },
    el(
      'header',
      { class: 'row between' },
      el('h2', {}, 'Today'),
      link(`#/projects/${project.id}/playground`, 'Open playground', 'button'),
    ),
    today,
    el('section', {}, el('h2', {}, 'Runs'), list, el('div', { class: 'row' }, older)),
  );
  let told = JSON.stringify(usage);
  // New runs and changed ones join the list; the older pages a person opened stay.
  const pause = () =>
    runs.some((run) => run.status === 'queued' || run.status === 'running') ? 4_000 : 15_000;
  poll(node, pause(), async () => {
    const [nowUsed, page] = await Promise.all([
      client.projectUsage(project.id),
      client.listRuns(project.id, { limit: PAGE }),
    ]);
    const fresh = new Set(page.runs.map((run) => run.id));
    const merged = [...page.runs, ...runs.filter((run) => !fresh.has(run.id))];
    const active = merged.some((run) => run.status === 'queued' || run.status === 'running');
    // Redrawn only when something changed, so a person's focus and selection stay.
    if (active || JSON.stringify(merged) !== JSON.stringify(runs)) {
      if (!node.contains(document.activeElement) || document.activeElement === older) {
        runs = merged;
        draw();
      }
    }
    // What is left also changes by what other projects and other people use.
    if (JSON.stringify(nowUsed) !== told) {
      told = JSON.stringify(nowUsed);
      today.replaceChildren(meters(project, nowUsed));
    }
    return pause();
  });
  return node;
}
