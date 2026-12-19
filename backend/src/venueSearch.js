import { rankVenueCandidates } from './scoring.js';
import { searchGroundedVenues } from '../agent.js';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const PLACES_URL = 'https://places.googleapis.com/v1/places:searchText';
const USER_AGENT = 'PartyPlannerAgent/1.0 (event-planning application)';
const fetchTimeout = (milliseconds) => AbortSignal.timeout(milliseconds);

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function osmVenue(element) {
  const tags = element.tags || {};
  const name = tags.name || tags['name:en'];
  const center = element.center || element;
  if (!name || !Number.isFinite(Number(center.lat)) || !Number.isFinite(Number(center.lon))) return null;
  const address = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'],
    tags['addr:city'],
  ].filter(Boolean).join(', ') || null;
  const website = safeUrl(tags.website || tags['contact:website']);
  const bookingUrl = safeUrl(tags.booking || tags['contact:booking']);
  const phone = tags.phone || tags['contact:phone'] || null;
  const email = tags.email || tags['contact:email'] || null;
  const sourceUrl = `https://www.openstreetmap.org/${element.type}/${element.id}`;
  return {
    name,
    type: tags.amenity || tags.leisure || tags.tourism || tags.shop || 'venue',
    address,
    lat: Number(center.lat),
    lng: Number(center.lon),
    website,
    bookingUrl,
    phone,
    email,
    contactName: null,
    estimatedPriceRange: null,
    priceSourceUrls: [],
    cateringPerHead: null,
    cateringPriceSourceUrls: [],
    capacity: Number.isFinite(Number(tags.capacity)) ? Number(tags.capacity) : null,
    features: Object.entries(tags)
      .filter(([key]) => ['amenity', 'leisure', 'tourism', 'cuisine', 'outdoor_seating'].includes(key))
      .map(([key, value]) => `${key} ${value}`),
    sourceUrls: [sourceUrl],
    confidence: 0.62,
  };
}

async function searchOverpass(location, event, fetchImpl) {
  const radius = Math.min(50000, Math.round(event.location.maxDistanceKm * 1000));
  const venueTypes = 'restaurant|cafe|bar|pub|event_venue|community_centre|banquet_hall|hotel|arts_centre';
  const query = `[out:json][timeout:20];(node["amenity"~"${venueTypes}"](around:${radius},${location.lat},${location.lng});way["amenity"~"${venueTypes}"](around:${radius},${location.lat},${location.lng});relation["amenity"~"${venueTypes}"](around:${radius},${location.lat},${location.lng});node["leisure"~"park|garden"](around:${radius},${location.lat},${location.lng});way["leisure"~"park|garden"](around:${radius},${location.lat},${location.lng}););out center tags;`;
  const response = await fetchImpl(OVERPASS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
    body: new URLSearchParams({ data: query }),
    signal: fetchTimeout(25000),
  });
  if (!response.ok) throw new Error(`OpenStreetMap venue search failed (${response.status}).`);
  const payload = await response.json();
  return (payload.elements || []).map(osmVenue).filter(Boolean);
}

function placesVenue(place) {
  const name = place.displayName?.text;
  const lat = place.location?.latitude;
  const lng = place.location?.longitude;
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const mapUrl = safeUrl(place.googleMapsUri)
    || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} ${place.formattedAddress || ''}`)}`;
  return {
    name,
    type: (place.types || []).join(', ') || 'venue',
    address: place.formattedAddress || null,
    lat,
    lng,
    website: safeUrl(place.websiteUri),
    bookingUrl: null,
    phone: place.nationalPhoneNumber || place.internationalPhoneNumber || null,
    email: null,
    contactName: null,
    estimatedPriceRange: null,
    priceSourceUrls: [],
    cateringPerHead: null,
    cateringPriceSourceUrls: [],
    capacity: null,
    features: place.types || [],
    sourceUrls: [mapUrl],
    confidence: 0.82,
  };
}

