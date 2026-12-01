'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { EXCHANGE_WINDOW_DAYS } from '@/lib/exchange';

interface CatalogProduct {
  id: number;
  name: string;
  price: number;
  image: string | null;
  sizes: { size: string; inStock: boolean }[];
}

interface Quote { credit: number; newTotal: number; excess: number; forfeited: number }

interface Props {
  orderId: number;
  orderKey: string;
  lineItemId: number;
  itemName: string;
  /** What the customer paid for this line — display only; the server works it out again. */
  credit: number;
  billing: { first_name?: string; last_name?: string; email?: string; phone?: string };
  onClose: () => void;
  /** Called once the exchange order exists, so the page can lock the old order's button. */
  onDone: (exchangeOrderId: number) => void;
}

type RazorpayCtor = new (o: Record<string, unknown>) => { open: () => void };

const FONT = 'var(--font-inter)';
const SMALL = 'clamp(10px, 2.6vw, 12px)';
const money = (n: number) => `₹ ${n.toFixed(2).replace(/\.00$/, '')}`;

function loadRazorpayScript(): Promise<boolean> {
  return new Promise(resolve => {
    if ((window as unknown as { Razorpay?: RazorpayCtor }).Razorpay) { resolve(true); return; }
    const existing = document.getElementById('razorpay-script');
    if (existing) { existing.addEventListener('load', () => resolve(true)); return; }
    const s = document.createElement('script');
    s.id = 'razorpay-script';
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

async function call(action: string, payload: Record<string, unknown>) {
  const res = await fetch('/api/orders/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...payload }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

export default function ExchangePanel({ orderId, orderKey, lineItemId, itemName, credit, billing, onClose, onDone }: Props) {
  const [catalog, setCatalog] = useState<CatalogProduct[] | null>(null);
  const [catalogError, setCatalogError] = useState('');
  // "productId:size" → selected. One of each, matching what the server accepts.
  const [picked, setPicked] = useState<Record<string, { product_id: number; size: string }>>({});
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [doneOrder, setDoneOrder] = useState<number | null>(null);
  const quoteSeq = useRef(0);

  useEffect(() => {
    loadRazorpayScript();
    fetch('/api/orders/exchange/catalog')
      .then(r => r.json())
      .then(d => { if (Array.isArray(d)) setCatalog(d); else setCatalogError('Could not load products.'); })
      .catch(() => setCatalogError('Could not load products.'));
  }, []);

  const items = useMemo(() => Object.values(picked), [picked]);

  // Ask the server for the real numbers whenever the selection changes.
  useEffect(() => {
    if (items.length === 0) { setQuote(null); return; }
    const seq = ++quoteSeq.current;
    setQuoting(true);
    setError('');
    call('quote', { order: orderId, key: orderKey, lineItemId, items }).then(({ ok, data }) => {
      if (seq !== quoteSeq.current) return;
      setQuoting(false);
      if (ok) setQuote(data); else { setQuote(null); setError(data.error ?? 'Could not price this selection.'); }
    });
  }, [items, orderId, orderKey, lineItemId]);

  function toggle(p: CatalogProduct, size: string) {
    const k = `${p.id}:${size}`;
    setPicked(prev => {
      const next = { ...prev };
      if (next[k]) delete next[k]; else next[k] = { product_id: p.id, size };
      return next;
    });
  }

  async function confirm() {
    if (!quote || submitting) return;
    setSubmitting(true);
    setError('');

    // Nothing to pay — straight to the exchange.
    if (quote.excess <= 0) {
      const { ok, data } = await call('complete', { order: orderId, key: orderKey, lineItemId, items });
      setSubmitting(false);
      if (ok) { setDoneOrder(data.orderId); onDone(data.orderId); } else setError(data.error ?? 'Could not complete the exchange.');
      return;
    }

    const start = await call('start', { order: orderId, key: orderKey, lineItemId, items });
    const Razorpay = (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;
    if (!start.ok || !Razorpay) {
      setSubmitting(false);
      setError(start.data.error ?? 'Could not start the payment. Please try again.');
      return;
    }

    new Razorpay({
      key: start.data.key_id,
      amount: start.data.amount,
      currency: start.data.currency,
      name: 'HAM ORGE',
      description: `Exchange balance — order #${orderId}`,
      order_id: start.data.id,
      prefill: {
        name: `${billing.first_name ?? ''} ${billing.last_name ?? ''}`.trim(),
        email: billing.email ?? '',
        contact: billing.phone ?? '',
      },
      theme: { color: '#000000' },
      modal: { ondismiss: () => setSubmitting(false) },
      handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        const { ok, data } = await call('complete', { order: orderId, key: orderKey, lineItemId, items, ...r });
        setSubmitting(false);
        if (ok) { setDoneOrder(data.orderId); onDone(data.orderId); } else setError(data.error ?? 'Could not complete the exchange.');
      },
    }).open();
  }

  const label: React.CSSProperties = { fontFamily: FONT, fontSize: SMALL, letterSpacing: '0.10em', color: '#000' };

  return (
    <>
      <div onClick={submitting ? undefined : onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 300 }} />
      <div style={{ position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(720px, 100%)', zIndex: 301, background: '#fff', display: 'flex', flexDirection: 'column' }}>
        <button
          onClick={onClose}
          disabled={submitting}
          aria-label="Close"
          style={{ position: 'absolute', top: 16, right: 20, background: 'none', border: 'none', cursor: 'pointer', fontFamily: FONT, fontSize: 22, color: '#000', lineHeight: 1, padding: 0 }}
        >×</button>

        {doneOrder !== null ? (
          <div style={{ padding: '80px 6%', textAlign: 'center' }}>
            <p style={{ ...label, fontWeight: 700, marginBottom: 14 }}>EXCHANGE CONFIRMED</p>
            <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#555', marginBottom: 8 }}>New order #{doneOrder}</p>
            <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#555', lineHeight: 1.7, maxWidth: 420, margin: '0 auto 28px' }}>
              We’ll contact you to arrange pickup of your original item from your delivery address.
              Your new item is reserved and will be dispatched once we receive it.
            </p>
            <button onClick={onClose} style={{ height: 48, padding: '0 32px', border: '1px solid #000', background: '#fff', ...label, letterSpacing: '0.14em', cursor: 'pointer' }}>DONE</button>
          </div>
        ) : (
          <>
            <div style={{ padding: '28px 6% 16px', borderBottom: '1px solid #eee' }}>
              <p style={{ ...label, fontWeight: 700, marginBottom: 10 }}>EXCHANGE</p>
              <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#555', lineHeight: 1.6 }}>
                Returning <strong style={{ fontWeight: 600, color: '#000' }}>{itemName}</strong> — you paid {money(credit)}, which counts towards anything below.
                Pay only the difference if your new choice costs more. Free exchange within {EXCHANGE_WINDOW_DAYS} days, one time only.
              </p>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '20px 6%' }}>
              {catalogError && <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#c00' }}>{catalogError}</p>}
              {!catalog && !catalogError && <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#888' }}>Loading products…</p>}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '24px 16px' }}>
                {catalog?.map(p => (
                  <div key={p.id}>
                    <div style={{ position: 'relative', width: '100%', aspectRatio: '3 / 4', background: '#f0ede8', overflow: 'hidden', marginBottom: 10 }}>
                      {p.image && <Image src={p.image} alt={p.name} fill style={{ objectFit: 'cover' }} sizes="(max-width: 720px) 45vw, 330px" />}
                    </div>
                    <p style={{ fontFamily: FONT, fontSize: SMALL, letterSpacing: '0.04em', color: '#000', marginBottom: 4 }}>{p.name}</p>
                    <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#555', marginBottom: 10 }}>{money(p.price)}</p>
                    {p.sizes.length > 0 ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {p.sizes.map(s => {
                          const on = !!picked[`${p.id}:${s.size}`];
                          return (
                            <button
                              key={s.size}
                              onClick={() => s.inStock && toggle(p, s.size)}
                              disabled={!s.inStock}
                              aria-pressed={on}
                              style={{
                                minWidth: 38, height: 32, padding: '0 8px', fontFamily: FONT, fontSize: SMALL,
                                border: '1px solid', borderColor: s.inStock ? '#000' : '#ddd',
                                background: on ? '#000' : '#fff', color: on ? '#fff' : s.inStock ? '#000' : '#bbb',
                                textDecoration: s.inStock ? 'none' : 'line-through', cursor: s.inStock ? 'pointer' : 'not-allowed',
                              }}
                            >{s.size}</button>
                          );
                        })}
                      </div>
                    ) : (
                      <button
                        onClick={() => toggle(p, '')}
                        aria-pressed={!!picked[`${p.id}:`]}
                        style={{ height: 32, padding: '0 14px', fontFamily: FONT, fontSize: SMALL, border: '1px solid #000', background: picked[`${p.id}:`] ? '#000' : '#fff', color: picked[`${p.id}:`] ? '#fff' : '#000', cursor: 'pointer' }}
                      >{picked[`${p.id}:`] ? 'SELECTED' : 'SELECT'}</button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div style={{ borderTop: '1px solid #000', padding: '16px 6% 20px', background: '#fff' }}>
              {error && <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#c00', marginBottom: 10 }}>{error}</p>}
              {items.length === 0 ? (
                <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#888', marginBottom: 12 }}>Choose the item and size you want instead.</p>
              ) : quote ? (
                <div style={{ fontFamily: FONT, fontSize: SMALL, color: '#000', marginBottom: 12, lineHeight: 1.9 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>New item{items.length > 1 ? 's' : ''} ({items.length})</span><span>{money(quote.newTotal)}</span></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Credit for returned item</span><span>− {money(quote.credit)}</span></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, letterSpacing: '0.06em' }}><span>YOU PAY</span><span>{money(quote.excess)}</span></div>
                  {quote.forfeited > 0 && (
                    <p style={{ color: '#888', marginTop: 4 }}>Your new choice costs {money(quote.forfeited)} less than your credit. The difference isn’t refunded — add another item to use it.</p>
                  )}
                </div>
              ) : (
                <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#888', marginBottom: 12 }}>{quoting ? 'Calculating…' : ''}</p>
              )}
              <button
                onClick={confirm}
                disabled={!quote || quoting || submitting}
                style={{ width: '100%', height: 48, border: '1px solid #000', background: quote && !quoting ? '#000' : '#fff', color: quote && !quoting ? '#fff' : '#bbb', fontFamily: FONT, fontSize: SMALL, letterSpacing: '0.14em', cursor: quote && !quoting && !submitting ? 'pointer' : 'not-allowed' }}
              >
                {submitting ? 'PLEASE WAIT...' : quote && quote.excess > 0 ? `PAY ${money(quote.excess)} & CONFIRM EXCHANGE` : 'CONFIRM EXCHANGE'}
              </button>
              <p style={{ fontFamily: FONT, fontSize: SMALL, color: '#888', marginTop: 10, lineHeight: 1.6 }}>
                Your new item is dispatched after we receive the original. Pickup is from your delivery address.
              </p>
            </div>
          </>
        )}
      </div>
    </>
  );
}
