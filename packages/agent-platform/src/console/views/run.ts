/** One run as a timeline, current while it works, with a form to answer it when it waits. */
import type { IProjectView, IRunView } from '../../contracts/index.js';
import { copyButton, el, facts, instant, link, poll } from '../dom.js';
import { asWords } from '../format.js';
import { answerOnce } from '../insist.js';
import { client, guard, state } from '../state.js';
import { isFinished, runDuration, runUsage, statusBadge, timeline } from '../timeline.js';

export async function runPage(project: IProjectView, runId: string): Promise<HTMLElement> {
  let run = await client.getProjectRun(project.id, runId);
  const node = el('div', { class: 'run-page' });
  const answer = async (actionId: string, value: unknown) => {
    run = await answerOnce(
      actionId,
      () => client.answerProjectRun(project.id, runId, { actionId, answer: value }),
      () => client.getProjectRun(project.id, runId),
    );
    draw();
    follow();
  };
  const draw = () => {
    const continues = state.capabilities.find((entry) => entry.id === run.capability)?.detail
      .continues;
    node.replaceChildren(
      el(
        'div',
        { class: 'run-head' },
        el('h2', { class: 'mono' }, run.id),
        statusBadge(run),
        copyButton(run.id, 'Copy id'),
      ),
      facts(details(project, run)),
      timeline(run, { answer }),
      run.status === 'succeeded' && continues === true
        ? el(
            'div',
            { class: 'row' },
            link(
              `#/projects/${project.id}/playground/${run.id}`,
              'Continue in the playground',
              'button secondary',
            ),
          )
        : el('span', {}),
      el(
        'details',
        {},
        el('summary', {}, 'The run as the API returns it'),
        el('pre', { tabIndex: 0 }, JSON.stringify(run, null, 2)),
      ),
    );
  };
  let following = false;
  const follow = () => {
    if (following || isFinished(run) || run.status === 'requires_action') return;
    following = true;
    poll(node, 300, async () => {
      run = await client.getProjectRun(project.id, runId, 20);
      draw();
      following = !isFinished(run) && run.status !== 'requires_action';
      return following ? 300 : false;
    });
  };
  draw();
  follow();
  if (run.status === 'requires_action') {
    // The program that owns the run may answer it meanwhile; the form gives way only then.
    poll(node, 5_000, async () => {
      const latest = await client.getProjectRun(project.id, runId);
      if (latest.status === 'requires_action' && latest.action?.id === run.action?.id) return 5_000;
      if (following || isFinished(run)) return false;
      run = latest;
      draw();
      await guard(async () => follow());
      return false;
    });
  }
  return node;
}

function details(project: IProjectView, run: IRunView): [string, Node | string][] {
  const parts = Object.entries(run.usage?.detail ?? {})
    .map(([name, value]) => `${asWords(name)} ${value.toLocaleString('en-US')}`)
    .join(', ');
  return [
    ['Capability', el('code', {}, run.capability)],
    ['Submitted', instant(run.createdAt)],
    ...(runDuration(run) ? [['Took', runDuration(run)] as [string, string]] : []),
    ...(run.usage
      ? [['Used', parts ? `${runUsage(run)} (${parts})` : runUsage(run)] as [string, string]]
      : []),
    ...(run.previousRunId
      ? [
          [
            'Continues',
            link(
              `#/projects/${project.id}/runs/${run.previousRunId}`,
              run.previousRunId,
              'text-link mono',
            ),
          ] as [string, Node],
        ]
      : []),
  ];
}
