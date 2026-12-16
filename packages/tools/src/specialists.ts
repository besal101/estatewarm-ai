// Each analyst selects a lens for the consultant. The only permitted result is
// one of these keys. Neither the ranking nor any customer-facing figures come from a model.
export const FOCUS = {
  inventory: ["budget", "space"],
  geo: ["distance", "radius"],
  market: ["unitPrice", "sample"],
} as const;
export type Specialist = keyof typeof FOCUS;
export type Focus = (typeof FOCUS)[Specialist][number];

export interface SpecialistInput {
  source: Specialist;
  question: string;
  intent: "BUY" | "RENT";
  purpose?: string;
  maxBudgetAed?: number;
  radiusKm?: number;
  observations: {
    priceAed: number;
    areaSqft: number | null;
    bedrooms: number | null;
    distanceKm?: number;
  }[];
}

export type SpecialistProvider = (input: SpecialistInput) => Promise<Focus>;
