import { describe, it, expect } from 'vitest';
import {
  ConversationStore,
  PersistentSystemConversationHistory,
  ConversationHistory,
  isToolMessage,
  isAssistantMessage,
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
} from './conversation-history-manager';

describe('ConversationStore append-only retention', () => {
  it('default (unbounded) store preserves every message past the former 100 cap', () => {
    const session = new ConversationStore();
    for (let i = 0; i < 150; i++) {
      session.addUserMessage(`message ${i}`);
    }
    const messages = session.getMessages();
    expect(messages).toHaveLength(150);
    // The oldest message is retained (no count-based truncation).
    expect(messages[0].content).toBe('message 0');
  });

  it('the default ConversationHistory manager path is also unbounded (append-only)', () => {
    const history = new ConversationHistory();
    const store = history.getConversationStore('conv-append-only');
    for (let i = 0; i < 150; i++) {
      store.addUserMessage(`m${i}`);
    }
    expect(store.getMessages()).toHaveLength(150);
    expect(store.getMessages()[0].content).toBe('m0');
  });

  it('an explicit positive cap still trims (opt-in bounded buffer preserved)', () => {
    const session = new ConversationStore(3);
    for (let i = 0; i < 6; i++) {
      session.addUserMessage(`m${i}`);
    }
    const messages = session.getMessages();
    expect(messages).toHaveLength(3);
    expect(messages.map((m) => m.content)).toEqual(['m3', 'm4', 'm5']);
  });
});

describe('ConversationStore setSystemPrompt (system-prompt SSOT)', () => {
  const systemMessages = (store: ConversationStore): string[] =>
    store
      .getMessages()
      .filter((m) => m.role === 'system')
      .map((m) => String(m.content));

  it('prepends a single system message when none exists', () => {
    const store = new ConversationStore();
    store.addUserMessage('hello');
    store.setSystemPrompt('SYS-A');
    expect(systemMessages(store)).toEqual(['SYS-A']);
    // System prompt is at the head, before the user message.
    expect(store.getMessages()[0].role).toBe('system');
    expect(store.getMessages()[1].content).toBe('hello');
  });

  it('replaces in place and never duplicates across repeated calls', () => {
    const store = new ConversationStore();
    store.setSystemPrompt('SYS-A');
    store.addUserMessage('turn 1');
    // Re-seeding every turn (as initializeConversationStore does) must not accumulate duplicates.
    store.setSystemPrompt('SYS-A');
    store.addUserMessage('turn 2');
    store.setSystemPrompt('SYS-B');
    expect(systemMessages(store)).toEqual(['SYS-B']);
    expect(store.getMessages().map((m) => m.role)).toEqual(['system', 'user', 'user']);
  });

  it('self-heals pre-existing duplicate system messages down to one', () => {
    const store = new ConversationStore();
    store.addSystemMessage('OLD-1');
    store.addUserMessage('hi');
    store.addSystemMessage('OLD-2');
    store.setSystemPrompt('SYS-NEW');
    expect(systemMessages(store)).toEqual(['SYS-NEW']);
  });

  it('always moves the system message to the head, even when it was not first', () => {
    const store = new ConversationStore();
    // A system message that is NOT at the head (e.g. an unusual restore ordering).
    store.addUserMessage('first');
    store.addSystemMessage('OLD');
    store.setSystemPrompt('SYS');
    const roles = store.getMessages().map((m) => m.role);
    expect(roles).toEqual(['system', 'user']);
    expect(systemMessages(store)).toEqual(['SYS']);
  });

  it('is idempotent: setting the same prompt repeatedly keeps a single head message', () => {
    const store = new ConversationStore();
    store.setSystemPrompt('SYS-A');
    store.addUserMessage('turn 1');
    store.setSystemPrompt('SYS-A');
    store.setSystemPrompt('SYS-A');
    expect(store.getMessages().map((m) => m.role)).toEqual(['system', 'user']);
    expect(systemMessages(store)).toEqual(['SYS-A']);
  });
});

