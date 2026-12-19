import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import { z } from 'zod';
import { generateAgentJson } from '../agent.js';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const defaultPosterDirectory = resolve(moduleDirectory, '..', 'data', 'posters');
const defaultAssetDirectory = resolve(moduleDirectory, '..', 'data', 'poster-assets');
const bundledFontDirectory = resolve(moduleDirectory, '..', 'assets', 'fonts');
const posterIdSchema = z.string().regex(/^[A-Za-z0-9_-]{40,60}$/);
const variantIdSchema = z.string().regex(/^[A-Za-z0-9_-]{20,60}$/);
const PEXELS_API_URL = 'https://api.pexels.com/v1/search';
const UNSPLASH_API_URL = 'https://api.unsplash.com/search/photos';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const FONT_PAIR = 'Playfair Display + DM Sans';
const POSTER_LAYOUTS = ['hero', 'split', 'glass-card', 'minimal-frame', 'story'];
const POSTER_SIZES = {
  feed: { width: 1080, height: 1350 },
  story: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
};
const FONT_FILES = [
  join(bundledFontDirectory, 'PlayfairDisplay.ttf'),
  join(bundledFontDirectory, 'DMSans.ttf'),
];

export const posterRequestSchema = z.object({
  layout: z.enum(POSTER_LAYOUTS).optional(),
  imageSource: z.enum(['ai', 'stock', 'gradient']).default('ai'),
  feedback: z.string().trim().min(1).max(500).optional(),
  style: z.enum(['portrait', 'square']).optional(),
}).strict();

export const posterSelectionSchema = z.object({
  variantId: variantIdSchema,
}).strict();

export const posterDesignSchema = z.object({
  palette: z.object({
    bg: z.string().max(32),
    primary: z.string().max(32),
    accent: z.string().max(32),
    text: z.string().max(32),
  }).strict(),
  fontPair: z.string().max(100),
  imagePrompt: z.string().trim().min(1).max(1000),
  layout: z.enum(POSTER_LAYOUTS),
  tagline: z.string().trim().min(1).max(160),
  motif: z.string().trim().min(1).max(80),
}).strict();

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function imageError(status, message) {
  return httpError(status, message);
}

function getImageType(data) {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function validateImage({ mimeType, data }) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  const detectedType = getImageType(buffer);
  if (!detectedType || buffer.length > MAX_IMAGE_BYTES) {
    throw imageError(502, 'The image provider returned an unsupported image or an image larger than 5 MB.');
  }
  if (mimeType && !/^image\/(?:png|jpeg|webp)$/i.test(mimeType)) {
    throw imageError(502, 'The image provider returned an unsupported image type.');
  }
  return { mimeType: detectedType, data: buffer };
}

function cleanPromptText(value, fallback) {
  const cleaned = String(value || '')
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  return cleaned || fallback;
}

function fallbackImagePrompt(event) {
  const theme = cleanPromptText(event.theme, 'celebration');
  const vibe = cleanPromptText(event.vibe, 'warm and welcoming');
  return `A refined, image-rich ${theme} celebration scene with a ${vibe} mood, elegant natural details and layered atmospheric lighting`;
}

async function responseBytes(response) {
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) {
    throw imageError(502, 'The image source exceeded the 5 MB download limit.');
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw imageError(502, 'The image source exceeded the 5 MB download limit.');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw imageError(502, 'The image source exceeded the 5 MB download limit.');
  }
  return buffer;
}

function unsafePhotoDescription(value) {
  return /\b(?:people|person|faces?|portraits?|logos?|watermarks?|text|letters?)\b/i.test(value || '');
}

