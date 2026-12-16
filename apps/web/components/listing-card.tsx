import { Building2, ChevronRight, MapPin } from "lucide-react";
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
  const prov = l.sourceRef?.startsWith("prov:");
  const beds = l.bedrooms === null ? null : l.bedrooms === 0 ? "Studio" : `${l.bedrooms} bed`;

  // Group evidence by source so 2 comparables show as one line with a count.
  const bySource = new Map<string, number>();
  for (const e of rec.evidence) bySource.set(e.source, (bySource.get(e.source) ?? 0) + 1);

  const image = l.propertyType === "TOWNHOUSE" ? 4 : l.bedrooms === 0 ? 3 : l.communityName === "Downtown Dubai" ? 5 : (rec.rank - 1) % 3;
  return (
    <details className="listing" data-testid="listing-card">
      <summary>
        {prov ? <span className="homeArt provArt"><Building2 size={28}/><b>PROV</b></span> : <span className="homeArt" role="img" aria-label="Illustration of a fictional property">
          <span style={{backgroundPosition: `${image % 2 * 100}% ${Math.floor(image / 2) * 50}%`}}/>
        </span>}
        <span className="homeInfo">
          <strong>{l.title}</strong>
          <small><MapPin size={12}/>{l.communityName}{beds && " · " + beds} {l.areaSqft ? "· " + l.areaSqft.toLocaleString("en-US") + " sq ft" : ""}</small>
          <b>{aed(l.priceFils)}{l.purpose === "RENT" && " / year"}</b>
        </span>
        <ChevronRight size={17}/>
      </summary>
      <div className="listingBody">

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
              {prov && source === "internal-inventory" ? "Approved in PROV" : SOURCE_LABELS[source] ?? source}
              {count > 1 ? ` ×${count}` : ""}
            </li>
          ))}
          {l.verifiedAt && <li>{prov ? "Synced" : "Verified"} {new Date(l.verifiedAt).toLocaleDateString()}</li>}
        </ul>
      </details>
      {l.purpose === "SALE" && <MortgageEstimate priceFils={l.priceFils} />}
      {!prov && <ViewingActions viewing={viewing} onRequest={onRequest} onConfirm={(slot) => onConfirm(viewing!.id, slot)} />}
      <span className="badge">{prov ? "PROV · " + l.sourceRef?.slice(5) + " · Confirm availability" : "Fictional demo listing · Illustrative image"}</span>
      </div>
    </details>
  );
}
