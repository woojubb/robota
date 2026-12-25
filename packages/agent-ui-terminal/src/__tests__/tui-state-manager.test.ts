/**
 * Unit tests for TuiStateManager — pure TypeScript, no React.
 * Tests event → state transitions that must survive any refactoring.
 */

import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { STREAMING_DEBOUNCE_MS, TuiStateManager } from '../tui-state-manager.js';
import type { IExecutionResult, IToolState } from '@robota-sdk/agent-interface/session';

function makeResult(overrides?: Partial<IExecutionResult>): IExecutionResult {
  return {
    response: 'test response',
    history: [],
    toolSummaries: [],
    contextState: {
      usedPercentage: 10,
      remainingPercentage: 90,
      usedTokens: 1000,
      maxTokens: 200000,
    },
    ...overrides,
  };
}

describe('TuiStateManager', () => {
  // ── Streaming text ────────────────────────────────────────────

  it('accumulates streaming text on text_delta', () => {
    const mgr = new TuiStateManager();
    mgr.onTextDelta('Hello');
    mgr.onTextDelta(' world');
    expect(mgr.streamingText).toBe('Hello world');
  });

  it('clears streaming text on thinking=true', () => {
    const mgr = new TuiStateManager();
    mgr.onTextDelta('old text');
    mgr.onThinking(true);
    expect(mgr.streamingText).toBe('');
  });

  it('clears streaming text on complete', () => {
    const mgr = new TuiStateManager();
    mgr.onTextDelta('streaming');
    mgr.onComplete(makeResult());
    expect(mgr.streamingText).toBe('');
  });

  it('clears streaming text on interrupted', () => {
    const mgr = new TuiStateManager();
    mgr.onTextDelta('partial');
    mgr.onInterrupted();
    expect(mgr.streamingText).toBe('');
  });

  // ── Tool state ────────────────────────────────────────────────

  it('adds tool on tool_start', () => {
    const mgr = new TuiStateManager();
    const tool: IToolState = { toolName: 'Read', firstArg: 'file.ts', isRunning: true };
    mgr.onToolStart(tool);
    expect(mgr.activeTools).toHaveLength(1);
    expect(mgr.activeTools[0]!.toolName).toBe('Read');
  });

  it('updates tool on tool_end', () => {
    const mgr = new TuiStateManager();
    mgr.onToolStart({ toolName: 'Read', firstArg: 'file.ts', isRunning: true });
    mgr.onToolEnd({ toolName: 'Read', firstArg: 'file.ts', isRunning: false, result: 'success' });
    expect(mgr.activeTools[0]!.isRunning).toBe(false);
    expect(mgr.activeTools[0]!.result).toBe('success');
  });

  it('two parallel same-named calls are attributed by executionId, not by name+running order', () => {
    const mgr = new TuiStateManager();
    mgr.onToolStart({ toolName: 'Read', firstArg: 'a.ts', isRunning: true, executionId: 'exec-a' });
    mgr.onToolStart({ toolName: 'Read', firstArg: 'b.ts', isRunning: true, executionId: 'exec-b' });
    // The FIRST-started call (a.ts) finishes first, while the SECOND (b.ts) is still running.
    // `findLastIndex` by name+running alone would pick the most-recently-STARTED entry (b.ts) —
    // the wrong one — because it is still running and sits last in the array.
    mgr.onToolEnd({
      toolName: 'Read',
      firstArg: 'a.ts',
      isRunning: false,
      result: 'success',
      executionId: 'exec-a',
    });
    const a = mgr.activeTools.find((t) => t.executionId === 'exec-a');
    const b = mgr.activeTools.find((t) => t.executionId === 'exec-b');
    expect(a?.isRunning).toBe(false);
    expect(a?.firstArg).toBe('a.ts');
    expect(b?.isRunning).toBe(true);
    expect(b?.firstArg).toBe('b.ts');

    mgr.onToolEnd({
      toolName: 'Read',
      firstArg: 'b.ts',
      isRunning: false,
      result: 'success',
      executionId: 'exec-b',
    });
    expect(mgr.activeTools.every((t) => !t.isRunning)).toBe(true);
  });

  it('clears tools on thinking=true (next execution start)', () => {
    const mgr = new TuiStateManager();
    mgr.onToolStart({ toolName: 'Read', firstArg: '', isRunning: true });
    mgr.onThinking(true);
    expect(mgr.activeTools).toEqual([]);
  });

  it('clears tools on complete (tool summary now in messages)', () => {
    const mgr = new TuiStateManager();
    mgr.onToolStart({ toolName: 'Read', firstArg: '', isRunning: true });
    mgr.onComplete(makeResult());
    expect(mgr.activeTools).toEqual([]);
  });

  it('clears tools on interrupted (tool summary now in messages)', () => {
    const mgr = new TuiStateManager();
    mgr.onToolStart({ toolName: 'Read', firstArg: '', isRunning: true });
    mgr.onInterrupted();
    expect(mgr.activeTools).toEqual([]);
  });

  it('clears rendered history, streaming text, and active tools on explicit history clear', () => {
    const mgr = new TuiStateManager();
    mgr.addEntry({
      id: 'old',
      timestamp: new Date('2026-05-03T00:00:00.000Z'),
      category: 'chat',
      type: 'user',
      data: { role: 'user', content: 'old message' },
    });
    mgr.onTextDelta('partial');
    mgr.onToolStart({ toolName: 'Read', firstArg: 'file.ts', isRunning: true });

    mgr.clearHistory();

    expect(mgr.history).toEqual([]);
    expect(mgr.streamingText).toBe('');
    expect(mgr.activeTools).toEqual([]);
  });

  // ── Thinking state ────────────────────────────────────────────

  it('sets isThinking on thinking event', () => {
    const mgr = new TuiStateManager();
    mgr.onThinking(true);
    expect(mgr.isThinking).toBe(true);
    mgr.onThinking(false);
    expect(mgr.isThinking).toBe(false);
  });

  it('clears isAborting on thinking=false', () => {
    const mgr = new TuiStateManager();
    mgr.setAborting(true);
    expect(mgr.isAborting).toBe(true);
    mgr.onThinking(false);
    expect(mgr.isAborting).toBe(false);
  });

  // ── Context state ─────────────────────────────────────────────

  it('updates context on complete', () => {
    const mgr = new TuiStateManager();
    mgr.onComplete(
      makeResult({
        contextState: {
          usedPercentage: 50,
          remainingPercentage: 50,
          usedTokens: 5000,
          maxTokens: 10000,
        },
      }),
    );
    expect(mgr.contextState.percentage).toBe(50);
    expect(mgr.contextState.usedTokens).toBe(5000);
  });

  it('keeps used tokens alone when the session has no known window', () => {
    const mgr = new TuiStateManager();
    mgr.onComplete(makeResult({ contextState: { usedTokens: 5000 } }));
    expect(mgr.contextState).toEqual({ usedTokens: 5000 });
    mgr.onContextUpdate({ usedTokens: 6000 });
    expect(mgr.contextState).toEqual({ usedTokens: 6000 });
  });

  // ── Messages ──────────────────────────────────────────────────

  it('addMessage appends to messages', () => {
    const mgr = new TuiStateManager();
    mgr.addEntry({ role: 'user', content: 'hello' } as never);
    mgr.addEntry({ role: 'assistant', content: 'world' } as never);
    expect(mgr.history).toHaveLength(2);
  });

  it('addEntry is append-only — no windowing', () => {
    const mgr = new TuiStateManager();
    for (let i = 0; i < 110; i++) {
      mgr.addEntry({
        id: `${i}`,
        timestamp: new Date(),
        category: 'chat',
        type: 'user',
        data: { content: `msg ${i}` },
      } as never);
    }
    // No front-slicing: committed history must stay append-only so Ink <Static> can render it.
    expect(mgr.history).toHaveLength(110);
    expect(mgr.history[0]!.id).toBe('0');
  });

  it('syncHistory replaces with the authoritative session history — no windowing', () => {
    const mgr = new TuiStateManager();
    mgr.addUserEcho({ id: 'old', timestamp: new Date(), category: 'chat', type: 'user' } as never);
    // syncHistory is the SSOT replace: the session's full (growing) history becomes the committed list.
    mgr.syncHistory([
      { id: 'new1', timestamp: new Date(), category: 'chat', type: 'user' } as never,
      { id: 'new2', timestamp: new Date(), category: 'chat', type: 'assistant' } as never,
    ]);
    expect(mgr.history.map((e) => e.id)).toEqual(['new1', 'new2']);
  });

  it('keeps a local notice in place across a sync so the next answer still commits', () => {
    const entry = (id: string) =>
      ({ id, timestamp: new Date(), category: 'chat', type: 'user' }) as never;
    const mgr = new TuiStateManager();
    mgr.syncHistory([entry('s1')]);
    mgr.addEntry(entry('unknown-command-notice'));
    mgr.addUserEcho(entry('echo'));
    const committedBeforeSync = mgr.history.length;

    mgr.syncHistory([entry('s1'), entry('user'), entry('assistant'), entry('usage')]);

    expect(mgr.history.map((e) => e.id)).toEqual([
      's1',
      'unknown-command-notice',
      'user',
      'assistant',
      'usage',
    ]);
    // Ink <Static> prints only indices it has not printed yet: the answer must be among them.
    expect(mgr.history.slice(committedBeforeSync).map((e) => e.id)).toContain('assistant');
  });

  it('forgets local notices when the history is cleared', () => {
    const entry = (id: string) =>
      ({ id, timestamp: new Date(), category: 'chat', type: 'user' }) as never;
    const mgr = new TuiStateManager();
    mgr.addEntry(entry('notice'));
    mgr.clearHistory();
    mgr.syncHistory([entry('s1')]);

    expect(mgr.history.map((e) => e.id)).toEqual(['s1']);
  });

  it('syncHistory keeps the full session history without front-truncation', () => {
    const mgr = new TuiStateManager();
    const entries = Array.from(
      { length: 250 },
      (_, i) => ({ id: `${i}`, timestamp: new Date(), category: 'chat', type: 'user' }) as never,
    );
    mgr.syncHistory(entries);
    // No MAX cap: the committed list must keep every entry so Ink <Static> renders the growing tail.
    expect(mgr.history).toHaveLength(250);
    expect(mgr.history[0]!.id).toBe('0');
    expect(mgr.history[249]!.id).toBe('249');
  });

  // ── onChange notification ──────────────────────────────────────

  it('calls onChange on every non-debounced state change', () => {
    const mgr = new TuiStateManager();
    const onChange = vi.fn();
    mgr.onChange = onChange;

    mgr.onTextDelta('hi'); // debounced — does NOT call onChange immediately
    mgr.onToolStart({ toolName: 'Read', firstArg: '', isRunning: true });
    mgr.onThinking(true); // flushes debounce timer
    mgr.addEntry({ role: 'user', content: 'test' } as never);
    mgr.setAborting(true);
    mgr.setPendingPrompt('queued');
    mgr.setContextState({ percentage: 50, usedTokens: 5000, maxTokens: 10000 });

    expect(onChange).toHaveBeenCalledTimes(6);
  });

  it('onTextDelta debounces notify calls', () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const mgr = new TuiStateManager();
    const onChange = vi.fn();
    mgr.onChange = onChange;

    mgr.onTextDelta('a');
    mgr.onTextDelta('b');
    mgr.onTextDelta('c');

    expect(onChange).toHaveBeenCalledTimes(0);
    expect(mgr.streamingText).toBe('abc');

    vi.advanceTimersByTime(STREAMING_DEBOUNCE_MS - 1);
    expect(onChange).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(STREAMING_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('does not crash when onChange is null', () => {
    const mgr = new TuiStateManager();
    expect(() => mgr.onTextDelta('hi')).not.toThrow();
  });

  it('stores SDK execution workspace snapshots and preserves selected entry across updates', () => {
    const mgr = new TuiStateManager();
    const snapshot = {
      sessionId: 'session_1',
      selectedEntryId: 'main:session_1',
      updatedAt: '2026-05-09T00:00:00.000Z',
      entries: [
        {
          id: 'main:session_1',
          sourceId: 'session_1',
          kind: 'main_thread',
          origin: { kind: 'user_prompt', sessionId: 'session_1' },
          status: 'idle',
          state: 'completed',
          title: 'Main thread',
          unread: false,
          attention: 'none',
          visibility: 'default',
          updatedAt: '2026-05-09T00:00:00.000Z',
          controls: ['select'],
        },
        {
          id: 'task:agent_1',
          sourceId: 'agent_1',
          kind: 'background_task',
          origin: { kind: 'slash_command', sessionId: 'session_1' },
          taskKind: 'agent',
          status: 'running',
          state: 'working',
          title: 'Explore',
          unread: false,
          attention: 'none',
          visibility: 'default',
          updatedAt: '2026-05-09T00:00:01.000Z',
          controls: ['select', 'cancel'],
        },
      ],
    } as const;

    mgr.syncExecutionWorkspaceSnapshot(snapshot);
    mgr.selectExecutionWorkspaceEntry('task:agent_1');
    mgr.syncExecutionWorkspaceSnapshot({ ...snapshot, updatedAt: '2026-05-09T00:00:02.000Z' });

    expect(mgr.selectedExecutionEntryId).toBe('task:agent_1');
    expect(mgr.executionWorkspaceSnapshot?.selectedEntryId).toBe('task:agent_1');
  });

  // ── Display order: Tool → Fixture Agent ──────────────────────────────

  it('streaming state is cleared on complete (tools moved to messages)', () => {
    const mgr = new TuiStateManager();
    mgr.onThinking(true);
    mgr.onTextDelta('streaming response');
    mgr.onToolStart({ toolName: 'Read', firstArg: 'f.ts', isRunning: true });
    mgr.onToolEnd({ toolName: 'Read', firstArg: 'f.ts', isRunning: false, result: 'success' });

    expect(mgr.streamingText).toBe('streaming response');
    expect(mgr.activeTools).toHaveLength(1);

    mgr.onComplete(makeResult());

    // After complete: streaming cleared, tools cleared
    expect(mgr.streamingText).toBe('');
    expect(mgr.activeTools).toEqual([]);
    // Tool info is now in InteractiveSession's messages (not managed here)
  });

  it('streaming state is cleared on abort (tools moved to messages)', () => {
    const mgr = new TuiStateManager();
    mgr.onThinking(true);
    mgr.onTextDelta('partial');
    mgr.onToolStart({ toolName: 'Bash', firstArg: 'ls', isRunning: true });

    mgr.onInterrupted();

    expect(mgr.streamingText).toBe('');
    expect(mgr.activeTools).toEqual([]);
  });

  // ── Full lifecycle: streaming → completion message order ──────

  it('during streaming: tools and text visible in StreamingIndicator state', () => {
    const mgr = new TuiStateManager();

    // Execution starts
    mgr.onThinking(true);

    // Tools arrive
    mgr.onToolStart({ toolName: 'Read', firstArg: 'file.ts', isRunning: true });
    mgr.onToolEnd({ toolName: 'Read', firstArg: 'file.ts', isRunning: false, result: 'success' });
    mgr.onToolStart({ toolName: 'Edit', firstArg: 'file.ts', isRunning: true });

    // Streaming text arrives
    mgr.onTextDelta('Here is the ');
    mgr.onTextDelta('result');

    // During streaming: both active
    expect(mgr.activeTools).toHaveLength(2);
    expect(mgr.streamingText).toBe('Here is the result');
    expect(mgr.isThinking).toBe(true);
  });

  it('after completion: streaming cleared, messages synced from session', () => {
    const mgr = new TuiStateManager();

    mgr.onThinking(true);
    mgr.onToolStart({ toolName: 'Read', firstArg: 'f.ts', isRunning: true });
    mgr.onToolEnd({ toolName: 'Read', firstArg: 'f.ts', isRunning: false, result: 'success' });
    mgr.onTextDelta('response text');

    // Complete event fires, then thinking ends
    mgr.onComplete(makeResult());
    mgr.onThinking(false);

    // StreamingIndicator state: cleared
    expect(mgr.streamingText).toBe('');
    expect(mgr.activeTools).toEqual([]);
    expect(mgr.isThinking).toBe(false);

    // Simulate InteractiveSession history entries being synced
    mgr.syncHistory([
      { id: '1', timestamp: new Date(), category: 'chat', type: 'user' } as never,
      { id: '2', timestamp: new Date(), category: 'event', type: 'tool-summary' } as never,
      { id: '3', timestamp: new Date(), category: 'chat', type: 'assistant' } as never,
    ]);

    // MessageList now has correct order: user → tool-summary → assistant
    expect(mgr.history).toHaveLength(3);
    expect(mgr.history[0]!.type).toBe('user');
    expect(mgr.history[1]!.type).toBe('tool-summary');
    expect(mgr.history[2]!.type).toBe('assistant');
  });

  it('after abort: streaming cleared, messages synced with tool → agent → system', () => {
    const mgr = new TuiStateManager();

    mgr.onThinking(true);
    mgr.onToolStart({ toolName: 'Bash', firstArg: 'ls', isRunning: true });
    mgr.onTextDelta('partial answer');

    mgr.onInterrupted();

    expect(mgr.streamingText).toBe('');
    expect(mgr.activeTools).toEqual([]);

    // Simulate InteractiveSession history entries synced after abort
    mgr.syncHistory([
      { id: '1', timestamp: new Date(), category: 'chat', type: 'user' } as never,
      { id: '2', timestamp: new Date(), category: 'event', type: 'tool-summary' } as never,
      { id: '3', timestamp: new Date(), category: 'chat', type: 'assistant' } as never,
      { id: '4', timestamp: new Date(), category: 'chat', type: 'system' } as never,
    ]);

    // Order: user → tool-summary → assistant → system
    expect(mgr.history).toHaveLength(4);
    expect(mgr.history[0]!.type).toBe('user');
    expect(mgr.history[1]!.type).toBe('tool-summary');
    expect(mgr.history[2]!.type).toBe('assistant');
    expect(mgr.history[3]!.type).toBe('system');
  });

  it('next execution clears previous tools from StreamingIndicator', () => {
    const mgr = new TuiStateManager();

    // First execution
    mgr.onThinking(true);
    mgr.onToolStart({ toolName: 'Read', firstArg: '', isRunning: true });
    mgr.onComplete(makeResult());
    expect(mgr.activeTools).toEqual([]);

    // Second execution starts
    mgr.onThinking(true);
    // Previous tools should not reappear
    expect(mgr.activeTools).toEqual([]);

    // New tools for second execution
    mgr.onToolStart({ toolName: 'Write', firstArg: 'new.ts', isRunning: true });
    expect(mgr.activeTools).toHaveLength(1);
    expect(mgr.activeTools[0]!.toolName).toBe('Write');
  });
});
