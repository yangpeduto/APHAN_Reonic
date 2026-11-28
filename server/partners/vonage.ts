import crypto from 'node:crypto';
import { getServerConfig } from '../env.ts';

export type CustomerFollowUpTicket = {
  token: string;
  visitId: string;
  itemId: string;
  itemLabel: string;
  verifyCode: string;
  verified: boolean;
  deliveryMode: 'live-sms-redirected' | 'demo-outbox';
  targetMasked: string;
  createdAt: string;
};

const tickets = new Map<string, CustomerFollowUpTicket>();

/**
 * F4 ("Beim Kunden anfragen" + Vonage 2FA Side Challenge):
 * Sends a follow-up request for a missing checklist item (e.g., HAK photo).
 * Live SMS is ONLY sent when SMS_REDIRECT_TO is explicitly configured (safety net!).
 */
export async function createCustomerMissingItemRequest(params: {
  visitId: string;
  itemId: string;
  itemLabel: string;
}): Promise<CustomerFollowUpTicket> {
  const cfg = getServerConfig();
  const token = crypto.randomBytes(8).toString('hex');
  const verifyCode =
    cfg.vonageKey && cfg.vonageSecret && cfg.smsRedirectTo
      ? String(crypto.randomInt(100000, 999999))
      : '000000';

  let deliveryMode: CustomerFollowUpTicket['deliveryMode'] = 'demo-outbox';
  let targetMasked = 'demo-outbox (Code 000000)';

  if (cfg.vonageKey && cfg.vonageSecret && cfg.smsRedirectTo) {
    const cleanPhone = cfg.smsRedirectTo.replace(/[^\d]/g, '');
    if (/^(49|43|41)\d{6,14}$/.test(cleanPhone)) {
      const text = `[APHAN Reonic Demo] Bitte Foto nachreichen (${params.itemLabel}). 2FA-Code: ${verifyCode}`;
      const res = await fetch('https://rest.nexmo.com/sms/json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        deliveryMode = 'live-sms-redirected';
        targetMasked = `***${cleanPhone.slice(-3)}`;
      }
    }
  }

  const ticket: CustomerFollowUpTicket = {
    token,
    visitId: params.visitId,
    itemId: params.itemId,
    itemLabel: params.itemLabel,
    verifyCode,
    verified: false,
    deliveryMode,
    targetMasked,
    createdAt: new Date().toISOString(),
  };
  tickets.set(token, ticket);
  return ticket;
}

export function verifyCustomerFollowUp2FA(token: string, code: string): CustomerFollowUpTicket {
  const ticket = tickets.get(token);
  if (!ticket) throw new Error('Ungültiges Anfrage-Token.');
  if (ticket.verifyCode !== code.trim()) {
    throw new Error('Ungültiger 2FA-Bestätigungscode.');
  }
  ticket.verified = true;
  return ticket;
}

export async function probeVonageLive(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.vonageKey || !cfg.vonageSecret) {
    return { ok: false, detail: 'No Vonage credentials configured' };
  }
  try {
    const url = `https://rest.nexmo.com/account/get-balance?api_key=${encodeURIComponent(cfg.vonageKey)}&api_secret=${encodeURIComponent(cfg.vonageSecret)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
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
