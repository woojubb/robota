import type { IBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';

/** Coordinates refer to pixels of the exact JPEG, with the origin at its upper left. */
export function pointIn(
  point: unknown,
  capture: Pick<IBrowserCapture, 'width' | 'height'>,
): point is { x: number; y: number } {
  if (!point || typeof point !== 'object' || !('x' in point) || !('y' in point)) return false;
  const { x, y } = point;
  return (
    typeof x === 'number' &&
    Number.isInteger(x) &&
    x >= 0 &&
    x < capture.width &&
    typeof y === 'number' &&
    Number.isInteger(y) &&
    y >= 0 &&
    y < capture.height
  );
}
