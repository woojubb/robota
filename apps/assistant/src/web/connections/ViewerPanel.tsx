import { ProductMark } from '@robota-sdk/product-design';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';

/** Show new instructions at the start of the panel without moving the live page or stealing focus. */
export function ViewerPanel({
  title,
  stage,
  children,
}: {
  title: string;
  stage?: string;
  children: ReactNode;
}) {
  const heading = useId();
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [stage]);
  return (
    <section className="remote-help" ref={panel} aria-labelledby={heading} tabIndex={0}>
      <h3 id={heading}>
        <ProductMark size={24} />
        {title}
      </h3>
      {children}
    </section>
  );
}
