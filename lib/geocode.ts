// Address / place search for picking a saved place (lib/location.ts) on the
// web and the phone: OpenStreetMap's Nominatim, like the city pickers. With
// `near`, results around it come first (a chain store finds the nearby one).

export type GeocodeResult = { label: string; latitude: number; longitude: number };

type NominatimRow = { display_name: string; lat: string; lon: string; name?: string };

export async function searchPlaces(query: string, near?: { latitude: number; longitude: number } | null, signal?: AbortSignal): Promise<GeocodeResult[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const params = new URLSearchParams({ q, format: "json", limit: "6", addressdetails: "0" });
  if (near) {
    // About 30 km around: preferred, not a hard limit.
    const d = 0.3;
    params.set("viewbox", [near.longitude - d, near.latitude + d, near.longitude + d, near.latitude - d].map((n) => n.toFixed(4)).join(","));
  }
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { "Accept-Language": "en" }, signal });
  if (!res.ok) return [];
  const rows = (await res.json()) as NominatimRow[];
  return (Array.isArray(rows) ? rows : []).map((r) => ({ label: r.display_name, latitude: parseFloat(r.lat), longitude: parseFloat(r.lon) }));
}

/** The first part of a Nominatim label ("Target, 5400 Brodie Ln, …" → "Target"). */
export function shortLabel(label: string): string {
  return label.split(",")[0]?.trim() || label;
}
