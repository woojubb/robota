// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ISupplyStatement } from '@robota-sdk/agent-platform/client';
import { client, state } from '../console/state.js';
import { budgetPage, pricingSection } from '../console/views/supply.js';

import { catalog } from './console-catalog.js';

const statement = (month = '2027-01'): ISupplyStatement => ({
  month,
  version: catalog.id,
  liveBilling: false,
  amountDueUsdCents: 0,
  quote: {
    grossPicoUsd: '10016000000020000',
    netRoundedUsdCents: 1001500,
    freeMonthlyUsdCents: catalog.freeMonthlyUsdCents,
    unverified: 1,
    alertsPercent: [70, 90, 100],
    projects: [
      {
        projectId: 'p',
        version: catalog.id,
        month,
        grossPicoUsd: '10016000000020000',
        unverified: 1,
        lines: [
          { key: 'paidSearch', quantity: 1, amountPicoUsd: '10000000000' },
          { key: 'cacheRead', quantity: 1, amountPicoUsd: '20000' },
          { key: 'output', quantity: 10015990000, amountPicoUsd: '10015990000000000' },
        ],
      },
    ],
  },
  budget: {
    month,
    version: catalog.id,
    freeMonthlyUsdCents: catalog.freeMonthlyUsdCents,
    capUsdCents: 0,
    recurring: false,
    grossPicoUsd: '0',
    reservedPicoUsd: '0',
    paidPicoUsd: '0',
    paidRoundedUsdCents: 0,
    balancePicoUsd: '0',
    heldPaidPicoUsd: '0',
    alertsPercent: [],
    projects: [
      {
        projectId: 'p',
        capUsdCents: 50,
        grossPicoUsd: '0',
        reservedPicoUsd: '0',
        alertsPercent: [],
      },
    ],
  },
});
const input = (type: string) => document.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
const save = () => input('text').form!.requestSubmit();