export async function generatePexelsArtwork(event, design, {
  apiKey = process.env.PEXELS_API_KEY?.trim(),
  fetchImpl = fetch,
  timeoutMs = 15000,
} = {}) {
  if (!apiKey) throw imageError(503, 'Pexels stock images are not configured.');
  const query = cleanPromptText(event.theme || event.vibe || event.eventType, 'celebration');
  const searchUrl = new URL(PEXELS_API_URL);
  searchUrl.searchParams.set('query', query);
  searchUrl.searchParams.set('per_page', '8');
  searchUrl.searchParams.set('orientation', 'portrait');
  const searchResponse = await fetchImpl(searchUrl, {
    headers: { Authorization: apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!searchResponse.ok) {
    throw imageError(searchResponse.status === 429 ? 429 : 502, `Pexels search failed (${searchResponse.status}).`);
  }
  const searchPayload = await searchResponse.json();
  const photos = Array.isArray(searchPayload?.photos) ? searchPayload.photos : [];
  const photo = photos.find((candidate) => {
    const alt = String(candidate?.alt || '');
    const src = candidate?.src?.large2x || candidate?.src?.large;
    if (unsafePhotoDescription(alt) || typeof src !== 'string') return false;
    try {
      const url = new URL(src);
      return url.protocol === 'https:' && url.hostname === 'images.pexels.com';
    } catch {
      return false;
    }
  });
  if (!photo) throw imageError(502, 'Pexels found no suitable image for this theme.');

  const imageUrl = photo.src.large2x || photo.src.large;
  const imageResponse = await fetchImpl(imageUrl, {
    headers: { Accept: 'image/*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!imageResponse.ok) throw imageError(502, `Pexels image download failed (${imageResponse.status}).`);
  const data = await responseBytes(imageResponse);
  return {
    ...validateImage({ mimeType: imageResponse.headers?.get?.('content-type'), data }),
    credit: {
      provider: 'Pexels',
      photographer: cleanPromptText(photo.photographer, 'Pexels contributor'),
      url: typeof photo.url === 'string' && /^https:\/\/www\.pexels\.com\//.test(photo.url)
        ? photo.url
        : 'https://www.pexels.com/',
    },
    source: 'stock',
  };
}

export async function generateUnsplashArtwork(event, _design, {
  apiKey = process.env.UNSPLASH_ACCESS_KEY?.trim(),
  fetchImpl = fetch,
  timeoutMs = 15000,
} = {}) {
  if (!apiKey) throw imageError(503, 'Unsplash stock images are not configured.');
  const query = cleanPromptText(event.theme || event.vibe || event.eventType, 'celebration');
  const searchUrl = new URL(UNSPLASH_API_URL);
  searchUrl.searchParams.set('query', query);
  searchUrl.searchParams.set('per_page', '8');
  searchUrl.searchParams.set('orientation', 'portrait');
  const searchResponse = await fetchImpl(searchUrl, {
    headers: {
      Authorization: `Client-ID ${apiKey}`,
      'Accept-Version': 'v1',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!searchResponse.ok) {
    throw imageError(searchResponse.status === 429 ? 429 : 502, `Unsplash search failed (${searchResponse.status}).`);
  }
  const searchPayload = await searchResponse.json();
  const photos = Array.isArray(searchPayload?.results) ? searchPayload.results : [];
  const photo = photos.find((candidate) => {
    const alt = String(candidate?.alt_description || candidate?.description || '');
    const src = candidate?.urls?.regular || candidate?.urls?.full;
    if (unsafePhotoDescription(alt) || typeof src !== 'string') return false;
    try {
      const url = new URL(src);
      return url.protocol === 'https:' && url.hostname === 'images.unsplash.com';
    } catch {
      return false;
    }
  });
  if (!photo) throw imageError(502, 'Unsplash found no suitable image for this theme.');

  const imageUrl = photo.urls.regular || photo.urls.full;
  const imageResponse = await fetchImpl(imageUrl, {
    headers: { Accept: 'image/*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!imageResponse.ok) throw imageError(502, `Unsplash image download failed (${imageResponse.status}).`);
  const data = await responseBytes(imageResponse);
  return {
    ...validateImage({ mimeType: imageResponse.headers?.get?.('content-type'), data }),
    credit: {
      provider: 'Unsplash',
      photographer: cleanPromptText(photo.user?.name || photo.user?.username, 'Unsplash contributor'),
      photographerUrl: typeof photo.user?.links?.html === 'string' && /^https:\/\/unsplash\.com\//.test(photo.user.links.html)
        ? photo.user.links.html
        : 'https://unsplash.com/',
      url: typeof photo.links?.html === 'string' && /^https:\/\/unsplash\.com\//.test(photo.links.html)
        ? photo.links.html
        : 'https://unsplash.com/',
      downloadLocation: typeof photo.links?.download_location === 'string' && /^https:\/\/api\.unsplash\.com\//.test(photo.links.download_location)
        ? photo.links.download_location
        : '',
    },
    source: 'stock',
  };
}

export async function generateStockArtwork(event, design, options = {}) {
  const errors = [];
  if (process.env.PEXELS_API_KEY?.trim()) {
    try {
      return await generatePexelsArtwork(event, design, options);
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (process.env.UNSPLASH_ACCESS_KEY?.trim()) {
    try {
      return await generateUnsplashArtwork(event, design, options);
    } catch (error) {
      errors.push(error.message);
    }
  }
  throw imageError(errors.length ? 502 : 503, errors.join('; ') || 'Stock images are not configured.');
}

function safeColor(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(value || '') ? value.toUpperCase() : fallback;
}

function luminance(color) {
  const channels = color.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(first, second) {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function accessibleColor(color, background, fallback) {
  const value = safeColor(color, fallback);
  if (contrastRatio(value, background) >= 4.5) return value;
  return contrastRatio('#111827', background) >= contrastRatio('#FFFFFF', background)
    ? '#111827'
    : '#FFFFFF';
}

export function normalizePosterDesign(input, event = {}) {
  const parsed = posterDesignSchema.safeParse(input);
  const raw = parsed.success ? parsed.data : (input || {});
  const rawPalette = raw.palette || {};
  const bg = safeColor(rawPalette.bg, '#17202E');
  const incomingText = safeColor(rawPalette.text, '#FFFFFF');
  const textScrim = raw.textScrim === true || contrastRatio(incomingText, '#595959') < 4.5;
  const unsafePrompt = typeof raw.imagePrompt !== 'string'
    || unsafePhotoDescription(raw.imagePrompt)
    || raw.imagePrompt.length > 1000;
  const accent = accessibleColor(rawPalette.accent, bg, '#E99583');
  return {
    palette: {
      bg,
      primary: accessibleColor(rawPalette.primary, bg, '#D5B374'),
      accent,
      text: accessibleColor(incomingText, bg, '#202820'),
    },
    textColor: accessibleColor(incomingText, '#111827', '#FFFFFF'),
    accentText: accessibleColor(accent, '#111827', '#FFFFFF'),
    fontPair: FONT_PAIR,
    imagePrompt: unsafePrompt ? fallbackImagePrompt(event) : raw.imagePrompt.trim(),
    layout: POSTER_LAYOUTS.includes(raw.layout) ? raw.layout : 'hero',
    tagline: typeof raw.tagline === 'string' && raw.tagline.trim()
      ? raw.tagline.trim().slice(0, 160)
      : 'A gathering to remember',
    motif: typeof raw.motif === 'string' && raw.motif.trim()
      ? raw.motif.trim().slice(0, 80)
      : 'A little celebration',
    textScrim,
  };
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function wrapPosterText(value, maxChars) {
  const words = String(value ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const characters = Array.from(word);
    if (characters.length > maxChars) {
      if (line) {
        lines.push(line);
        line = '';
      }
      while (characters.length > maxChars) lines.push(characters.splice(0, maxChars).join(''));
      if (characters.length) line = characters.join('');
      continue;
    }
    if (!line) line = word;
    else if (Array.from(`${line} ${word}`).length <= maxChars) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fittedLines(value, width, fontSize, maxLines, minFontSize = 14) {
  let size = fontSize;
  let lines = wrapPosterText(value, Math.max(8, Math.floor(width / (size * 0.56))));
  while (lines.length > maxLines && size > minFontSize) {
    size -= 2;
    lines = wrapPosterText(value, Math.max(8, Math.floor(width / (size * 0.56))));
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    const last = Array.from(lines[maxLines - 1]);
    last.splice(Math.max(0, last.length - 1), 1, '…');
    lines[maxLines - 1] = last.join('');
  }
  return { lines, size };
}

function textBlock(value, {
  x,
  y,
  width,
  fontSize,
  maxLines = 2,
  lineHeight = 1.2,
  anchor = 'middle',
  fill = '#FFFFFF',
  family = 'DM Sans',
  weight = 400,
  letterSpacing = 0,
  minFontSize = 14,
  role,
}) {
  const fitted = fittedLines(value, width, fontSize, maxLines, minFontSize);
  return fitted.lines.map((line, index) => (
    `<text${role ? ` data-role="${role}"` : ''} x="${x}" y="${y + index * fitted.size * lineHeight}" text-anchor="${anchor}" fill="${fill}" font-family="${family}" font-size="${fitted.size}" font-weight="${weight}" letter-spacing="${letterSpacing}" stroke="#111827" stroke-opacity=".22" stroke-width="1.25" paint-order="stroke">${escapeXml(line)}</text>`
  )).join('');
}

function formatTime(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  if (!match) return value || 'Time to be confirmed';
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

function formatDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return value || 'Date to be confirmed';
  return new Date(`${value}T00:00:00.000Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function selectedVenue(event) {
  return (event.venueResults?.all || []).find((venue) => venue.venueId === event.selectedVenueId)
    || event.invitationDesign?.venueSnapshot
    || null;
}

function getSize(size) {
  if (size === 'portrait') return { key: 'feed', ...POSTER_SIZES.feed };
  if (size === 'square') return { key: 'square', ...POSTER_SIZES.square };
  return { key: size, ...(POSTER_SIZES[size] || POSTER_SIZES.feed) };
}

function cardBounds(design, size) {
  const { width, height, key } = getSize(size);
  const margin = Math.round(width * 0.067);
  const x = design.layout === 'split' ? Math.round(width * 0.09) : margin;
  const cardWidth = width - x * 2;
  const cardHeight = Math.round(height * (key === 'story' ? 0.56 : key === 'square' ? 0.68 : 0.65));
  const topRatio = {
    hero: 0.29,
    split: 0.24,
    'glass-card': 0.18,
    'minimal-frame': 0.27,
    story: height / width > 1.6 ? 0.38 : 0.24,
  }[design.layout] || 0.29;
  const y = Math.max(margin, Math.min(height - cardHeight - margin, Math.round(height * topRatio)));
  return { x, y, width: cardWidth, height: cardHeight, margin, canvasWidth: width, canvasHeight: height, key };
}

function iconSvg(kind, x, y, color) {
  const shared = `fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"`;
  if (kind === 'calendar') {
    return `<rect x="${x}" y="${y}" width="23" height="22" rx="4" ${shared}/><path d="M${x + 6} ${y - 3}v7M${x + 17} ${y - 3}v7M${x} ${y + 7}h23" ${shared}/>`;
  }
  if (kind === 'clock') {
    return `<circle cx="${x + 11}" cy="${y + 11}" r="10" ${shared}/><path d="M${x + 11} ${y + 5}v7l5 3" ${shared}/>`;
  }
  if (kind === 'pin') {
    return `<path d="M${x + 11} ${y + 22}s-9-9-9-14a9 9 0 1 1 18 0c0 5-9 14-9 14Z" ${shared}/><circle cx="${x + 11}" cy="${y + 8}" r="3" ${shared}/>`;
  }
  return `<circle cx="${x + 11}" cy="${y + 7}" r="5" ${shared}/><path d="M${x + 2} ${y + 22}c0-6 4-9 9-9s9 3 9 9" ${shared}/>`;
}

function detailRow(kind, text, { x, y, width, anchor, fontSize, fill }) {
  if (anchor === 'middle') {
    const iconX = x - 206;
    return `${iconSvg(kind, iconX, y - 22, fill)}${textBlock(text, {
      x: x + 24,
      y,
      width: Math.min(width - 32, 740),
      fontSize,
      maxLines: kind === 'pin' ? 2 : 1,
      anchor: 'start',
      fill,
      minFontSize: 15,
    })}`;
  }
  const iconX = x;
  return `${iconSvg(kind, iconX, y - 22, fill)}${textBlock(text, {
    x: x + 38,
    y,
    width: width - 38,
    fontSize,
    maxLines: kind === 'pin' ? 2 : 1,
    anchor: 'start',
    fill,
    minFontSize: 15,
  })}`;
}

function posterOverlayMarkup(event, design, size, credit = '') {
  const bounds = cardBounds(design, size);
  const { canvasWidth, canvasHeight } = bounds;
  const centered = design.layout !== 'split';
  const anchor = centered ? 'middle' : 'start';
  const textX = centered ? canvasWidth / 2 : bounds.x + 55;
  const textWidth = centered ? bounds.width - 104 : bounds.width - 100;
  const scale = Math.min(1, bounds.height / 878);
  const taglineY = bounds.y + Math.round(82 * scale);
  const venue = selectedVenue(event);
  const eventTitle = event.eventType || 'Celebration';
  const theme = event.theme || design.tagline;
  const venueName = venue?.name || 'Venue to be confirmed';
  const venueAddress = venue?.address || 'Address to be confirmed';
  const taglineTextY = taglineY + Math.round(47 * scale);
  const taglineMetrics = fittedLines(design.tagline, textWidth, Math.round(32 * scale), 2);
  const titleMetrics = fittedLines(eventTitle, textWidth, Math.round(90 * scale), 2, 36);
  const themeMetrics = fittedLines(theme, textWidth, Math.round(36 * scale), 2);
  const titleY = taglineTextY
    + (taglineMetrics.lines.length - 1) * taglineMetrics.size * 1.2
    + Math.ceil(taglineMetrics.size * 0.7 + titleMetrics.size * 0.8 + 12 * scale);
  const titleLastY = titleY + (titleMetrics.lines.length - 1) * titleMetrics.size * 1.2;
  const themeY = titleLastY
    + Math.ceil(titleMetrics.size * 0.75 + themeMetrics.size * 0.75 + 12 * scale);
  const themeLastY = themeY + (themeMetrics.lines.length - 1) * themeMetrics.size * 1.2;
  const dateY = Math.max(
    bounds.y + Math.round(430 * scale),
    themeLastY + Math.ceil(themeMetrics.size * 0.85 + 16 * scale),
  );
  const timeY = dateY + Math.round(60 * scale);
  const venueY = timeY + Math.round(90 * scale);
  const venueTextWidth = centered ? Math.min(textWidth - 32, 740) : textWidth - 38;
  const venueMetrics = fittedLines(venueName, venueTextWidth, Math.round(30 * scale), 2, 15);
  const addressY = Math.max(
    venueY + Math.round(70 * scale),
    venueY
      + (venueMetrics.lines.length - 1) * venueMetrics.size * 1.2
      + Math.ceil(venueMetrics.size * 0.8 + 12 * scale),
  );
  const hostY = bounds.y + bounds.height - Math.round(111 * scale);
  const rsvpY = bounds.y + bounds.height - Math.round(53 * scale);
  const hostName = event.hostName || event.invitationDesign?.hostName || 'Your host';
  const panelOpacity = design.textScrim ? '0.86' : '0.76';
  const rsvpFill = contrastRatio('#FFFFFF', design.palette.primary) >= 4.5
    ? design.palette.primary
    : '#111827';
  const border = design.layout === 'minimal-frame'
    ? `<rect x="${bounds.x + 15}" y="${bounds.y + 15}" width="${bounds.width - 30}" height="${bounds.height - 30}" rx="28" fill="none" stroke="${design.palette.accent}" stroke-opacity=".8" stroke-width="2"/>`
    : '';
  const accentShape = design.layout === 'split'
    ? `<path d="M${bounds.x + bounds.width - 120} ${bounds.y + 42} l54 54 -54 54 -54 -54Z" fill="${design.palette.accent}" fill-opacity=".72"/>`
    : `<circle cx="${canvasWidth / 2}" cy="${bounds.y + 36}" r="8" fill="${design.palette.accent}"/><path d="M${canvasWidth / 2 - 38} ${bounds.y + 55}h76" stroke="${design.palette.accent}" stroke-width="2" stroke-opacity=".82"/>`;
  const creditLine = credit
    ? textBlock(credit, {
      x: canvasWidth - 55,
      y: canvasHeight - 31,
      width: canvasWidth - 110,
      fontSize: 16,
      maxLines: 1,
      anchor: 'end',
      fill: '#FFFFFF',
      minFontSize: 12,
    })
    : '';

  return [
    `<defs><linearGradient id="posterShade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${design.palette.primary}" stop-opacity=".22"/><stop offset=".48" stop-color="#111827" stop-opacity=".22"/><stop offset="1" stop-color="${design.palette.bg}" stop-opacity=".58"/></linearGradient><pattern id="posterGrain" width="38" height="38" patternUnits="userSpaceOnUse"><circle cx="4" cy="8" r="1" fill="#FFFFFF" fill-opacity=".10"/><circle cx="25" cy="21" r="1" fill="#FFFFFF" fill-opacity=".08"/><circle cx="14" cy="33" r=".8" fill="#FFFFFF" fill-opacity=".07"/></pattern><filter id="glassBlur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="16"/></filter></defs>`,
    `<rect width="${canvasWidth}" height="${canvasHeight}" fill="url(#posterShade)"/>`,
    `<rect width="${canvasWidth}" height="${canvasHeight}" fill="${design.palette.accent}" fill-opacity=".08"/>`,
    `<rect width="${canvasWidth}" height="${canvasHeight}" fill="url(#posterGrain)" opacity=".46"/>`,
    `<rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" rx="34" fill="${design.palette.bg}" fill-opacity=".20" stroke="#FFFFFF" stroke-opacity=".25" stroke-width="1.5" filter="url(#glassBlur)"/>`,
    `<rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" rx="34" fill="#111827" fill-opacity="${panelOpacity}"/>`,
    `<rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" rx="34" fill="#FFFFFF" fill-opacity=".13"/>`,
    `<rect x="${bounds.x + 4}" y="${bounds.y + 4}" width="${bounds.width - 8}" height="${Math.max(14, Math.round(40 * scale))}" rx="28" fill="#FFFFFF" fill-opacity=".13"/>`,
    border,
    accentShape,
    `<text x="${textX}" y="${taglineY}" text-anchor="${anchor}" fill="${design.accentText}" font-family="DM Sans" font-size="${Math.round(22 * scale)}" font-weight="700" letter-spacing="3">${escapeXml(design.motif.toUpperCase())}</text>`,
    textBlock(design.tagline, {
      x: textX,
      y: taglineTextY,
      width: textWidth,
      fontSize: Math.round(32 * scale),
      maxLines: 2,
      anchor,
      fill: design.textColor,
      weight: 500,
      role: 'tagline',
    }),
    textBlock(eventTitle, {
      x: textX,
      y: titleY,
      width: textWidth,
      fontSize: Math.round(90 * scale),
      maxLines: 2,
      anchor,
      fill: '#FFFFFF',
      family: 'Playfair Display',
      weight: 700,
      minFontSize: 36,
      role: 'title',
    }),
    textBlock(theme, {
      x: textX,
      y: themeY,
      width: textWidth,
      fontSize: Math.round(36 * scale),
      maxLines: 2,
      anchor,
      fill: design.textColor,
      weight: 500,
      role: 'theme',
    }),
    `<path d="M${centered ? canvasWidth * 0.24 : bounds.x + 55} ${dateY - Math.round(42 * scale)} H${centered ? canvasWidth * 0.76 : bounds.x + bounds.width - 55}" stroke="${design.palette.accent}" stroke-width="2" stroke-opacity=".8"/>`,
    detailRow('calendar', formatDate(event.date), {
      x: textX - (centered ? 28 : 0), y: dateY, width: textWidth, anchor, fontSize: Math.round(28 * scale), fill: design.textColor,
    }),
    detailRow('clock', `${formatTime(event.startTime)} – ${formatTime(event.endTime)}`, {
      x: textX - (centered ? 28 : 0), y: timeY, width: textWidth, anchor, fontSize: Math.round(25 * scale), fill: design.textColor,
    }),
    detailRow('pin', venueName, {
      x: textX - (centered ? 28 : 0), y: venueY, width: textWidth, anchor, fontSize: Math.round(30 * scale), fill: design.textColor,
    }),
    textBlock(venueAddress, {
      x: textX,
      y: addressY,
      width: textWidth,
      fontSize: Math.round(20 * scale),
      maxLines: 2,
      anchor,
      fill: '#FFFFFF',
      minFontSize: 14,
    }),
    detailRow('host', `Hosted by ${hostName}`, {
      x: textX - (centered ? 28 : 0), y: hostY, width: textWidth, anchor, fontSize: Math.round(22 * scale), fill: design.textColor,
    }),
    `<rect x="${bounds.x + 24}" y="${rsvpY - Math.round(34 * scale)}" width="${bounds.width - 48}" height="${Math.round(48 * scale)}" rx="${Math.round(24 * scale)}" fill="${rsvpFill}" fill-opacity=".94"/>`,
    textBlock('RSVP with your host', {
      x: canvasWidth / 2,
      y: rsvpY,
      width: bounds.width - 82,
      fontSize: Math.round(22 * scale),
      maxLines: 1,
      fill: '#FFFFFF',
      weight: 700,
    }),
    creditLine,
  ].join('');
}

export function renderPosterSvg(event, inputDesign, size = 'feed', artwork = null, credit = '') {
  const design = normalizePosterDesign(inputDesign, event);
  const { width, height } = getSize(size);
  const background = artwork
    ? `<image href="data:${artwork.mimeType};base64,${Buffer.from(artwork.data).toString('base64')}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect width="${width}" height="${height}" fill="${design.palette.bg}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">${background}${posterOverlayMarkup(event, design, size, credit)}</svg>`;
}

function parsePosterJson(value) {
  if (typeof value !== 'string') return value;
  const cleaned = value.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) throw new SyntaxError('No JSON object was found in the art direction.');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index += 1) {
    const character = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return JSON.parse(cleaned.slice(start, index + 1));
    }
  }
  throw new SyntaxError('The art-direction JSON was incomplete.');
}

function localPosterDesign(event) {
  return normalizePosterDesign({
    palette: { bg: '#17202E', primary: '#D5B374', accent: '#E99583', text: '#FFFFFF' },
    fontPair: FONT_PAIR,
    imagePrompt: fallbackImagePrompt(event),
    layout: 'hero',
    tagline: event.vibe || 'A gathering to remember',
    motif: event.theme || 'A little celebration',
  }, event);
}

async function posterDesign(event, feedback, requestedLayout, designGenerator) {
  const invitation = event.invitationDesign?.tokens;
  if (invitation && !feedback && designGenerator === generateAgentJson) {
    return {
      design: normalizePosterDesign({
        palette: invitation.palette,
        fontPair: invitation.fontPair,
        imagePrompt: fallbackImagePrompt(event),
        layout: requestedLayout || 'hero',
        tagline: invitation.tagline,
        motif: invitation.motif || invitation.emoji || 'A little celebration',
      }, event),
      warnings: [],
    };
  }
  const prompt = [
    `Create concise art direction for a modern ${event.eventType || 'event'} poster.`,
    `Theme: ${event.theme || 'not specified'}. Vibe: ${event.vibe || 'not specified'}.`,
    `Return strict JSON with palette {bg,primary,accent,text}, fontPair, imagePrompt, layout, tagline, motif.`,
    `imagePrompt must describe only scene and mood; no text, people, faces, or logos. Use only bundled fontPair "${FONT_PAIR}".`,
    `layout must be one of: ${POSTER_LAYOUTS.join(', ')}.`,
    requestedLayout ? `Use "${requestedLayout}" as the primary layout.` : '',
    feedback ? `Regeneration feedback: ${feedback}` : '',
  ].filter(Boolean).join('\n');
  const attempts = designGenerator === generateAgentJson ? 1 : 2;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await designGenerator(
        'ArtDirector',
        attempt === 0 ? prompt : `${prompt}\nPrevious output was invalid. Return exactly one valid JSON object.`,
        posterDesignSchema,
      );
      const candidate = parsePosterJson(response);
      const parsed = posterDesignSchema.safeParse(candidate);
      if (!parsed.success) throw new Error('The art direction did not match the required JSON fields.');
      const design = normalizePosterDesign(parsed.data, event);
      if (requestedLayout) design.layout = requestedLayout;
      return { design, warnings: [] };
    } catch (error) {
      lastError = error;
    }
  }
  return {
    design: localPosterDesign(event),
    warnings: [`AI art direction was unavailable; a safe local design was used. ${lastError?.message || ''}`.trim()],
  };
}

function cacheKeyFor(event, design, imageSource) {
  return createHash('sha256')
    .update(`${event.id}|${imageSource}|${design.imagePrompt}`)
    .digest('hex');
}

async function readCachedArtwork(cacheDirectory, event, design, imageSource) {
  const key = cacheKeyFor(event, design, imageSource);
  const dataPath = join(cacheDirectory, `${event.id}-${key}.img`);
  const metadataPath = join(cacheDirectory, `${event.id}-${key}.json`);
  try {
    const [data, metadataText] = await Promise.all([readFile(dataPath), readFile(metadataPath, 'utf8')]);
    const artwork = validateImage({ ...JSON.parse(metadataText), data });
    return { ...artwork, source: JSON.parse(metadataText).source, credit: JSON.parse(metadataText).credit || null };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError || error.status === 502) return null;
    throw error;
  }
}

async function saveCachedArtwork(cacheDirectory, event, design, imageSource, artwork) {
  const key = cacheKeyFor(event, design, imageSource);
  const dataPath = join(cacheDirectory, `${event.id}-${key}.img`);
  const metadataPath = join(cacheDirectory, `${event.id}-${key}.json`);
  await mkdir(cacheDirectory, { recursive: true });
  await Promise.all([
    writeFile(dataPath, artwork.data),
    writeFile(metadataPath, JSON.stringify({
      mimeType: artwork.mimeType,
      source: artwork.source,
      credit: artwork.credit || null,
    })),
  ]);
}

async function ensureReadableArtwork(artwork) {
  const validated = validateImage(artwork);
  const metadata = await sharp(validated.data, { limitInputPixels: 30_000_000, failOn: 'error' }).metadata();
  if (!metadata.width || !metadata.height || metadata.width < 64 || metadata.height < 64) {
    throw imageError(502, 'The image source returned an invalid or too-small image.');
  }
  return { ...validated, credit: artwork.credit || null, source: artwork.source };
}

export function createProceduralArtwork(design) {
  const palette = normalizePosterDesign(design).palette;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${palette.bg}"/><stop offset=".52" stop-color="${palette.primary}"/><stop offset="1" stop-color="${palette.accent}"/></linearGradient><radialGradient id="glow"><stop stop-color="#FFFFFF" stop-opacity=".40"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient><pattern id="dots" width="70" height="70" patternUnits="userSpaceOnUse"><circle cx="7" cy="10" r="2" fill="#FFFFFF" fill-opacity=".18"/><circle cx="52" cy="46" r="1.5" fill="#FFFFFF" fill-opacity=".14"/></pattern><filter id="blur"><feGaussianBlur stdDeviation="65"/></filter></defs><rect width="1080" height="1920" fill="url(#bg)"/><circle cx="230" cy="300" r="250" fill="url(#glow)" filter="url(#blur)"/><circle cx="870" cy="860" r="320" fill="${palette.accent}" fill-opacity=".42" filter="url(#blur)"/><circle cx="240" cy="1490" r="280" fill="${palette.primary}" fill-opacity=".38" filter="url(#blur)"/><rect width="1080" height="1920" fill="url(#dots)"/><path d="M0 450Q300 300 560 500T1080 410V0H0Z" fill="#FFFFFF" fill-opacity=".08"/><path d="M0 1570Q330 1370 650 1580T1080 1490V1920H0Z" fill="#111827" fill-opacity=".16"/></svg>`;
  return { mimeType: 'image/png', data: Buffer.from(new Resvg(svg).render().asPng()), source: 'gradient', credit: null };
}

export async function resolvePosterArtwork(event, design, imageSource = 'ai', {
  assetDirectory = defaultAssetDirectory,
  stockImageGenerator = generateStockArtwork,
  fetchImpl = fetch,
} = {}) {
  const cached = await readCachedArtwork(assetDirectory, event, design, imageSource);
  if (cached) return { ...cached, warnings: [], cacheHit: true };

  const warnings = [];
  const shouldTryStock = imageSource !== 'gradient';
  const hasConfiguration = Boolean(process.env.PEXELS_API_KEY?.trim() || process.env.UNSPLASH_ACCESS_KEY?.trim())
    || stockImageGenerator !== generateStockArtwork;
  if (shouldTryStock && hasConfiguration) {
    try {
      const generated = await stockImageGenerator(event, design, { fetchImpl });
      const artwork = await ensureReadableArtwork({ ...generated, source: 'stock' });
      await saveCachedArtwork(assetDirectory, event, design, imageSource, artwork);
      return { ...artwork, warnings, cacheHit: false };
    } catch (error) {
      warnings.push(`Stock image unavailable: ${error.message}`);
    }
  }

  const artwork = await ensureReadableArtwork(createProceduralArtwork(design));
  await saveCachedArtwork(assetDirectory, event, design, imageSource, artwork);
  return { ...artwork, source: 'gradient', warnings, cacheHit: false };
}

function variantDesigns(baseDesign, requestedLayout) {
  const initialLayout = requestedLayout || baseDesign.layout || 'hero';
  const remaining = POSTER_LAYOUTS.filter((layout) => layout !== initialLayout);
  const selectedLayouts = [initialLayout, remaining[0], remaining[1]];
  const palettes = [
    baseDesign.palette,
    {
      ...baseDesign.palette,
      primary: baseDesign.palette.accent,
      accent: baseDesign.palette.primary,
    },
    {
      bg: '#17202E',
      primary: '#F0CD83',
      accent: '#E99583',
      text: '#FFFFFF',
    },
  ];
  return selectedLayouts.map((layout, index) => normalizePosterDesign({
    ...baseDesign,
    palette: palettes[index],
    layout,
  }));
}

async function renderImageSet(event, design, artwork, size, credit, renderPng) {
  const { width, height } = getSize(size);
  const bounds = cardBounds(design, size);
  const background = await sharp(artwork.data, { limitInputPixels: 30_000_000, failOn: 'error' })
    .resize(width, height, { fit: 'cover', position: 'attention' })
    .png()
    .toBuffer();
  const blurredCard = await sharp(background)
    .extract({
      left: bounds.x,
      top: bounds.y,
      width: bounds.width,
      height: bounds.height,
    })
    .blur(18)
    .png()
    .toBuffer();
  const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}"><rect width="${bounds.width}" height="${bounds.height}" rx="34" fill="#FFFFFF"/></svg>`;
  const mask = Buffer.from(renderPng(maskSvg));
  const roundedBlur = await sharp(blurredCard)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer();
  const overlay = Buffer.from(renderPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${posterOverlayMarkup(event, design, size, credit)}</svg>`));
  const png = await sharp(background)
    .composite([
      { input: roundedBlur, left: bounds.x, top: bounds.y },
      { input: overlay, left: 0, top: 0 },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
  return { png, overlay };
}

function publicImageUrl(root, posterId, format = 'png') {
  return `${root}/api/posters/${posterId}.${format}`;
}

function variantLabel(layout, index) {
  const names = ['Editorial', 'Gallery', 'After dark'];
  return `${names[index]} · ${layout.replace('-', ' ')}`;
}

export async function createPoster(eventId, input, {
  store,
  designGenerator = generateAgentJson,
  stockImageGenerator = generateStockArtwork,
  posterDirectory = defaultPosterDirectory,
  assetDirectory = defaultAssetDirectory,
  publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim() || '',
  fetchImpl = fetch,
  renderPng = (svg) => new Resvg(svg, {
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'DM Sans' },
  }).render().asPng(),
} = {}) {
  const parsed = posterRequestSchema.parse(input || {});
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');

  const { design: baseDesign, warnings: designWarnings } = await posterDesign(
    event,
    parsed.feedback,
    parsed.layout,
    designGenerator,
  );
  const artwork = await resolvePosterArtwork(event, baseDesign, parsed.imageSource, {
    assetDirectory,
    stockImageGenerator,
    fetchImpl,
  });
  if (artwork.credit?.downloadLocation && process.env.UNSPLASH_ACCESS_KEY?.trim()) {
    await fetchImpl(artwork.credit.downloadLocation, {
      headers: { Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY.trim()}`, 'Accept-Version': 'v1' },
      signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  }
  const variants = variantDesigns(baseDesign, parsed.layout);
  const root = publicBaseUrl.replace(/\/$/, '');
  const credit = artwork.credit
    ? `Photo by ${artwork.credit.photographer} · ${artwork.credit.provider || 'Unsplash'}`
    : '';
  const assetIds = [];
  const renderedVariants = [];

  await mkdir(posterDirectory, { recursive: true });
  for (let index = 0; index < variants.length; index += 1) {
    const design = variants[index];
    const sizes = {};
    for (const size of Object.keys(POSTER_SIZES)) {
      const { width, height } = POSTER_SIZES[size];
      const { png } = await renderImageSet(event, design, artwork, size, credit, renderPng);
      const posterId = randomBytes(32).toString('base64url');
      const pngPath = join(posterDirectory, `${posterId}.png`);
      await writeFile(pngPath, png);
      assetIds.push(posterId);
      sizes[size] = {
        posterId,
        pngUrl: publicImageUrl(root, posterId, 'png'),
        width,
        height,
      };
      if (size === 'feed') {
        const jpeg = await sharp(png).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
        await writeFile(join(posterDirectory, `${posterId}.jpg`), jpeg);
        sizes[size].jpegUrl = publicImageUrl(root, posterId, 'jpg');
      }
    }
    renderedVariants.push({
      variantId: randomBytes(18).toString('base64url'),
      label: variantLabel(design.layout, index),
      layout: design.layout,
      design,
      sizes,
      posterId: sizes.feed.posterId,
      pngUrl: sizes.feed.pngUrl,
      jpegUrl: sizes.feed.jpegUrl,
      credit: artwork.credit,
    });
  }

  const firstVariant = renderedVariants[0];
  const poster = {
    posterId: firstVariant.posterId,
    pngUrl: firstVariant.pngUrl,
    jpegUrl: firstVariant.jpegUrl,
    style: parsed.style || 'portrait',
    layout: firstVariant.layout,
    design: firstVariant.design,
    imageSource: artwork.source,
    credit: artwork.credit,
    variants: renderedVariants,
    activeVariantId: firstVariant.variantId,
    assetIds,
    svg: posterOverlayMarkup(event, firstVariant.design, 'feed', credit),
    warnings: [...designWarnings, ...artwork.warnings],
    createdAt: new Date().toISOString(),
  };
  const updated = await store.updateEvent(eventId, (current) => ({
    ...current,
    poster,
    posterHistory: [...(current.posterHistory || []), poster],
  }));
  if (!updated) throw httpError(404, 'Event was not found.');
  return { ...poster, pngBuffer: await readFile(join(posterDirectory, `${poster.posterId}.png`)) };
}

export async function selectPosterVariant(eventId, variantId, { store } = {}) {
  if (!variantIdSchema.safeParse(variantId).success) throw httpError(400, 'Invalid poster variant id.');
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  const currentPoster = event.poster;
  const selected = currentPoster?.variants?.find((variant) => variant.variantId === variantId);
  if (!selected) throw httpError(404, 'Poster variant was not found.');
  const nextPoster = {
    ...currentPoster,
    posterId: selected.sizes.feed.posterId,
    pngUrl: selected.sizes.feed.pngUrl,
    jpegUrl: selected.sizes.feed.jpegUrl,
    layout: selected.layout,
    design: selected.design,
    svg: posterOverlayMarkup(event, selected.design, 'feed', currentPoster.credit
      ? `Photo by ${currentPoster.credit.photographer} · Pexels`
      : ''),
    activeVariantId: selected.variantId,
  };
  const updated = await store.updateEvent(eventId, (current) => ({
    ...current,
    poster: nextPoster,
  }));
  if (!updated) throw httpError(404, 'Event was not found.');
  return nextPoster;
}

async function readPosterFile(posterId, extension, directory) {
  if (!posterIdSchema.safeParse(posterId).success) throw httpError(404, 'Poster was not found.');
  try {
    return await readFile(join(directory, `${posterId}.${extension}`));
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(404, 'Poster image was not found.');
    throw error;
  }
}

export async function readPosterPng(posterId, { posterDirectory = defaultPosterDirectory } = {}) {
  return readPosterFile(posterId, 'png', posterDirectory);
}

export async function readPosterJpeg(posterId, { posterDirectory = defaultPosterDirectory } = {}) {
  return readPosterFile(posterId, 'jpg', posterDirectory);
}

function posterAssetIds(poster) {
  const ids = new Set([poster.posterId, ...(poster.assetIds || [])].filter(Boolean));
  for (const variant of poster.variants || []) {
    ids.add(variant.posterId);
    for (const size of Object.values(variant.sizes || {})) {
      if (size.posterId) ids.add(size.posterId);
    }
  }
  return ids;
}

export async function findPoster(posterId, { store } = {}) {
  if (!posterIdSchema.safeParse(posterId).success) return null;
  const events = await store.getAllEvents();
  for (const event of events) {
    const posters = [...(event.posterHistory || []), ...(event.poster ? [event.poster] : [])];
    if (posters.some((poster) => posterAssetIds(poster).has(posterId))) return posterId;
  }
  return null;
}

