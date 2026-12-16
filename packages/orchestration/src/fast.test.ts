import { describe,expect,it } from "vitest";
import { simpleVoicePatch } from "./turn.js";

describe("voice criteria", () => {
  it("uses precise local parsing on common complete turns", () => {
    expect(simpleVoicePatch("I want to buy an apartment near Dubai Hills for under two million dirhams."))
      .toEqual({intent:"BUY",location:"Dubai Hills",maxBudgetFils:200000000,propertyType:"APARTMENT"});
    expect(simpleVoicePatch("Actually, I need a two-bedroom apartment, please."))
      .toEqual({bedrooms:2,propertyType:"APARTMENT"});
  });
  it.each(["Not a two bedroom apartment","Buy a flat in Dubai or Abu Dhabi under a million",
    "How much is the mortgage for a two bedroom?", "Under 200,000 per month", "Two or three bedrooms please"])(
    "leaves ambiguous inputs for extraction: %s", (q) => expect(simpleVoicePatch(q)).toBeUndefined());
});
