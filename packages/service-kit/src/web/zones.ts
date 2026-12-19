/** The time zones one can choose from, the way a person looks for a place. */

/** The browser's own name for where it is. */
export const hereZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const placeOf = (zone: string): string =>
  zone
    .slice(zone.indexOf('/') + 1)
    .replaceAll('/', ', ')
    .replaceAll('_', ' ');

/** Every zone the browser knows, and those that have to be there, by region; one of none is under ''. */
export function zonesByRegion(...also: string[]): [region: string, zones: string[]][] {
  const regions = new Map<string, string[]>();
  for (const zone of [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone'), ...also])].sort()) {
    const region = zone.includes('/') ? zone.slice(0, zone.indexOf('/')) : '';
    regions.set(region, [...(regions.get(region) ?? []), zone]);
  }
  return [...regions];
}
