import type { Listing } from "@estateswarm/contracts";
import { describe, expect, it } from "vitest";
import type { RankedListing } from "./ranking.js";
import { classifyTopic, parseFinanceHints, reorderForObjection, topicNotes } from "./topic.js";

describe("classifyTopic", () => {
  it.each([
    ["I want to buy near Dubai Hills for AED 1-2 million", "SEARCH"],
    ["I would pay in mortgage.", "SEARCH"], // a statement, not a question
    ["I will pay by mortgage", "SEARCH"],
    ["thanks!", "SEARCH"],
    ["I would pay in mortgage. What is the mortgage procedure ?", "MORTGAGE"],
    ["How much would my monthly payment be at 5% over 25 years?", "MORTGAGE"],
    ["Can I get a loan for this?", "MORTGAGE"],
    ["DO you think Dubai market is good for investment now ?", "MARKET_OPINION"],
    ["Is it a good time to buy?", "MARKET_OPINION"],
    ["I want to do this as investment. Do you think I will get a good return ?", "MARKET_OPINION"],
    ["What rental yield on these?", "MARKET_OPINION"],
    ["Do you think 1050000 studio is good fit ?", "LISTING_QUESTION"],
    ["Is the second one worth it for me?", "LISTING_QUESTION"],
    ["I need a good fit for my family near Downtown", "SEARCH"],
    ["That is too expensive", "OBJECTION_PRICE"],
    ["anything cheaper?", "OBJECTION_PRICE"],
    ["it is too far from the metro", "OBJECTION_DISTANCE"],
    ["too small for my family, I need something bigger", "OBJECTION_SIZE"],
  ])("%s -> %s", (text, topic) => expect(classifyTopic(text)).toBe(topic));
});

describe("parseFinanceHints", () => {
  it("reads only what the buyer said", () => {
    expect(parseFinanceHints("5% over 25 years, 30% down")).toEqual({ annualRatePct: 5, termYears: 25, downPaymentPct: 30 });
    expect(parseFinanceHints("down payment of 15%, 4.5% for 20 yrs")).toEqual({ annualRatePct: 4.5, termYears: 20, downPaymentPct: 15 });
    expect(parseFinanceHints("What is the mortgage procedure?")).toEqual({});
  });
});

describe("topicNotes", () => {
  const listings = [{ title: "Flat A", priceFils: 150_000_000 }];

  it("explains the steps in general terms and asks for the rate instead of inventing one", () => {
    const text = topicNotes("MORTGAGE", {}, listings).join("\n");
    expect(text).toContain("pre-approval");
    expect(text).toContain("interest rate your lender quoted");
    expect(text.match(/\d+(\.\d+)?%/g)).toEqual(["5%"]); // only the example in the question, no invented rate
  });

  it("computes payments in code when the buyer gave a rate and a term, and states assumptions", () => {
    const text = topicNotes("MORTGAGE", { annualRatePct: 5, termYears: 25 }, listings).join("\n");
    expect(text).toMatch(/Flat A \(AED 1,500,000\): about AED [\d,]+ per month on a AED 1,200,000 loan/);
    expect(text).toContain("my assumption"); // 20% down was not stated
    expect(text).toContain("not financial or legal advice");
  });

  it("ignores impossible numbers", () => {
    expect(topicNotes("MORTGAGE", { annualRatePct: 500, termYears: 25 }, listings).join("\n")).toContain("interest rate your lender quoted");
  });

  it("declines to predict the market", () => {
    expect(topicNotes("MARKET_OPINION", {}, []).join("\n")).toContain("can't call the market or promise a return");
  });
});

describe("web research notes", () => {
  const web = { summary: "Views differ.", sources: [{ title: "News", url: "https://www.news.example/a" }] };
  it("labels what the web said, lists sources, and does not invent a yield", () => {
    const text = topicNotes("MARKET_OPINION", {}, [], web).join("\n");
    expect(text).toContain("Views differ.");
    expect(text).toContain("not my opinion or financial advice");
    expect(text).toContain("- News (news.example): https://www.news.example/a");
    expect(text).toContain("If you tell me the rent");
  });
});

describe("rent and yield", () => {
  it("reads a rent only when it has an amount and a period", () => {
    expect(parseFinanceHints("I expect rent of AED 90,000 a year").annualRentFils).toBe(9_000_000);
    expect(parseFinanceHints("rent about 7.5k per month").annualRentFils).toBe(9_000_000);
    expect(parseFinanceHints("8,000 AED a month in rent").annualRentFils).toBe(9_600_000);
    expect(parseFinanceHints("what rent can I get?").annualRentFils).toBeUndefined();
    expect(parseFinanceHints("rent 90000").annualRentFils).toBeUndefined();
  });
  it("calculates yield from the buyer's rent, and asks when there is none", () => {
    const l = [{ title: "1BR", priceFils: 125_000_000 }];
    expect(topicNotes("MARKET_OPINION", { annualRentFils: 9_000_000 }, l).join("\n")).toContain("7.2% a year");
    expect(topicNotes("MARKET_OPINION", {}, l).join("\n")).toContain("Tell me what rent");
  });
});

describe("reorderForObjection", () => {
  const rec = (id: string, over: Partial<Listing>): RankedListing => ({
    listing: { id, title: id, priceFils: 100, areaSqft: 1000, distanceMeters: 1000, ...over } as Listing,
    score: 0.5,
    coverage: 1,
    components: {},
    evidence: [],
  });
  const ranked = [rec("a", { priceFils: 300, distanceMeters: 100, areaSqft: 500 }), rec("b", { priceFils: 100, distanceMeters: 900, areaSqft: 900 }), rec("c", { priceFils: 200, distanceMeters: 500, areaSqft: null })];
  const ids = (t: Parameters<typeof reorderForObjection>[1]) => reorderForObjection(ranked, t).map((r) => r.listing.id);

  it("sorts without adding or dropping anything", () => {
    expect(ids("OBJECTION_PRICE")).toEqual(["b", "c", "a"]);
    expect(ids("OBJECTION_DISTANCE")).toEqual(["a", "c", "b"]);
    expect(ids("OBJECTION_SIZE")).toEqual(["b", "a", "c"]);
    expect(ids("SEARCH")).toEqual(["a", "b", "c"]);
  });
});
