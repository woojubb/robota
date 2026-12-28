/** Every amount the service keeps to, and the pages state. */
export const LIMITS = {
  temporarySearchChars: 200,
  temporarySearchesPerDay: 3,
  messageChars: 4_000,
  threadSearchChars: 100,
  threadMatches: 20,
  messagesPerDay: 100,
  /** Messages that may wait while one is answered. */
  waitingMessages: 10,
  searchesPerDay: 20,
  /** What one person may use of the model in a day, in the platform's units. */
  unitsPerDay: 1_500_000,
  entries: 300,
  repeatingLooks: 5,
  titleChars: 120,
  leadMinutes: 10_080,
  memories: 500,
  memoryChars: 300,
  nameChars: 40,
  lettersPerDay: 3,
  lettersFirstDay: 1,
  letterSubjectChars: 150,
  letterChars: 5_000,
  waitingActions: 20,
  actionDays: 14,
  /** From this many entries or memories in one reply on, a change waits for the person. */
  manyFrom: 3,
  devices: 5,
  reminderMailsPerDay: 20,
  sessionDays: 90,
  /** Briefings stop after this long without a visit; nothing else does. */
  awayDays: 21,
} as const;
