import { Answer } from '@robota-sdk/service-kit/web';

/** Text somebody else wrote. Models write `**emphasis**` out of habit, so it is read as that. */
export const Reply = ({ text }: { text: string }) => <Answer className="reply" bold text={text} />;