describe('ConversationStore', () => {
  describe('addToolMessageWithId', () => {
    it('should add tool message successfully with unique toolCallId', () => {
      const session = new ConversationStore();

      session.addToolMessageWithId('Tool result content', 'tool-call-1', 'testTool', {
        success: true,
      });

      const messages = session.getMessages();
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('tool');
      expect(messages[0].content).toBe('Tool result content');
      expect(isToolMessage(messages[0]) && messages[0].toolCallId).toBe('tool-call-1');
    });

    it('should preserve provider toolCallId when it repeats in later turns', () => {
      const session = new ConversationStore();

      session.addToolMessageWithId('First tool result', 'tool-call-1', 'testTool', {
        success: true,
      });

      session.addToolMessageWithId('Second tool result', 'tool-call-1', 'testTool', {
        success: true,
      });

      const messages = session.getMessages();
      expect(messages).toHaveLength(2);
      expect(messages[0].content).toBe('First tool result');
      expect(messages[1].content).toBe('Second tool result');
      expect(isToolMessage(messages[0]) && messages[0].toolCallId).toBe('tool-call-1');
      expect(isToolMessage(messages[1]) && messages[1].toolCallId).toBe('tool-call-1');
    });

    it('should allow different toolCallIds', () => {
      const session = new ConversationStore();

      session.addToolMessageWithId('First tool result', 'tool-call-1', 'testTool', {
        success: true,
      });

      session.addToolMessageWithId(
        'Second tool result',
        'tool-call-2', // Different toolCallId
        'testTool',
        { success: true },
      );

      const messages = session.getMessages();
      expect(messages).toHaveLength(2);
      expect(isToolMessage(messages[0]) && messages[0].toolCallId).toBe('tool-call-1');
      expect(isToolMessage(messages[1]) && messages[1].toolCallId).toBe('tool-call-2');
    });

    it('should maintain proper message order', () => {
      const session = new ConversationStore();

      session.addUserMessage('User input');
      session.addAssistantMessage('Assistant response', [
        { id: 'tool-call-1', type: 'function', function: { name: 'testTool', arguments: '{}' } },
      ]);
      session.addToolMessageWithId('Tool result', 'tool-call-1', 'testTool');

      const messages = session.getMessages();
      expect(messages).toHaveLength(3);
      expect(messages[0].role).toBe('user');
      expect(messages[1].role).toBe('assistant');
      expect(messages[2].role).toBe('tool');
    });
  });

  describe('High-level API data integrity', () => {
    it('should preserve assistant message with null content and tool calls', () => {
      const session = new ConversationStore();

      // Add user message
      session.addUserMessage('What is 5 plus 3?');

      // Add assistant message with null content and tool calls (simulating OpenAI API response)
      session.addAssistantMessage(null, [
        {
          id: 'call_calculate_123',
          type: 'function',
          function: {
            name: 'calculate',
            arguments: '{"operation":"add","a":5,"b":3}',
          },
        },
      ]);

      // Add tool result
      session.addToolMessage(
        '{"result":8,"operation":"5 + 3 = 8"}',
        'call_calculate_123',
        'calculate',
      );

      const messages = session.getMessages();
      expect(messages).toHaveLength(3);

      // Verify user message
      expect(messages[0].role).toBe('user');
      expect(messages[0].content).toBe('What is 5 plus 3?');

      // Verify assistant message with null content is preserved
      expect(messages[1].role).toBe('assistant');
      expect(messages[1].content).toBe(null); // Critical: null should be preserved, not converted to empty string
      expect(isAssistantMessage(messages[1]) && messages[1].toolCalls).toHaveLength(1);
      expect(isAssistantMessage(messages[1]) && messages[1].toolCalls?.[0].id).toBe(
        'call_calculate_123',
      );

      // Verify tool message
      expect(messages[2].role).toBe('tool');
      expect(messages[2].content).toBe('{"result":8,"operation":"5 + 3 = 8"}');
      expect(isToolMessage(messages[2]) && messages[2].toolCallId).toBe('call_calculate_123');
    });

    it('should preserve assistant message with empty string content and tool calls', () => {
      const session = new ConversationStore();

      // Add assistant message with empty content and tool calls
      session.addAssistantMessage('', [
        {
          id: 'call_weather_456',
          type: 'function',
          function: {
            name: 'getWeather',
            arguments: '{"city":"Seoul"}',
          },
        },
      ]);

      const messages = session.getMessages();
      expect(messages).toHaveLength(1);

      const assistantMessage = messages[0];
      expect(assistantMessage.role).toBe('assistant');
      expect(assistantMessage.content).toBe(''); // Empty string should be preserved as-is
      expect(isAssistantMessage(assistantMessage) && assistantMessage.toolCalls).toHaveLength(1);
    });

    it('should preserve assistant message with meaningful content and tool calls', () => {
      const session = new ConversationStore();

      session.addAssistantMessage('Let me calculate that for you.', [
        {
          id: 'call_789',
          type: 'function',
          function: {
            name: 'calculate',
            arguments: '{"operation":"multiply","a":7,"b":8}',
          },
        },
      ]);

      const messages = session.getMessages();
      expect(messages).toHaveLength(1);

      const assistantMessage = messages[0];
      expect(assistantMessage.role).toBe('assistant');
      expect(assistantMessage.content).toBe('Let me calculate that for you.');
      expect(isAssistantMessage(assistantMessage) && assistantMessage.toolCalls).toHaveLength(1);
      expect(
        isAssistantMessage(assistantMessage) && assistantMessage.toolCalls?.[0].function.name,
      ).toBe('calculate');
    });

    it('should handle complete tool execution conversation flow', () => {
      const session = new ConversationStore();

      // Step 1: User asks question
      session.addUserMessage('Calculate 15 * 24');

      // Step 2: Assistant responds with tool call (null content)
      session.addAssistantMessage(null, [
        {
          id: 'call_multiply_001',
          type: 'function',
          function: {
            name: 'calculate',
            arguments: '{"operation":"multiply","a":15,"b":24}',
          },
        },
      ]);

      // Step 3: Tool returns result
      session.addToolMessage(
        '{"result":360,"operation":"15 * 24 = 360"}',
        'call_multiply_001',
        'calculate',
      );

      // Step 4: Assistant provides final response
      session.addAssistantMessage('The result of 15 * 24 is 360.');

      const messages = session.getMessages();
      expect(messages).toHaveLength(4);

      // Validate the complete flow
      expect(messages[0].role).toBe('user');
      expect(messages[1].role).toBe('assistant');
      expect(messages[1].content).toBe(null); // Tool call assistant message should have null content
      expect(messages[2].role).toBe('tool');
      expect(messages[3].role).toBe('assistant');
      expect(messages[3].content).toBe('The result of 15 * 24 is 360.');

      // Verify tool call data integrity
      expect(isAssistantMessage(messages[1]) && messages[1].toolCalls?.[0].id).toBe(
        'call_multiply_001',
      );
      expect(isToolMessage(messages[2]) && messages[2].toolCallId).toBe('call_multiply_001');
    });

    it('should handle multiple tool calls in single assistant message', () => {
      const session = new ConversationStore();

      session.addAssistantMessage(null, [
        {
          id: 'call_weather_001',
          type: 'function',
          function: {
            name: 'getWeather',
            arguments: '{"city":"Seoul"}',
          },
        },
        {
          id: 'call_weather_002',
          type: 'function',
          function: {
            name: 'getWeather',
            arguments: '{"city":"Tokyo"}',
          },
        },
      ]);

      session.addToolMessage('{"weather":"Sunny, 25°C"}', 'call_weather_001', 'getWeather');
      session.addToolMessage('{"weather":"Cloudy, 18°C"}', 'call_weather_002', 'getWeather');

      const messages = session.getMessages();
      expect(messages).toHaveLength(3);

      // Verify assistant message has multiple tool calls
      expect(isAssistantMessage(messages[0]) && messages[0].toolCalls).toHaveLength(2);
      expect(isAssistantMessage(messages[0]) && messages[0].content).toBe(null);

      // Verify tool messages are correctly linked
      expect(isToolMessage(messages[1]) && messages[1].toolCallId).toBe('call_weather_001');
      expect(isToolMessage(messages[2]) && messages[2].toolCallId).toBe('call_weather_002');
    });

    it('should preserve metadata for all message types', () => {
      const session = new ConversationStore();

      const userMetadata = { userId: 'user123', timestamp: '2024-01-01' };
      const assistantMetadata = { model: 'gpt-4', provider: 'openai' };
      const toolMetadata = { executionTime: 150, success: true };

      session.addUserMessage('Test message', userMetadata);
      session.addAssistantMessage('Response', [], assistantMetadata);
      session.addToolMessage('Tool result', 'call_123', 'testTool', toolMetadata);

      const messages = session.getMessages();

      expect(messages[0].metadata).toEqual(userMetadata);
      expect(messages[1].metadata).toEqual(assistantMetadata);
      expect(messages[2].metadata).toEqual(toolMetadata);
    });

    it('should preserve multimodal parts for user, assistant, system, and tool messages', () => {
      const session = new ConversationStore();

      session.addUserMessage('', undefined, [
        { type: 'image_inline', mimeType: 'image/png', data: 'ZmFrZS1pbWFnZQ==' },
        { type: 'text', text: 'describe this' },
      ]);
      session.addAssistantMessage('done', undefined, undefined, [
        { type: 'text', text: 'generated result' },
        { type: 'image_inline', mimeType: 'image/png', data: 'cmVzdWx0LWltYWdl' },
      ]);
      session.addSystemMessage('system with part', undefined, [
        { type: 'text', text: 'system-part' },
      ]);
      session.addToolMessageWithId('{"ok":true}', 'tool-call-parts', 'testTool', undefined, [
        { type: 'text', text: 'tool-part' },
      ]);

      const messages = session.getMessages();
      expect(messages[0].parts).toBeDefined();
      expect(messages[0].parts?.[0]?.type).toBe('image_inline');
      expect(messages[1].parts?.[1]?.type).toBe('image_inline');
      expect(messages[2].parts?.[0]?.type).toBe('text');
      expect(messages[3].parts?.[0]?.type).toBe('text');
    });
  });

  describe('Factory functions data integrity', () => {
    it('should create assistant message with null content correctly', () => {
      const message = createAssistantMessage(null, {
        toolCalls: [
          {
            id: 'call_123',
            type: 'function',
            function: { name: 'test', arguments: '{}' },
          },
        ],
      });

      expect(message.role).toBe('assistant');
      expect(message.content).toBe(null);
      expect(message.toolCalls).toHaveLength(1);
      expect(message.timestamp).toBeInstanceOf(Date);
    });

    it('should create tool message with all required fields', () => {
      const message = createToolMessage('{"result": "success"}', {
        toolCallId: 'call_123',
        name: 'testTool',
        metadata: { success: true },
      });

      expect(message.role).toBe('tool');
      expect(message.content).toBe('{"result": "success"}');
      expect(message.toolCallId).toBe('call_123');
      expect(message.name).toBe('testTool');
      expect(message.metadata).toEqual({ success: true });
      expect(message.timestamp).toBeInstanceOf(Date);
    });

    it('should create messages with multimodal parts when provided', () => {
      const userMessage = createUserMessage('hello', {
        parts: [{ type: 'text', text: 'hello-part' }],
      });
      const assistantMessage = createAssistantMessage('world', {
        parts: [{ type: 'image_inline', mimeType: 'image/png', data: 'ZmFrZQ==' }],
      });

      expect(userMessage.parts?.[0]?.type).toBe('text');
      expect(assistantMessage.parts?.[0]?.type).toBe('image_inline');
    });
  });
});

