'use client';

import { Action } from '@robota-sdk/product-design';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

export function CodeBlock({
  code,
  label,
  copyLabel,
  copiedLabel,
  failureLabel,
}: {
  code: string;
  label: string;
  copyLabel: string;
  copiedLabel: string;
  failureLabel: string;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }

  return (
    <div className="home-code">
      <div className="home-code-bar">
        <span>{label}</span>
        <Action
          className="site-action"
          variant="ghost"
          icon={status === 'copied' ? <Check size={16} /> : <Copy size={16} />}
          label={status === 'copied' ? copiedLabel : copyLabel}
          aria-label={`${copyLabel}: ${label}`}
          onClick={copy}
        />
      </div>
      <pre tabIndex={0} aria-label={label}>
        <code>{code}</code>
      </pre>
      <span className={status === 'failed' ? 'copy-error' : 'sr-only'} role="status">
        {status === 'failed' ? failureLabel : status === 'copied' ? copiedLabel : ''}
      </span>
    </div>
  );
}
