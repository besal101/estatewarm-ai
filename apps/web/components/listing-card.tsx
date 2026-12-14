import { aed, type Recommendation } from "../lib/api";

const SOURCE_LABELS: Record<string, string> = {
  "internal-inventory": "Our inventory (verified listing)",
  "mock-maps": "Location lookup (mock maps)",
  "mock-market": "Market comparable (mock data)",
};

export function ListingCard({ rec }: { rec: Recommendation }) {
  const l = rec.listing;
  const beds = l.bedrooms === null ? null : l.bedrooms === 0 ? "Studio" : `${l.bedrooms} bed`;

  // Group evidence by source so 2 comparables show as one line with a count.
  const bySource = new Map<string, number>();
  for (const e of rec.evidence) bySource.set(e.source, (bySource.get(e.source) ?? 0) + 1);

  return (
    <article className="panel card" data-testid="listing-card">
      <h3>
        {rec.rank}. {l.title}
      </h3>
      <p className="price">{aed(l.priceFils)}</p>
      <p>{[beds, l.areaSqft && `${l.areaSqft.toLocaleString("en-US")} sqft`, l.communityName].filter(Boolean).join(" · ")}</p>
      {l.distanceMeters !== undefined && (
        <p className="muted">{(l.distanceMeters / 1000).toFixed(1)} km straight-line (not driving distance)</p>
      )}
      <p className="muted">
        Match {Math.round(rec.score * 100)}%, based on {Math.round(rec.coverage * 100)}% of ranking factors
      </p>
      <details>
        <summary className="muted">Evidence</summary>
        <ul className="muted">
          {[...bySource].map(([source, count]) => (
            <li key={source}>
              {SOURCE_LABELS[source] ?? source}
              {count > 1 ? ` ×${count}` : ""}
            </li>
          ))}
          {l.verifiedAt && <li>Verified {new Date(l.verifiedAt).toLocaleDateString()}</li>}
        </ul>
      </details>
      <span className="badge">Fictional demo listing</span>
    </article>
  );
}