async function searchPlaces(location, event, fetchImpl, apiKey) {
  const response = await fetchImpl(PLACES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.location,places.websiteUri,places.googleMapsUri,places.nationalPhoneNumber,places.internationalPhoneNumber,places.types',
    },
    body: JSON.stringify({
      textQuery: `${event.eventType} venue near ${event.location.city || event.location.address}`,
      locationBias: {
        circle: {
          center: { latitude: location.lat, longitude: location.lng },
          radius: Math.min(50000, event.location.maxDistanceKm * 1000),
        },
      },
    }),
    signal: fetchTimeout(15000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`Google Places search failed (${response.status}): ${payload?.error?.message || response.statusText}.`);
  return (payload?.places || []).map(placesVenue).filter(Boolean);
}

function mergeCandidates(candidates) {
  const merged = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.name.trim().toLocaleLowerCase()}|${(candidate.address || '').trim().toLocaleLowerCase()}`;
    const current = merged.get(key);
    if (!current) {
      merged.set(key, { ...candidate, features: [...candidate.features], sourceUrls: [...candidate.sourceUrls] });
      continue;
    }
    for (const field of ['address', 'lat', 'lng', 'website', 'bookingUrl', 'phone', 'email', 'contactName', 'estimatedPriceRange', 'cateringPerHead', 'capacity']) {
      if (current[field] == null && candidate[field] != null) current[field] = candidate[field];
    }
    current.sourceUrls = [...new Set([...current.sourceUrls, ...candidate.sourceUrls])];
    current.features = [...new Set([...current.features, ...candidate.features])];
    current.priceSourceUrls = [...new Set([...current.priceSourceUrls, ...candidate.priceSourceUrls])];
    current.cateringPriceSourceUrls = [...new Set([...current.cateringPriceSourceUrls, ...candidate.cateringPriceSourceUrls])];
    current.confidence = Math.max(current.confidence, candidate.confidence);
  }
  return [...merged.values()];
}

export async function discoverVenues(event, location, {
  onProgress = () => {},
  fetchImpl = fetch,
  groundedSearch = searchGroundedVenues,
  placesApiKey = process.env.GOOGLE_PLACES_API_KEY?.trim(),
} = {}) {
  onProgress({ step: 'searching', status: 'running', detail: 'Searching grounded web results and nearby venue directories.' });
  const searches = [
    ['Google Search grounding', () => groundedSearch(event, location)],
    ['OpenStreetMap Overpass', () => searchOverpass(location, event, fetchImpl)],
  ];
  if (placesApiKey) searches.push(['Google Places', () => searchPlaces(location, event, fetchImpl, placesApiKey)]);
  const warnings = event.location.maxDistanceKm > 50
    ? ['OpenStreetMap and Google Places nearby searches cap their radius at 50 km; grounded search uses the requested radius.']
    : [];

  const settled = await Promise.allSettled(searches.map(([, search]) => search()));
  const candidates = [];
  const sourcesUsed = [];
  settled.forEach((result, index) => {
    const [source] = searches[index];
    if (result.status === 'fulfilled') {
      const venues = Array.isArray(result.value) ? result.value : result.value.venues;
      candidates.push(...venues);
      sourcesUsed.push(source);
    } else {
      warnings.push(`${source}: ${result.reason?.message || 'Search failed.'}`);
    }
  });
  if (candidates.length === 0 && settled.every((result) => result.status === 'rejected')) {
    const error = settled[0].reason || new Error('All venue search providers failed.');
    throw error;
  }

  onProgress({ step: 'searching', status: 'done', sources: sourcesUsed, candidateCount: candidates.length });
  onProgress({ step: 'filtering', status: 'running' });
  const uniqueCandidates = mergeCandidates(candidates);
  const ranked = rankVenueCandidates(uniqueCandidates, event, location);
  onProgress({
    step: 'filtering',
    status: 'done',
    retained: ranked.recommended.length + ranked.overBudget.length + ranked.budgetUnknown.length,
    filteredOut: ranked.filteredOut.length,
  });
  onProgress({ step: 'ranking', status: 'running' });
  onProgress({ step: 'ranking', status: 'done', recommended: ranked.recommended.length });
  return {
    ...ranked,
    summary: `Found ${uniqueCandidates.length} unique venue listings using ${sourcesUsed.join(', ') || 'no available providers'}.`,
    sourcesUsed,
    warnings,
  };
}
