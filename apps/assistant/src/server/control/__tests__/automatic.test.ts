import { expect, it, vi } from 'vitest';
import { capture } from '../../../shared/__tests__/browser-capture';
import type { TRemoteAnswer } from '../../../shared/remote-browser';
import { stage } from '../../__tests__/stage';

const route = 'POST /remote-browser';
const control = '55278b66-8e58-4b9a-a124-b986b02f5620';
const run = '55278b66-8e58-4b9a-a124-b986b02f5621';
const next = '55278b66-8e58-4b9a-a124-b986b02f5622';
const instruction = 'Read the first article';
const start = { action: 'auto', run, instruction };
const pause = { action: 'pause', run };
const targets = [{ x: 0, y: 0, kind: 'link' as const }];
const session = 'owner';
const click = { action: 'click', target: 1, text: 'Opening the first article' };

async function setup() {
  const observe = vi.fn(
    async (): Promise<{ manual: true } | { capture: typeof capture; targets: typeof targets }> => ({
      capture,
      targets,
    }),
  );
  const advance = vi.fn(async (): Promise<'moved' | 'manual' | 'stale' | 'changed'> => 'moved');
  const auth = vi.fn(async () => true);
  const browser = {
    observe,
    advance,
    snapshot: vi.fn(async () => capture),
    click: vi.fn(async () => true),
    acquire: async () => 'tab',
    view: async () => 'viewer',
    close: async () => undefined,
  };
  const s = stage({ host: { remoteBrowser: browser, sessionCurrent: auth } });
  const send = async (fields: Record<string, unknown>, who = session) =>
    (await s.request<TRemoteAnswer>(route, { body: { control, ...fields }, session: who })).body;
  const put = vi.spyOn(s.host.platform, 'putRun');
  const model = vi.fn((): unknown => click);
  s.platform.state.script = () => [{ output: JSON.stringify(model()) }];
  expect(await send({ action: 'start', url: 'https://www.example.org/login' })).toHaveProperty(
    'viewer',
  );
  return { s, send, observe, advance, auth, put, model, browser };
}

it('hands sign-in to the person, then follows links and scrolls from fresh frames without click confirmations', async () => {
  const { send, observe, advance, put, model, s } = await setup();
  observe.mockResolvedValueOnce({ manual: true });
  expect(await send(start)).toEqual({ status: 'manual' });
  expect(put).not.toHaveBeenCalled();
  model
    .mockReturnValueOnce(click)
    .mockReturnValueOnce({ action: 'down', text: 'Reading further' })
    .mockReturnValueOnce({ action: 'done', text: 'The article is about winter' });
  const first = await send({ ...start, run: next });
  if (first.status !== 'progress') throw new Error('Expected first action');
  expect(advance).toHaveBeenCalledWith(
    'tab',
    capture,
    { action: 'click', x: 0, y: 0 },
    expect.any(Function),
    expect.any(Function),
  );
  expect(put.mock.calls[0]?.[1].request).toMatchObject({
    visualInput: capture,
    input: instruction,
    maxModelCalls: 1,
  });
  const step = { action: 'step', run: next, ticket: first.ticket };
  expect(await send(step, 'another')).toEqual({ status: 'closed' });
  expect(await send({ action: 'snapshot' })).toEqual({ status: 'busy' });
  const second = await send(step);
  if (second.status !== 'progress') throw new Error('Expected second action');
  expect(await send(step)).toEqual({ status: 'stale' });
  expect(await send({ ...step, ticket: second.ticket })).toEqual({
    status: 'done',
    text: 'The article is about winter',
  });
  expect(await send({ ...step, ticket: second.ticket })).toEqual({ status: 'stale' });
  expect(await send({ ...start, run: next })).toEqual({ status: 'stale' });
  expect(observe).toHaveBeenCalledTimes(4);
  expect(advance).toHaveBeenCalledTimes(2);
  expect(s.core.today('remoteScreenRequests')).toBe(3);
  const records = s.sql
    .all("SELECT name FROM sqlite_master WHERE type='table'")
    .map(({ name }) => s.sql.all('SELECT * FROM ' + String(name)));
  for (const secret of [instruction, first.ticket, capture.jpeg, click.text])
    expect(JSON.stringify([records, s.world.logs])).not.toContain(secret);
});

