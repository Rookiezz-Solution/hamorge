import { NextRequest, NextResponse } from 'next/server';
import { loadOrderWithKey, wcAuthHeader } from '@/lib/order-access';

const WC_API = process.env.NEXT_PUBLIC_WC_API_URL!;

// A return REQUEST for a delivered order. It records the request for staff and leaves the
// order status alone — the old version flipped the order to "refunded" on the customer's
// say-so, which is not a refund and let anyone mark any order refunded.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const order = await loadOrderWithKey(String(body?.order ?? ''), String(body?.key ?? ''));
  if (!order) return NextResponse.json({ error: 'Order not found.' }, { status: 404 });

  if (order.status !== 'completed') {
    return NextResponse.json({ error: 'Returns can only be requested for delivered orders.' }, { status: 409 });
  }

  const reason = String(body?.reason ?? '').trim().slice(0, 200);
  const note = String(body?.note ?? '').trim().slice(0, 500);
  if (!reason) return NextResponse.json({ error: 'Please choose a reason.' }, { status: 400 });

  const text = `RETURN REQUESTED by the customer. Reason: ${reason}.${note ? ` Note: ${note}` : ''}`;
  const noteRes = await fetch(`${WC_API}/orders/${order.id}/notes`, {
    method: 'POST',
    headers: wcAuthHeader(),
    body: JSON.stringify({ note: text, customer_note: false }),
  });
  if (!noteRes.ok) return NextResponse.json({ error: 'Could not record the request. Please contact us.' }, { status: 502 });

  await fetch(`${WC_API}/orders/${order.id}`, {
    method: 'PUT',
    headers: wcAuthHeader(),
    body: JSON.stringify({ meta_data: [{ key: 'return_requested', value: reason }] }),
  }).catch(() => { /* the note above is the record staff act on */ });

  return NextResponse.json({ ok: true });
}
