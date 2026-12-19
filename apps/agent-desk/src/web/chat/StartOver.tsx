import { useState, type ReactNode } from 'react';

import { useChatWords } from '../words';
import { Ask } from '../ui/kit';
import type { IConversation } from './turn';

/** Starting over drops the conversation for good, so every button for it asks first, in the same words. */
export function useStartOver(conversation: IConversation): {
  ask: () => void;
  question: ReactNode;
} {
  const { t } = useChatWords();
  const [asking, setAsking] = useState(false);
  return {
    ask: () => setAsking(true),
    question: asking && (
      <Ask
        title={t('chat.startOverTitle')}
        text={t('chat.startOverText')}
        stay={t('chat.startOverStay')}
        go={t('common.startOver')}
        onStay={() => setAsking(false)}
        onGo={() => {
          setAsking(false);
          conversation.startOver();
        }}
      />
    ),
  };
}
