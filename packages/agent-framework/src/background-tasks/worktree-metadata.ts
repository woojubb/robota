import type { IBackgroundTaskState } from '@robota-sdk/agent-interface/execution';

const INLINE_METADATA_LIMIT = 160;

export function formatBackgroundWorktree(
  task: Pick<
    IBackgroundTaskState<'agent'>,
    'worktreePath' | 'branchName' | 'worktreeStatus' | 'worktreeNextAction'
  >,
): string {
  const segments: string[] = [];
  if (task.worktreePath) segments.push(`worktree=${task.worktreePath}`);
  if (task.branchName) segments.push(`branch=${task.branchName}`);
  if (task.worktreeStatus) {
    segments.push(`worktreeStatus="${formatInlineMetadata(task.worktreeStatus)}"`);
  }
  if (task.worktreeNextAction) {
    segments.push(`next="${formatInlineMetadata(task.worktreeNextAction)}"`);
  }
  if (segments.length === 0) return '';
  return ` ${segments.join(' ')}`;
}

function formatInlineMetadata(value: string): string {
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized.length > INLINE_METADATA_LIMIT
    ? `${normalized.slice(0, INLINE_METADATA_LIMIT)}...`
    : normalized;
}
