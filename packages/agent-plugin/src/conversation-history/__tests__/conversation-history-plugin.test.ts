import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { NodePluginTextFileStore } from '../../storage/node-text-file-store';
import { ConversationHistoryPlugin } from '../conversation-history-plugin';
import { ConfigurationError, PluginError } from '@robota-sdk/agent-core';
import type { TUniversalMessage } from '@robota-sdk/agent-core';

function createUserMessage(content: string): TUniversalMessage {
  return {
    id: randomUUID(),
    role: 'user',
    content,
    state: 'complete',
    timestamp: new Date(),
  };
}

function createAssistantMessage(content: string): TUniversalMessage {
  return {
    id: randomUUID(),
    role: 'assistant',
    content,
    state: 'complete',
    timestamp: new Date(),
  };
}

describe('ConversationHistoryPlugin', () => {
  let plugin: ConversationHistoryPlugin;

  afterEach(async () => {
    if (plugin) {
      await plugin.dispose();
    }
  });

  describe('constructor', () => {
    it('initializes with memory storage', () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      expect(plugin.name).toBe('ConversationHistoryPlugin');
    });

    it('throws on missing storage strategy', () => {
      expect(() => new ConversationHistoryPlugin({ storage: '' as any })).toThrow(
        ConfigurationError,
      );
    });

    it('throws on invalid storage strategy', () => {
      expect(() => new ConversationHistoryPlugin({ storage: 'redis' as any })).toThrow(
        ConfigurationError,
      );
    });

    it('throws on non-positive maxConversations', () => {
      expect(
        () => new ConversationHistoryPlugin({ storage: 'memory', maxConversations: 0 }),
      ).toThrow(ConfigurationError);
    });

    it('throws on non-positive maxMessagesPerConversation', () => {
      expect(
        () => new ConversationHistoryPlugin({ storage: 'memory', maxMessagesPerConversation: -1 }),
      ).toThrow(ConfigurationError);
    });

    it('throws when file storage is missing filePath', () => {
      expect(
        () =>
          new ConversationHistoryPlugin({
            storage: 'file',
            filePath: '',
            fileStore: new NodePluginTextFileStore(),
          }),
      ).toThrow(ConfigurationError);
    });

    it('throws when file storage is missing a fileStore', () => {
      expect(
        () => new ConversationHistoryPlugin({ storage: 'file', filePath: '/tmp/history.json' }),
      ).toThrow(ConfigurationError);
    });

    it('throws when database storage is missing a databaseDriver', () => {
      expect(() => new ConversationHistoryPlugin({ storage: 'database' })).toThrow(
        ConfigurationError,
      );
    });
  });

  it.each([0, -1, 1.5, NaN, Infinity, 2 ** 31])(
    'refuses a saveInterval of %d when it is made',
    (saveInterval) => {
      expect(
        () => new ConversationHistoryPlugin({ storage: 'memory', autoSave: false, saveInterval }),
      ).toThrow(/^Configuration Error: saveInterval must be a whole number of milliseconds/);
    },
  );

  describe('conversation CRUD', () => {
    it('starts a conversation and retrieves it', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      await plugin.startConversation('conv-1');

      const entry = await plugin.loadConversation('conv-1');
      expect(entry).toBeDefined();
      expect(entry!.conversationId).toBe('conv-1');
      expect(entry!.messages).toEqual([]);
    });

    it('adds messages to a conversation', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      await plugin.startConversation('conv-1');

      await plugin.addMessage(createUserMessage('hello'));
      await plugin.addMessage(createAssistantMessage('hi there'));

      const messages = await plugin.getHistory('conv-1');
      expect(messages).toHaveLength(2);
      expect(messages[0].role).toBe('user');
      expect(messages[1].role).toBe('assistant');
    });

    it('throws when adding message without active conversation', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });

      await expect(plugin.addMessage(createUserMessage('hello'))).rejects.toThrow(PluginError);
    });

    it('lists conversations', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      await plugin.startConversation('conv-1');
      await plugin.startConversation('conv-2');

      const ids = await plugin.listConversations();
      expect(ids).toContain('conv-1');
      expect(ids).toContain('conv-2');
    });

    it('deletes a conversation', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      await plugin.startConversation('conv-1');

      const deleted = await plugin.deleteConversation('conv-1');
      expect(deleted).toBe(true);

      const entry = await plugin.loadConversation('conv-1');
      expect(entry).toBeUndefined();
    });

    it('clears all conversations', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      await plugin.startConversation('conv-1');
      await plugin.startConversation('conv-2');

      await plugin.clearAllConversations();

      const ids = await plugin.listConversations();
      expect(ids).toHaveLength(0);
    });
  });

  describe('message trimming', () => {
    it('trims messages when exceeding maxMessagesPerConversation', async () => {
      plugin = new ConversationHistoryPlugin({
        storage: 'memory',
        maxMessagesPerConversation: 3,
      });
      await plugin.startConversation('conv-1');

      for (let i = 0; i < 5; i++) {
        await plugin.addMessage(createUserMessage(`msg-${i}`));
      }

      const messages = await plugin.getHistory('conv-1');
      expect(messages).toHaveLength(3);
      // Should keep the last 3 messages
      expect(messages[0].content).toBe('msg-2');
      expect(messages[2].content).toBe('msg-4');
    });
  });

  describe('getHistory', () => {
    it('returns empty array for unknown conversation', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });

      const messages = await plugin.getHistory('nonexistent');
      expect(messages).toEqual([]);
    });
  });

  describe('autoSave: false (batch mode)', () => {
    it('startConversation persists to storage and queues conversationId in pendingSaves', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory', autoSave: false });
      await plugin.startConversation('conv-1');
      // always persisted immediately so subsequent loads can find it
      const entry = await plugin.loadConversation('conv-1');
      expect(entry).toBeDefined();
      expect(entry!.conversationId).toBe('conv-1');
    });

    it('addMessage persists to storage and queues conversationId in pendingSaves', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory', autoSave: false });
      await plugin.startConversation('conv-1');
      await plugin.addMessage(createUserMessage('hello'));
      // always persisted immediately so reads return current state
      const msgs = await plugin.getHistory('conv-1');
      expect(msgs).toHaveLength(1);
      expect(msgs[0].content).toBe('hello');
    });

    it('savePending flushes pending saves', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory', autoSave: false });
      await plugin.startConversation('conv-1');
      await plugin.savePending();
      // no error — empty pendingSaves is a no-op
    });

    it('saves what is pending once every interval until it is disposed', async () => {
      vi.useFakeTimers();
      try {
        const stored = new Map<string, string>();
        const set = vi.fn(async (key: string, value: string) => void stored.set(key, value));
        plugin = new ConversationHistoryPlugin({
          storage: 'database',
          databaseDriver: {
            get: async (key) => stored.get(key),
            set,
            delete: async (key) => stored.delete(key),
            list: async () => [...stored.keys()],
            clear: async () => stored.clear(),
          },
          autoSave: false,
          saveInterval: 50,
        });
        await plugin.startConversation('conv-1');
        set.mockClear();

        await vi.advanceTimersByTimeAsync(49);
        expect(set).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(set).toHaveBeenCalledExactlyOnceWith('conversation:conv-1', expect.any(String));

        // Nothing is pending any more, so the next interval has nothing to save.
        await vi.advanceTimersByTimeAsync(50);
        expect(set).toHaveBeenCalledTimes(1);

        await plugin.dispose();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('destroy', () => {
    it('completes without error', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory' });
      await expect(plugin.dispose()).resolves.not.toThrow();
    });

    it('completes without error in batch mode', async () => {
      plugin = new ConversationHistoryPlugin({ storage: 'memory', autoSave: false });
      await plugin.startConversation('conv-1');
      await expect(plugin.dispose()).resolves.not.toThrow();
    });
  });
});
