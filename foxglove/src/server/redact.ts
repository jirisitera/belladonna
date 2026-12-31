const MAX_LENGTH = 160;

export function redact(text: string) {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\b(?:https?|t?ftps?|wss?|ldaps?):\/\/[^\s;|&"'`<>)]+/gi, "[link]")
    .replace(/(?<!\d)\d{1,3}(?:[.\-_]\d{1,3}){3}(?!\d)(?:\.[a-z][\w.-]*)?/gi, "[ip]")
    .replace(/(?<![\w:])(?=[\da-f:]*::|(?:[\da-f]+:){7})[\da-f:]*[\da-f][\da-f:]*(?![\w:])/gi, "[ip]")
    .trim();
  return clean.length > MAX_LENGTH ? `${clean.slice(0, MAX_LENGTH - 1)}…` : clean;
}