describe('supply estimates and budget simulation', () => {
  beforeEach(() => {
    state.session.account = {
      id: 'owner',
      role: 'member',
      email: 'user@example.org',
      status: 'active',
      createdAt: '2026-12-29T00:00:00Z',
    };
    vi.spyOn(client, 'pricing').mockResolvedValue(catalog);
    vi.spyOn(client, 'statement').mockImplementation(async (month) => statement(month));
    vi.spyOn(client, 'setBudget').mockImplementation(async (body) => ({
      ...statement().budget,
      ...body,
    }));
    vi.spyOn(client, 'listProjects').mockResolvedValue([
      {
        id: 'p',
        name: 'Example',
        ownerId: 'owner',
        status: 'active',
        limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1 },
        createdAt: '2026-12-29T00:00:00Z',
      },
    ]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete state.session.account;
    document.body.replaceChildren();
  });
  it('publishes the supplied model and unit prices without requiring a session or payment', () => {
    delete state.session.account;
    const page = pricingSection(catalog);
    expect(page.textContent).toContain('Rate (USD)');
    expect(page.textContent).toContain('shares $1.00 across');
    expect(page.textContent).toContain('from $10.00 in $1.00 steps');
    const prices = [...page.querySelectorAll('tbody tr')].map((row) => row.textContent);
    expect(prices).toContain('Cache write (5m)1M tokens$0.25');
    expect(prices).toContain('Paid searchEach$0.01');
    expect(prices).toContain('Model callEach$0.0003');
    expect(prices).toContain('Scheduled occurrenceEach$0.0001');
    expect(page.textContent).toContain('2026-12-29');
    expect(page.querySelector('a[href="#/account/budget"]')).toBeNull();
    expect(client.statement).not.toHaveBeenCalled();
  });
  it('shows uncertainty, quantities and the exact gross alongside a zero amount due', async () => {
    const page = await budgetPage();
    expect(page.textContent).toContain('$10,016.00000002');
    expect(page.textContent).toContain('$10,015.00');
    expect(page.textContent).toContain('$0.01');
    expect(page.textContent).toContain('$0.00000002');
    expect(page.textContent).toContain('Amount due$0.00');
    expect(page.textContent).toMatch(/100%.*free/i);
    expect(page.textContent).toContain('unverified');
    expect(page.textContent).toContain('Paid search');
    expect(page.querySelector('a[href="#/projects/p/usage"]')?.textContent).toContain('Example');
  });
  it('shows the selected budget and outstanding holds without treating a quote as a payment', async () => {
    const data = statement();
    Object.assign(data.budget, {
      alertsPercent: [70, 90],
      balancePicoUsd: '25000000000000',
      heldPaidPicoUsd: '1250000000000',
      reservedPicoUsd: '4250000000001',
    });
    vi.mocked(client.statement).mockResolvedValue(data);
    const page = await budgetPage();
    expect(page.textContent).toContain('Simulated balance$25.00');
    expect(page.textContent).toContain('Reserved usage$4.250000000001');
    expect(page.textContent).toContain('Prepaid funds on hold$1.25');
    expect(page.textContent).toContain('90% of this simulated budget');
    expect(page.textContent).toContain('Amount due$0.00');
  });
  it('presents historical months read-only and saves scoped simulations with explicit recurrence only', async () => {
    document.body.append(await budgetPage());
    input('text').value = '50.29';
    expect(input('checkbox').checked).toBe(false);
    input('checkbox').click();
    save();
    await vi.waitFor(() =>
      expect(client.setBudget).toHaveBeenCalledWith({
        month: '2027-01',
        version: catalog.id,
        capUsdCents: 5029,
        recurring: true,
      }),
    );
    const scope = document.querySelector('select')!;
    scope.value = 'p';
    scope.dispatchEvent(new Event('change'));
    expect(input('text').value).toBe('0.50');
    input('text').value = '.8';
    save();
    await vi.waitFor(() =>
      expect(client.setBudget).toHaveBeenCalledWith({
        month: '2027-01',
        version: catalog.id,
        capUsdCents: 80,
        projectId: 'p',
      }),
    );
    input('month').value = '2026-12';
    input('month').form!.requestSubmit();
    await vi.waitFor(() => expect(input('text')).toBeNull());
    expect(client.statement).toHaveBeenCalledWith('2026-12');
    expect(input('month').min).toBe('2026-12');
  });
  it.each(['0.001', '-1', '1e3', '1,000', '90071992547409.92'])(
    'rejects a limit of %s without sending a rounded amount',
    async (value) => {
      document.body.append(await budgetPage());
      input('text').value = value;
      save();
      await vi.waitFor(() =>
        expect(input('text').form!.querySelector('[role="alert"]')?.textContent).toMatch(/USD/),
      );
      expect(client.setBudget).not.toHaveBeenCalled();
    },
  );
  it('round-trips the largest safe cent amount without floating point conversion', async () => {
    document.body.append(await budgetPage());
    input('text').value = '90071992547409.91';
    save();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Simulation saved.'));
    expect(client.setBudget).toHaveBeenCalledWith(
      expect.objectContaining({ capUsdCents: Number.MAX_SAFE_INTEGER }),
    );
    expect(input('text').value).toBe('90071992547409.91');
  });
  it('refuses an unsupported currency before loading any private estimates', async () => {
    const other = { ...catalog };
    Object.assign(other, { currency: 'EUR' });
    vi.mocked(client.pricing).mockResolvedValue(other);
    const page = await budgetPage();
    expect(page.textContent).toMatch(/unavailable/i);
    expect(client.statement).not.toHaveBeenCalled();
  });
  it('hides obsolete prices and limits when the catalog changes mid-request', async () => {
    vi.mocked(client.statement).mockResolvedValue({ ...statement(), version: 'expired' });
    const page = await budgetPage();
    expect(page.textContent).toMatch(/refresh/i);
    expect(page.textContent).not.toContain('Estimated');
    expect(page.querySelector('input[type="text"]')).toBeNull();
  });
  it('hides all private estimates if this host offers no catalog', async () => {
    vi.mocked(client.pricing).mockResolvedValue(null);
    const page = await budgetPage();
    expect(page.textContent).toMatch(/unavailable/i);
    expect(client.statement).not.toHaveBeenCalled();
    expect(page.querySelector('form')).toBeNull();
  });
});
