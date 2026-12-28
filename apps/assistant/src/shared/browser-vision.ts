// Only the current request can opt in. A topic, URL path or quoted site query is not an action.
const quoted =
  /"[^"]*"|\u201c[^\u201d]*\u201d|\u2018[^\u2019]*\u2019|\u300c[^\u300d]*\u300d|(?:^|\s)'[^']*'(?=\s|$|[.,!?])|`[^`]*`/gu;
const textOnly =
  /\b(?:text[ -]only|only (?:use |read )?text|avoid|exclude|never|without|no|do not|don't|don\u2019t|must not|mustn't|cannot|can't|keep .{0,60}(?:private|out of|away from))\b|(?:\ud14d\uc2a4\ud2b8|\uae00\uc790?|\ubcf8\ubb38|\ub0b4\uc6a9)\s*(?:\ub85c)?\ub9cc|\uae08\uc9c0|\ub9d0\uace0|\uc5c6\uc774|(?:\ub204\ub974|\ud558|\ubcf4\ub0b4|\ucc0d|\uc4f0|\uacf5\uc720\ud558|\ub118\uae30|\uc5f4|\ubcf4\uc774|\uc8fc|\uc804\ub2ec\ud558)\uc9c0\s*(?:\ub9c8|\ub9d0|\uc54a)|\uc548\s*(?:\ub3fc|\ub418|\ubcf4\ub0b4|\ub20c\ub7ec|\uacf5\uc720)/iu;
const about =
  /\b(?:how (?:do i|can i|to)|instructions for|tutorial (?:for|on)|press release)\b|(?:\ud558\ub294|\ucc0d\ub294|\ub9cc\ub4dc\ub294|\ub204\ub974\ub294)\s*\ubc95/iu;

const pointer =
  /\b(?:click|tap)\b|\bpress\s+(?:the |a |this |that )?(?:.{0,32}\b)?(?:button|link|menu|tab|control)\b|\ud074\ub9ad(?:\ud574|\ud558|\uc744|\ud574\uc918|\ud574\ubd10|\ud574\uc694|\ud55c|\ud558\uace0|\ud574\uc11c|\ud574\uc8fc|\uc880|\s|$)|\ub20c\ub7ec|\ub204\ub974\uba74|\ub204\ub978\s*\ub4a4|\ud3bc\uccd0|\ud0ed\ud574|\uba54\ub274\ub97c?\s*\uc5f4/iu;
const inspect =
  /\b(?:show|look at|inspect|see|take|describe|view|capture|compare)\b.{0,42}\b(?:page|site|menu|layout|screenshots?|screens?(?! (?:repairs?|size|price|replacement|resolution|protector)))\b|\b(?:read|check) (?:the |this |a )?(?:screenshots?|screen|layout)\b|\bvisually\b/iu;
const inspectKorean =
  /(?:\ud654\uba74|\uc2a4\ud06c\ub9b0\uc0f7|\ucea1\ucc98|\ucea1\uccd0|\ub808\uc774\uc544\uc6c3).{0,48}(?:\ubcf4\uc5ec|\ubcf4\uace0|\ubcf4\uba74|\ubcf4\uc790|\ubd10|\uc77d|\ud655\uc778|\ud074\ub9ad|\uac80\ud1a0|\uc124\uba85|\ucc0d|\uc5f4\uc5b4|\ub744\uc6cc|\ucc3e\uc544|\uc0b4\ud3b4|\ucea1\ucc98|\ucea1\uccd0)|(?:\uc2a4\ud06c\ub9b0\uc0f7|\ucea1\ucc98|\ucea1\uccd0)\s*(?:\ud574|\ubd80\ud0c1)/u;

export function asksForBrowserVision(message: string): boolean {
  const words = message.replace(/https?:\/\/\S+/giu, ' ').replace(/\s+/gu, ' ');
  if (textOnly.test(words) || about.test(words)) return false;
  const request = words.replace(quoted, ' ');
  return pointer.test(request) || inspect.test(request) || inspectKorean.test(request);
}
