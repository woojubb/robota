/**
 * A project's first page. Until something ran, it walks a newcomer to the first run: a key, a command
 * that already contains it, and the run appearing. Afterwards it is the dashboard.
 */
import type { IProjectView, IRunView, IUsageView } from '../../contracts/index.js';
import { codeBlock } from '../code.js';
import { firstCommand, guideOf } from '../description.js';
import { el, instant, link, poll, table } from '../dom.js';
import { count, untilReset } from '../format.js';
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
        (await client.listKeys(project.id)).some((key) => !key.revokedAt),
      )
    : dashboard(project, usage, page.runs, page.next);
}

function firstRun(project: IProjectView, hasKey: boolean): HTMLElement {
  const capability = starter();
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
      const secret = await issueFirstKey(project);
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
        ? 'This project has a key. If you did not keep it, issue another; the old one can be revoked under API keys.'
        : 'Your server shows the key with every request. It belongs to this project only.',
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
    el('h2', {}, 'Get your first answer'),
    el(
      'ol',
      { class: 'steps' },
      step('Issue a key', keyStep),
      step('Run this command', commandHelp, command),
      step('Watch the run', watched),
    ),
    el(
      'p',
      { class: 'muted' },
      'No terminal at hand? ',
      link(`#/projects/${project.id}/playground`, 'Use the playground', 'text-link'),
      ' and the run shows up here too.',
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
  const used = usage.capabilities;
  // What a person runs here: the capabilities that explain themselves, and any used today.
  const shown = state.capabilities.filter(
    (capability) => used[capability.id] !== undefined || guideOf(capability) !== undefined,
  );
  const ids = new Set([...shown.map((capability) => capability.id), ...Object.keys(used)]);
  return el(
    'section',
    { class: 'today' },
    el('h2', {}, 'Today'),
    el(
      'ul',
      { class: 'meters' },
      ...[...ids].map((id) => {
        const { units, runs } = used[id] ?? { units: 0, runs: 0 };
        const share = Math.min(1, units / usage.dailyUnitLimit);
        const bar = el('span', { class: share >= 1 ? 'bar full' : 'bar' });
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
                'aria-label': `${id} used today`,
                'aria-valuemin': '0',
                'aria-valuemax': String(usage.dailyUnitLimit),
                'aria-valuenow': String(Math.min(units, usage.dailyUnitLimit)),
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
              `${units.toLocaleString('en-US')} of ${count(usage.dailyUnitLimit, unitOf(id))}`,
            ),
            units >= usage.dailyUnitLimit ? el('span', { class: 'error' }, 'Limit reached') : null,
          ),
        );
      }),
    ),
    el(
      'p',
      { class: 'muted' },
      `Resets at 00:00 UTC, in ${untilReset(new Date())}. The project may have ${count(project.limits.maxConcurrentRuns, 'run')} working at a time; runs that wait for you do not count.`,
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
    {},
    today,
    el('section', {}, el('h2', {}, 'Runs'), list, el('div', { class: 'row' }, older)),
  );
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
        today.replaceChildren(meters(project, nowUsed));
      }
    }
    return pause();
  });
  return node;
}
