import type { Evidence } from "@estateswarm/contracts";
import type { Point } from "./geo.js";

export interface ResolvedLocation extends Point {
  name: string;
  evidence: Evidence;
}

// Every maps provider (mock now, Google Maps in M4) implements this.
// routeMatrix (road travel times) is added in M2, when route enrichment needs it.
export interface MapsProvider {
  // Returns null when the place is unknown. Callers must ask the buyer, never guess coordinates.
  resolve(text: string): Promise<ResolvedLocation | null>;
}

// Approximate area centres. Mock data: fine for demos and tests, not for real advice.
const PLACES: Record<string, { name: string } & Point> = {
  "dubai hills": { name: "Dubai Hills", lon: 55.2433, lat: 25.1003 },
  "downtown dubai": { name: "Downtown Dubai", lon: 55.2744, lat: 25.1972 },
  "dubai marina": { name: "Dubai Marina", lon: 55.1403, lat: 25.0805 },
  "jumeirah village circle": { name: "Jumeirah Village Circle", lon: 55.2094, lat: 25.0593 },
};
const ALIASES: Record<string, string> = {
  "dubai hills estate": "dubai hills",
  downtown: "downtown dubai",
  marina: "dubai marina",
  jvc: "jumeirah village circle",
};

export const mockMapsProvider: MapsProvider = {
  async resolve(text) {
    const key = text.trim().toLowerCase().replace(/\s+/g, " ");
    const id = ALIASES[key] ?? key;
    const place = PLACES[id];
    if (!place) return null;
    return {
      ...place,
      evidence: { source: "mock-maps", sourceId: id, observedAt: "2026-01-01T00:00:00.000Z" },
    };
  },
};
