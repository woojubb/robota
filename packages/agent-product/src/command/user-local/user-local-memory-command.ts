import {
  deleteUserLocalMemoryItem,
  disableUserLocalMemoryItem,
  inspectUserLocalMemoryItem,
  listUserLocalMemoryItems,
  setUserLocalMemoryItem,
} from '@robota-sdk/agent-framework';

import { USER_LOCAL_COMMAND_USAGE } from './user-local-command-constants.js';

import type { IFileSystemAsync } from '@robota-sdk/agent-core';
import type { TUserLocalMemoryCategory } from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

export interface IUserLocalMemoryCommandArgs {
  readonly action?: string;
  readonly positional: readonly string[];
  readonly format: 'text' | 'json';
  readonly summary?: string;
  readonly source?: string;
}

function formatMemoryListText(
  items: readonly { category: string; key: string; enabled: boolean }[],
): string {
  if (items.length === 0) {
    return 'No user-local memory items.';
  }
  return items
    .map((item) => `- ${item.category}/${item.key} (${item.enabled ? 'enabled' : 'disabled'})`)
    .join('\n');
}

function parseMemoryCategory(value: string | undefined): TUserLocalMemoryCategory {
  if (value === undefined) {
    throw new Error('User-local memory category is required.');
  }
  return value as TUserLocalMemoryCategory;
}

export async function executeMemoryCommand(
  activeRepositoryRoot: string,
  storageRoot: string,
  fsAsync: IFileSystemAsync,
  parsed: IUserLocalMemoryCommandArgs,
): Promise<ICommandResult> {
  const storage = { activeRepositoryRoot, storageRoot, fsAsync };
  const [category, key, value] = parsed.positional;
  // A list or an unknown command does not require an item identity.
  const target = () => ({ ...storage, category: parseMemoryCategory(category), key: key ?? '' });

  switch (parsed.action ?? 'list') {
    case 'list': {
      const list = await listUserLocalMemoryItems(storage);
      return {
        message:
          parsed.format === 'json'
            ? JSON.stringify(list, null, 2)
            : formatMemoryListText(list.items),
        success: true,
        data: { list },
      };
    }
    case 'set': {
      const item = await setUserLocalMemoryItem({
        ...target(),
        value: value ?? '',
        summary: parsed.summary ?? '',
        source: parsed.source ?? '',
      });
      return {
        message: `Stored user-local memory item ${item.category}/${item.key} at ${item.storageLocation}`,
        success: true,
        data: { item },
      };
    }
    case 'inspect': {
      const item = await inspectUserLocalMemoryItem(target());
      return {
        message:
          parsed.format === 'json'
            ? JSON.stringify(item, null, 2)
            : `${item.category}/${item.key}: ${item.summary}`,
        success: true,
        data: { item },
      };
    }
    case 'disable': {
      const item = await disableUserLocalMemoryItem(target());
      return {
        message: `Disabled user-local memory item ${item.category}/${item.key}`,
        success: true,
        data: { item },
      };
    }
    case 'delete': {
      const result = await deleteUserLocalMemoryItem(target());
      return {
        message: `Deleted user-local memory item ${result.category}/${result.key}`,
        success: true,
        data: { result },
      };
    }
    default:
      return { message: USER_LOCAL_COMMAND_USAGE, success: false };
  }
}
