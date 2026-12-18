import { useMemo } from 'react';

import { encodeQr } from './qr';

/** The light border a reader needs around the code, in modules. */
const QUIET = 4;

export function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const matrix = encodeQr(value);
    const parts = matrix.flatMap((row, y) =>
      row.map((dark, x) => (dark ? `M${x + QUIET} ${y + QUIET}h1v1h-1z` : '')),
    );
    return { size: matrix.length + QUIET * 2, path: parts.join('') };
  }, [value]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      {/* Readers need dark on light, in the dark theme too. */}
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#1a1712" shapeRendering="crispEdges" />
    </svg>
  );
}

/** The same code as an image large enough to print. */
export function saveQrImage(value: string, fileName: string): void {
  const matrix = encodeQr(value);
  const module = 32;
  const canvas = document.createElement('canvas');
  canvas.width = (matrix.length + QUIET * 2) * module;
  canvas.height = canvas.width;
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) context.fillRect((x + QUIET) * module, (y + QUIET) * module, module, module);
    }),
  );
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  });
}
