import crypto from 'node:crypto';
import { getServerConfig } from '../env.ts';

export type CustomerFollowUpTicket = {
  token: string;
  visitId: string;
  itemId: string;
  itemLabel: string;
  verifyCode: string;
  verified: boolean;
  completed?: boolean;
  deliveryMode: 'live-sms-redirected' | 'demo-outbox';
  targetMasked: string;
  createdAt: string;
  attempts?: number;
};

/** User-facing follow-up errors (mapped to HTTP 400 by the server). */
export class FollowUpError extends Error {
  override name = 'FollowUpError';
}

const TICKET_TTL_MS = 15 * 60_000;
const QUOTA_WINDOW_MS = 60 * 60_000;
const MAX_VERIFY_ATTEMPTS = 5;
export const MAX_REQUESTS_PER_VISIT = 3;
/** Per-recipient hourly cap (keyed by HMAC-SHA-256 hash) so rotating visitId cannot spam one recipient. */
export const MAX_REQUESTS_PER_RECIPIENT = 5;
/** Per-session hourly cap so rotating visitId cannot exhaust follow-up tickets or SMS quotas from one session. */
export const MAX_REQUESTS_PER_SESSION = 6;
const MAX_TICKETS = 1000;
const MAX_QUOTA_COUNTERS = 2000;
/** Global cap on real SMS per hour — independent of the caller-chosen visitId and session. */
export const MAX_LIVE_SMS_PER_HOUR = 10;

type QuotaCounter = { count: number; resetAt: number };

const recipientHashSecret = crypto.randomBytes(32);
const requestsPerVisit = new Map<string, QuotaCounter>();
const requestsPerRecipient = new Map<string, QuotaCounter>();
const requestsPerSession = new Map<string, QuotaCounter>();
const tickets = new Map<string, CustomerFollowUpTicket>();
let liveSmsWindow: QuotaCounter = { count: 0, resetAt: 0 };

/** Privacy-preserving HMAC-SHA-256 hash of a normalized recipient target (never stored in plaintext). */
export function hashRecipientTarget(target: string): string {
  return crypto
    .createHmac('sha256', recipientHashSecret)
    .update(target.trim().toLowerCase())
    .digest('hex');
}

function pruneCounterMap(map: Map<string, QuotaCounter>, now: number): void {
  if (map.size < MAX_QUOTA_COUNTERS) return;
  for (const [k, v] of map) {
    if (v.resetAt <= now) map.delete(k);
  }
  if (map.size >= MAX_QUOTA_COUNTERS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function activeCount(map: Map<string, QuotaCounter>, key: string, now: number): number {
  const entry = map.get(key);
  return entry && entry.resetAt > now ? entry.count : 0;
}

function incrementCounter(map: Map<string, QuotaCounter>, key: string, now: number): void {
  const entry = map.get(key);
  if (entry && entry.resetAt > now) {
    entry.count += 1;
    return;
  }
  pruneCounterMap(map, now);
  map.set(key, { count: 1, resetAt: now + QUOTA_WINDOW_MS });
}

function sweepState(now = Date.now()): void {
  for (const [tok, t] of tickets) {
    if (now - Date.parse(t.createdAt) > TICKET_TTL_MS || t.completed) {
      tickets.delete(tok);
    }
  }
  pruneCounterMap(requestsPerVisit, now);
  pruneCounterMap(requestsPerRecipient, now);
  pruneCounterMap(requestsPerSession, now);
}

/**
 * F4 ("Beim Kunden anfragen" + Vonage 2FA Side Challenge):
 * Sends a follow-up request for a missing checklist item (e.g., HAK photo).
 * Live SMS is ONLY sent when SMS_REDIRECT_TO is explicitly configured (safety net!).
 * Enforces four independent quotas before issuing a ticket: per-visit, per-hashed-recipient,
 * per-authenticated-session, and global live-SMS hourly ceiling so caller-chosen visitIds
 * cannot bypass follow-up limits.
 */
export async function createCustomerMissingItemRequest(params: {
  visitId: string;
  itemId: string;
  itemLabel: string;
  sessionId?: string;
}): Promise<CustomerFollowUpTicket> {
  const now = Date.now();
  sweepState(now);
  // Live tickets are never evicted to make room: a flood of new requests must not invalidate
  // a homeowner's pending 2FA code. Instead new requests wait until old ones expire.
  if (tickets.size >= MAX_TICKETS) {
    throw new FollowUpError('Zu viele offene Kundenanfragen. Bitte später erneut versuchen.');
  }

  const cfg = getServerConfig();
  const safeVisitId = params.visitId.trim().slice(0, 120) || 'visit-demo';
  const safeItemId = params.itemId.trim().slice(0, 120);
  const safeLabel = params.itemLabel
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 120);
  const safeSessionId = params.sessionId?.trim().slice(0, 120) || 'default-session';

  const cleanPhone = cfg.smsRedirectTo ? cfg.smsRedirectTo.replace(/[^\d]/g, '') : '';
  const recipientHash = hashRecipientTarget(cleanPhone ? `phone:${cleanPhone}` : 'demo-outbox');

  // Validate ALL quotas before mutating any counter.
  if (activeCount(requestsPerVisit, safeVisitId, now) >= MAX_REQUESTS_PER_VISIT) {
    throw new FollowUpError(
      `Für diesen Besuch wurden schon ${MAX_REQUESTS_PER_VISIT} Anfragen gesendet.`,
    );
  }
  if (activeCount(requestsPerRecipient, recipientHash, now) >= MAX_REQUESTS_PER_RECIPIENT) {
    throw new FollowUpError(
      'Für diese Empfängernummer ist das Stunden-Kontingent erschöpft. Bitte später erneut senden.',
    );
  }
  if (activeCount(requestsPerSession, safeSessionId, now) >= MAX_REQUESTS_PER_SESSION) {
    throw new FollowUpError(
      'Das Anfrage-Kontingent für diese Sitzung ist erschöpft. Bitte später erneut senden.',
    );
  }

  if (liveSmsWindow.resetAt <= now) liveSmsWindow = { count: 0, resetAt: now + QUOTA_WINDOW_MS };
  const liveSmsConfigured = Boolean(cfg.vonageKey && cfg.vonageSecret && cfg.smsRedirectTo);
  if (liveSmsConfigured && liveSmsWindow.count >= MAX_LIVE_SMS_PER_HOUR) {
    throw new FollowUpError(
      'SMS-Kontingent für diese Stunde erschöpft. Bitte später erneut senden.',
    );
  }

  incrementCounter(requestsPerVisit, safeVisitId, now);
  incrementCounter(requestsPerRecipient, recipientHash, now);
  incrementCounter(requestsPerSession, safeSessionId, now);

  const token = crypto.randomBytes(16).toString('hex');
  let verifyCode = '000000';
  let deliveryMode: CustomerFollowUpTicket['deliveryMode'] = 'demo-outbox';
  let targetMasked = 'demo-outbox (Code 000000)';

  if (liveSmsConfigured && cleanPhone) {
    if (/^(49|43|41)\d{6,14}$/.test(cleanPhone)) {
      liveSmsWindow.count += 1;
      const candidateCode = String(crypto.randomInt(100000, 1_000_000));
      const text = `[APHAN Reonic Demo] Bitte Foto nachreichen (${safeLabel}). 2FA-Code: ${candidateCode}`;
      const res = await fetch('https://rest.nexmo.com/sms/json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          api_key: cfg.vonageKey,
          api_secret: cfg.vonageSecret,
          from: 'APHANReonic',
          to: cleanPhone,
          text,
        }),
      }).catch(() => null);

      if (res?.ok) {
        verifyCode = candidateCode;
        deliveryMode = 'live-sms-redirected';
        targetMasked = `***${cleanPhone.slice(-3)}`;
      }
    }
  }

  const ticket: CustomerFollowUpTicket = {
    token,
    visitId: safeVisitId,
    itemId: safeItemId,
    itemLabel: safeLabel,
    verifyCode,
    verified: false,
    deliveryMode,
    targetMasked,
    createdAt: new Date(now).toISOString(),
  };
  tickets.set(token, ticket);
  return ticket;
}

