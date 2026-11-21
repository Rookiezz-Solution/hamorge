import crypto from 'crypto';

const WC_API = process.env.NEXT_PUBLIC_WC_API_URL!;
const CK = process.env.WC_CONSUMER_KEY!;
const CS = process.env.WC_CONSUMER_SECRET!;

export function wcAuthHeader() {
  const token = Buffer.from(`${CK}:${CS}`).toString('base64');
  return { Authorization: `Basic ${token}`, 'Content-Type': 'application/json' };
}

export interface WCOrderBase {
  id: number;
  status: string;
  order_key: string;
  [field: string]: unknown;
}

function keyMatches(actual: string, provided: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Loads an order only if the caller holds its WooCommerce order key (the unguessable
 * `wc_order_…` secret). An order number alone proves nothing. A wrong key and a missing
 * order are indistinguishable to the caller, so neither is revealed.
 */
export async function loadOrderWithKey<T extends WCOrderBase = WCOrderBase>(
  id: string | null | undefined,
  key: string | null | undefined,
): Promise<T | null> {
  if (!id || !/^\d+$/.test(id) || !key) return null;
  const res = await fetch(`${WC_API}/orders/${id}`, { headers: wcAuthHeader(), cache: 'no-store' });
  if (!res.ok) return null;
  const order = (await res.json()) as T;
  if (!order?.order_key || !keyMatches(order.order_key, key)) return null;
  return order;
}
