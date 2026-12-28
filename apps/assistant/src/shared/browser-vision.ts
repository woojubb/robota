// Match only the person's current request, never a URL path, a page, a tool result or history.
const visual =
  /\b(?:click|tap|press|screenshots?|screens?|visually|layout)\b|\b(?:show|look at|see) (?:me )?(?:the |this )?(?:page|site|menu)\b|\ud654\uba74|\uc2a4\ud06c\ub9b0\uc0f7|\ucea1\ucc98|\ucea1\uccd0|\ud074\ub9ad|\ub20c\ub7ec|\ub204\ub974|\ub204\ub978|\ub204\ub97c|\ud3bc\uccd0|\ud0ed\ud574|\ubc84\ud2bc|\uba54\ub274\ub97c?\s*\uc5f4/iu;
const declined =
  /\b(?:no|never|without|do not|don't|don\u2019t)\b.{0,28}\b(?:click|tap|press|screens?|screenshots?|images?|browser|web|sharing|share|send)\b|(?:\ud654\uba74|\uc774\ubbf8\uc9c0|\ucea1\ucc98|\ucea1\uccd0|\uc2a4\ud06c\ub9b0\uc0f7|\ud074\ub9ad|\ube0c\ub77c\uc6b0\uc800|\uc6f9).{0,22}(?:\uae08\uc9c0|\ud558\uc9c0\s*\ub9c8|\uc5c6\uc774|\uc9c0\s*\ub9d0|\uc9c0\s*\ub9c8)/iu;

export function asksForBrowserVision(message: string): boolean {
  const words = message.replace(/https?:\/\/\S+/giu, ' ').replace(/\s+/gu, ' ');
  return visual.test(words) && !declined.test(words);
}
