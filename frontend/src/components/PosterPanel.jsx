import { Copy, Download, ExternalLink, ImagePlus, LoaderCircle, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { requestJson } from '../api/client.js';

function posterSizeAsset(poster, size) {
  const variant = poster?.variants?.find((item) => item.variantId === poster.activeVariantId)
    || poster?.variants?.[0];
  return variant?.sizes?.[size] || variant?.sizes?.feed || (poster ? {
    posterId: poster.posterId,
    pngUrl: poster.pngUrl,
    jpegUrl: poster.jpegUrl,
    width: 1080,
    height: 1350,
  } : null);
}

const IMAGE_SOURCE_OPTIONS = [
  ['ai', 'AI artwork'],
  ['stock', 'Stock (Pexels)'],
  ['gradient', 'Gradient'],
];

export default function PosterPanel({
  eventId,
  eventType,
  poster,
  onPosterChange,
}) {
  const [posterSize, setPosterSize] = useState('feed');
  const [posterLayout, setPosterLayout] = useState(() => poster?.layout || 'hero');
  const [posterImageSource, setPosterImageSource] = useState('ai');
  const [posterFeedback, setPosterFeedback] = useState('');
  const [posterLoading, setPosterLoading] = useState(false);
  const [posterSelectionLoading, setPosterSelectionLoading] = useState(false);
  const [posterError, setPosterError] = useState('');
  const [posterCopyMessage, setPosterCopyMessage] = useState('');

  const activePosterVariant = poster?.variants?.find((item) => item.variantId === poster.activeVariantId)
    || poster?.variants?.[0];
  const activePosterAsset = posterSizeAsset(poster, posterSize);
  const posterVariants = poster?.variants || [];

  async function createOrRegeneratePoster() {
    if (!eventId || posterLoading) return;
    setPosterLoading(true);
    setPosterError('');
    setPosterCopyMessage('');
    try {
      const feedback = posterFeedback.trim();
      const path = poster
        ? `/api/events/${eventId}/poster/regenerate`
        : `/api/events/${eventId}/poster`;
      const payload = await requestJson(path, {
        method: 'POST',
        body: {
          layout: posterLayout,
          imageSource: posterImageSource,
          ...(feedback ? { feedback } : {}),
        },
        timeoutMs: 90000,
      });
      onPosterChange(payload);
      setPosterSize('feed');
      setPosterFeedback('');
    } catch (requestError) {
      setPosterError(requestError.message || 'Unable to create the poster.');
    } finally {
      setPosterLoading(false);
    }
  }

  async function selectPosterVariant(variantId) {
    if (!eventId || posterSelectionLoading || !variantId) return;
    setPosterSelectionLoading(true);
    setPosterError('');
    try {
      const payload = await requestJson(`/api/events/${eventId}/poster/select`, {
        method: 'POST',
        body: { variantId },
      });
      onPosterChange(payload);
      setPosterLayout(payload.layout || posterLayout);
    } catch (requestError) {
      setPosterError(requestError.message || 'Unable to select this poster.');
    } finally {
      setPosterSelectionLoading(false);
    }
  }

  async function copyPosterLink() {
    const asset = posterSizeAsset(poster, posterSize);
    if (!asset?.pngUrl) return;
    try {
      const url = new URL(asset.pngUrl, window.location.origin).toString();
      await navigator.clipboard.writeText(url);
      setPosterCopyMessage('Poster link copied.');
    } catch {
      setPosterCopyMessage('Could not copy the poster link in this browser.');
    }
  }

  return (
    <section className="poster-panel" aria-labelledby="poster-title">
      <div className="poster-panel-heading">
        <span className="section-icon"><ImagePlus size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">THE KEEPSAKE</p>
          <h3 id="poster-title">Event poster</h3>
        </div>
      </div>

      {!eventId ? (
        <p className="poster-empty-state" role="status">
          Save an event first to generate three image-rich poster options.
        </p>
      ) : (
        <>
          <label className="poster-control" htmlFor="poster-layout">
            Composition
            <select
              id="poster-layout"
              name="posterLayout"
              value={posterLayout}
              onChange={(event) => setPosterLayout(event.target.value)}
              disabled={posterLoading}
            >
              <option value="hero">Hero</option>
              <option value="split">Split</option>
              <option value="glass-card">Glass card</option>
              <option value="minimal-frame">Minimal frame</option>
              <option value="story">Story</option>
            </select>
          </label>

          <div className="poster-control">
            <span id="poster-source-label">Background artwork</span>
            <div className="poster-size-tabs" role="group" aria-labelledby="poster-source-label">
              {IMAGE_SOURCE_OPTIONS.map(([source, label]) => (
                <button
                  className="poster-size-tab"
                  key={source}
                  type="button"
                  aria-pressed={posterImageSource === source}
                  disabled={posterLoading}
                  onClick={() => setPosterImageSource(source)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <label className="poster-control" htmlFor="poster-feedback">
            Feedback
            <textarea
              id="poster-feedback"
              name="posterFeedback"
              value={posterFeedback}
              onChange={(event) => setPosterFeedback(event.target.value)}
              placeholder="For example: more elegant, darker, or more playful"
              maxLength={500}
              rows={3}
              disabled={posterLoading}
            />
          </label>

          <button
            className="poster-primary-button"
            type="button"
            onClick={createOrRegeneratePoster}
            disabled={posterLoading}
          >
            {posterLoading
              ? <><LoaderCircle className="spinning" size={16} /> Creating three designs…</>
              : poster
                ? <><RotateCw size={16} /> Regenerate designs</>
                : <><ImagePlus size={16} /> Create three designs</>}
          </button>

          {posterError && <p className="poster-error" role="alert">{posterError}</p>}

          {posterLoading && !poster && (
            <div className="poster-gallery-skeleton" role="status" aria-label="Loading poster designs">
              {[0, 1, 2].map((item) => <span className="poster-skeleton-card" key={item} />)}
            </div>
          )}

          {posterLoading && poster && (
            <p className="poster-copy-message" role="status">Creating refreshed poster options…</p>
          )}

          {!poster && !posterLoading && (
            <p className="poster-empty-state" role="status">
              Create three image-rich designs, then choose a favorite and export it in feed, story, or square size.
            </p>
          )}

          {poster && (
            <div className="poster-preview" aria-live="polite">
              {posterVariants.length > 0 && (
                <div className="poster-variant-gallery" role="group" aria-label="Choose a poster design">
                  {posterVariants.map((variant, index) => (
                    <button
                      className={`poster-variant${variant.variantId === activePosterVariant?.variantId ? ' poster-variant-active' : ''}`}
                      key={variant.variantId}
                      type="button"
                      aria-pressed={variant.variantId === activePosterVariant?.variantId}
                      disabled={posterSelectionLoading}
                      onClick={() => selectPosterVariant(variant.variantId)}
                    >
                      <img
                        src={variant.sizes?.square?.pngUrl || variant.pngUrl}
                        alt={`${variant.label || `Design ${index + 1}`} preview`}
                        loading="lazy"
                      />
                      <span>{variant.label || `Design ${index + 1}`}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="poster-size-tabs" role="group" aria-label="Poster export size">
                {[
                  ['feed', 'Feed', '1080 × 1350'],
                  ['story', 'Story', '1080 × 1920'],
                  ['square', 'Square', '1080 × 1080'],
                ].map(([size, label, dimensions]) => (
                  <button
                    className="poster-size-tab"
                    key={size}
                    type="button"
                    aria-label={`${label}, ${dimensions}`}
                    aria-pressed={posterSize === size}
                    onClick={() => setPosterSize(size)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <img
                className="poster-main-image"
                src={activePosterAsset?.pngUrl}
                alt={`${eventType || 'Event'} poster: ${activePosterVariant?.label || 'selected design'}, ${posterSize} format`}
              />

              {activePosterVariant?.credit?.photographer && (
                <p className="poster-credit">
                  Photo by <a href={activePosterVariant.credit.url} target="_blank" rel="noopener noreferrer">
                    {activePosterVariant.credit.photographer}
                  </a> · Pexels
                </p>
              )}

              <div className="poster-actions">
                <a className="poster-action" href={activePosterAsset?.pngUrl} download={`event-poster-${posterSize}.png`}>
                  <Download size={15} aria-hidden="true" /> Download PNG
                </a>
                {activePosterAsset?.jpegUrl && (
                  <a className="poster-action" href={activePosterAsset.jpegUrl} download="event-poster-feed.jpg">
                    <Download size={15} aria-hidden="true" /> Download JPEG
                  </a>
                )}
                <button className="poster-action" type="button" onClick={copyPosterLink}>
                  <Copy size={15} aria-hidden="true" /> Copy link
                </button>
                <a
                  className="poster-action"
                  href={`https://wa.me/?text=${encodeURIComponent(`Event poster: ${new URL(activePosterAsset?.pngUrl || poster.pngUrl, window.location.origin).toString()}`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink size={15} aria-hidden="true" /> Share on WhatsApp
                </a>
              </div>

              {posterCopyMessage && <p className="poster-copy-message" role="status">{posterCopyMessage}</p>}
              {poster.warnings?.map((warning, index) => (
                <p className="poster-copy-message" role="status" key={index}>{warning}</p>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