it('remembers even an early takeover and cannot revive an old task', async () => {
  const { send, advance } = await setup();
  expect(await send(pause, 'elsewhere')).toEqual({ status: 'closed' });
  expect(await send(pause)).toEqual({ status: 'paused' });
  expect(await send(start)).toEqual({ status: 'stale' });
  expect(advance).not.toHaveBeenCalled();
  const result = await send({ ...start, run: next });
  if (result.status !== 'progress') throw new Error('Expected a step');
  expect(await send({ ...pause, run: next })).toEqual({ status: 'paused' });
  expect(await send({ action: 'step', run: next, ticket: result.ticket })).toEqual({
    status: 'stale',
  });
  expect(advance).toHaveBeenCalledTimes(1);
});

it.each([
  { ...click, target: 2 },
  { ...click, url: 'https://www.example.org' },
  { ...click, action: 'submit' },
  { ...click, x: 0, y: 0 },
  { ...click, target: '1' },
  null,
])('denies malformed or invented moves %j', async (invalid) => {
  const { send, advance, model } = await setup();
  model.mockReturnValueOnce(invalid);
  expect(await send(start)).toEqual({ status: 'unavailable' });
  expect(advance).not.toHaveBeenCalled();
});

function gate() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { enter, release, entered, wait };
}

it('a takeover during inference releases the viewer immediately and ignores the late decision', async () => {
  const { send, s, advance } = await setup();
  const held = gate();
  const reserve = s.host.service.reserve;
  vi.spyOn(s.host.service, 'reserve').mockImplementationOnce(async (input) => {
    held.enter();
    await held.wait;
    return reserve(input);
  });
  const pending = send(start);
  await held.entered;
  expect(await send(start)).toEqual({ status: 'stale' });
  expect(await send(pause)).toEqual({ status: 'paused' });
  expect(await send({ action: 'snapshot' })).toHaveProperty('frame');
  held.release();
  expect(await pending).toEqual({ status: 'closed' });
  expect(advance).not.toHaveBeenCalled();
});

it('does not release the viewer until an already issued step settles', async () => {
  const { send, advance } = await setup();
  const held = gate();
  advance.mockImplementationOnce(async () => {
    held.enter();
    await held.wait;
    return 'moved';
  });
  const pending = send(start);
  await held.entered;
  const taking = send(pause);
  expect(await send({ action: 'snapshot' })).toEqual({ status: 'busy' });
  held.release();
  expect(await taking).toEqual({ status: 'paused' });
  expect(await pending).toEqual({ status: 'closed' });
  expect(await send({ action: 'snapshot' })).toHaveProperty('frame');
  expect(advance).toHaveBeenCalledTimes(1);
});

it('does not acknowledge a safe handover after an ambiguous navigation', async () => {
  const { send, advance, s } = await setup();
  const held = gate();
  advance.mockImplementationOnce(async () => {
    held.enter();
    await held.wait;
    throw new Error('private text');
  });
  const pending = send(start);
  await held.entered;
  const taking = send(pause);
  held.release();
  expect(await taking).toEqual({ status: 'closed' });
  expect(await pending).toEqual({ status: 'closed' });
  expect(await send({ ...start, run: next })).toEqual({ status: 'closed' });
  expect(advance).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(s.world.logs)).not.toContain('private text');
});

it('cannot re-use a lost result or act after restart', async () => {
  const { send, advance, s } = await setup();
  const progress = await send(start);
  if (progress.status !== 'progress') throw new Error('Expected a step');
  s.restart();
  expect(await send({ action: 'step', run, ticket: progress.ticket })).toEqual({
    status: 'closed',
  });
  expect(advance).toHaveBeenCalledTimes(1);
});

