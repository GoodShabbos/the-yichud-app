import type { Point } from './types';

/** Best guess at the street address. Google first, then OpenStreetMap; '' if neither knows. */
export async function addressAt({ lat, lng }: Point, googleKey?: string): Promise<string> {
  const get = async (url: string, headers: HeadersInit = {}) => {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };
  if (googleKey) {
    try {
      const { results } = await get(`https://geocode.googleapis.com/v4/geocode/location/${lat},${lng}`,
        { 'X-Goog-Api-Key': googleKey, 'X-Goog-FieldMask': 'results.formattedAddress' });
      if (results?.[0]?.formattedAddress) return results[0].formattedAddress;
    } catch { /* daily limit or no connection: try the backup */ }
  }
  try {
    const { address: a = {} } = await get(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`);
    return [[a.house_number, a.road].filter(Boolean).join(' '), a.city ?? a.town ?? a.village ?? a.suburb, a.postcode].filter(Boolean).join(', ');
  } catch { return ''; }
}
