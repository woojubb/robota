'use client';

import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';

import type { ReactElement, ReactNode } from 'react';

export { Drawer } from '@astryxdesign/core/Drawer';
export { Button as Action } from '@astryxdesign/core/Button';

interface IProductThemeProps {
  readonly mode?: 'light' | 'dark' | 'system';
  readonly children: ReactNode;
}

export function ProductTheme({ mode = 'system', children }: IProductThemeProps): ReactElement {
  return (
    <Theme theme={neutralTheme} mode={mode}>
      {children}
    </Theme>
  );
}

interface IProductMarkProps {
  readonly size?: number;
  readonly className?: string;
}

/** The three bars of the site icon. Product names remain real text, including in narrow navigation. */
export function ProductMark({ size = 32, className }: IProductMarkProps): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <rect width="32" height="32" rx="8" fill="var(--pd-mark, #103a32)" />
      <g fill="var(--pd-on-mark, #b9efcc)">
        <rect x="7" y="14" width="4.5" height="11" rx="1" />
        <rect x="14" y="7" width="4.5" height="18" rx="1" />
        <rect x="21" y="10.5" width="4.5" height="14.5" rx="1" />
      </g>
    </svg>
  );
}
