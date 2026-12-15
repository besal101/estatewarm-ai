// Opinion questions ("is it a good time to invest in Dubai?") cannot be answered from our own data.
// This provider asks a web-search service and returns a short summary WITH sources.
// What it returns is untrusted text from the internet: it is shown to the buyer labelled as such,
// never used to change requirements, listings, prices or any decision.

import type { Persona } from "./personas.js";

export interface WebSource {
  title: string;
  url: string;
}
export interface WebAnswer {
  summary: string;
  sources: WebSource[];
}
export interface WebResearchProvider {
  answer(question: string, place: string | undefined, persona?: Pick<Persona, "name" | "role" | "voice">): Promise<WebAnswer>;
}

// FICTIONAL, for demos and tests.
export const mockWebResearchProvider: WebResearchProvider = {
  async answer() {
    return {
      summary:
        "Demo summary (not real research): commentators are split. Some point to strong demand and new supply being absorbed; others warn about rising supply, service charges and rate changes. Most agree the answer depends on the specific building, the price paid and how long you plan to hold.",
      sources: [{ title: "Example market commentary (fictional)", url: "https://example.com/dubai-market" }],
    };
  },
};

const MAX_SUMMARY = 1500;
const MAX_SOURCES = 5;

// Keeps only plain https links with a host; the summary itself never carries links (sources are listed separately).
export function cleanWebAnswer(text: string, sources: WebSource[]): WebAnswer {
  const summary = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/\s*\n\s*/g, " ")
    .trim()
    .slice(0, MAX_SUMMARY);
  const seen = new Set<string>();
  const clean: WebSource[] = [];
  for (const s of sources) {
    let url: URL;
    try {
      url = new URL(s.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || seen.has(url.href)) continue;
    seen.add(url.href);
    clean.push({ title: (s.title || url.hostname).replace(/\s+/g, " ").trim().slice(0, 120), url: url.href });
    if (clean.length === MAX_SOURCES) break;
  }
  return { summary, sources: clean };
}
