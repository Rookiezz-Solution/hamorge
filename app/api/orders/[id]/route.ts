import { NextRequest, NextResponse } from 'next/server';
import { loadOrderWithKey } from '@/lib/order-access';

// Read-only, and only for whoever holds the order's secret key (the checkout hands it to
// the buyer; it is also in the link of their order email). Order numbers are sequential
// and guessable, so a number on its own must never be enough to read — let alone change —
// an order. Changes go through purpose-built routes: /api/orders/cancel, /api/orders/return.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await loadOrderWithKey(id, req.nextUrl.searchParams.get('key'));
  if (!order) return NextResponse.json({ error: 'Order not found.' }, { status: 404 });
  return NextResponse.json(order);
}