describe('ConversationHistory', () => {
  describe('High-level conversation management', () => {
    it('should maintain conversation integrity across sessions', () => {
      const history = new ConversationHistory();

      const sessionA = history.getConversationStore('conversation-a');
      const sessionB = history.getConversationStore('conversation-b');

      // Add messages to different sessions
      sessionA.addUserMessage('Hello from A');
      sessionA.addAssistantMessage(null, [
        { id: 'call_a_1', type: 'function', function: { name: 'toolA', arguments: '{}' } },
      ]);

      sessionB.addUserMessage('Hello from B');
      sessionB.addAssistantMessage('Response from B');

      // Verify session isolation
      expect(sessionA.getMessages()).toHaveLength(2);
      expect(sessionB.getMessages()).toHaveLength(2);

      // Verify content integrity
      expect(sessionA.getMessages()[0].content).toBe('Hello from A');
      expect(sessionA.getMessages()[1].content).toBe(null);
      expect(sessionB.getMessages()[0].content).toBe('Hello from B');
      expect(sessionB.getMessages()[1].content).toBe('Response from B');
    });

    it('should provide accurate statistics', () => {
      const history = new ConversationHistory();

      const session1 = history.getConversationStore('conv1');
      const session2 = history.getConversationStore('conv2');

      session1.addUserMessage('Message 1');
      session1.addAssistantMessage('Response 1');
      session2.addUserMessage('Message 2');

      const stats = history.getStats();
      expect(stats.totalConversations).toBe(2);
      expect(stats.totalMessages).toBe(3);
      expect(stats.conversationIds).toContain('conv1');
      expect(stats.conversationIds).toContain('conv2');
    });
  });

  describe('Tool execution loop prevention integration test', () => {
    it('should prevent infinite tool execution by preserving conversation history correctly', () => {
      // A history that drops the assistant's tool call would leave the model asking for the same
      // tool again and again.
      const session = new ConversationStore();

      // Turn 1: User asks for calculation
      session.addUserMessage('What is 5 plus 3?');

      // Turn 2: AI decides to use calculator tool
      // This is the critical point - OpenAI API returns content: null when making tool calls
      session.addAssistantMessage(null, [
        {
          id: 'call_calculate_abc123',
          type: 'function',
          function: {
            name: 'calculate',
            arguments: '{"operation":"add","a":5,"b":3}',
          },
        },
      ]);

      // Turn 3: Tool executes and returns result
      session.addToolMessage(
        '{"result":8,"operation":"5 + 3 = 8"}',
        'call_calculate_abc123',
        'calculate',
      );

      // Turn 4: AI provides final answer
      session.addAssistantMessage('The result of 5 plus 3 is 8.');

      // Now simulate what would happen if we send this conversation back to AI
      const messages = session.getMessages();
      expect(messages).toHaveLength(4);

      // The key test: AI should be able to see that it already made a tool call
      // by looking at the assistant message with null content and tool_calls
      const assistantToolCallMessage = messages[1];
      expect(assistantToolCallMessage.role).toBe('assistant');
      expect(assistantToolCallMessage.content).toBe(null); // This is critical!
      expect(
        isAssistantMessage(assistantToolCallMessage) && assistantToolCallMessage.toolCalls,
      ).toHaveLength(1);

      // The tool result should be properly linked
      const toolResultMessage = messages[2];
      expect(toolResultMessage.role).toBe('tool');
      expect(isToolMessage(toolResultMessage) && toolResultMessage.toolCallId).toBe(
        'call_calculate_abc123',
      );

      // If this conversation history is sent back to AI, it should NOT call the tool again
      // because it can see the tool was already called and the result was provided
    });

    it('keeps an empty string and null apart in the content of a message with tool calls', () => {
      const session = new ConversationStore();

      session.addUserMessage('What is 5 plus 3?');

      // An empty string says that the model answered with no text
      const incorrectAssistantMessage = createAssistantMessage('', {
        toolCalls: [
          {
            id: 'call_calculate_xyz789',
            type: 'function',
            function: {
              name: 'calculate',
              arguments: '{"operation":"add","a":5,"b":3}',
            },
          },
        ],
      });

      // Null is what a vendor sends beside tool calls
      const correctAssistantMessage = createAssistantMessage(null, {
        toolCalls: [
          {
            id: 'call_calculate_xyz789',
            type: 'function',
            function: {
              name: 'calculate',
              arguments: '{"operation":"add","a":5,"b":3}',
            },
          },
        ],
      });

      // Both messages have tool calls, but content differs
      expect(incorrectAssistantMessage.content).toBe(''); // not turned into null
      expect(correctAssistantMessage.content).toBe(null); // not turned into an empty string

      // When converted by OpenAI adapter, both should become content: null
      // But in conversation history, we need to preserve the original null from API
      expect(correctAssistantMessage.content).toBe(null);
    });

    it('should handle edge case of assistant message with both content and tool calls', () => {
      // Some AI models might return both content and tool calls
      const session = new ConversationStore();

      session.addUserMessage('Calculate 10 * 5 and explain the process');

      // Assistant message with both explanation and tool call
      session.addAssistantMessage("I'll calculate 10 * 5 for you.", [
        {
          id: 'call_calc_explain_001',
          type: 'function',
          function: {
            name: 'calculate',
            arguments: '{"operation":"multiply","a":10,"b":5}',
          },
        },
      ]);

      session.addToolMessage('{"result":50}', 'call_calc_explain_001', 'calculate');
      session.addAssistantMessage('The result is 50. I used multiplication to get 10 × 5 = 50.');

      const messages = session.getMessages();

      // Verify the assistant message with both content and tool calls
      const assistantMessage = messages[1];
      expect(assistantMessage.role).toBe('assistant');
      expect(assistantMessage.content).toBe("I'll calculate 10 * 5 for you.");
      expect(isAssistantMessage(assistantMessage) && assistantMessage.toolCalls).toHaveLength(1);

      // This should NOT cause infinite loops because the tool call ID is preserved
      expect(isToolMessage(messages[2]) && messages[2].toolCallId).toBe('call_calc_explain_001');
    });
  });
});

describe('history ownership', () => {
  it('reserves a bounded slot for the system message even if it leaves no room for chat', () => {
    const store = new ConversationStore(1);
    store.addUserMessage('before');
    store.setSystemPrompt('system');
    store.addUserMessage('after');
    expect(store.getMessages().map((message) => message.content)).toEqual(['system']);
    expect(store.getRecentMessages(0)).toEqual([]);
  });

  it('keeps the event timeline and newest chat when replacing a persistent prompt', () => {
    const store = new PersistentSystemConversationHistory('old', { maxMessages: 2 });
    const event = { id: 'event', timestamp: new Date(0), category: 'event', type: 'started' };
    store.addEntry(event);
    store.addUserMessage('first');
    store.addUserMessage('second');
    store.updateSystemPrompt('new');
    expect(store.getHistory()[1]).toEqual(event);
    expect(store.getMessages().map((message) => message.content)).toEqual(['new', 'second']);
    store.clear();
    expect(store.getMessages().map((message) => message.content)).toEqual(['new']);
  });
});
