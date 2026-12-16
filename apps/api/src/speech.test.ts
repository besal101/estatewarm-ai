import { describe, expect, it } from "vitest";
import { NarrationCheck, spokenReply } from "./speech.js";

describe("spoken consultation", () => {
  it.each([
    ["1,900,000", "one million nine hundred thousand"],
    ["1,250,000", "one million two hundred fifty thousand"],
    ["980,520", "nine hundred eighty thousand five hundred twenty"],
    ["2,000,000", "two million"],
    ["715", "seven hundred fifteen"],
  ])("speaks exact AED place values for %s", (n, expected) => {
    const text = "Buyer's Agent (AI assistant)\nThis 2BR is AED " + n + ".\nDemo data: fictional.\nRequest viewing";
    expect(spokenReply(text, [])).toBe("This 2 bedroom is " + expected + " dirhams.");
  });

  it("prefers a code-derived estimate and omits links and sales controls", () => {
    const answer = spokenReply("Consultant\nhttps://example.com\nOpen Request viewing", [
      {agent:"finance", status:"SUCCESS", durationMs:1, summary:{action:"estimate",monthlyFils:584600, downPct:20, assumedDown:true}},
    ]);
    expect(answer).toContain("five thousand eight hundred forty six dirhams");
    expect(answer).toContain("assumption");
    expect(answer).not.toMatch(/https|Request viewing/);
  });
});

describe("spoken script check", () => {
  it("rejects a different reply before playing the first chunk", () => {
    const check = new NarrationCheck("I'd start with a studio at the park.");
    check.add("I");
    expect(check.ready).toBe(false);
    expect(() => check.add(" don't have a script")).toThrow();
  });
  it("accepts punctuation differences and stops on a wrong price", () => {
    const check = new NarrationCheck("It’s a two-bedroom apartment. One million.");
    check.add("It's a two bedroom apartment");
    expect(check.ready).toBe(true);
    expect(check.complete).toBe(false);
    expect(() => check.add(" Two million")).toThrow();
    const exact = new NarrationCheck("It’s one million.");
    exact.add("It's one million");
    expect(exact.complete).toBe(true);
  });
});