it('drops an unchanged repeated move, never guessing at a different destination', async () => {
  const { send, advance } = await setup();
  const first = await send(start);
  if (first.status !== 'progress') throw new Error('Expected a step');
  const step = { action: 'step', run, ticket: first.ticket };
  const results = await Promise.all([send(step), send(step)]);
  expect(results.map((result) => result.status).sort()).toEqual(['manual', 'stale']);
  expect(advance).toHaveBeenCalledTimes(1);
});

it('does not cross a shared allowance or use the final observation to start another move', async () => {
  const { send, s, put, advance } = await setup();
  for (let i = 0; i < 11; i++) s.core.takeToday('remoteScreenRequests', 12);
  expect(await send(start)).toEqual({ status: 'limit' });
  expect(await send({ ...start, run: next })).toEqual({ status: 'limit' });
  expect(put).toHaveBeenCalledTimes(1);
  expect(advance).not.toHaveBeenCalled();
});

it('rejects session mutations and rechecks sign-in before the next action', async () => {
  const { send, auth, s, model, advance } = await setup();
  for (const extra of [
    { ...start, run: 'x' },
    { ...start, control, point: { x: 1, y: 1 } },
    { ...start, instruction: ' ' },
    { ...pause, ticket: next },
    { action: 'step', run, ticket: 'not-a-ticket' },
    { action: 'step', run, ticket: next, instruction },
  ])
    expect((await s.request(route, { body: { ...extra, control }, session })).status).toBe(400);
  model.mockImplementationOnce(() => {
    auth.mockResolvedValue(false);
    return click;
  });
  expect(await send(start)).toEqual({ status: 'closed' });
  expect(advance).not.toHaveBeenCalled();
});

it('stops a pending observation when the person closes the viewer', async () => {
  const { observe, send, put } = await setup();
  const held = gate();
  observe.mockImplementationOnce(async () => {
    held.enter();
    await held.wait;
    return { capture, targets };
  });
  const pending = send(start);
  await held.entered;
  expect(await send({ action: 'stop' })).toEqual({ status: 'closed' });
  held.release();
  expect(await pending).toEqual({ status: 'closed' });
  expect(put).not.toHaveBeenCalled();
});

it('requires another observation and a new model choice after the page changed before dispatch', async () => {
  const { send, advance, model, observe } = await setup();
  advance.mockResolvedValueOnce('changed');
  model.mockReturnValueOnce(click).mockReturnValueOnce({ action: 'done', text: 'Visible now' });
  const one = await send(start);
  if (one.status !== 'refreshing') throw new Error('Expected a fresh observation ticket');
  expect(one).not.toHaveProperty('text');
  expect(await send({ action: 'step', run, ticket: one.ticket })).toEqual({
    status: 'done',
    text: 'Visible now',
  });
  expect(await send({ action: 'step', run, ticket: one.ticket })).toEqual({ status: 'stale' });
  expect(observe).toHaveBeenCalledTimes(2);
  expect(model).toHaveBeenCalledTimes(2);
  expect(advance).toHaveBeenCalledTimes(1);
});

it.each(['pause', 'changed'] as const)(
  'allows at most one fresh decision and respects %s',
  async (cause) => {
    const { send, advance, observe } = await setup();
    advance.mockResolvedValue('changed');
    const one = await send(start);
    if (one.status !== 'refreshing') throw new Error('Expected a fresh observation ticket');
    if (cause === 'pause') expect(await send(pause)).toEqual({ status: 'paused' });
    expect(await send({ action: 'step', run, ticket: one.ticket })).toEqual({
      status: cause === 'pause' ? 'stale' : 'manual',
    });
    expect(observe).toHaveBeenCalledTimes(cause === 'pause' ? 1 : 2);
  },
);
