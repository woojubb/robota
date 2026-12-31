import { ANIMALS } from './contract/daily.js';

const THEMES = [
  'A slow start leaves room to spot a useful detail.',
  'Curiosity opens a conversation worth having.',
  'Finishing a small task brings a welcome sense of space.',
  'A different route may help you notice something delightful.',
  'Something familiar feels fresh when shared.',
  'A quiet moment helps a good idea take shape.',
  'A kind gesture sets a warm tone for the day.',
  'An overlooked talent is worth a little attention.',
];
const LOVE = [
  'A sincere compliment could brighten a quiet moment together.',
  'A shared joke might make a first conversation easier.',
  'An unhurried walk could leave room for an honest conversation.',
  'A favorite song might be a gentle way to show affection.',
  'Asking about a small detail someone mentioned could bring you closer.',
];
const IDEAS = [
  'Send a friend a short note of thanks.',
  'Leave ten minutes free between plans.',
  'Try a new way to enjoy a familiar hobby.',
  'Take a short walk and notice a detail along the way.',
  'Write down one small idea before it slips away.',
  'Share a favorite song with someone.',
  'Clear a little space on your desk.',
];
const COLORS = [
  'blue',
  'amber',
  'lavender',
  'green',
  'coral',
  'silver',
  'turquoise',
  'peach',
  'indigo',
];

/** A stable selection for the local civil date and optional zodiac sign, independent of user identity. */
export function fortune(
  args: Record<string, unknown>,
  timeZone: string,
  now = new Date(),
): { text: string; isError: boolean } {
  const { animal } = args;
  if (
    Object.keys(args).some((key) => key !== 'animal') ||
    (animal !== undefined && (typeof animal !== 'string' || !ANIMALS.includes(animal)))
  )
    return {
      isError: true,
      text: 'Use an optional zodiac animal only, or {} for a general reading.',
    };
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const seed = Array.from(date + (animal ?? '')).reduce(
    (value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0,
    0,
  );
  return {
    isError: false,
    text: JSON.stringify({
      date,
      timeZone,
      animal,
      forEntertainmentOnly: true,
      theme: THEMES[seed % THEMES.length],
      love: LOVE[seed % LOVE.length],
      suggestion: IDEAS[seed % IDEAS.length],
      luckyColor: COLORS[seed % COLORS.length],
      luckyNumber: 1 + (seed % 99),
    }),
  };
}
