// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ISupplyStatement } from '../contracts/supply.js';
import { client, state } from '../console/state.js';
import { budgetPage, pricingSection } from '../console/views/supply.js';

import { catalog } from './console-catalog.js';

const statement = (month = '2027-01'): ISupplyStatement => ({
  month,
  version: catalog.id,
  liveBilling: false,
  amountDueKrw: 0,
  quote: {
    grossNanoKrw: '1016000000001',
    netRoundedKrw: 16,
    freeMonthlyKrw: 1000,
    unverified: 1,
    alertsPercent: [70, 90, 100],
    projects: [
      {
        projectId: 'p',
        version: catalog.id,
        month,
        grossNanoKrw: '1016000000001',
        unverified: 1,
        lines: [{ key: 'paidSearch', quantity: 1, amountNanoKrw: '16000000000' }],
      },
    ],
  },
  budget: {
    month,
    version: catalog.id,
    freeMonthlyKrw: 1000,
    capKrw: 0,
    recurring: false,
    grossNanoKrw: '0',
    reservedNanoKrw: '0',
    paidNanoKrw: '0',
    paidRoundedKrw: 0,
    balanceNanoKrw: '0',
    heldPaidNanoKrw: '0',
    alertsPercent: [],
    projects: [
      { projectId: 'p', capKrw: 50, grossNanoKrw: '0', reservedNanoKrw: '0', alertsPercent: [] },
    ],
  },
});
const input = (type: string) => document.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
const save = () => input('number').form!.requestSubmit();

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
    expect(page.textContent).toContain('₩312.5');
    expect(page.textContent).toContain('Paid search');
    expect(page.textContent).toContain('₩16');
    expect(page.textContent).toContain('2026-12-29');
    expect(page.querySelector('a[href="#/account/budget"]')).toBeNull();
    expect(client.statement).not.toHaveBeenCalled();
  });
  it('shows uncertainty, quantities and the exact gross alongside a zero amount due', async () => {
    const page = await budgetPage();
    expect(page.textContent).toContain('₩1,016.000000001');
    expect(page.textContent).toContain('Amount due₩0');
    expect(page.textContent).toMatch(/100%.*free/i);
    expect(page.textContent).toContain('unverified');
    expect(page.textContent).toContain('Paid search');
    expect(page.querySelector('a[href="#/projects/p/usage"]')?.textContent).toContain('Example');
  });
  it('shows the selected budget and outstanding holds without treating a quote as a payment', async () => {
    const data = statement();
    Object.assign(data.budget, {
      alertsPercent: [70, 90],
      balanceNanoKrw: '25000000000',
      heldPaidNanoKrw: '1250000000',
      reservedNanoKrw: '4250000000',
    });
    vi.mocked(client.statement).mockResolvedValue(data);
    const page = await budgetPage();
    expect(page.textContent).toContain('Simulated balance₩25');
    expect(page.textContent).toContain('Reserved usage₩4.25');
    expect(page.textContent).toContain('Prepaid funds on hold₩1.25');
    expect(page.textContent).toContain('90% of this simulated budget');
    expect(page.textContent).toContain('Amount due₩0');
  });
  it('presents historical months read-only and saves scoped simulations with explicit recurrence only', async () => {
    document.body.append(await budgetPage());
    input('number').value = '5000';
    expect(input('checkbox').checked).toBe(false);
    input('checkbox').click();
    save();
    await vi.waitFor(() =>
      expect(client.setBudget).toHaveBeenCalledWith({
        month: '2027-01',
        version: catalog.id,
        capKrw: 5000,
        recurring: true,
      }),
    );
    const scope = document.querySelector('select')!;
    scope.value = 'p';
    scope.dispatchEvent(new Event('change'));
    expect(input('number').value).toBe('50');
    input('number').value = '80';
    save();
    await vi.waitFor(() =>
      expect(client.setBudget).toHaveBeenCalledWith({
        month: '2027-01',
        version: catalog.id,
        capKrw: 80,
        projectId: 'p',
      }),
    );
    input('month').value = '2026-12';
    input('month').form!.requestSubmit();
    await vi.waitFor(() => expect(input('number')).toBeNull());
    expect(client.statement).toHaveBeenCalledWith('2026-12');
    expect(input('month').min).toBe('2026-12');
  });
  it('hides all private estimates if this host offers no catalog', async () => {
    vi.mocked(client.pricing).mockResolvedValue(null);
    const page = await budgetPage();
    expect(page.textContent).toMatch(/unavailable/i);
    expect(client.statement).not.toHaveBeenCalled();
    expect(page.querySelector('form')).toBeNull();
  });
});