/** Test helper: clears tickets, per-visit/recipient/session counters and the live SMS budget. */
export function resetFollowUpState(): void {
  tickets.clear();
  requestsPerVisit.clear();
  requestsPerRecipient.clear();
  requestsPerSession.clear();
  liveSmsWindow = { count: 0, resetAt: 0 };
}

export function verifyCustomerFollowUp2FA(token: string, code: string): CustomerFollowUpTicket {
  const now = Date.now();
  const ticket = tickets.get(token);
  if (!ticket) throw new FollowUpError('Ungültiges oder abgelaufenes Anfrage-Token.');
  if (now - Date.parse(ticket.createdAt) > TICKET_TTL_MS) {
    tickets.delete(token);
    throw new FollowUpError('Code abgelaufen. Bitte neue Anfrage senden.');
  }
  if (ticket.verified) throw new FollowUpError('Code wurde bereits verwendet.');
  ticket.attempts = (ticket.attempts ?? 0) + 1;
  const given = Buffer.from(code.trim().padEnd(6).slice(0, 12));
  const expected = Buffer.from(ticket.verifyCode.padEnd(6).slice(0, 12));
  const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (!ok) {
    if (ticket.attempts >= MAX_VERIFY_ATTEMPTS) tickets.delete(token);
    throw new FollowUpError('Ungültiger 2FA-Bestätigungscode.');
  }
  ticket.verified = true;
  return ticket;
}

export function completeCustomerPhotoUpload(token: string): CustomerFollowUpTicket {
  const now = Date.now();
  const ticket = tickets.get(token);
  if (!ticket || now - Date.parse(ticket.createdAt) > TICKET_TTL_MS) {
    tickets.delete(token);
    throw new FollowUpError('Ungültiges oder abgelaufenes Anfrage-Token.');
  }
  if (!ticket.verified) {
    throw new FollowUpError('Bitte zuerst den 2FA-Bestätigungscode verifizieren.');
  }
  if (ticket.completed) {
    throw new FollowUpError('Nachreichung wurde bereits abgeschlossen.');
  }
  ticket.completed = true;
  tickets.delete(token);
  return ticket;
}

export async function probeVonageLive(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.vonageKey || !cfg.vonageSecret) {
    return { ok: false, detail: 'No Vonage credentials configured' };
  }
  try {
    const auth = Buffer.from(`${cfg.vonageKey}:${cfg.vonageSecret}`).toString('base64');
    const res = await fetch('https://rest.nexmo.com/account/get-balance', {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const data = (await res.json()) as { value?: number };
    return {
      ok: true,
      detail: `Live (balance €${Number(data.value ?? 0).toFixed(2)}, SMS redirect: ${cfg.smsRedirectTo ? 'set' : 'demo-safe'})`,
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}
