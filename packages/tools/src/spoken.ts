// Normalize numeric phrases for the local parser only. Keep the buyer's transcript intact.
const words =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const numbers = new Map(words.map((w, i) => [w, i]));
"twenty thirty forty fifty sixty seventy eighty ninety"
  .split(" ")
  .forEach((w, i) => numbers.set(w, 20 + 10 * i));
const digit = (token: string) =>
  numbers.get(token.toLowerCase()) ?? Number(token);

export function spokenNumbers(text: string) {
  return text
    .slice(0, 2000)
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|\d) and a half (million|percent)\b/gi,
      (_, whole: string, unit: string) => String(digit(whole)) + ".5 " + unit,
    )
    .replace(
      /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -](one|two|three|four|five|six|seven|eight|nine)\b/gi,
      (_, a: string, b: string) => String(digit(a) + digit(b)),
    )
    .replace(
      /\b([a-z]+|\d+)(?: point ([a-z]+|\d+))?(?=[ -]*(?:bed|br\b|km\b|kilomet|million|thousand|per ?cent|%|years?|yrs?|hundred))/gi,
      (match, a: string, b?: string) =>
        Number.isFinite(digit(a)) && (!b || Number.isFinite(digit(b)))
          ? String(digit(a)) + (b ? "." + digit(b) : "")
          : match,
    )
    .replace(/(\d+)\s+hundred\s+thousand\b/gi, (_, n: string) => String(Number(n) * 100_000))
    .replace(/(\d+(?:\.\d+)?)\s*thousand\b/gi, "$1k")
    .replace(/(\d)\s*per ?cent\b/gi, "$1%")
    .replace(/(\d)\s*kilomet(?:er|re)s?\b/gi, "$1 km")
    .replace(/(\d)-(?=bed|year)/gi, "$1 ");
}
