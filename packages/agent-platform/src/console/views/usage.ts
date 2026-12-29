/** The server owns the grouping and sums, including the share of cost each action can explain. */
import {
  MAX_RESOURCE_DAYS,
  type IResourceQuery,
  type IResourceReport,
  type IResourceRow,
} from '../../contracts/index.js';
import { el, field, link, table } from '../dom.js';
import { icon } from '../icons.js';
import { client, onSubmit, state } from '../state.js';
import { budgetLink } from './supply.js';

/** Keep every reported millionth, even when formatting the total would round a decimal dollar. */
function dollars(micros: number): string {
  const fraction = micros % 1_000_000;
  const whole = (micros - fraction) / 1_000_000;
  return `$${whole.toLocaleString('en-US')}.${String(fraction).padStart(6, '0')}`;
}

function measure(
  value: number | null,
  partial?: boolean,
  format = (n: number) => n.toLocaleString('en-US'),
) {
  if (value === null) return el('span', { class: 'muted' }, 'Unavailable');
  return el('span', {}, format(value), partial && el('small', { class: 'muted' }, ' (partial)'));
}

function breakdown(report: IResourceReport, query: IResourceQuery): HTMLElement {
  const period = [`${report.from} to ${report.to} UTC`, query.service, query.action].filter(
    Boolean,
  );
  const scope = el('p', { class: 'muted' }, period.join(' · '));
  if (report.rows.length === 0) {
    return el(
      'section',
      { class: 'usage-empty' },
      icon('usage'),
      scope,
      el('h3', {}, 'No measurements for this selection'),
      el('p', {}, 'Try another date range or clear the service and action filters.'),
    );
  }
  return el(
    'section',
    { class: 'usage-report' },
    el(
      'div',
      { class: 'usage-total' },
      el('div', {}, el('h3', {}, 'Reported provider cost (USD)'), scope),
      el(
        'strong',
        { class: 'cost-total' },
        measure(report.costMicroUsd, report.costIncomplete, dollars),
      ),
    ),
    table(
      ['Service', 'Action', 'Outcome', 'Source', 'Quantity', 'Unit', 'Cost (USD)'],
      report.rows.map((row) => [
        el('strong', {}, row.service),
        row.action,
        row.outcome,
        row.source === 'application' ? 'Application' : 'Platform',
        measure(row.quantity, row.quantityIncomplete),
        row.unit,
        row.costMicroUsd === undefined
          ? '—'
          : measure(row.costMicroUsd, row.costIncomplete, dollars),
      ]),
      'Usage by service and action',
    ),
    el(
      'p',
      { class: 'muted small' },
      'Partial values include only the known portion. A dash means the action has no separate cost. ',
      link('#/docs/resources', 'How usage is measured', 'text-link'),
    ),
  );
}

function choices(select: HTMLSelectElement, label: string, values: string[]): void {
  const current = select.value;
  select.replaceChildren(
    el('option', { value: '' }, label),
    ...[...new Set(values)]
      .sort()
      .map((value) => el('option', { value, selected: value === current }, value)),
  );
}

export async function resourceUsage(projectId: string, ownerId?: string): Promise<HTMLElement> {
  const today = new Date();
  const to = el('input', { type: 'date', required: true, value: today.toISOString().slice(0, 10) });
  today.setUTCDate(today.getUTCDate() - 29);
  const from = el('input', {
    type: 'date',
    required: true,
    value: today.toISOString().slice(0, 10),
  });
  const service = el('select');
  const action = el('select');
  const apply = el('button', { type: 'submit', data: { other: 'Loading…' } }, 'Apply');
  const form = el(
    'form',
    { class: 'usage-filters' },
    field('From (UTC)', from),
    field('Through (UTC)', to),
    field('Service', service),
    field('Action', action),
    apply,
  );
  const result = el('div', { attrs: { 'aria-live': 'polite' } });
  const error = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  let available: IResourceRow[] = [];
  const actions = () =>
    choices(
      action,
      'All actions',
      available
        .filter((row) => !service.value || row.service === service.value)
        .map((row) => row.action),
    );
  service.onchange = actions;
  const controls = [from, to, service, action];
  const refresh = async () => {
    const query = {
      from: from.value,
      to: to.value,
      ...(service.value ? { service: service.value } : {}),
      ...(action.value ? { action: action.value } : {}),
    };
    result.replaceChildren();
    result.setAttribute('aria-busy', 'true');
    for (const control of controls) control.disabled = true;
    apply.textContent = 'Loading…';
    try {
      const report = await client.projectResourceUsage(projectId, query);
      // Narrowing the report must not remove the choices needed to broaden it again.
      if (!query.service && !query.action) {
        available = report.rows;
        choices(
          service,
          'All services',
          available.map((row) => row.service),
        );
        actions();
      }
      result.replaceChildren(breakdown(report, query));
    } finally {
      result.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
      apply.textContent = 'Apply';
    }
  };
  onSubmit(form, apply, error, refresh);
  const [, budget] = await Promise.all([
    refresh(),
    ownerId && ownerId === state.session.account?.id ? budgetLink() : null,
  ]);
  return el(
    'div',
    { class: 'usage' },
    el('h2', {}, 'Usage by service'),
    el(
      'p',
      { class: 'muted' },
      `Choose up to ${MAX_RESOURCE_DAYS} days, including both dates. Provider costs are separate from your plan and daily limits. `,
      budget,
    ),
    form,
    error,
    result,
  );
}
