import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data');

async function readJsonArray(path) {
  try {
    const content = await readFile(path, 'utf8');
    const value = JSON.parse(content);
    if (!Array.isArray(value)) throw new Error(`Expected a JSON array in ${path}.`);
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeJsonAtomic(path, value) {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, path);
}

function storageError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isValidHttpUrl(value) {
  if (!value) return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function createEventStore({
  directory = dataDirectory,
  dataStore = 'json',
  supabaseUrl = process.env.SUPABASE_URL?.trim(),
  supabaseSecretKey = process.env.SUPABASE_SECRET_KEY?.trim(),
  fetchImpl = fetch,
} = {}) {
  const normalizedStore = dataStore === 'file' ? 'json' : dataStore;
  if (!['json', 'supabase'].includes(normalizedStore)) {
    throw new Error('DATA_STORE must be either "json" ("file") or "supabase".');
  }
  const useSupabase = normalizedStore === 'supabase';
  const eventsPath = join(directory, 'events.json');
  const outreachLogPath = join(directory, 'outreach-log.json');
  const inviteLogPath = join(directory, 'invite-log.json');
  const events = new Map();
  let outreachLog = [];
  let inviteLog = [];
  let initialization;
  let writeQueue = Promise.resolve();

  function serializeWrite(action) {
    const operation = writeQueue.then(action);
    writeQueue = operation.catch(() => {});
    return operation;
  }

  async function supabaseRequest(query, { method = 'GET', body, prefer } = {}) {
    if (!supabaseUrl || !supabaseSecretKey) {
      throw storageError(503, 'Supabase storage is selected but SUPABASE_URL or SUPABASE_SECRET_KEY is missing.');
    }

    if (/^sb_/i.test(supabaseUrl)) {
      throw storageError(
        503,
        'SUPABASE_URL appears to hold a Supabase API key instead of your project URL (https://<project-ref>.supabase.co).',
      );
    }

    let root;
    try {
      root = new URL(supabaseUrl);
    } catch {
      throw storageError(503, 'SUPABASE_URL must be a valid Supabase project URL.');
    }
    if (!['https:', 'http:'].includes(root.protocol)) {
      throw storageError(503, 'SUPABASE_URL must use HTTPS.');
    }

    let response;
    try {
      response = await fetchImpl(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/events?${query}`, {
        method,
        headers: {
          apikey: supabaseSecretKey,
          Authorization: `Bearer ${supabaseSecretKey}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(prefer ? { Prefer: prefer } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      throw storageError(503, `Supabase event storage is unavailable: ${error.message}`);
    }

    const payload = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const detail = payload?.message || payload?.error_description || response.statusText || 'Unknown database error';
      const status = response.status === 401 || response.status === 403 ? 503 : 502;
      throw storageError(status, `Supabase event storage rejected the request (${response.status}): ${detail}`);
    }
    return payload;
  }

  async function initialize() {
    if (!initialization) {
      initialization = (async () => {
        await mkdir(directory, { recursive: true });
        const [savedEvents, savedLog, savedInviteLog] = await Promise.all([
          useSupabase ? [] : readJsonArray(eventsPath),
          readJsonArray(outreachLogPath),
          readJsonArray(inviteLogPath),
        ]);
        for (const event of savedEvents) {
          if (!event || typeof event.id !== 'string') throw new Error('Stored event is missing its id.');
          events.set(event.id, event);
        }
        outreachLog = savedLog;
        inviteLog = savedInviteLog;
        if (!useSupabase && savedEvents.length === 0) await writeJsonAtomic(eventsPath, []);
        if (savedLog.length === 0) await writeJsonAtomic(outreachLogPath, []);
        if (savedInviteLog.length === 0) await writeJsonAtomic(inviteLogPath, []);
      })();
    }
    return initialization;
  }

  return {
    mode: normalizedStore,
    isConfigured: !useSupabase || Boolean(isValidHttpUrl(supabaseUrl) && supabaseSecretKey),

    async createEvent(event) {
      await initialize();
      return serializeWrite(async () => {
        if (useSupabase) {
          const query = new URLSearchParams({ select: 'id,data' });
          try {
            await supabaseRequest(query, {
              method: 'POST',
              body: [{ id: event.id, data: event }],
              prefer: 'return=minimal',
            });
          } catch (error) {
            if (error.status === 502 && /23505|duplicate key/i.test(error.message)) {
              throw storageError(409, 'Event id already exists in Supabase.');
            }
            throw error;
          }
          return structuredClone(event);
        }
        if (events.has(event.id)) throw new Error('Event id already exists.');
        events.set(event.id, structuredClone(event));
        try {
          await writeJsonAtomic(eventsPath, [...events.values()]);
        } catch (error) {
          events.delete(event.id);
          throw error;
        }
        return structuredClone(event);
      });
    },

    async getEvent(id) {
      await initialize();
      if (useSupabase) {
        const query = new URLSearchParams({ select: 'data', id: `eq.${id}`, limit: '1' });
        const [row] = await supabaseRequest(query);
        return row?.data ? structuredClone(row.data) : null;
      }
      const event = events.get(id);
      return event ? structuredClone(event) : null;
    },

    async getAllEvents() {
      await initialize();
      if (useSupabase) {
        const allEvents = [];
        for (let offset = 0; ; offset += 1000) {
          const query = new URLSearchParams({
            select: 'data',
            order: 'created_at.asc',
            limit: '1000',
            offset: String(offset),
          });
          const rows = await supabaseRequest(query);
          allEvents.push(...rows.map((row) => row.data));
          if (rows.length < 1000) break;
        }
        return structuredClone(allEvents);
      }
      return structuredClone([...events.values()]);
    },

    async findEventByOutreachId(outreachId) {
      await initialize();
      if (useSupabase) {
        const eventsFromSupabase = await this.getAllEvents();
        return eventsFromSupabase.find((event) =>
          event.outreachRequests?.some((request) => request.id === outreachId),
        ) || null;
      }
      for (const event of events.values()) {
        if (event.outreachRequests?.some((request) => request.id === outreachId)) {
          return structuredClone(event);
        }
      }
      return null;
    },

    async updateEvent(id, update) {
      await initialize();
      return serializeWrite(async () => {
        if (useSupabase) {
          const query = new URLSearchParams({ select: 'id,data', id: `eq.${id}`, limit: '1' });
          const [row] = await supabaseRequest(query);
          if (!row?.data) return null;
          const next = update(structuredClone(row.data));
          const updateQuery = new URLSearchParams({ id: `eq.${id}` });
          const rows = await supabaseRequest(updateQuery, {
            method: 'PATCH',
            body: { data: next, updated_at: new Date().toISOString() },
            prefer: 'return=representation',
          });
          return rows?.[0]?.data ? structuredClone(rows[0].data) : null;
        }
        const current = events.get(id);
        if (!current) return null;
        const previous = structuredClone(current);
        const next = update(structuredClone(current));
        events.set(id, structuredClone(next));
        try {
          await writeJsonAtomic(eventsPath, [...events.values()]);
        } catch (error) {
          events.set(id, previous);
          throw error;
        }
        return structuredClone(next);
      });
    },

    async appendOutreachLog(entry) {
      await initialize();
      return serializeWrite(async () => {
        const next = [...outreachLog, { id: randomUUID(), ...entry }];
        await writeJsonAtomic(outreachLogPath, next);
        outreachLog = next;
        return structuredClone(next[next.length - 1]);
      });
    },

    async getOutreachLog() {
      await initialize();
      return structuredClone(outreachLog);
    },

    async appendInviteLog(entry) {
      await initialize();
      return serializeWrite(async () => {
        const next = [...inviteLog, { id: randomUUID(), ...entry }];
        await writeJsonAtomic(inviteLogPath, next);
        inviteLog = next;
        return structuredClone(next[next.length - 1]);
      });
    },

    async getInviteLog() {
      await initialize();
      return structuredClone(inviteLog);
    },
  };
}

export const eventStore = createEventStore({
  dataStore: process.env.DATA_STORE?.trim().toLowerCase() || 'json',
});
