/** The host owns the price book and account totals. The browser preserves every fraction of a cent. */
import type {
  ISettlementView,
  ISupplyCatalog,
  ISupplyStatement,
} from '@robota-sdk/agent-platform/client';
import { check, el, facts, field, link, table } from '../dom.js';
import { asWords, dollars } from '../format.js';
import { client, links, onSubmit, state } from '../state.js';

const cents = (amount: number) => dollars(amount, 'cents');
const exact = (picos: string) => dollars(picos, 'picos');
const rate = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});

/** Parse decimal dollars as whole cents. Multiplying a floating point input can lose a cent. */
function parseLimit(text: string): number | undefined {
  if (!text || !/^\d*(?:\.\d{1,2})?$/u.test(text)) return undefined;
  const [whole = '', fraction = ''] = text.split('.');
  const amount = Number(whole + fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : undefined;
}

const label = (key: string) =>
  asWords(key)
    .replace(/(write)(5m|1h)$/u, '$1 ($2)')
    .replace(/^./u, (c) => c.toUpperCase());
const path = '#/account/budget';

/** Pricing is optional. Its absence must never block sign-out, project usage or the host's offer. */
export async function catalog(): Promise<ISupplyCatalog | null> {
  try {
    const rates = await client.pricing();
    return rates?.currency === 'USD' &&
      rates.liveBilling === false &&
      rates.chargeEffectiveFrom === null
      ? rates
      : null;
  } catch {
    return null;
  }
}

export async function budgetLink(): Promise<HTMLElement | null> {
  return state.session.account && (await catalog())
    ? link(path, 'Monthly quote and budgets', 'text-link')
    : null;
}

export function pricingSection(rates: ISupplyCatalog): HTMLElement {
  const { aboveInputTokensIncludingCache, allTokenRatesMultiplier } = rates.longContext;
  const rateRows = (book: Record<string, number>, unit: string) =>
    Object.entries(book).map(([key, price]) => [label(key), unit, rate.format(price)]);
  return el(
    'section',
    { class: 'plain supply', ...(links.offer.title ? {} : { id: 'plan' }) },
    el(
      'div',
      {},
      el('h2', {}, 'Usage rates'),
      el(
        'p',
        {},
        el('strong', {}, 'Estimates only. '),
        'Billing is off. These prices apply to quotes from ',
        rates.quoteEffectiveFrom,
        ' UTC.',
      ),
      el(
        'p',
        {},
        `Each account shares ${cents(rates.freeMonthlyUsdCents)} across its projects each month. The credit resets on the first day at 00:00 UTC. The monthly base price is ${cents(rates.monthlyBaseUsdCents)}.`,
      ),
      el(
        'p',
        {},
        `For ${rates.model}, calls above ${aboveInputTokensIncludingCache.toLocaleString('en-US')} input tokens including cache use ${allTokenRatesMultiplier}× token rates.`,
      ),
      el(
        'p',
        {},
        `The prepaid plan would require manual funding from ${cents(rates.minimumTopUpUsdCents)} in ${cents(rates.topUpIncrementUsdCents)} steps and a spending limit. No automatic charges or top-ups.`,
      ),
      state.session.account &&
        el('div', { class: 'row' }, link(path, 'Monthly quote and budgets', 'button secondary')),
    ),
    el(
      'div',
      {},
      table(
        ['Service', 'Unit', 'Rate (USD)'],
        [
          ...rateRows(rates.ratesUsdPerMillionTokens, '1M tokens'),
          ...rateRows(rates.ratesUsdPerUnit, 'Each'),
        ],
        'Usage rates',
      ),
      el(
        'p',
        { class: 'small muted' },
        rates.tax === 'excluded' ? 'Tax excluded · ' : '',
        rates.id,
      ),
    ),
  );
}

type TNames = Map<string, string>;

function quoteDetails(
  { month, version, quote, amountDueUsdCents }: ISupplyStatement,
  names: TNames,
): HTMLElement {
  const alert = quote.alertsPercent.at(-1);
  return el(
    'section',
    { class: 'usage' },
    el(
      'div',
      { class: 'usage-total' },
      el(
        'div',
        {},
        el('h2', {}, 'Estimated after credit'),
        el('p', { class: 'muted' }, month + ' UTC'),
      ),
      el('strong', { class: 'cost-total' }, cents(quote.netRoundedUsdCents)),
    ),
    facts([
      ['Usage before credit', exact(quote.grossPicoUsd)],
      ['Monthly free credit', cents(quote.freeMonthlyUsdCents)],
      ['Amount due', el('strong', {}, cents(amountDueUsdCents))],
    ]),
    alert !== undefined &&
      el('p', { class: 'pd-notice' }, `You reached ${alert}% of the monthly free credit.`),
    quote.unverified > 0 &&
      el(
        'p',
        {},
        el('strong', {}, `${quote.unverified.toLocaleString('en-US')} unverified. `),
        'This estimate includes only confirmed usage.',
      ),
    el(
      'p',
      { class: 'muted small' },
      'Current projects only. The account total is rounded to cents once after free credit. ',
      version,
    ),
    ...quote.projects.map(({ projectId, grossPicoUsd, unverified, lines }) => {
      const name = names.get(projectId) ?? projectId;
      return el(
        'div',
        { class: 'stack' },
        el(
          'div',
          { class: 'row between' },
          el(
            'h3',
            {},
            link(`#/projects/${encodeURIComponent(projectId)}/usage`, name, 'text-link'),
          ),
          el('strong', {}, exact(grossPicoUsd)),
        ),
        unverified > 0 &&
          el('small', { class: 'muted' }, `${unverified.toLocaleString('en-US')} unverified`),
        lines.length > 0 &&
          table(
            ['Service', 'Quantity', 'Estimate (USD)'],
            lines.map((line) => [
              label(line.key),
              line.quantity.toLocaleString('en-US'),
              exact(line.amountPicoUsd),
            ]),
            `Estimated usage for ${name}`,
          ),
      );
    }),
  );
}

function budgetEditor(initial: ISettlementView, names: TNames): HTMLElement {
  let budget = initial;
  const scope = el(
    'select',
    {},
    el('option', { value: '' }, 'All projects'),
    ...[...names].map(([id, name]) => el('option', { value: id }, name)),
  );
  const cap = el('input', {
    type: 'text',
    inputMode: 'decimal',
    required: true,
  });
  const recurring = el('input', { type: 'checkbox' });
  const renewal = check(recurring, 'Repeat the account limit in future simulations');
  const hint = el('p', { class: 'muted' });
  const button = el('button', { type: 'submit' }, 'Save simulated limit');
  const error = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const saved = el('p', { attrs: { role: 'status' } });
  const summary = el('div', { attrs: { 'aria-live': 'polite' } });
  const controls = el(
    'fieldset',
    {},
    el('div', { class: 'row end' }, field('Scope', scope), field('Monthly limit (USD)', cap)),
    hint,
    summary,
    renewal,
    error,
    el('div', { class: 'row' }, button, saved),
  );
  const form = el('form', {}, controls);
  const show = () => {
    const project = scope.value;
    const totals = project ? budget.projects.find((p) => p.projectId === project) : budget;
    const value = totals?.capUsdCents;
    const alert = totals?.alertsPercent.at(-1);
    summary.replaceChildren();
    if (
      totals &&
      (totals.grossPicoUsd !== '0' ||
        totals.reservedPicoUsd !== '0' ||
        (!project && budget.balancePicoUsd !== '0'))
    ) {
      summary.append(
        facts([
          ['Simulated usage', exact(totals.grossPicoUsd)],
          ['Reserved usage', exact(totals.reservedPicoUsd)],
        ]),
      );
      if (!project)
        summary.append(
          facts([
            ['Simulated balance', exact(budget.balancePicoUsd)],
            ['Prepaid funds on hold', exact(budget.heldPaidPicoUsd)],
          ]),
        );
      if (alert !== undefined)
        summary.append(
          el('p', { class: 'pd-notice' }, `You reached ${alert}% of this simulated budget.`),
        );
    }
    hint.textContent = project
      ? 'This limit includes free usage and cannot raise the account limit. It resets next month.'
      : 'This limit applies after free credit and resets to zero each month unless you choose to repeat it.';
    cap.value =
      value === undefined
        ? ''
        : String(value)
            .padStart(3, '0')
            .replace(/(\d{2})$/u, '.$1');
    cap.placeholder = 'Account limit only';
    renewal.hidden = !!project;
    recurring.disabled = !!project;
    recurring.checked = !project && budget.recurring;
    error.replaceChildren();
    saved.replaceChildren();
  };
  scope.onchange = show;
  form.oninput = () => {
    saved.replaceChildren();
    error.replaceChildren();
  };
  show();
  onSubmit(form, button, error, async () => {
    const capUsdCents = parseLimit(cap.value);
    if (capUsdCents === undefined) {
      error.textContent =
        'Enter a nonnegative USD limit with up to two decimal places, such as 0.29.';
      cap.focus();
      return;
    }
    controls.disabled = true;
    saved.replaceChildren();
    try {
      budget = await client.setBudget({
        month: budget.month,
        version: budget.version,
        capUsdCents,
        ...(scope.value ? { projectId: scope.value } : { recurring: recurring.checked }),
      });
      show();
      saved.textContent = 'Simulation saved.';
    } finally {
      controls.disabled = false;
    }
  });
  return el(
    'section',
    { class: 'pd-panel settings-group' },
    el('h2', {}, 'Simulate a budget'),
    el(
      'p',
      {},
      'Saving a limit only changes this simulation. It cannot start billing, change live limits or authorize a future payment.',
    ),
    form,
  );
}

export async function budgetPage(): Promise<HTMLElement> {
  const rates = await catalog();
  const account = state.session.account;
  const heading = el('h1', {}, 'Monthly quote and budgets');
  if (!account || !rates)
    return el(
      'div',
      {},
      heading,
      el('p', {}, 'Estimates are unavailable here.'),
      link('#/account', 'Back to account', 'text-link'),
    );
  const [current, projects] = await Promise.all([client.statement(), client.listProjects()]);
  const own = projects.filter((p) => p.ownerId === account.id);
  const names = new Map(
    own.map((p) => [
      p.id,
      own.some((other) => other.id !== p.id && other.name === p.name)
        ? p.name + ' · ' + p.id
        : p.name || p.id,
    ]),
  );
  const month = el('input', {
    type: 'month',
    required: true,
    min: rates.quoteEffectiveFrom.slice(0, 7),
    max: current.month,
    value: current.month,
  });
  const load = el('button', { type: 'submit', class: 'secondary' }, 'View month');
  const form = el('form', { class: 'row end' }, field('Month (UTC)', month), load);
  const error = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const report = el('div', { class: 'stack', attrs: { 'aria-live': 'polite' } });
  const show = (statement: ISupplyStatement) => {
    if (statement.version !== rates.id || statement.budget.version !== rates.id) {
      report.replaceChildren('The price schedule changed. Refresh to view the current rates.');
      return;
    }
    report.replaceChildren(quoteDetails(statement, names));
    if (statement.month === current.month) report.append(budgetEditor(statement.budget, names));
  };
  show(current);
  onSubmit(form, load, error, async () => {
    month.disabled = true;
    report.replaceChildren();
    try {
      show(await client.statement(month.value));
    } finally {
      month.disabled = false;
    }
  });
  return el(
    'div',
    { class: 'supply personal-settings' },
    link('#/account', 'Back to account', 'text-link'),
    heading,
    el('p', { class: 'muted' }, 'Billing is off. ', link('#/plan', 'See rates', 'text-link')),
    form,
    error,
    report,
  );
}
