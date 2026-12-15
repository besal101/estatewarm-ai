import { aed, type Recommendation, type Viewing } from "../lib/api";
import { MortgageEstimate } from "./mortgage-estimate";

const SOURCE_LABELS: Record<string, string> = {
  "internal-inventory": "Our inventory (verified listing)",
  "mock-maps": "Location lookup (mock maps)",
  "google-maps": "Location lookup (Google Maps)",
  "internal-communities": "Location from our community records",
  "mock-market": "Market comparable (mock data)",
};

const CANCEL_TEXT: Record<string, string> = {
  LISTING_UNAVAILABLE: "this listing is no longer available",
  APPROVAL_EXPIRED: "the request was not answered in time",
};

// The newest viewing for this listing decides what the buyer can do next.
function ViewingActions({ viewing, onRequest, onConfirm }: { viewing?: Viewing | undefined; onRequest: () => void; onConfirm: (slot: string) => void }) {
  const fmt = (iso: string) => new Date(iso).toLocaleString();
  if (viewing?.status === "REQUESTED") return <p className="muted">Viewing requested. Waiting for a broker to approve it.</p>;
  if (viewing?.status === "CONFIRMED") return <p data-testid="viewing-confirmed">Viewing confirmed for {fmt(viewing.confirmedSlot!)}</p>;
  if (viewing?.status === "PROPOSED") {
    return (
      <div className="actions">
        <span>Pick a time:</span>
        {viewing.slots.map((slot) => (
          <button key={slot} onClick={() => onConfirm(slot)}>
            {fmt(slot)}
          </button>
        ))}
      </div>
    );
  }
  const why = viewing?.status === "CANCELLED" ? CANCEL_TEXT[viewing.cancelReason ?? ""] ?? "it was cancelled" : null;
  return (
    <div className="actions">
      {viewing?.status === "REJECTED" && <span className="muted">The broker could not offer a viewing.</span>}
      {why && <span className="muted">Last viewing cancelled: {why}.</span>}
      <button onClick={onRequest}>Request viewing</button>
    </div>
  );
}

export function ListingCard({
  rec,
  viewing,
  onRequest,
  onConfirm,
}: {
  rec: Recommendation;
  viewing?: Viewing | undefined;
  onRequest: () => void;
  onConfirm: (viewingId: string, slot: string) => void;
}) {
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
      <MortgageEstimate priceFils={l.priceFils} />
      <ViewingActions viewing={viewing} onRequest={onRequest} onConfirm={(slot) => onConfirm(viewing!.id, slot)} />
      <span className="badge">Fictional demo listing</span>
    </article>
  );
}
