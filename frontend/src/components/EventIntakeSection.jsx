import { useState } from 'react';
import { ArrowRight, Calendar, LoaderCircle, MapPin, Users, Wallet } from 'lucide-react';
import { createEvent } from '../api/client.js';

function nextSaturdayIso() {
  const date = new Date();
  const offset = (6 - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + offset);
  return date.toISOString().slice(0, 10);
}

function isRealIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function isTime24(value) {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function validateIntakeForm(form) {
  const errors = {};
  const budgetAmount = Number(form.budgetAmount);
  if (!Number.isFinite(budgetAmount) || budgetAmount <= 0) {
    errors.budgetAmount = 'Enter a positive budget amount.';
  }
  const currency = form.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    errors.currency = 'Use a 3-letter uppercase currency code (e.g. INR).';
  }
  const eventTypeLength = form.eventType.trim().length;
  if (eventTypeLength < 2 || eventTypeLength > 100) {
    errors.eventType = 'Enter an event type (2–100 characters).';
  }
  if (form.hostName.trim().length > 120) {
    errors.hostName = 'Host name must be 120 characters or fewer.';
  }
  if (form.theme.trim().length > 200) {
    errors.theme = 'Theme must be 200 characters or fewer.';
  }
  if (form.vibe.trim().length > 200) {
    errors.vibe = 'Vibe must be 200 characters or fewer.';
  }
  if (!isRealIsoDate(form.date)) {
    errors.date = 'Enter a real date in YYYY-MM-DD format.';
  }
  if (!isTime24(form.startTime)) {
    errors.startTime = 'Use 24-hour time such as 17:00.';
  }
  if (!isTime24(form.endTime)) {
    errors.endTime = 'Use 24-hour time such as 21:00.';
  } else if (isTime24(form.startTime) && form.startTime >= form.endTime) {
    errors.endTime = 'End time must be later than start time.';
  }
  const guests = Number(form.guestCount);
  if (!Number.isInteger(guests) || guests < 1 || guests > 10000) {
    errors.guestCount = 'Guest count must be a whole number from 1 to 10,000.';
  }
  if (!form.city.trim() && !form.address.trim()) {
    errors.city = 'Provide a city or street address.';
  }
  if (form.city.trim().length > 150) {
    errors.city = 'City must be 150 characters or fewer.';
  }
  if (form.address.trim().length > 300) {
    errors.address = 'Address must be 300 characters or fewer.';
  }
  const distance = Number(form.maxDistanceKm);
  if (!Number.isFinite(distance) || distance <= 0 || distance > 500) {
    errors.maxDistanceKm = 'Max distance must be greater than 0 and no more than 500 km.';
  }
  const menu = form.menuText.split(',').map((item) => item.trim()).filter(Boolean);
  if (menu.length > 50 || menu.some((item) => item.length > 200)) {
    errors.menuText = 'Enter no more than 50 menu items, each 200 characters or fewer.';
  }
  return errors;
}

const initialForm = () => ({
  budgetAmount: '15000',
  currency: 'INR',
  eventType: '',
  hostName: '',
  date: nextSaturdayIso(),
  startTime: '17:00',
  endTime: '21:00',
  guestCount: '12',
  theme: '',
  vibe: '',
  menuText: '',
  city: '',
  address: '',
  maxDistanceKm: '30',
  allowEmail: false,
  allowWhatsApp: false,
});

