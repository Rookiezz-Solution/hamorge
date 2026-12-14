import { NextRequest, NextResponse } from 'next/server';
import { loadOrderWithKey, wcAuthHeader, WCOrderBase } from '@/lib/order-access';

const WC_API = process.env.NEXT_PUBLIC_WC_API_URL!;

interface WCOrder extends WCOrderBase {
  meta_data: { key: string; value: unknown }[];
}

// A return REQUEST for a delivered order. It does not refund anything — it moves the order
// to the visible "Return requested" status (see docs/wordpress-return-requests-snippet.php,
// which also emails the shop and the customer) and leaves a note for staff. The old version
// flipped the order to "refunded" on the customer's say-so, which let anyone mark any order
// refunded; the version before this one only left a private note, which nobody saw.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const order = await loadOrderWithKey<WCOrder>(String(body?.order ?? ''), String(body?.key ?? ''));
  if (!order) return NextResponse.json({ error: 'Order not found.' }, { status: 404 });

  // Pressing the button twice must not create a second request, note or email.
  if (order.status === 'return-requested' || order.meta_data.some(m => m.key === 'return_requested')) {
    return NextResponse.json({ ok: true, already: true });
  }

  if (order.status !== 'completed') {
    return NextResponse.json({ error: 'Returns can only be requested for delivered orders.' }, { status: 409 });
  }

  const reason = String(body?.reason ?? '').trim().slice(0, 200);
  const note = String(body?.note ?? '').trim().slice(0, 500);
  if (!reason) return NextResponse.json({ error: 'Please choose a reason.' }, { status: 400 });

  const text = `RETURN REQUESTED by the customer. Reason: ${reason}.${note ? ` Note: ${note}` : ''} ` +
    'ACTION: arrange pickup from the delivery address (Shiprocket reverse pickup); refund through Razorpay once the item is received.';
  const noteRes = await fetch(`${WC_API}/orders/${order.id}/notes`, {
    method: 'POST',
    headers: wcAuthHeader(),
    body: JSON.stringify({ note: text, customer_note: false }),
  });
  if (!noteRes.ok) return NextResponse.json({ error: 'Could not record the request. Please contact us.' }, { status: 502 });

  const meta = [
    { key: 'return_requested', value: reason },
    { key: 'return_previous_status', value: order.status },
  ];
  // Try the visible status first. If the WordPress snippet that defines it isn't active,
  // WooCommerce rejects the unknown status — fall back to recording just the details, so
  // the request is never lost.
  let put = await fetch(`${WC_API}/orders/${order.id}`, {
    method: 'PUT',
    headers: wcAuthHeader(),
    body: JSON.stringify({ status: 'return-requested', meta_data: meta }),
  }).catch(() => null);
  if (!put?.ok) {
    put = await fetch(`${WC_API}/orders/${order.id}`, {
      method: 'PUT',
      headers: wcAuthHeader(),
      body: JSON.stringify({ meta_data: meta }),
    }).catch(() => null);
  }

  return NextResponse.json({ ok: true });
}
