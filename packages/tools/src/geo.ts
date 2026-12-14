export interface Point {
  lon: number;
  lat: number;
}

// Straight-line ("as the crow flies") distance in meters on a sphere. Not a road distance.
export function haversineMeters(a: Point, b: Point): number {
  const R = 6_371_008.8; // mean Earth radius, meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
