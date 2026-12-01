// Shared exchange rules — used by the server (which enforces them) and the orders page
// (which only uses them to decide whether to show the Exchange button).

export const EXCHANGE_WINDOW_DAYS = 15;

interface Meta { key: string; value: unknown }

export interface ExchangeCheckInput {
  status: string;
  date_created_gmt?: string | null;
  date_completed_gmt?: string | null;
  meta_data?: Meta[];
}

export type ExchangeState =
  | { eligible: true }
  | { eligible: false; reason: 'not-delivered' | 'expired' | 'used' | 'is-exchange' | 'return-requested'; exchangeOrderId?: number };

function meta(order: ExchangeCheckInput, key: string): string {
  const found = order.meta_data?.find(m => m.key === key);
  return found?.value == null ? '' : String(found.value);
}

function gmt(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value.endsWith('Z') ? value : `${value}Z`);
  return Number.isNaN(t) ? null : t;
}

/**
 * An order can be exchanged once, within 15 days of delivery. An exchange order itself
 * can't be exchanged again, and an order with a return already requested can't be
 * exchanged (the customer would otherwise be paid twice for one item).
 */
export function exchangeState(order: ExchangeCheckInput, now = Date.now()): ExchangeState {
  if (meta(order, 'exchange_of')) return { eligible: false, reason: 'is-exchange' };
  const used = meta(order, 'exchange_order_id');
  if (used) return { eligible: false, reason: 'used', exchangeOrderId: Number(used) || undefined };
  if (meta(order, 'return_requested')) return { eligible: false, reason: 'return-requested' };
  if (order.status !== 'completed') return { eligible: false, reason: 'not-delivered' };

  const deliveredAt = gmt(order.date_completed_gmt) ?? gmt(order.date_created_gmt);
  if (deliveredAt === null || now - deliveredAt > EXCHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000) {
    return { eligible: false, reason: 'expired' };
  }
  return { eligible: true };
}

export const EXCHANGE_BLOCKED_MESSAGE: Record<string, string> = {
  'not-delivered': 'Exchanges are available once your order has been delivered.',
  expired: `The ${EXCHANGE_WINDOW_DAYS}-day exchange window for this order has closed.`,
  used: 'This order has already been exchanged. Exchanges are one time only.',
  'is-exchange': 'This is already an exchange order, so it can’t be exchanged again.',
  'return-requested': 'A return has already been requested for this order.',
};
