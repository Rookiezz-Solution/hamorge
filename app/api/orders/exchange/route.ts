import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { loadOrderWithKey, wcAuthHeader, WCOrderBase } from '@/lib/order-access';
import { resolveItemPrices, resolveLineItems, InputLineItem } from '@/lib/wc-line-items';
import { exchangeState, EXCHANGE_BLOCKED_MESSAGE } from '@/lib/exchange';
import { getRazorpay } from '@/lib/razorpay';

const WC_API = process.env.NEXT_PUBLIC_WC_API_URL!;

/**
 * Customer exchange. The customer picks new items for a delivered order; the amount they
 * paid for the item being returned is applied as credit, and they pay only the excess.
 *
 *   action "quote"    → numbers only, nothing is created
 *   action "start"    → creates the Razorpay order for the excess (only when there is one)
 *   action "complete" → verifies the payment (if any) and creates the exchange order
 *
 * The exchange order is created ON HOLD so it can't be picked up for shipping: it is
 * released to Processing by staff only after the returned item has arrived.
 *
 * Everything that matters is decided here, never by the browser: the credit comes from
 * what the old order actually charged for that line (after any discount), the new prices
 * come from WooCommerce, and the Razorpay amount is checked against the excess.
 */

const MAX_NEW_ITEMS = 5;

