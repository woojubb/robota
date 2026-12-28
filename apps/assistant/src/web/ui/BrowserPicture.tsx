/** Show the exact captured pixels. The SVG tracks the contained image through letterboxing. */
import type { IBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';

import { pointIn } from '../../shared/browser-point';
import './browser-picture.css';

interface IPoint {
  x: number;
  y: number;
}

export function BrowserPicture({
  capture,
  alt,
  marker,
  decoded,
}: {
  capture: IBrowserCapture;
  alt: string;
  marker?: { point: IPoint; label: string } | undefined;
  decoded?: (ok: boolean) => void;
}) {
  const { jpeg, width, height } = capture;
  return (
    <span className="browser-picture">
      <img
        src={`data:image/jpeg;base64,${jpeg}`}
        width={width}
        height={height}
        alt={alt}
        onLoad={
          decoded
            ? ({ currentTarget }) =>
                decoded(
                  currentTarget.naturalWidth === width && currentTarget.naturalHeight === height,
                )
            : undefined
        }
        onError={decoded ? () => decoded(false) : undefined}
      />
      {marker && pointIn(marker.point, capture) ? (
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={marker.label}>
          <g transform={`translate(${marker.point.x + 0.5} ${marker.point.y + 0.5})`}>
            <circle r={width / 58} fill="none" stroke="white" strokeWidth={width / 128} />
            <circle r={width / 58} fill="none" stroke="currentColor" strokeWidth={width / 245} />
            <circle r={width / 230} fill="currentColor" />
          </g>
        </svg>
      ) : null}
    </span>
  );
}
