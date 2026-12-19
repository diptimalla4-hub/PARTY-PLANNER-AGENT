import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  MapPin,
  Users,
  Wallet,
} from 'lucide-react';
import {
  addGuests,
  approveInvitation,
  approveOutreach,
  createEvent,
  createInvitation,
  createOutreach,
  deleteGuest,
  importGuests,
  listGuests,
  previewInvitation,
  regenerateInvitation,
  searchVenues,
  selectVenue,
  sendInvitations,
  storeVenueResults,
  updateGuest,
  type EventIntake,
  type Guest,
} from '../api/client';
import { usePlanner } from '../context/PlannerContext';
import { LiquidButton } from './LiquidGlass';

const STEPS = ['Event details', 'Venues', 'Guests', 'Invitation', 'RSVP'];
const VENUE_STEPS = [
  ['geocoding', 'Geocoding location'],
  ['searching', 'Searching venues'],
  ['filtering', 'Checking distance and budget'],
  ['ranking', 'Ranking top matches'],
];

type Venue = {
  venueId: string;
  name: string;
  address?: string;
  distanceKm?: number | null;
  estimatedTotalCost?: number | null;
  budgetDifferencePercent?: number | null;
  scoreBreakdown?: { budgetFit?: number };
  confidence?: number;
  capacity?: number | null;
  reason?: string;
  sourceUrls?: string[];
  bookingUrl?: string;
  [key: string]: unknown;
};

type GuestDraft = {
  name: string;
  email: string;
  phone: string;
  group: string;
  dietary: string;
  plusOnes: string;
};

function nextSaturday(): string {
  const date = new Date();
  const daysUntilSaturday = (6 - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + daysUntilSaturday);
  return date.toISOString().slice(0, 10);
}

function safeWhatsappUrl(value: unknown): string {
  const url = safeWebUrl(value);
  if (!url) return '';
  const parsed = new URL(url);
  return parsed.hostname === 'wa.me' && /^\/\d{5,20}$/.test(parsed.pathname) ? url : '';
}

function initialEvent(): EventIntake {
  return {
    eventType: 'Birthday party',
    date: nextSaturday(),
    startTime: '17:00',
    endTime: '21:00',
    guestCount: 12,
    theme: '',
    vibe: '',
    menu: ['Vegetarian'],
    budget: { amount: 15000, currency: 'INR' },
    location: { city: 'Cuttack', maxDistanceKm: 30 },
    contactPreferences: { allowEmail: false, allowWhatsApp: false },
    userContacts: [],
  };
}

function parseVenueList(value: unknown): Venue[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Venue =>
    Boolean(item && typeof item === 'object' && typeof (item as Venue).venueId === 'string'),
  );
}

function safeWebUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function money(value: unknown, currency: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unverified';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}

const inputClass =
  'w-full rounded-2xl border border-[var(--line)] bg-white/65 px-3 py-2 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-300 disabled:opacity-60';
const labelClass = 'mb-1 block text-[12px] font-medium text-[var(--muted)]';
const buttonClass =
  'glass-pill inline-flex min-h-9 items-center justify-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--ink)] hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-45';
const mutedClass = 'text-[12px] leading-relaxed text-[var(--muted)]';

export function PlannerFlow({ onBack }: { onBack: () => void }) {
  const {
    eventId,
    setEventId,
    eventData,
    setEventData,
    venues,
    setVenues,
    selectedVenueId,
    setSelectedVenueId,
    refreshVersion,
    health,
    mailConfigured,
    eventStatus,
    statusError,
    refreshPlanner,
  } = usePlanner();
  const [form, setForm] = useState<EventIntake>(() => eventData || initialEvent());
  const [step, setStep] = useState(() => {
    try {
      const savedValue = sessionStorage.getItem('poppy.plannerStep');
      if (!eventId) return 0;
      if (savedValue === null) return 1;
      const saved = Number(savedValue);
      return Number.isInteger(saved) ? Math.min(STEPS.length - 1, Math.max(0, saved)) : 1;
    } catch {
      return 0;
    }
  });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [venueProgress, setVenueProgress] = useState<Record<string, string>>({});
  const [outreach, setOutreach] = useState<Record<string, Record<string, unknown>>>({});
  const [outreachStatus, setOutreachStatus] = useState<Record<string, string>>({});
  const [confirmOutreach, setConfirmOutreach] = useState<Record<string, unknown> | null>(null);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [guestDraft, setGuestDraft] = useState<GuestDraft>({
    name: '', email: '', phone: '', group: '', dietary: '', plusOnes: '0',
  });
  const [pasteText, setPasteText] = useState('');
  const [guestWarnings, setGuestWarnings] = useState<string[]>([]);
  const [editingGuest, setEditingGuest] = useState('');
  const [editDraft, setEditDraft] = useState<GuestDraft>({
    name: '', email: '', phone: '', group: '', dietary: '', plusOnes: '0',
  });
  const [invitation, setInvitation] = useState<Record<string, unknown> | null>(null);
  const [invitationHtml, setInvitationHtml] = useState('');
  const [invitationFeedback, setInvitationFeedback] = useState('');
  const [sendCode, setSendCode] = useState('');
  const [typedCode, setTypedCode] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [sendWhatsApp, setSendWhatsApp] = useState(false);
  const [sendResult, setSendResult] = useState<Record<string, unknown> | null>(null);
  const rsvp = eventStatus?.rsvpSummary ?? null;
  const rsvpError = statusError;

  const recommended = useMemo(() => parseVenueList(venues?.recommended), [venues]);
  const overBudget = useMemo(() => parseVenueList(venues?.overBudget), [venues]);
  const budgetUnknown = useMemo(() => parseVenueList(venues?.budgetUnknown), [venues]);

  const refreshGuests = useCallback(async () => {
    if (!eventId) return;
    const result = await listGuests(eventId);
    setGuests(result.guests);
  }, [eventId]);

  useEffect(() => {
    setEventData(form);
  }, [form, setEventData]);

  useEffect(() => {
    try {
      sessionStorage.setItem('poppy.plannerStep', String(step));
    } catch {
      // Storage can be unavailable in private browsing modes.
    }
  }, [step]);

  useEffect(() => {
    if (!eventId) return;
    void refreshGuests().catch((requestError: unknown) => {
      setError(requestError instanceof Error ? requestError.message : 'Could not load guests.');
    });
  }, [eventId, refreshVersion, refreshGuests]);

  const updateForm = <K extends keyof EventIntake>(key: K, value: EventIntake[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  async function saveEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: Record<string, string> = {};
    if (form.budget.amount <= 0) errors.budget = 'Enter a positive budget amount.';
    if (!/^[A-Z]{3}$/.test(form.budget.currency)) errors.currency = 'Use a 3-letter currency code.';
    if (form.eventType.trim().length < 2 || form.eventType.length > 100) {
      errors.eventType = 'Event type must be 2–100 characters.';
    }
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(form.date)
      ? new Date(`${form.date}T00:00:00.000Z`)
      : null;
    if (!parsedDate || Number.isNaN(parsedDate.valueOf())
      || parsedDate.toISOString().slice(0, 10) !== form.date) {
      errors.date = 'Enter a real date in YYYY-MM-DD format.';
    }
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.startTime)) errors.startTime = 'Use 24-hour time.';
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.endTime)
      || form.endTime <= form.startTime) errors.endTime = 'End time must follow the start time.';
    if (!Number.isInteger(form.guestCount) || form.guestCount < 1 || form.guestCount > 10_000) {
      errors.guestCount = 'Enter a whole number from 1 to 10,000.';
    }
    if (!form.location.city?.trim() && !form.location.address?.trim()) {
      errors.location = 'Enter a city or address.';
    }
    if (!(form.location.maxDistanceKm > 0) || form.location.maxDistanceKm > 500) {
      errors.distance = 'Distance must be greater than 0 and no more than 500 km.';
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;

    setBusy('event');
    setError('');
    try {
      const payload: EventIntake = {
        ...form,
        eventType: form.eventType.trim(),
        budget: { ...form.budget, currency: form.budget.currency.toUpperCase() },
        location: {
          ...form.location,
          city: form.location.city?.trim() || undefined,
          address: form.location.address?.trim() || undefined,
        },
        theme: form.theme.trim(),
        vibe: form.vibe.trim(),
        menu: form.menu.map((entry) => entry.trim()).filter(Boolean),
        userContacts: [],
      };
      const result = await createEvent(payload);
      setEventId(result.eventId);
      setEventData(payload);
      setVenues(null);
      setSelectedVenueId('');
      setStep(1);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not save event details.');
    } finally {
      setBusy('');
    }
  }

  async function search() {
    if (!eventId || busy) return;
    setBusy('venues');
    setError('');
    setVenueProgress({});
    try {
      const result = await searchVenues(eventId, (progress) => {
        if (typeof progress.step === 'string') {
          setVenueProgress((current) => ({
            ...current,
            [progress.step as string]: String(progress.status || 'running'),
          }));
        }
      });
      setVenues(result);
      storeVenueResults(eventId, result);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Venue search failed.');
    } finally {
      setBusy('');
    }
  }

  async function chooseVenue(venue: Venue) {
    if (!eventId || busy) return;
    setBusy(`select-${venue.venueId}`);
    setError('');
    try {
      const result = await selectVenue(eventId, venue.venueId);
      setSelectedVenueId(result.selectedVenueId);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not select venue.');
    } finally {
      setBusy('');
    }
  }

  async function draftEnquiry(venue: Venue) {
    if (!eventId || busy) return;
    setBusy(`draft-${venue.venueId}`);
    setError('');
    try {
      const result = await createOutreach(eventId, venue.venueId);
      setOutreach((current) => ({ ...current, [venue.venueId]: result }));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not draft enquiry.');
    } finally {
      setBusy('');
    }
  }

  async function approveEnquiry() {
    if (!confirmOutreach || busy) return;
    const outreachId = String(confirmOutreach.outreachId || '');
    if (!outreachId) {
      setError('This draft does not contain an approval id.');
      return;
    }
    setBusy('outreach');
    setError('');
    try {
      const result = await approveOutreach(outreachId);
      if (typeof confirmOutreach.venueId === 'string') {
        setOutreachStatus((current) => ({
          ...current,
          [confirmOutreach.venueId as string]: String(result.message || result.status || 'Request processed.'),
        }));
      }
      setConfirmOutreach(null);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not send enquiry.');
    } finally {
      setBusy('');
    }
  }

  async function addGuest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!eventId || busy) return;
    setError('');
    setGuestWarnings([]);
    if (!guestDraft.name.trim() || (!guestDraft.email.trim() && !guestDraft.phone.trim())) {
      setError('Enter a guest name and an email or phone.');
      return;
    }
    if (guestDraft.phone.trim() && !/^\+?[0-9\s().-]{7,20}$/.test(guestDraft.phone.trim())) {
      setGuestWarnings(['Phone format may be invalid; the server will validate it.']);
    }
    setBusy('guest');
    try {
      const result = await addGuests(eventId, [{
        ...guestDraft,
        name: guestDraft.name.trim(),
        email: guestDraft.email.trim() || undefined,
        phone: guestDraft.phone.trim() || undefined,
        plusOnes: Number(guestDraft.plusOnes) || 0,
      }]);
      setGuestWarnings(result.duplicates.map((item) => `${item.name}: duplicate ${item.reason}; skipped.`));
      setGuestDraft({ name: '', email: '', phone: '', group: '', dietary: '', plusOnes: '0' });
      await refreshGuests();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not add guest.');
    } finally {
      setBusy('');
    }
  }

  async function pasteGuests() {
    if (!eventId || busy || !pasteText.trim()) return;
    const parsed = pasteText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const [name = '', email = '', phone = ''] = line.split(/[\t,;]+/).map((part) => part.trim());
        return { name, ...(email.includes('@') ? { email } : {}), ...(phone ? { phone } : {}) };
      })
      .filter((guest) => guest.name && (guest.email || guest.phone));
    const invalidCount = pasteText.split(/\r?\n/).filter((line) => line.trim()).length - parsed.length;
    setGuestWarnings(invalidCount ? [`${invalidCount} invalid row(s) were skipped.`] : []);
    if (!parsed.length) {
      setError('Paste rows as: name, email, phone. No valid rows found.');
      return;
    }
    setBusy('guest');
    setError('');
    try {
      const result = await addGuests(eventId, parsed);
      setGuestWarnings((current) => [
        ...current,
        ...result.duplicates.map((item) => `${item.name}: duplicate ${item.reason}; skipped.`),
      ]);
      setPasteText('');
      await refreshGuests();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not import pasted guests.');
    } finally {
      setBusy('');
    }
  }

  async function uploadGuests(file?: File) {
    if (!eventId || !file || busy) return;
    if (!/\.(csv|vcf)$/i.test(file.name)) {
      setError('Upload a .csv or .vcf file.');
      return;
    }
    setBusy('guest');
    setError('');
    try {
      const result = await importGuests(eventId, file);
      setGuestWarnings(result.duplicates.map((item) => `${item.name}: duplicate ${item.reason}; skipped.`));
      await refreshGuests();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not import guest file.');
    } finally {
      setBusy('');
    }
  }

  async function saveGuestEdit(guestId: string) {
    if (!eventId || busy) return;
    setBusy('guest');
    setError('');
    try {
      await updateGuest(eventId, guestId, {
        name: editDraft.name.trim(),
        email: editDraft.email.trim() || undefined,
        phone: editDraft.phone.trim() || undefined,
        group: editDraft.group.trim(),
        dietary: editDraft.dietary.trim(),
        plusOnes: Number(editDraft.plusOnes) || 0,
      });
      setEditingGuest('');
      await refreshGuests();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not update guest.');
    } finally {
      setBusy('');
    }
  }

  async function removeGuest(guestId: string) {
    if (!eventId || busy) return;
    setBusy('guest');
    setError('');
    try {
      await deleteGuest(eventId, guestId);
      await refreshGuests();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not remove guest.');
    } finally {
      setBusy('');
    }
  }

  async function generateInvitation() {
    if (!eventId || !selectedVenueId || busy) return;
    setBusy('invitation');
    setError('');
    try {
      const result = await createInvitation(eventId, { venueId: selectedVenueId });
      setInvitation(result);
      const preview = result.preview as { html?: string } | undefined;
      setInvitationHtml(preview?.html || '');
      setSendCode('');
      setTypedCode('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not create invitation.');
    } finally {
      setBusy('');
    }
  }

  async function regenerate() {
    if (!eventId || !invitationFeedback.trim() || busy) return;
    setBusy('invitation');
    setError('');
    try {
      const result = await regenerateInvitation(eventId, invitationFeedback.trim());
      setInvitation(result);
      const preview = result.preview as { html?: string } | undefined;
      setInvitationHtml(preview?.html || '');
      setSendCode('');
      setTypedCode('');
      setInvitationFeedback('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not regenerate invitation.');
    } finally {
      setBusy('');
    }
  }

  async function approveAndPreview() {
    if (!eventId || !invitation || busy) return;
    const designId = String(invitation.designId || '');
    setBusy('invitation');
    setError('');
    try {
      await previewInvitation(eventId);
      await approveInvitation(eventId, designId);
      const preview = await previewInvitation(eventId);
      const previewData = preview.preview as { html?: string } | undefined;
      setInvitationHtml(previewData?.html || invitationHtml);
      setSendCode(String(preview.confirmationCode || ''));
      setTypedCode('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not approve invitation.');
    } finally {
      setBusy('');
    }
  }

  async function sendInvitation() {
    if (!eventId || !invitation || busy || !sendCode || typedCode.trim() !== sendCode) return;
    const channels = [
      ...(sendEmail ? ['email'] : []),
      ...(sendWhatsApp ? ['whatsapp'] : []),
    ];
    if (!channels.length) {
      setError('Choose at least one invitation channel.');
      return;
    }
    setBusy('send');
    setError('');
    try {
      const result = await sendInvitations(eventId, {
        designId: String(invitation.designId || ''),
        confirm: true,
        confirmationCode: typedCode.trim(),
        channels,
      });
      setSendResult(result);
      setSendCode('');
      setTypedCode('');
      await refreshGuests();
      refreshPlanner();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not send invitations.');
    } finally {
      setBusy('');
    }
  }

  const isAllowedStep = (index: number) => index === 0 || Boolean(eventId);
  const emailAllowed = Boolean(eventData?.contactPreferences.allowEmail);
  const draftEmail = (venue: Venue) => {
    const value = outreach[venue.venueId]?.emailDraft;
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  };

  return (
    <section
      aria-label="Party planning workflow"
      className="poppy-scroll flex h-full flex-col overflow-y-auto px-3.5 pb-24 pt-3 min-[720px]:px-5 min-[720px]:pb-5"
    >
      <header className="flex items-center justify-between gap-3">
        <LiquidButton
          type="button"
          onClick={onBack}
          aria-label="Back to event dashboard"
          className="glass-pill flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink)]"
        >
          <ArrowLeft className="h-4 w-4" />
        </LiquidButton>
        <div className="min-w-0 text-center">
          <h1 className="truncate text-[16px] font-medium text-[var(--ink)]">Plan a celebration</h1>
          <p className={mutedClass} aria-live="polite">
            Backend {health === 'checking' ? 'checking…' : health === 'busy' ? 'busy' : health}
          </p>
        </div>
        <span className="w-9" aria-hidden="true" />
      </header>

      <nav className="mt-4 grid grid-cols-5 gap-1.5" aria-label="Planning progress">
        {STEPS.map((title, index) => (
          <button
            type="button"
            key={title}
            onClick={() => isAllowedStep(index) && setStep(index)}
            disabled={!isAllowedStep(index) || Boolean(busy)}
            aria-current={step === index ? 'step' : undefined}
            className={`rounded-full px-1 py-2 text-[10px] font-medium disabled:opacity-40 ${
              step === index
                ? 'bg-[var(--ink)] text-[var(--ink-inverse)]'
                : 'glass-pill text-[var(--muted)]'
            }`}
          >
            {index + 1}. {title}
          </button>
        ))}
      </nav>

      {error && <p className="mt-3 rounded-2xl border border-[var(--line)] bg-white/70 p-3 text-[13px] text-[var(--ink)]" role="alert">{error}</p>}

      {step === 0 && (
        <form onSubmit={saveEvent} noValidate className="mt-4 space-y-3">
          <div className="glass-card rounded-[24px] p-4">
            <div className="mb-3 flex items-center gap-2">
              <Wallet className="h-4 w-4 text-[var(--muted)]" />
              <h2 className="text-[15px] font-medium text-[var(--ink)]">Event details</h2>
            </div>
            <label className={labelClass} htmlFor="planner-budget">Total budget — strict cap</label>
            <div className="grid grid-cols-[1fr_84px] gap-2">
              <input
                id="planner-budget"
                className={`${inputClass} text-[18px] font-semibold`}
                type="number"
                min="1"
                value={form.budget.amount}
                onChange={(event) => updateForm('budget', { ...form.budget, amount: Number(event.target.value) })}
              />
              <input
                aria-label="Currency"
                className={inputClass}
                maxLength={3}
                value={form.budget.currency}
                onChange={(event) => updateForm('budget', { ...form.budget, currency: event.target.value.toUpperCase() })}
              />
            </div>
            {fieldErrors.budget && <p className="mt-1 text-[12px] text-[var(--muted)]">{fieldErrors.budget}</p>}
            {fieldErrors.currency && <p className="mt-1 text-[12px] text-[var(--muted)]">{fieldErrors.currency}</p>}

            <div className="mt-3 grid grid-cols-2 gap-2">
              <div>
                <label className={labelClass} htmlFor="planner-type">Event type</label>
                <input id="planner-type" className={inputClass} value={form.eventType} onChange={(event) => updateForm('eventType', event.target.value)} />
                {fieldErrors.eventType && <p className={mutedClass}>{fieldErrors.eventType}</p>}
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-date">Date</label>
                <input id="planner-date" className={inputClass} type="date" value={form.date} onChange={(event) => updateForm('date', event.target.value)} />
                {fieldErrors.date && <p className={mutedClass}>{fieldErrors.date}</p>}
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-start">Start time</label>
                <input id="planner-start" className={inputClass} type="time" value={form.startTime} onChange={(event) => updateForm('startTime', event.target.value)} />
                {fieldErrors.startTime && <p className={mutedClass}>{fieldErrors.startTime}</p>}
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-end">End time</label>
                <input id="planner-end" className={inputClass} type="time" value={form.endTime} onChange={(event) => updateForm('endTime', event.target.value)} />
                {fieldErrors.endTime && <p className={mutedClass}>{fieldErrors.endTime}</p>}
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-guests">Expected guests</label>
                <input id="planner-guests" className={inputClass} type="number" min="1" value={form.guestCount} onChange={(event) => updateForm('guestCount', Number(event.target.value))} />
                {fieldErrors.guestCount && <p className={mutedClass}>{fieldErrors.guestCount}</p>}
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-distance">Max distance (km)</label>
                <input id="planner-distance" className={inputClass} type="number" min="1" max="500" value={form.location.maxDistanceKm} onChange={(event) => updateForm('location', { ...form.location, maxDistanceKm: Number(event.target.value) })} />
                {fieldErrors.distance && <p className={mutedClass}>{fieldErrors.distance}</p>}
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-theme">Theme</label>
                <input id="planner-theme" className={inputClass} value={form.theme} onChange={(event) => updateForm('theme', event.target.value)} />
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-vibe">Vibe</label>
                <input id="planner-vibe" className={inputClass} value={form.vibe} onChange={(event) => updateForm('vibe', event.target.value)} />
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-menu">Menu (comma separated)</label>
                <input id="planner-menu" className={inputClass} value={form.menu.join(', ')} onChange={(event) => updateForm('menu', event.target.value.split(',').map((part) => part.trim()).filter(Boolean))} />
              </div>
              <div>
                <label className={labelClass} htmlFor="planner-city">City</label>
                <input id="planner-city" className={inputClass} value={form.location.city || ''} onChange={(event) => updateForm('location', { ...form.location, city: event.target.value })} />
              </div>
              <div className="col-span-2">
                <label className={labelClass} htmlFor="planner-address">Street address (optional)</label>
                <input id="planner-address" className={inputClass} value={form.location.address || ''} onChange={(event) => updateForm('location', { ...form.location, address: event.target.value })} />
                {fieldErrors.location && <p className={mutedClass}>{fieldErrors.location}</p>}
              </div>
            </div>
          </div>

          <div className="glass-card rounded-[24px] p-4">
            <h3 className="text-[14px] font-medium text-[var(--ink)]">Contact consent</h3>
            <label className="mt-2 flex items-center gap-2 text-[12px] text-[var(--muted)]">
              <input type="checkbox" checked={form.contactPreferences.allowEmail} onChange={(event) => updateForm('contactPreferences', { ...form.contactPreferences, allowEmail: event.target.checked })} />
              Allow venue enquiry emails
            </label>
            <label className="mt-2 flex items-center gap-2 text-[12px] text-[var(--muted)]">
              <input type="checkbox" checked={form.contactPreferences.allowWhatsApp} onChange={(event) => updateForm('contactPreferences', { ...form.contactPreferences, allowWhatsApp: event.target.checked })} />
              Allow WhatsApp contact
            </label>
          </div>
          <button className={`${buttonClass} w-full`} type="submit" disabled={busy !== ''}>
            {busy === 'event' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ChevronRight className="h-4 w-4" />}
            {eventId ? 'Create a new event from these details' : 'Save event and find venues'}
          </button>
        </form>
      )}

      {step === 1 && (
        <div className="mt-4 space-y-3">
          <div className="glass-card rounded-[24px] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className={mutedClass}>STEP 2 · VENUES</p>
                <h2 className="text-[15px] font-medium text-[var(--ink)]">Budget-checked venues</h2>
              </div>
              <button className={buttonClass} type="button" onClick={() => void search()} disabled={!eventId || Boolean(busy)}>
                {busy === 'venues' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <MapPin className="h-4 w-4" />}
                {venues ? 'Refresh' : 'Search'}
              </button>
            </div>
            {busy === 'venues' && (
              <div className="mt-3 space-y-2" aria-live="polite">
                {VENUE_STEPS.map(([key, title]) => (
                  <p key={key} className={mutedClass}>
                    {venueProgress[key] === 'done' ? <Check className="mr-1 inline h-3 w-3" /> : '•'} {title}
                  </p>
                ))}
              </div>
            )}
            {venues && <p className={`${mutedClass} mt-3`}>{String(venues.summary || 'Venue results loaded.')}</p>}
            {!venues && busy !== 'venues' && <p className={`${mutedClass} mt-3`}>Search to discover nearby options ranked against your budget.</p>}
          </div>
          {recommended.length > 0 ? recommended.slice(0, 5).map((venue) => {
            const draft = draftEmail(venue);
            const bookingUrl = safeWebUrl(venue.bookingUrl);
            const selected = venue.venueId === selectedVenueId;
            const canApprove = Boolean(draft?.to && emailAllowed && outreach[venue.venueId]?.outreachId);
            const waUrl = safeWebUrl(outreach[venue.venueId]?.whatsappUrl);
            const telUrl = typeof outreach[venue.venueId]?.telUrl === 'string'
              && /^tel:\+?\d{5,20}$/.test(String(outreach[venue.venueId]?.telUrl))
              ? String(outreach[venue.venueId]?.telUrl)
              : '';
            return (
              <article key={venue.venueId} className={`glass-card rounded-[24px] p-4 ${selected ? 'ring-2 ring-[var(--line)]' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-[14px] font-semibold text-[var(--ink)]">{venue.name}</h3>
                  <strong className="shrink-0 text-[13px] text-[var(--ink)]">{money(venue.estimatedTotalCost, form.budget.currency)}</strong>
                </div>
                <p className={`${mutedClass} mt-1`}>{venue.address || 'Address to be confirmed'} · {venue.distanceKm ?? '—'} km</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <span className="glass-pill rounded-full px-2 py-1 text-[10px] text-[var(--muted)]">
                    Budget fit {venue.scoreBreakdown?.budgetFit ?? '—'}%
                  </span>
                  <span className="glass-pill rounded-full px-2 py-1 text-[10px] text-[var(--muted)]">
                    Confidence {Math.round((venue.confidence || 0) * 100)}%
                  </span>
                  {venue.capacity != null && <span className="glass-pill rounded-full px-2 py-1 text-[10px] text-[var(--muted)]">Capacity {venue.capacity}</span>}
                </div>
                <p className={`${mutedClass} mt-2`}>{venue.reason || 'Ranked by distance and budget fit.'}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {bookingUrl && <a className={buttonClass} href={bookingUrl} target="_blank" rel="noopener noreferrer">Book online <ExternalLink className="h-3 w-3" /></a>}
                  <button className={buttonClass} type="button" onClick={() => void chooseVenue(venue)} disabled={Boolean(busy)}>
                    {selected ? 'Selected' : 'Select venue'}
                  </button>
                  <button className={buttonClass} type="button" onClick={() => void draftEnquiry(venue)} disabled={Boolean(busy)}>
                    {busy === `draft-${venue.venueId}` ? 'Drafting…' : 'Draft enquiry'}
                  </button>
                  {outreach[venue.venueId] && (
                    <button
                      className={buttonClass}
                      type="button"
                      onClick={() => setConfirmOutreach({
                        ...outreach[venue.venueId],
                        venueName: venue.name,
                        venueId: venue.venueId,
                      })}
                      disabled={Boolean(busy) || !canApprove}
                      title={!emailAllowed ? 'Email consent is required.' : undefined}
                    >
                      Approve &amp; send email
                    </button>
                  )}
                  {waUrl && <a className={buttonClass} href={waUrl} target="_blank" rel="noopener noreferrer">WhatsApp</a>}
                  {telUrl && <a className={buttonClass} href={telUrl}>Call</a>}
                </div>
                {draft && (
                  <details className="mt-3 rounded-2xl bg-white/45 p-3">
                    <summary className="cursor-pointer text-[12px] font-medium text-[var(--ink)]">View enquiry draft</summary>
                    <p className={`${mutedClass} mt-2`}>{String(draft.subject || '')}</p>
                    <pre className={`${mutedClass} mt-1 whitespace-pre-wrap font-sans`}>{String(draft.body || '')}</pre>
                  </details>
                )}
                {outreachStatus[venue.venueId] && (
                  <p className={`${mutedClass} mt-2`} role="status">{outreachStatus[venue.venueId]}</p>
                )}
                {venue.sourceUrls?.length ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {venue.sourceUrls.map((source) => safeWebUrl(source)).filter(Boolean).map((source) => (
                      <a key={source} className={mutedClass} href={source} target="_blank" rel="noopener noreferrer">Source</a>
                    ))}
                  </div>
                ) : null}
              </article>
            );
          }) : venues && <p className={`${mutedClass} glass-card rounded-2xl p-4`}>No recommended venues found. Review the over-budget options below.</p>}
          {(overBudget.length > 0 || budgetUnknown.length > 0) && (
            <details className="glass-card rounded-[24px] p-4">
              <summary className="cursor-pointer text-[13px] font-medium text-[var(--ink)]">
                Over-budget / unverified venues ({overBudget.length + budgetUnknown.length})
              </summary>
              {[...overBudget, ...budgetUnknown].map((venue) => (
                <p key={venue.venueId} className={`${mutedClass} mt-2`}>
                  {venue.name} · {money(venue.estimatedTotalCost, form.budget.currency)} · {venue.reason || 'Price not verified'}
                </p>
              ))}
            </details>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="mt-4 space-y-3">
          <div className="glass-card rounded-[24px] p-4">
            <div className="mb-3 flex items-center gap-2"><Users className="h-4 w-4 text-[var(--muted)]" /><h2 className="text-[15px] font-medium text-[var(--ink)]">Guest list</h2></div>
            <form className="grid grid-cols-2 gap-2" onSubmit={(event) => void addGuest(event)}>
              {(['name', 'email', 'phone', 'group', 'dietary', 'plusOnes'] as const).map((key) => (
                <label className={key === 'name' ? 'col-span-2' : ''} key={key}>
                  <span className={labelClass}>{key === 'plusOnes' ? 'Plus ones' : key[0].toUpperCase() + key.slice(1)}</span>
                  <input className={inputClass} value={guestDraft[key]} onChange={(event) => setGuestDraft((draft) => ({ ...draft, [key]: event.target.value }))} />
                </label>
              ))}
              <button className={`${buttonClass} col-span-2`} type="submit" disabled={Boolean(busy)}>Add guest</button>
            </form>
            <label className={`${labelClass} mt-4`} htmlFor="guest-paste">Paste list (one guest per line: name, email, phone)</label>
            <textarea id="guest-paste" className={inputClass} rows={3} value={pasteText} onChange={(event) => setPasteText(event.target.value)} />
            <button className={`${buttonClass} mt-2`} type="button" onClick={() => void pasteGuests()} disabled={Boolean(busy) || !pasteText.trim()}>Add pasted guests</button>
            <label className={`${labelClass} mt-4`} htmlFor="guest-file">Upload CSV or vCard</label>
            <input id="guest-file" className={inputClass} type="file" accept=".csv,.vcf,text/csv,text/vcard" onChange={(event) => { void uploadGuests(event.target.files?.[0]); event.currentTarget.value = ''; }} disabled={Boolean(busy)} />
            {guestWarnings.map((warning) => <p key={warning} className={`${mutedClass} mt-2`} role="status">{warning}</p>)}
          </div>
          <div className="glass-card overflow-x-auto rounded-[24px] p-3">
            {guests.length === 0 ? <p className={mutedClass}>No guests yet. Add guests above to continue.</p> : (
              <table className="w-full text-left text-[12px] text-[var(--ink)]">
                <thead><tr className="text-[var(--muted)]"><th className="p-2">Name</th><th className="p-2">Contact</th><th className="p-2">Status</th><th className="p-2">Actions</th></tr></thead>
                <tbody>{guests.map((guest) => (
                  <tr key={guest.id} className="border-t border-[var(--line)]">
                    <td className="p-2">
                      {editingGuest === guest.id ? (
                        <input aria-label="Edit guest name" className={inputClass} value={editDraft.name} onChange={(event) => setEditDraft({ ...editDraft, name: event.target.value })} />
                      ) : guest.name}
                    </td>
                    <td className="p-2">
                      {editingGuest === guest.id ? (
                        <div className="min-w-36 space-y-1">
                          <input aria-label="Edit guest email" className={inputClass} value={editDraft.email} onChange={(event) => setEditDraft({ ...editDraft, email: event.target.value })} />
                          <input aria-label="Edit guest phone" className={inputClass} value={editDraft.phone} onChange={(event) => setEditDraft({ ...editDraft, phone: event.target.value })} />
                          <input aria-label="Edit guest group" className={inputClass} value={editDraft.group} onChange={(event) => setEditDraft({ ...editDraft, group: event.target.value })} />
                          <input aria-label="Edit guest dietary requirements" className={inputClass} value={editDraft.dietary} onChange={(event) => setEditDraft({ ...editDraft, dietary: event.target.value })} />
                          <input aria-label="Edit guest plus ones" className={inputClass} type="number" min="0" max="20" value={editDraft.plusOnes} onChange={(event) => setEditDraft({ ...editDraft, plusOnes: event.target.value })} />
                        </div>
                      ) : (
                        <>
                          {guest.email || guest.phone || '—'}
                          {guest.group && <span className="block text-[var(--muted)]">{guest.group}</span>}
                          {guest.dietary && <span className="block text-[var(--muted)]">{guest.dietary}</span>}
                        </>
                      )}
                    </td>
                    <td className="p-2">{guest.invitationStatus || guest.rsvp?.response || '—'}</td>
                    <td className="whitespace-nowrap p-2">
                      {editingGuest === guest.id ? (
                        <button className={buttonClass} type="button" onClick={() => void saveGuestEdit(guest.id)} disabled={Boolean(busy)}>Save</button>
                      ) : (
                        <button className={buttonClass} type="button" onClick={() => {
                          setEditingGuest(guest.id);
                          setEditDraft({
                            name: guest.name,
                            email: guest.email || '',
                            phone: guest.phone || '',
                            group: guest.group || '',
                            dietary: guest.dietary || '',
                            plusOnes: String(guest.plusOnes || 0),
                          });
                        }}>Edit</button>
                      )}
                      <button className={`${buttonClass} ml-1`} type="button" onClick={() => void removeGuest(guest.id)} disabled={Boolean(busy)}>Delete</button>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="mt-4 space-y-3">
          <div className="glass-card rounded-[24px] p-4">
            <h2 className="text-[15px] font-medium text-[var(--ink)]">Invitation preview</h2>
            <p className={`${mutedClass} mt-1`}>The invitation HTML is isolated in a sandboxed preview.</p>
            <button className={`${buttonClass} mt-3`} type="button" onClick={() => void generateInvitation()} disabled={!selectedVenueId || Boolean(busy)}>
              {busy === 'invitation' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
              {invitation ? 'Create new design' : 'Generate invitation'}
            </button>
            {!selectedVenueId && <p className={`${mutedClass} mt-2`}>Select a venue first.</p>}
            {invitationHtml && (
              <>
                <iframe title="Themed invitation preview" srcDoc={invitationHtml} sandbox="" className="mt-3 h-72 w-full rounded-2xl border border-[var(--line)] bg-white" />
                <label className={`${labelClass} mt-3`} htmlFor="inv-feedback">Regenerate with feedback</label>
                <div className="flex gap-2">
                  <input id="inv-feedback" className={inputClass} maxLength={500} value={invitationFeedback} onChange={(event) => setInvitationFeedback(event.target.value)} />
                  <button className={buttonClass} type="button" onClick={() => void regenerate()} disabled={!invitationFeedback.trim() || Boolean(busy)}>Regenerate</button>
                </div>
                <button className={`${buttonClass} mt-3 w-full`} type="button" onClick={() => void approveAndPreview()} disabled={Boolean(busy)}>
                  Preview &amp; approve, then issue send code
                </button>
              </>
            )}
          </div>
          {sendCode && (
            <div className="glass-card rounded-[24px] p-4" role="status" aria-live="polite">
              <h3 className="text-[14px] font-semibold text-[var(--ink)]">Confirmation required</h3>
              <p className={`${mutedClass} mt-1`}>Review the preview, choose channels, then enter the displayed code to send.</p>
              <p className="mt-2 break-all rounded-xl bg-white/60 p-2 font-mono text-[12px] text-[var(--ink)]">{sendCode}</p>
              <label className="mt-2 flex items-center gap-2 text-[12px] text-[var(--muted)]"><input type="checkbox" checked={sendEmail} onChange={(event) => setSendEmail(event.target.checked)} />Email</label>
              <label className="mt-1 flex items-center gap-2 text-[12px] text-[var(--muted)]"><input type="checkbox" checked={sendWhatsApp} onChange={(event) => setSendWhatsApp(event.target.checked)} />WhatsApp (if configured)</label>
              <label className={`${labelClass} mt-3`} htmlFor="send-confirm-code">Type confirmation code</label>
              <input id="send-confirm-code" className={inputClass} value={typedCode} onChange={(event) => setTypedCode(event.target.value)} />
              <button className={`${buttonClass} mt-3 w-full`} type="button" onClick={() => void sendInvitation()} disabled={typedCode.trim() !== sendCode || Boolean(busy)}>
                {busy === 'send' ? 'Sending…' : 'Confirm and send invitations'}
              </button>
            </div>
          )}
          {sendResult && (
            <div className="glass-card rounded-[24px] p-4" role="status">
              {(sendResult.dryRun === true || (sendEmail && mailConfigured === false)) && (
                <p className="mb-2 text-[13px] font-medium text-[var(--ink)]">
                  Dry run: email is not configured; no email messages were sent.
                </p>
              )}
              <h3 className="text-[14px] font-medium text-[var(--ink)]">Delivery status</h3>
              {Array.isArray(sendResult.deliveries) ? (sendResult.deliveries as Array<Record<string, unknown>>).map((item, index) => {
                const guest = guests.find((candidate) => candidate.id === item.guestId);
                return (
                  <p key={`${String(item.guestId || index)}-${String(item.channel || index)}`} className={`${mutedClass} mt-1`}>
                    {guest?.name || 'Guest'} · {String(item.channel || 'email')}: {String(item.status || 'queued')}
                  </p>
                );
              }) : <p className={`${mutedClass} mt-1`}>Request completed.</p>}
              {Array.isArray(sendResult.whatsappLinks) && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {(sendResult.whatsappLinks as Array<Record<string, unknown>>).map((item) => {
                    const url = safeWhatsappUrl(item.url);
                    const guest = guests.find((candidate) => candidate.id === item.guestId);
                    return url ? (
                      <a className={buttonClass} key={String(item.guestId)} href={url} target="_blank" rel="noopener noreferrer">
                        Share with {guest?.name || 'guest'}
                      </a>
                    ) : null;
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {step === 4 && (
        <div className="mt-4 space-y-3">
          <div className="glass-card rounded-[24px] p-4">
            <h2 className="text-[15px] font-medium text-[var(--ink)]">RSVP dashboard</h2>
            {rsvpError && <p className={`${mutedClass} mt-2`} role="alert">{rsvpError}</p>}
            {rsvp ? (
              <>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {Object.entries((rsvp.counts || {}) as Record<string, unknown>).map(([name, count]) => (
                    <div className="glass-pill rounded-2xl p-3" key={name}>
                      <p className={mutedClass}>{name}</p><strong className="text-[17px] text-[var(--ink)]">{String(count)}</strong>
                    </div>
                  ))}
                  <div className="glass-pill rounded-2xl p-3"><p className={mutedClass}>Headcount / capacity</p><strong className="text-[14px] text-[var(--ink)]">{String(rsvp.headcount ?? 0)} / {String(rsvp.venueCapacity ?? '—')}</strong></div>
                  <div className="glass-pill rounded-2xl p-3"><p className={mutedClass}>Expected guests</p><strong className="text-[14px] text-[var(--ink)]">{String(rsvp.expectedGuestCount ?? form.guestCount)}</strong></div>
                </div>
                <p className={`${mutedClass} mt-3`}>Dietary totals: {JSON.stringify(rsvp.dietaryTotals || {})}</p>
                <p className={`${mutedClass} mt-1`}>Budget per expected guest: {money((rsvp.budget as Record<string, unknown> | undefined)?.budgetPerExpectedGuest, form.budget.currency)}</p>
                {Array.isArray(rsvp.alerts) && rsvp.alerts.map((alert) => <p key={String(alert)} className="mt-2 rounded-xl bg-white/65 p-2 text-[12px] text-[var(--ink)]">{String(alert)}</p>)}
              </>
            ) : <p className={`${mutedClass} mt-2`}>RSVP summary will appear when guests are added.</p>}
          </div>
          <p className={mutedClass}>Updates every 15 seconds while this tab is visible.</p>
        </div>
      )}

      <div className="mt-4 flex justify-between gap-2">
        <button className={buttonClass} type="button" onClick={() => setStep((current) => Math.max(0, current - 1))} disabled={step === 0 || Boolean(busy)}>Previous</button>
        <button className={buttonClass} type="button" onClick={() => setStep((current) => Math.min(STEPS.length - 1, current + 1))} disabled={step === STEPS.length - 1 || (step === 0 && !eventId) || Boolean(busy)}>
          Next <ChevronRight className="h-3 w-3" />
        </button>
      </div>

      {confirmOutreach && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4" role="dialog" aria-modal="true" aria-labelledby="outreach-confirm-title">
          <div className="glass-panel w-full max-w-sm rounded-[24px] p-5">
            <h2 id="outreach-confirm-title" className="text-[16px] font-semibold text-[var(--ink)]">Send venue enquiry?</h2>
            <p className={`${mutedClass} mt-2`}>This will send the reviewed email to {String((confirmOutreach.emailDraft as Record<string, unknown> | undefined)?.to || '')}.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className={buttonClass} type="button" onClick={() => setConfirmOutreach(null)} disabled={busy === 'outreach'}>Cancel</button>
              <button className={buttonClass} type="button" onClick={() => void approveEnquiry()} disabled={busy === 'outreach' || !emailAllowed}>
                {busy === 'outreach' ? 'Sending…' : 'Confirm send'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
