const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'PartyPlannerAgent/1.0 (event-planning application)';
const geocodeCache = new Map();
let requestQueue = Promise.resolve();
let lastRequestAt = 0;

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function queueNominatimRequest(action) {
  const request = requestQueue.then(async () => {
    const wait = Math.max(0, 1000 - (Date.now() - lastRequestAt));
    if (wait) await sleep(wait);
    lastRequestAt = Date.now();
    return action();
  });
  requestQueue = request.then(() => undefined, () => undefined);
  return request;
}

export async function geocodeLocation(location, { fetchImpl = fetch } = {}) {
  const query = [location.address, location.city].filter(Boolean).join(', ').trim();
  const cacheKey = query.toLowerCase();
  if (geocodeCache.has(cacheKey)) return { ...geocodeCache.get(cacheKey) };

  const result = await queueNominatimRequest(async () => {
    if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);
    const url = new URL(NOMINATIM_URL);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '1');
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      const error = new Error(`OpenStreetMap geocoding failed (${response.status}).`);
      error.status = 502;
      throw error;
    }
    const matches = await response.json();
    const match = matches[0];
    if (!match) {
      const error = new Error(`No map location was found for "${query}". Check the city or address.`);
      error.status = 404;
      throw error;
    }
    const lat = Number(match.lat);
    const lng = Number(match.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      const error = new Error('OpenStreetMap returned invalid coordinates for the requested location.');
      error.status = 502;
      throw error;
    }
    return {
      lat,
      lng,
      displayName: match.display_name,
      sourceUrl: `https://www.openstreetmap.org/?mlat=${match.lat}&mlon=${match.lon}`,
    };
  });

  geocodeCache.set(cacheKey, result);
  return { ...result };
}

export function clearGeocodeCache() {
  geocodeCache.clear();
}
