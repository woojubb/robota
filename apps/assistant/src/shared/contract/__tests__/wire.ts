/**
 * Every request a page of a signed-in person makes, as it stands on the wire. A page loaded before a
 * delivery talks to the server after it, and the other way round, so a line here changes only together
 * with a plan for that.
 */
export const WIRE: readonly (readonly [route: string, sent: string, body?: object])[] = [
  ['GET /start', 'GET /api/me/start'],
  ['GET /changes', 'GET /api/me/changes?after=7&wait=20&looking=1'],
  ['POST /messages', 'POST /api/me/messages', { id: 'm1', text: 'Hi', at: '2026-12-20' }],
  ['GET /thread', 'GET /api/me/thread?before=40'],
  ['DELETE /turns/:id/words', 'DELETE /api/me/turns/a_b-1/words', {}],
  ['POST /turns/:id/again', 'POST /api/me/turns/a_b-1/again', {}],
  ['POST /turns/:id/stop', 'POST /api/me/turns/a_b-1/stop', {}],
  ['GET /agenda', 'GET /api/me/agenda'],
  ['POST /agenda', 'POST /api/me/agenda', { kind: 'todo', title: 'Milk' }],
  ['PATCH /agenda/:id', 'PATCH /api/me/agenda/a_b-1', { state: 'done' }],
  ['DELETE /agenda/:id', 'DELETE /api/me/agenda/a_b-1', {}],
  ['POST /occurrences/:id', 'POST /api/me/occurrences/a_b-1', { answer: 'hour' }],
  ['GET /memories', 'GET /api/me/memories'],
  ['POST /memories', 'POST /api/me/memories', { text: 'likes tea', about: 'me' }],
  ['PUT /memories/:id', 'PUT /api/me/memories/a_b-1', { text: 'likes coffee' }],
  ['GET /memories/:id/words', 'GET /api/me/memories/a_b-1/words'],
  ['DELETE /memories/:id', 'DELETE /api/me/memories/a_b-1?words=1', {}],
  ['DELETE /memories', 'DELETE /api/me/memories', { confirm: true }],
  ['POST /actions/:id', 'POST /api/me/actions/a_b-1', { approve: false }],
  ['POST /mcp-approvals/:id', 'POST /api/me/mcp-approvals/a_b-1', { approve: false }],
  ['GET /connections', 'GET /api/me/connections'],
  ['POST /connections', 'POST /api/me/connections', { name: 'calendar', url: 'https://calendar.example/mcp' }],
  ['PATCH /connections/:id', 'PATCH /api/me/connections/a_b-1', { enabledTools: ['list_events'] }],
  ['DELETE /connections/:id', 'DELETE /api/me/connections/a_b-1', {}],
  ['GET /profile', 'GET /api/me/profile'],
  ['PATCH /profile', 'PATCH /api/me/profile', { callMe: 'Jo' }],
  [
    'PUT /devices',
    'PUT /api/me/devices',
    { endpoint: 'e', keys: { p256dh: 'p', auth: 'a' }, label: 'l' },
  ],
  ['DELETE /devices', 'DELETE /api/me/devices', { endpoint: 'e' }],
  ['POST /shown', 'POST /api/me/shown', { pos: 4 }],
  ['GET /export', 'GET /api/me/export'],
];
