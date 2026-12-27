# Message composition

Use one composer per editor. Supply a synchronous acceptance decision. A local outbox can accept a draft before network delivery. A rejected draft stays editable.

```tsx
import { useRef, useState } from 'react';
import { useMessageComposer } from '@robota-sdk/agent-ui/react';

export function Editor({ enqueue }: { enqueue(text: string): boolean }) {
  const [text, write] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const { field, onSubmit, canSend } = useMessageComposer({
    box, text, write, blocked: false, send: enqueue,
  });
  return (
    <form onSubmit={onSubmit}>
      <textarea ref={box} aria-label="Message" {...field} />
      <button disabled={!canSend}>Send</button>
    </form>
  );
}
```

The editor grows with the text. Enter sends, Shift+Enter inserts a newline, and Enter during input composition stays with the input method. A host may normalize a message in its own enqueue function. Store drafts only in the owning user's scope.
