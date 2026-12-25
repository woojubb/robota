import { Text } from 'ink';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { driveClock, mount, passTime, settle } from '../../__tests__/helpers/ink-input.js';
import { DETAIL_REFRESH_INTERVAL_MS, useExecutionDetailPage } from '../useExecutionDetailPage.js';

import type {
  IExecutionDetailPage,
  IExecutionWorkspaceEntry,
  IExecutionWorkspaceSnapshot,
} from '@robota-sdk/agent-interface/execution';

const entry: IExecutionWorkspaceEntry = {
  id: 'task:fork',
  sourceId: 'fork',
  kind: 'background_task',
  taskKind: 'agent',
  origin: { kind: 'slash_command', sessionId: 'parent' },
  status: 'running',
  state: 'working',
  title: 'fork',
  unread: false,
  attention: 'none',
  visibility: 'default',
  updatedAt: '2026-11-05',
  controls: ['select', 'send', 'attach'],
  resumeSessionId: 'fork-session',
};
const snapshot = (updatedAt: string): IExecutionWorkspaceSnapshot => ({
  sessionId: 'parent',
  selectedEntryId: entry.id,
  updatedAt,
  entries: [entry],
});

describe('live detail refresh', () => {
  it('coalesces a burst and still renders a read already in flight', async () => {
    driveClock();
    let finish!: (page: IExecutionDetailPage) => void;
    const read = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<IExecutionDetailPage>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue({
        entryId: entry.id,
        records: [{ id: 'new', kind: 'message', text: 'newest' }],
      });
    function Probe({ state }: { state: IExecutionWorkspaceSnapshot }): React.ReactElement {
      const detail = useExecutionDetailPage({ entry, snapshot: state, read });
      return <Text>{detail.page?.records[0]?.text ?? 'empty'}</Text>;
    }
    const view = await mount(<Probe state={snapshot('0')} />);
    expect(read).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 10; i++) {
      await settle(() => view.rerender(<Probe state={snapshot(String(i))} />));
    }
    await passTime(DETAIL_REFRESH_INTERVAL_MS);
    expect(read).toHaveBeenCalledTimes(1);

    await settle(() =>
      finish({ entryId: entry.id, records: [{ id: 'old', kind: 'message', text: 'first' }] }),
    );
    expect(view.lastFrame()).toContain('first');
    await passTime(DETAIL_REFRESH_INTERVAL_MS - 1);
    expect(read).toHaveBeenCalledTimes(1);
    await passTime(1);
    expect(view.lastFrame()).toContain('newest');
    await passTime(DETAIL_REFRESH_INTERVAL_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
