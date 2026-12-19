import { randomUUID } from 'node:crypto';

const WEIGHTS = { budget: 0.4, theme: 0.25, capacity: 0.15, distance: 0.1, confidence: 0.1 };

function round(value, precision = 1) {
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

export function haversineDistanceKm(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(second.lat - first.lat);
  const longitudeDelta = radians(second.lng - first.lng);
  const value = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(first.lat)) * Math.cos(radians(second.lat))
    * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function getCosts(candidate, event) {
  const breakdown = event.budget.breakdown || {};
  const venueCost = typeof breakdown.venue === 'number'
    ? breakdown.venue
    : candidate.priceSourceUrls?.length
      && candidate.estimatedPriceRange?.currency === event.budget.currency
      ? candidate.estimatedPriceRange?.max
      : null;
  let cateringCost = null;
  if (typeof breakdown.catering === 'number') cateringCost = breakdown.catering;
  else if (typeof breakdown.cateringTotal === 'number') cateringCost = breakdown.cateringTotal;
  else if (typeof breakdown.cateringPerHead === 'number') cateringCost = breakdown.cateringPerHead * event.guestCount;
  else if (candidate.cateringPerHead != null && candidate.cateringPriceSourceUrls?.length) {
    cateringCost = candidate.cateringPerHead * event.guestCount;
  }
  return {
    venueCost,
    cateringCost,
    totalCost: venueCost == null || cateringCost == null ? null : venueCost + cateringCost,
  };
}

function textTokens(value) {
  return new Set((value || '').toLocaleLowerCase().match(/[a-z0-9]{3,}/g) || []);
}

function themeMatchScore(candidate, event) {
  const requested = textTokens(`${event.theme} ${event.vibe}`);
  if (!requested.size) return 0.5;
  const features = textTokens([candidate.name, candidate.type, ...(candidate.features || [])].join(' '));
  const synonyms = {
    outdoor: ['garden', 'park', 'patio', 'terrace', 'openair'],
    casual: ['cafe', 'pub', 'community', 'picnic'],
    elegant: ['hotel', 'banquet', 'ballroom', 'heritage'],
  };
  for (const term of requested) {
    for (const synonym of synonyms[term] || []) {
      if (features.has(synonym)) features.add(term);
    }
  }
  let matched = 0;
  for (const term of requested) if (features.has(term)) matched += 1;
  return matched / requested.size;
}

function budgetScore(totalCost, budget) {
  return totalCost == null ? 0 : Math.max(0, 1 - (totalCost / budget) * 0.5);
}

function scoreCandidate(candidate, event, origin) {
  const distanceKm = haversineDistanceKm(origin, { lat: candidate.lat, lng: candidate.lng });
  const costs = getCosts(candidate, event);
  const budgetStatus = costs.totalCost == null
    ? 'unknown'
    : costs.totalCost <= event.budget.amount ? 'within' : 'over';
  const budgetDifferencePercent = costs.totalCost == null
    ? null
    : round(((costs.totalCost - event.budget.amount) / event.budget.amount) * 100);
  const capacityScore = candidate.capacity == null
    ? 0.5
    : Math.min(1, candidate.capacity / event.guestCount);
  const distanceScore = Math.max(0, 1 - distanceKm / event.location.maxDistanceKm);
  const themeScore = themeMatchScore(candidate, event);
  const confidence = Math.max(0, Math.min(1, candidate.confidence ?? 0.2));
  const score = 100 * (
    WEIGHTS.budget * budgetScore(costs.totalCost, event.budget.amount)
    + WEIGHTS.theme * themeScore
    + WEIGHTS.capacity * capacityScore
    + WEIGHTS.distance * distanceScore
    + WEIGHTS.confidence * confidence
  );
  const distance = round(distanceKm);
  const scoreBreakdown = {
    budgetFit: round(budgetScore(costs.totalCost, event.budget.amount) * 100),
    themeVibeMatch: round(themeScore * 100),
    capacityFit: round(capacityScore * 100),
    distanceFit: round(distanceScore * 100),
    dataConfidence: round(confidence * 100),
  };
  const reasons = [
    budgetStatus === 'unknown'
      ? 'Venue or catering cost is unverified, so budget fit is unknown.'
      : budgetStatus === 'within'
        ? `Estimated venue and catering total is ${costs.totalCost} ${event.budget.currency} (${Math.abs(budgetDifferencePercent)}% under budget).`
        : `Estimated venue and catering total is ${costs.totalCost} ${event.budget.currency} (${budgetDifferencePercent}% over budget).`,
    `${distance} km from the requested location.`,
    candidate.capacity == null ? 'Capacity was not listed.' : `Listed capacity: ${candidate.capacity}.`,
    `${scoreBreakdown.themeVibeMatch}% theme/vibe match; ${scoreBreakdown.dataConfidence}% data confidence.`,
  ];
  return {
    ...candidate,
    venueId: candidate.venueId || randomUUID(),
    distanceKm: distance,
    venueEstimatedCost: costs.venueCost,
    cateringEstimatedCost: costs.cateringCost,
    estimatedTotalCost: costs.totalCost,
    budgetStatus,
    budgetDifferencePercent,
    score: round(score, 2),
    scoreBreakdown,
    reason: reasons.join(' '),
  };
}

export function rankVenueCandidates(candidates, event, origin) {
  const filteredOut = [];
  const scored = [];
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lng)) {
      filteredOut.push({ name: candidate.name, reason: 'Location coordinates are not verified.' });
      continue;
    }
    const distance = haversineDistanceKm(origin, { lat: candidate.lat, lng: candidate.lng });
    if (distance > event.location.maxDistanceKm) {
      filteredOut.push({ name: candidate.name, reason: 'Outside the requested travel radius.' });
      continue;
    }
    scored.push(scoreCandidate(candidate, event, origin));
  }
  scored.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));

  return {
    top: scored.slice(0, 5),
    recommended: scored.filter((venue) => venue.budgetStatus === 'within').slice(0, 5),
    overBudget: scored.filter((venue) => venue.budgetStatus === 'over'),
    budgetUnknown: scored.filter((venue) => venue.budgetStatus === 'unknown'),
    filteredOut,
    totalCandidates: candidates.length,
  };
}
