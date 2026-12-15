import { describe, expect, it } from "vitest";
import { groundAgentText } from "./grounding.js";

const observed = JSON.stringify({ listings: [{ title: "1BR", priceAed: 1250000 }], monthlyPaymentAed: 5900, ratePct: 5, termYears: 25 });
const check = (text: string, buyer = "") => groundAgentText(text, observed, buyer);

describe("groundAgentText", () => {
  it("accepts figures that came from the facts, the tools or the buyer", () => {
    expect(check("The 1BR is AED 1,250,000 and would cost about AED 5,900 a month. You mentioned 2 bedrooms.")).toEqual({ ok: true });
    expect(check("Over 40 years is longer than usual.", "can I do 40 years?")).toEqual({ ok: true });
  });
  it("rejects an invented or recalculated figure", () => {
    expect(check("That works out to AED 6,100 a month.")).toMatchObject({ ok: false });
    expect(check("It is AED 1.25M but also 1,300,000.")).toMatchObject({ ok: false });
  });
  it("rejects links, promises and claimed actions", () => {
    expect(check("See https://x.test for more.")).toMatchObject({ ok: false });
    expect(check("[click](http://x.test)")).toMatchObject({ ok: false });
    expect(check("This is guaranteed to be a good return.")).toMatchObject({ ok: false });
    expect(check("Nobody can guarantee a return, and I can't promise one either.")).toEqual({ ok: true });
    expect(check("There is no guarantee prices rise, and it isn't risk-free.")).toEqual({ ok: true });
    expect(check("I've booked a viewing for you.")).toMatchObject({ ok: false });
  });
});