interface WCMeta { key: string; value: unknown }
interface WCLine {
  id: number;
  product_id: number;
  name: string;
  quantity: number;
  total: string;
  total_tax: string;
  meta_data?: WCMeta[];
}
interface WCOrder extends WCOrderBase {
  customer_id: number;
  date_created_gmt: string;
  date_completed_gmt: string | null;
  billing: Record<string, string>;
  shipping: Record<string, string>;
  line_items: WCLine[];
  meta_data: WCMeta[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function sizeOf(line: WCLine): string {
  const m = line.meta_data?.find(x => /^size$/i.test(x.key));
  return m?.value ? String(m.value) : '';
}

class ExchangeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

async function prepare(body: Record<string, unknown>) {
  const order = await loadOrderWithKey<WCOrder>(String(body.order ?? ''), String(body.key ?? ''));
  if (!order) throw new ExchangeError('Order not found.', 404);

  const state = exchangeState(order);
  if (!state.eligible) throw new ExchangeError(EXCHANGE_BLOCKED_MESSAGE[state.reason] ?? 'This order can’t be exchanged.', 409);

  const line = order.line_items.find(l => l.id === Number(body.lineItemId));
  if (!line) throw new ExchangeError('Please choose the item you want to exchange.');

  // What the customer actually paid for this line — after any coupon, tax included.
  const credit = round2(parseFloat(line.total || '0') + parseFloat(line.total_tax || '0'));
  if (!(credit > 0)) throw new ExchangeError('This item can’t be exchanged.', 409);

  const raw = Array.isArray(body.items) ? body.items : [];
  if (raw.length === 0 || raw.length > MAX_NEW_ITEMS) throw new ExchangeError('Please choose the item(s) you want instead.');
  const items: InputLineItem[] = raw.map((r: Record<string, unknown>) => {
    const product_id = Number(r?.product_id);
    if (!Number.isInteger(product_id) || product_id <= 0) throw new ExchangeError('Invalid product.');
    const size = typeof r?.size === 'string' ? r.size.slice(0, 20) : '';
    // One of each — an exchange swaps items, it isn't a way to buy extra stock at the credit price.
    return { product_id, quantity: 1, ...(size ? { size } : {}) };
  });

  let newTotal: number;
  try {
    const prices = await resolveItemPrices(items);
    newTotal = round2(prices.reduce((s, p) => s + p.inclusiveUnitPrice * p.quantity, 0));
  } catch (err) {
    throw new ExchangeError(err instanceof Error ? err.message : 'Could not price the new items.');
  }

  // Under ₹1 over is waived (Razorpay can't charge less than ₹1); otherwise the customer
  // pays exactly the excess. If the new items cost LESS than the credit, the difference
  // is not refunded — the exchange order is simply free.
  //
  // A plain size swap (the same product, one item) is always free. Without this a
  // customer who paid a discounted price would be charged the discount back just for
  // asking for a different size.
  const sizeSwap = items.length === 1 && items[0].product_id === line.product_id;
  if (sizeSwap) {
    return { order, line, credit: newTotal, items, newTotal, excess: 0, appliedCredit: newTotal, forfeited: 0 };
  }

  const raw_excess = round2(newTotal - credit);
  const excess = raw_excess >= 1 ? raw_excess : 0;
  const appliedCredit = excess > 0 ? credit : Math.min(credit, newTotal);

  return { order, line, credit, items, newTotal, excess, appliedCredit, forfeited: round2(Math.max(0, credit - newTotal)) };
}

async function addNote(orderId: number, note: string) {
  await fetch(`${WC_API}/orders/${orderId}/notes`, {
    method: 'POST',
    headers: wcAuthHeader(),
    body: JSON.stringify({ note, customer_note: false }),
  }).catch(() => { /* best effort — the order itself carries the details */ });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Bad request.' }, { status: 400 });

  try {
    const p = await prepare(body);
    const summary = {
      credit: p.credit,
      newTotal: p.newTotal,
      excess: p.excess,
      forfeited: p.forfeited,
    };

    if (body.action === 'quote') return NextResponse.json(summary);

    // ── Razorpay order for the excess ──────────────────────────────
    if (body.action === 'start') {
      if (p.excess <= 0) return NextResponse.json({ error: 'No payment is needed for this exchange.' }, { status: 400 });
      const rp = await getRazorpay().orders.create({
        amount: Math.round(p.excess * 100),
        currency: 'INR',
        receipt: `exch_${p.order.id}`,
        notes: { exchange_of: String(p.order.id), line_item: String(p.line.id) },
      });
      return NextResponse.json({ id: rp.id, amount: rp.amount, currency: rp.currency, key_id: process.env.RAZORPAY_KEY_ID });
    }

    if (body.action !== 'complete') return NextResponse.json({ error: 'Bad request.' }, { status: 400 });

    // ── Verify the payment for the excess ──────────────────────────
    let paymentId = '';
    let razorpayOrderId = '';
    if (p.excess > 0) {
      razorpayOrderId = String(body.razorpay_order_id ?? '');
      paymentId = String(body.razorpay_payment_id ?? '');
      const signature = String(body.razorpay_signature ?? '');
      const expected = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
        .update(`${razorpayOrderId}|${paymentId}`)
        .digest('hex');
      const a = Buffer.from(expected);
      const b = Buffer.from(signature);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return NextResponse.json({ error: 'Payment verification failed.' }, { status: 400 });
      }
      // A valid signature only proves *some* payment happened. Confirm it was for THIS
      // exchange and for the full excess — not a cheap payment replayed against a big one.
      const rpOrder = await getRazorpay().orders.fetch(razorpayOrderId);
      if (
        rpOrder.status !== 'paid' ||
        Number(rpOrder.amount) !== Math.round(p.excess * 100) ||
        rpOrder.receipt !== `exch_${p.order.id}`
      ) {
        return NextResponse.json({ error: 'This payment does not match the exchange. Please contact us.' }, { status: 400 });
      }
    }

    // ── Create the exchange order (on hold) ────────────────────────
    const lines = await resolveLineItems(p.items);
    const returned = `${p.line.name}${sizeOf(p.line) ? ` (${sizeOf(p.line)})` : ''}`;

    const create = await fetch(`${WC_API}/orders`, {
      method: 'POST',
      headers: wcAuthHeader(),
      body: JSON.stringify({
        status: 'on-hold',
        set_paid: false,
        payment_method: p.excess > 0 ? 'razorpay' : 'exchange',
        payment_method_title: p.excess > 0 ? 'Razorpay (exchange balance)' : 'Exchange',
        ...(paymentId ? { transaction_id: paymentId } : {}),
        ...(p.order.customer_id ? { customer_id: p.order.customer_id } : {}),
        billing: p.order.billing,
        shipping: p.order.shipping,
        line_items: lines,
        // The old item's value, shown as a negative line so the order total is exactly
        // the excess. No tax on this line: the new items' tax is already inclusive.
        fee_lines: [{ name: `Exchange credit (order #${p.order.id})`, tax_status: 'none', total: (-p.appliedCredit).toFixed(2) }],
        customer_note: `EXCHANGE of order #${p.order.id}. Dispatch only after the returned item is received.`,
        meta_data: [
          { key: 'exchange_of', value: String(p.order.id) },
          { key: 'exchange_returned_item', value: returned },
          { key: 'exchange_credit', value: p.credit.toFixed(2) },
          ...(razorpayOrderId ? [{ key: '_razorpay_order_id', value: razorpayOrderId }, { key: '_razorpay_payment_id', value: paymentId }] : []),
        ],
      }),
    });
    const created = await create.json().catch(() => null);

    if (!create.ok || !created?.id) {
      // The customer may already have paid — make sure staff can see that.
      if (paymentId) {
        await addNote(p.order.id, `EXCHANGE PAYMENT RECEIVED BUT THE EXCHANGE ORDER COULD NOT BE CREATED. Razorpay payment ${paymentId} (₹${p.excess.toFixed(2)}). Returning: ${returned}. Create the exchange order manually or refund the payment.`);
        return NextResponse.json({ error: `Your payment went through but we couldn’t finish the exchange. Please contact us with payment reference ${paymentId}.` }, { status: 502 });
      }
      return NextResponse.json({ error: 'Could not create the exchange. Please try again.' }, { status: 502 });
    }

    // Lock the old order to one exchange, and leave staff the instructions.
    await fetch(`${WC_API}/orders/${p.order.id}`, {
      method: 'PUT',
      headers: wcAuthHeader(),
      body: JSON.stringify({
        meta_data: [
          { key: 'exchange_order_id', value: String(created.id) },
          { key: 'exchange_item', value: returned },
        ],
      }),
    }).catch(() => { /* surfaced by the note below */ });

    await addNote(
      p.order.id,
      `EXCHANGE REQUESTED by the customer. Returning: ${returned} (credit ₹${p.credit.toFixed(2)}). New order: #${created.id}. ` +
      `ACTION: arrange pickup of the returned item from the delivery address (Shiprocket reverse pickup). When it arrives, restock it and move order #${created.id} from On hold to Processing.`,
    );
    await addNote(
      created.id,
      `EXCHANGE of order #${p.order.id}. Credit applied ₹${p.appliedCredit.toFixed(2)}; customer paid ₹${p.excess.toFixed(2)}${paymentId ? ` (Razorpay ${paymentId})` : ''}.` +
      `${p.forfeited > 0 ? ` New items cost ₹${p.forfeited.toFixed(2)} less than the credit — difference not refunded.` : ''} ` +
      `DO NOT SHIP until the returned item (${returned}) has been received. Then change this order to Processing.`,
    );

    return NextResponse.json({ ok: true, orderId: created.id, ...summary });
  } catch (err) {
    if (err instanceof ExchangeError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
