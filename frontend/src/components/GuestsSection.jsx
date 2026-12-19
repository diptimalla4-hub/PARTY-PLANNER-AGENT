import { useState } from 'react';
import { AlertTriangle, Check, Edit3, LoaderCircle, Plus, Trash2, Upload, Users } from 'lucide-react';
import { addGuests, deleteGuest, importGuests, listGuests, updateGuest } from '../api/client.js';

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidPhone(value) {
  const cleaned = value.replace(/[\s()-]/g, '');
  if (!cleaned) return true;
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) return true;
  if (/^[6-9]\d{9}$/.test(cleaned)) return true;
  if (/^0[6-9]\d{9}$/.test(cleaned)) return true;
  return false;
}

function normalizePhoneCompare(value) {
  const digits = (value || '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
}

function parsePastedLines(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const parsed = [];
  const warnings = [];
  for (let index = 0; index < lines.length; index += 1) {
    const parts = lines[index].split(/[\t,;]+/).map((part) => part.trim());
    const name = parts[0] || '';
    let email = '';
    let phone = '';
    let group = '';
    let dietary = '';
    let plusOnes = 0;
    for (const part of parts.slice(1)) {
      if (!part) continue;
      if (!email && isValidEmail(part)) email = part;
      else if (!phone && /\d{7,}/.test(part)) phone = part;
      else if (/^\d+$/.test(part) && Number(part) <= 20) plusOnes = Number(part);
      else if (!group) group = part;
      else if (!dietary) dietary = part;
    }
    if (!name || (!email && !phone)) {
      warnings.push(`Line ${index + 1}: include a name and an email or phone number.`);
      continue;
    }
    if (phone && !isValidPhone(phone)) {
      warnings.push(`Line ${index + 1} (${name}): phone number format may be invalid.`);
    }
    parsed.push({
      name,
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      group,
      dietary,
      plusOnes,
    });
  }
  return { parsed, warnings };
}

export default function GuestsSection({ eventId, guests, onGuestsChange }) {
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    group: '',
    dietary: '',
    plusOnes: '0',
  });
  const [pasteText, setPasteText] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editDraft, setEditDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState([]);

  async function refreshGuests() {
    if (!eventId) return;
    const data = await listGuests(eventId);
    onGuestsChange(data.guests || []);
  }

  function findClientDuplicates(candidates) {
    const existingEmails = new Set(guests.map((g) => g.email?.toLowerCase()).filter(Boolean));
    const existingPhones = new Set(guests.map((g) => normalizePhoneCompare(g.phone)).filter(Boolean));
    const dupWarnings = [];
    for (const candidate of candidates) {
      if (candidate.email && existingEmails.has(candidate.email.toLowerCase())) {
        dupWarnings.push(`${candidate.name}: duplicate email already in guest list.`);
      } else if (candidate.phone && existingPhones.has(normalizePhoneCompare(candidate.phone))) {
        dupWarnings.push(`${candidate.name}: duplicate phone already in guest list.`);
      }
    }
    return dupWarnings;
  }

  async function handleAddSingle(event) {
    event.preventDefault();
    if (!eventId || busy) return;
    const name = form.name.trim();
    const email = form.email.trim();
    const phone = form.phone.trim();
    const localWarnings = [];

    if (!name) return setError('Guest name is required.');
    if (!email && !phone) return setError('Provide an email address or phone number.');
    if (email && !isValidEmail(email)) return setError('Enter a valid email address.');
    if (phone && !isValidPhone(phone)) {
      return setError('Enter a valid phone number (10-digit Indian mobile or E.164 with +country code).');
    }

    const guestPayload = [{
      name,
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      group: form.group.trim(),
      dietary: form.dietary.trim(),
      plusOnes: Math.max(0, Math.min(20, Number(form.plusOnes) || 0)),
    }];
    localWarnings.push(...findClientDuplicates(guestPayload));

    setBusy(true);
    setError('');
    setWarnings(localWarnings);
    try {
      const result = await addGuests(eventId, guestPayload);
      if (result.duplicates?.length) {
        setWarnings((prev) => [
          ...prev,
          ...result.duplicates.map((dup) => `${dup.name}: skipped duplicate (${dup.reason}).`),
        ]);
      }
      setForm({ name: '', email: '', phone: '', group: '', dietary: '', plusOnes: '0' });
      await refreshGuests();
    } catch (err) {
      setError(err.message || 'Could not add guest.');
    } finally {
      setBusy(false);
    }
  }

  async function handlePasteImport() {
    if (!eventId || busy || !pasteText.trim()) return;
    const { parsed, warnings: parseWarnings } = parsePastedLines(pasteText);
    const dupWarnings = findClientDuplicates(parsed);
    const allWarnings = [...parseWarnings, ...dupWarnings];
    if (parsed.length === 0) {
      setWarnings(allWarnings);
      setError('No valid guest rows found in pasted text.');
      return;
    }

    setBusy(true);
    setError('');
    setWarnings(allWarnings);
    try {
      const result = await addGuests(eventId, parsed);
      if (result.duplicates?.length) {
        setWarnings((prev) => [
          ...prev,
          ...result.duplicates.map((dup) => `${dup.name}: skipped duplicate (${dup.reason}).`),
        ]);
      }
      setPasteText('');
      await refreshGuests();
    } catch (err) {
      setError(err.message || 'Could not import pasted guests.');
    } finally {
      setBusy(false);
    }
  }

  async function handleFileUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !eventId || busy) return;
    if (!/\.(csv|vcf)$/i.test(file.name)) {
      setError('Only .csv and .vcf files are supported.');
      return;
    }
    setBusy(true);
    setError('');
    setWarnings([]);
    try {
      const result = await importGuests(eventId, file);
      if (result.duplicates?.length) {
        setWarnings(result.duplicates.map((dup) => `${dup.name}: skipped duplicate (${dup.reason}).`));
      }
      await refreshGuests();
    } catch (err) {
      setError(err.message || 'Could not upload guest file.');
    } finally {
      setBusy(false);
    }
  }

  function startEdit(guest) {
    setEditingId(guest.id);
    setEditDraft({
      name: guest.name || '',
      email: guest.email || '',
      phone: guest.phone || '',
      group: guest.group || '',
      dietary: guest.dietary || '',
      plusOnes: String(guest.plusOnes || 0),
    });
    setError('');
  }

  async function saveEdit(guestId) {
    if (!eventId || busy) return;
    if (editDraft.phone && !isValidPhone(editDraft.phone)) {
      setError('Enter a valid phone number.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const patch = {
        name: editDraft.name.trim(),
        ...(editDraft.email.trim() ? { email: editDraft.email.trim() } : {}),
        ...(editDraft.phone.trim() ? { phone: editDraft.phone.trim() } : {}),
        group: editDraft.group.trim(),
        dietary: editDraft.dietary.trim(),
        plusOnes: Math.max(0, Math.min(20, Number(editDraft.plusOnes) || 0)),
      };
      await updateGuest(eventId, guestId, patch);
      setEditingId('');
      await refreshGuests();
    } catch (err) {
      setError(err.message || 'Could not update guest.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(guestId) {
    if (!eventId || busy) return;
    setBusy(true);
    setError('');
    try {
      await deleteGuest(eventId, guestId);
      await refreshGuests();
    } catch (err) {
      setError(err.message || 'Could not remove guest.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="result-card flow-card" aria-labelledby="guests-heading">
      <div className="section-heading">
        <span className="section-icon"><Users size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">STEP 3 · GUEST LIST</p>
          <h2 id="guests-heading">Guests &amp; imports</h2>
        </div>
        <span className="agent-label">{guests.length} saved</span>
      </div>

      {!eventId ? (
        <p className="poster-empty-state">Save an event in Step 1 before adding guests.</p>
      ) : (
        <div className="guests-content">
          <form className="structured-form" onSubmit={handleAddSingle}>
            <div className="field-row three-col">
              <div className="field-group">
                <label htmlFor="guest-name">Guest name *</label>
                <input
                  id="guest-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  disabled={busy}
                  placeholder="Asha Rao"
                />
              </div>
              <div className="field-group">
                <label htmlFor="guest-email">Email</label>
                <input
                  id="guest-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  disabled={busy}
                  placeholder="asha@example.com"
                />
              </div>
              <div className="field-group">
                <label htmlFor="guest-phone">Phone (IN or +code)</label>
                <input
                  id="guest-phone"
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                  disabled={busy}
                  placeholder="9876543210"
                />
              </div>
            </div>
            <div className="field-row three-col">
              <div className="field-group">
                <label htmlFor="guest-group">Group</label>
                <input
                  id="guest-group"
                  type="text"
                  value={form.group}
                  onChange={(e) => setForm((f) => ({ ...f, group: e.target.value }))}
                  disabled={busy}
                  placeholder="Friends, Family"
                />
              </div>
              <div className="field-group">
                <label htmlFor="guest-dietary">Dietary</label>
                <input
                  id="guest-dietary"
                  type="text"
                  value={form.dietary}
                  onChange={(e) => setForm((f) => ({ ...f, dietary: e.target.value }))}
                  disabled={busy}
                  placeholder="Vegetarian"
                />
              </div>
              <div className="field-group">
                <label htmlFor="guest-plusones">Plus-ones (0–20)</label>
                <input
                  id="guest-plusones"
                  type="number"
                  min="0"
                  max="20"
                  value={form.plusOnes}
                  onChange={(e) => setForm((f) => ({ ...f, plusOnes: e.target.value }))}
                  disabled={busy}
                />
              </div>
            </div>
            <div className="poster-actions">
              <button className="poster-primary-button inline-cta" type="submit" disabled={busy}>
                {busy ? <LoaderCircle className="spinning" size={14} /> : <Plus size={14} />} Add guest
              </button>
              <label className="poster-action upload-label" htmlFor="guest-file-upload">
                <Upload size={14} aria-hidden="true" /> Import CSV / vCard
                <input
                  id="guest-file-upload"
                  type="file"
                  accept=".csv,.vcf"
                  className="sr-only"
                  onChange={handleFileUpload}
                  disabled={busy}
                />
              </label>
            </div>
          </form>

          <div className="paste-box">
            <label htmlFor="guest-paste">Paste guest list (one per line: Name, email, phone, group, dietary)</label>
            <textarea
              id="guest-paste"
              rows={3}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              disabled={busy}
              placeholder="Asha, asha@example.com, 9876543210, Friends, Vegetarian"
            />
            <button
              className="poster-action"
              type="button"
              onClick={handlePasteImport}
              disabled={busy || !pasteText.trim()}
            >
              Add pasted guests
            </button>
          </div>

          {warnings.length > 0 && (
            <div className="warning-banner" role="status">
              {warnings.map((item, idx) => (
                <p key={idx}><AlertTriangle size={13} aria-hidden="true" /> {item}</p>
              ))}
            </div>
          )}

          {error && <div className="error-message" role="alert">{error}</div>}

          {guests.length === 0 ? (
            <p className="poster-empty-state">No guests added yet. Add yourself and a few guests to test invitations and RSVPs.</p>
          ) : (
            <div className="table-wrap">
              <table className="guest-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email / Phone</th>
                    <th>Group</th>
                    <th>Dietary</th>
                    <th>+1s</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {guests.map((guest) => {
                    const isEditing = editingId === guest.id;
                    return (
                      <tr key={guest.id}>
                        <td>
                          {isEditing ? (
                            <input
                              aria-label="Edit guest name"
                              value={editDraft.name}
                              onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
                            />
                          ) : guest.name}
                        </td>
                        <td>
                          {isEditing ? (
                            <div className="inline-edit-stack">
                              <input
                                aria-label="Edit guest email"
                                value={editDraft.email}
                                onChange={(e) => setEditDraft((d) => ({ ...d, email: e.target.value }))}
                                placeholder="Email"
                              />
                              <input
                                aria-label="Edit guest phone"
                                value={editDraft.phone}
                                onChange={(e) => setEditDraft((d) => ({ ...d, phone: e.target.value }))}
                                placeholder="Phone"
                              />
                            </div>
                          ) : (
                            <span>{[guest.email, guest.phone].filter(Boolean).join(' · ') || '—'}</span>
                          )}
                        </td>
                        <td>
                          {isEditing ? (
                            <input
                              aria-label="Edit guest group"
                              value={editDraft.group}
                              onChange={(e) => setEditDraft((d) => ({ ...d, group: e.target.value }))}
                            />
                          ) : (guest.group || '—')}
                        </td>
                        <td>
                          {isEditing ? (
                            <input
                              aria-label="Edit guest dietary"
                              value={editDraft.dietary}
                              onChange={(e) => setEditDraft((d) => ({ ...d, dietary: e.target.value }))}
                            />
                          ) : (guest.dietary || '—')}
                        </td>
                        <td>
                          {isEditing ? (
                            <input
                              aria-label="Edit plus ones"
                              type="number"
                              min="0"
                              max="20"
                              value={editDraft.plusOnes}
                              onChange={(e) => setEditDraft((d) => ({ ...d, plusOnes: e.target.value }))}
                            />
                          ) : (guest.plusOnes || 0)}
                        </td>
                        <td><span className="agent-label">{guest.invitationStatus || 'queued'}</span></td>
                        <td>
                          <div className="table-actions">
                            {isEditing ? (
                              <>
                                <button className="poster-action" type="button" onClick={() => saveEdit(guest.id)} disabled={busy}>
                                  <Check size={13} /> Save
                                </button>
                                <button className="poster-action" type="button" onClick={() => setEditingId('')} disabled={busy}>
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <>
                                <button className="poster-action" type="button" onClick={() => startEdit(guest)} disabled={busy} aria-label={`Edit ${guest.name}`}>
                                  <Edit3 size={13} />
                                </button>
                                <button className="poster-action" type="button" onClick={() => handleDelete(guest.id)} disabled={busy} aria-label={`Delete ${guest.name}`}>
                                  <Trash2 size={13} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
