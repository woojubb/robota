export const LOCALES = ['ko', 'en'] as const;
export type TLocale = (typeof LOCALES)[number];

/** `polite` and `casual` are the two ways Korean speaks to a person. */
export type TSpeech = 'polite' | 'casual';

export interface IProfile {
  email: string;
  locale: TLocale;
  /** IANA name. */
  zone: string;
  /** What the assistant calls the person. */
  callMe?: string;
  speech: TSpeech;
  briefing: { on: boolean; at: string };
  /** Holds back what the assistant says by itself, never what the person set a time for. */
  quiet: { on: boolean; from: string; to: string };
  /** A reminder goes out by mail when no notification was seen. */
  mailReminders: boolean;
  devices: number;
}

export type TProfileChange = Partial<
  Pick<
    IProfile,
    'locale' | 'zone' | 'callMe' | 'speech' | 'briefing' | 'quiet' | 'mailReminders'
  >
>;

/** A browser that takes notifications, as the Push API describes it. */
export interface IDeviceInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
}