export default function EventIntakeSection({
  eventId,
  initialAllowEmail = false,
  initialAllowWhatsApp = false,
  onEventCreated,
  onGoToVenues,
}) {
  const [form, setForm] = useState(() => ({
    ...initialForm(),
    allowEmail: initialAllowEmail,
    allowWhatsApp: initialAllowWhatsApp,
  }));
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function updateField(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => {
      if (!current[name]) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
  }

  function applySample() {
    setForm((current) => ({
      ...current,
      budgetAmount: '15000',
      currency: 'INR',
      eventType: 'Birthday party',
      date: nextSaturdayIso(),
      startTime: '17:00',
      endTime: '21:00',
      guestCount: '12',
      theme: 'Outdoor garden',
      vibe: 'Casual',
      menuText: 'Vegetarian menu',
      city: 'Cuttack',
      address: '',
      maxDistanceKm: '30',
    }));
    setFieldErrors({});
    setSubmitError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateIntakeForm(form);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    const menu = form.menuText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    const payload = {
      eventType: form.eventType.trim(),
      date: form.date,
      startTime: form.startTime,
      endTime: form.endTime,
      guestCount: Number(form.guestCount),
      ...(form.hostName.trim() ? { hostName: form.hostName.trim() } : {}),
      theme: form.theme.trim(),
      vibe: form.vibe.trim(),
      menu,
      budget: {
        amount: Number(form.budgetAmount),
        currency: form.currency.trim().toUpperCase(),
      },
      location: {
        ...(form.city.trim() ? { city: form.city.trim() } : {}),
        ...(form.address.trim() ? { address: form.address.trim() } : {}),
        maxDistanceKm: Number(form.maxDistanceKm),
      },
      contactPreferences: {
        allowEmail: Boolean(form.allowEmail),
        allowWhatsApp: Boolean(form.allowWhatsApp),
      },
      userContacts: [],
    };

    setSubmitting(true);
    setSubmitError('');
    try {
      const response = await createEvent(payload);
      onEventCreated(response.eventId, payload);
      onGoToVenues?.();
    } catch (error) {
      setSubmitError(error.message || 'Could not save event details.');
      if (Array.isArray(error.details)) {
        const mapped = {};
        for (const item of error.details) {
          if (item.field === 'budget.amount') mapped.budgetAmount = item.message;
          else if (item.field === 'budget.currency') mapped.currency = item.message;
          else if (item.field === 'location.city') mapped.city = item.message;
          else if (item.field === 'location.maxDistanceKm') mapped.maxDistanceKm = item.message;
          else if (item.field) mapped[item.field] = item.message;
        }
        setFieldErrors((prev) => ({ ...prev, ...mapped }));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="result-card flow-card" aria-labelledby="intake-heading">
      <div className="section-heading">
        <span className="section-icon"><Wallet size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">STEP 1 · EVENT INTAKE</p>
          <h2 id="intake-heading">Budget &amp; event logistics</h2>
        </div>
        <button className="example-chip" type="button" onClick={applySample} disabled={submitting}>
          Load sample birthday
        </button>
      </div>

      <form className="structured-form" onSubmit={handleSubmit} noValidate>
        <div className="budget-highlight">
          <div className="field-row two-col">
            <div className="field-group">
              <label htmlFor="intake-budget">Total budget (strict cap) *</label>
              <input
                id="intake-budget"
                name="budgetAmount"
                type="number"
                min="0"
                step="any"
                value={form.budgetAmount}
                onChange={(e) => updateField('budgetAmount', e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.budgetAmount)}
              />
              {fieldErrors.budgetAmount && <span className="field-error" role="alert">{fieldErrors.budgetAmount}</span>}
            </div>
            <div className="field-group">
              <label htmlFor="intake-currency">Currency</label>
              <input
                id="intake-currency"
                name="currency"
                type="text"
                maxLength={3}
                value={form.currency}
                onChange={(e) => updateField('currency', e.target.value.toUpperCase())}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.currency)}
              />
              {fieldErrors.currency && <span className="field-error" role="alert">{fieldErrors.currency}</span>}
            </div>
          </div>
          <p className="field-hint">Venue + catering estimates above this cap are flagged and kept out of top recommendations.</p>
        </div>

        <div className="field-row two-col">
          <div className="field-group">
            <label htmlFor="intake-type">Event type *</label>
            <input
              id="intake-type"
              name="eventType"
              type="text"
              placeholder="Birthday party, Housewarming, Dinner"
              maxLength={100}
              value={form.eventType}
              onChange={(e) => updateField('eventType', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.eventType)}
            />
            {fieldErrors.eventType && <span className="field-error" role="alert">{fieldErrors.eventType}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-host">Host name (for invites)</label>
            <input
              id="intake-host"
              name="hostName"
              type="text"
              placeholder="e.g. Sarah"
              maxLength={120}
              value={form.hostName}
              onChange={(e) => updateField('hostName', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.hostName)}
            />
            {fieldErrors.hostName && <span className="field-error" role="alert">{fieldErrors.hostName}</span>}
          </div>
        </div>

        <div className="field-row three-col">
          <div className="field-group">
            <label htmlFor="intake-date"><Calendar size={13} aria-hidden="true" /> Date *</label>
            <input
              id="intake-date"
              name="date"
              type="date"
              value={form.date}
              onChange={(e) => updateField('date', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.date)}
            />
            {fieldErrors.date && <span className="field-error" role="alert">{fieldErrors.date}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-start">Start time *</label>
            <input
              id="intake-start"
              name="startTime"
              type="time"
              value={form.startTime}
              onChange={(e) => updateField('startTime', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.startTime)}
            />
            {fieldErrors.startTime && <span className="field-error" role="alert">{fieldErrors.startTime}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-end">End time *</label>
            <input
              id="intake-end"
              name="endTime"
              type="time"
              value={form.endTime}
              onChange={(e) => updateField('endTime', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.endTime)}
            />
            {fieldErrors.endTime && <span className="field-error" role="alert">{fieldErrors.endTime}</span>}
          </div>
        </div>

        <div className="field-row three-col">
          <div className="field-group">
            <label htmlFor="intake-guests"><Users size={13} aria-hidden="true" /> Guest count *</label>
            <input
              id="intake-guests"
              name="guestCount"
              type="number"
              min="1"
              max="10000"
              value={form.guestCount}
              onChange={(e) => updateField('guestCount', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.guestCount)}
            />
            {fieldErrors.guestCount && <span className="field-error" role="alert">{fieldErrors.guestCount}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-theme">Theme</label>
            <input
              id="intake-theme"
              name="theme"
              type="text"
              placeholder="Outdoor garden"
              maxLength={200}
              value={form.theme}
              onChange={(e) => updateField('theme', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.theme)}
            />
            {fieldErrors.theme && <span className="field-error" role="alert">{fieldErrors.theme}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-vibe">Vibe</label>
            <input
              id="intake-vibe"
              name="vibe"
              type="text"
              placeholder="Casual, cozy, upbeat"
              maxLength={200}
              value={form.vibe}
              onChange={(e) => updateField('vibe', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.vibe)}
            />
            {fieldErrors.vibe && <span className="field-error" role="alert">{fieldErrors.vibe}</span>}
          </div>
        </div>

        <div className="field-row three-col">
          <div className="field-group">
            <label htmlFor="intake-city"><MapPin size={13} aria-hidden="true" /> City *</label>
            <input
              id="intake-city"
              name="city"
              type="text"
              placeholder="e.g. Cuttack or Bhubaneswar"
              maxLength={150}
              value={form.city}
              onChange={(e) => updateField('city', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.city)}
            />
            {fieldErrors.city && <span className="field-error" role="alert">{fieldErrors.city}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-address">Street / area (optional)</label>
            <input
              id="intake-address"
              name="address"
              type="text"
              placeholder="Neighborhood or landmark"
              maxLength={300}
              value={form.address}
              onChange={(e) => updateField('address', e.target.value)}
              disabled={submitting}
            />
            {fieldErrors.address && <span className="field-error" role="alert">{fieldErrors.address}</span>}
          </div>
          <div className="field-group">
            <label htmlFor="intake-distance">Max distance (km)</label>
            <input
              id="intake-distance"
              name="maxDistanceKm"
              type="number"
              min="0"
              max="500"
              step="any"
              value={form.maxDistanceKm}
              onChange={(e) => updateField('maxDistanceKm', e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErrors.maxDistanceKm)}
            />
            {fieldErrors.maxDistanceKm && <span className="field-error" role="alert">{fieldErrors.maxDistanceKm}</span>}
          </div>
        </div>

        <div className="field-group">
          <label htmlFor="intake-menu">Menu preferences (comma-separated)</label>
          <input
            id="intake-menu"
            name="menuText"
            type="text"
            placeholder="Vegetarian menu, snacks, mocktails"
            aria-invalid={Boolean(fieldErrors.menuText)}
            value={form.menuText}
            onChange={(e) => updateField('menuText', e.target.value)}
            disabled={submitting}
          />
          {fieldErrors.menuText && <span className="field-error" role="alert">{fieldErrors.menuText}</span>}
        </div>

        <div className="consent-options">
          <label>
            <input
              type="checkbox"
              checked={form.allowEmail}
              onChange={(e) => updateField('allowEmail', e.target.checked)}
              disabled={submitting}
            />
            <span>Allow email enquiries and invitations for this event</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.allowWhatsApp}
              onChange={(e) => updateField('allowWhatsApp', e.target.checked)}
              disabled={submitting}
            />
            <span>Allow WhatsApp links/invitations for this event</span>
          </label>
        </div>

        <button className="submit-button" type="submit" disabled={submitting}>
          {submitting
            ? <><LoaderCircle className="spinning" size={17} /> Saving event…</>
            : <>Save event &amp; find venues <ArrowRight size={17} /></>}
        </button>

        {submitError && <div className="error-message" role="alert">{submitError}</div>}
        {eventId && (
          <p className="setup-hint" role="status">
            Active event ID: <code>{eventId}</code>
          </p>
        )}
      </form>
    </section>
  );
}
