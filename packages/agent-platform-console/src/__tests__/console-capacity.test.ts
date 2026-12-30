// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import type { IProjectView, IUsageView } from '@robota-sdk/agent-platform/client';
import { leftToday } from '../console/format.js';
import { client, state } from '../console/state.js';
import { overview } from '../console/views/overview.js';
import { projectList } from '../console/views/projects.js';
import { settings } from '../console/views/settings.js';

const createdAt = '2027-01-01T00:00:00.000Z';
const project: IProjectView = {
  id: 'p',
  ownerId: 'owner',
  name: 'Example',
  status: 'active',
  createdAt,
  limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1_000_000 },
};
const capability = 'agent.run@1';
const usage: IUsageView = {
  projectId: project.id,
  day: '2027-01-01',
  dailyUnitLimit: 20_000_000,
  maxConcurrentRuns: 6,
  dailyRunLimit: 2_000,
  capabilities: { [capability]: { runs: 1_142, units: 14_324_088 } },
  admitted: { [capability]: { runs: 1_143, units: 14_324_076 } },
  account: {
    dailyUnitLimit: 30_000_000,
    dailyRunLimit: 3_000,
    capabilities: { [capability]: { runs: 1_143, units: 14_324_076 } },
  },
};
afterEach(() => {
  state.session.principal = 'anonymous';
  vi.restoreAllMocks();
});

it('shows reserved units, starts and concurrency even when the directory read predates the assignment', async () => {
  vi.spyOn(client, 'projectUsage').mockResolvedValue(usage);
  vi.spyOn(client, 'listRuns').mockResolvedValue({
    runs: [{ id: 'run', projectId: project.id, capability, status: 'succeeded', createdAt }],
  });
  expect(leftToday(usage, capability)).toEqual({ units: 5_675_924, of: 20_000_000 });
  expect(leftToday({ ...usage, dailyRunLimit: 1_143 }, capability).units).toBe(0);
  const page = await overview(project);
  expect(page.querySelector('.project-metrics')?.textContent).toContain('Concurrent limit6');
  expect(page.querySelector('.project-metrics')?.textContent).toContain('1,143 of 2,000');
  expect(page.textContent).toContain('5,675,924 of 20,000,000');
  expect(page.textContent).toContain('14,324,076 used here');
});

it('shows effective limits throughout the console while the operator edits the stored defaults', async () => {
  const assigned = {
    ...project,
    effectiveLimits: { dailyUnitLimit: 20_000_000, maxConcurrentRuns: 4 },
  };
  vi.spyOn(client, 'listProjects').mockResolvedValue([assigned]);
  expect((await projectList()).textContent).toContain('4 runs at a time · 20,000,000 units');
  state.session.principal = 'operator';
  const page = settings(assigned);
  expect(page.textContent).toContain('Runs at a time4');
  expect(page.textContent).toContain('20,000,000 units');
  expect(
    Array.from(
      page.querySelectorAll('input[type="number"]'),
      (field) => (field as HTMLInputElement).value,
    ),
  ).toEqual(['1', '1000000']);
});

it('identifies an allocation by its directory owner only under operator controls', () => {
  expect(settings(project).textContent).not.toContain('Owner ID');
  state.session.principal = 'operator';
  expect(settings(project).textContent).toContain('Owner IDowner');
  expect(settings({ ...project, ownerId: undefined }).textContent).not.toContain('Owner ID');
});
