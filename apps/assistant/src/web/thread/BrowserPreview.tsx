/** A short-lived look at what Desk saw on a public page. Never load anything from the page itself. */
import { MAX_WEB_PAGES, validBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';
import { useEffect, useState } from 'react';

import type { IBrowserPreview } from '../../shared/contract';
import { usePlace } from '../app/address';
import { useVisible } from '../app/browser';
import { fill, useWords } from '../app/words';
import { ContinueInBrowser } from '../connections/BrowserHandoff';
import { previewDestination } from '../connections/browser-destination';
import { words } from '../messages/thread';
import { Button, Dialog } from '../ui';
import './browser-preview.css';

export function BrowserPreview({ preview }: { preview: IBrowserPreview }) {
  const t = useWords(words).browser;
  const { screen } = usePlace();
  const visible = useVisible();
  const [selected, select] = useState<number>();
  const [expanded, expand] = useState(false);
  const [expired, expire] = useState(false);
  const { frames, expiresAt } = preview;
  useEffect(() => {
    const timer = setTimeout(() => expire(true), Math.max(0, expiresAt - performance.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  if (
    !visible ||
    screen !== 'talk' ||
    expired ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= performance.now()
  )
    return null;
  if (!Array.isArray(frames) || !frames.length || frames.length > MAX_WEB_PAGES) return null;
  // Follow new views unless the person went back to read an earlier one.
  const index = selected ?? frames.length - 1;
  const frame = frames[index];
  if (
    !frame ||
    !validBrowserCapture(frame.capture) ||
    typeof frame.site !== 'string' ||
    typeof frame.title !== 'string' ||
    !['open', 'follow', 'scroll', 'search', 'click'].includes(frame.action)
  )
    return null;

  const destination = previewDestination(frame);
  const position = fill(t.position, { current: index + 1, count: frames.length });
  const { jpeg, width, height } = frame.capture;
  const point = frame.clicked;
  const picture = (
    <span className="browser-picture">
      <img
        src={`data:image/jpeg;base64,${jpeg}`}
        width={width}
        height={height}
        alt={fill(t.alt, { site: frame.site, position })}
      />
      {point &&
      frames[index + 1]?.action === 'click' &&
      Number.isInteger(point.x) &&
      Number.isInteger(point.y) &&
      point.x >= 0 &&
      point.x < width &&
      point.y >= 0 &&
      point.y < height ? (
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t.clicked}>
          <g transform={`translate(${point.x + 0.5} ${point.y + 0.5})`}>
            <circle r={width / 58} fill="none" stroke="white" strokeWidth={width / 128} />
            <circle r={width / 58} fill="none" stroke="currentColor" strokeWidth={width / 245} />
            <circle r={width / 230} fill="currentColor" />
          </g>
        </svg>
      ) : null}
    </span>
  );
  const controls = (
    <div className="browser-controls">
      <p aria-live="polite" aria-atomic="true">
        {t[frame.action]} · {position}
        <bdi>{frame.site}</bdi>
      </p>
      {frames.length > 1 ? (
        <>
          <Button disabled={index === 0} onClick={() => select(index - 1)}>
            {t.previous}
          </Button>
          <Button
            disabled={index === frames.length - 1}
            onClick={() => select(index + 1 === frames.length - 1 ? undefined : index + 1)}
          >
            {t.next}
          </Button>
        </>
      ) : null}
    </div>
  );

  return (
    <figure className="browser-preview">
      {controls}
      <button
        className="browser-open"
        type="button"
        aria-haspopup="dialog"
        aria-label={t.expand}
        onClick={() => expand(true)}
      >
        {picture}
        <span>{t.expand}</span>
      </button>
      <figcaption>
        {frame.title ? <bdi>{frame.title}</bdi> : null}
        {t.temporary}
        {destination ? <ContinueInBrowser url={destination} /> : null}
      </figcaption>
      {expanded ? (
        <Dialog title={t.title} onClose={() => expand(false)}>
          <div className="browser-full">
            {controls}
            {picture}
            <Button data-first="" onClick={() => expand(false)}>
              {t.close}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </figure>
  );
}
