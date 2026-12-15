// The persona writes the reply itself, so the reply is checked before anyone sees it.
// Every figure in it must come from what the model was given (the turn's facts, tool results, the buyer's own words).
// Anything else, or a link, or a promise, and the caller falls back to the code-written answer.

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const numbersIn = (text: string) =>
  [...text.matchAll(NUMBER)].map((m) => Number(m[0].replace(/,/g, ""))).filter((n) => Number.isFinite(n));

export type Grounding = { ok: true } | { ok: false; reason: string };

export function groundAgentText(text: string, observed: string, buyerText: string): Grounding {
  if (/https?:|www\.|\]\(|<\w+[^>]*>/i.test(text)) return { ok: false, reason: "contains a link or markup" };
  // "nobody can guarantee a return" is the honest thing to say; only an affirmative promise is rejected.
  const unnegated = text.replace(/\b(?:can(?:['’]t|not)|can not|won['’]t|will not|don['’]t|do not|never|no(?:body| one)?|not|without|isn['’]t|aren['’]t|nor)\b(?:\s+\w+){0,3}?\s+(?:guarantee[sd]?|promise[sd]?|risk[- ]free)/gi, " ");
  if (/\b(guarantee[sd]?|risk[- ]free|can't lose|cannot lose|certain to (rise|grow|increase))\b/i.test(unnegated)) return { ok: false, reason: "promises an outcome" };
  if (/\bi(?:\s+have|['’]ve)?\s+(?:booked|scheduled|sent|submitted|emailed|called)\b|\bi['’]ll\s+(?:book|send|submit|email|call)\b/i.test(text)) return { ok: false, reason: "claims an action it cannot take" };
  const known = new Set([...numbersIn(observed), ...numbersIn(buyerText)]);
  for (const n of numbersIn(text)) {
    if (n <= 10 || known.has(n)) continue; // small counts ("2 bedrooms", "3 options") are everyday words
    return { ok: false, reason: `figure ${n} not found in the facts` };
  }
  return { ok: true };
}
