import crypto from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';

/**
 * A signed login cookie, so the server — not the browser — says who is logged in.
 * Until now "logged in" lived only in localStorage, which any visitor can edit, so
 * endpoints had no way to tell a real customer from someone typing in their email.
 *
 * Signed with an HMAC derived from a server-only secret (the WooCommerce consumer
 * secret), so no extra setting is needed. Rotating that secret logs everyone out.
 */

export const SESSION_COOKIE = 'hamorge_session';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export interface Session {
  id: number | null;
  email: string;
}

function signingKey(): Buffer {
  const secret = process.env.WC_CONSUMER_SECRET;
  if (!secret) throw new Error('Session signing secret is not configured.');
  return crypto.createHmac('sha256', secret).update('hamorge-session-v1').digest();
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', signingKey()).update(payload).digest('base64url');
}

function createToken(session: Session): string {
  const payload = Buffer.from(JSON.stringify({ ...session, exp: Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function readSession(req: NextRequest): Session | null {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token || !token.includes('.')) return null;
  const [payload, signature] = token.split('.');

  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof data.email !== 'string' || !data.email || typeof data.exp !== 'number' || data.exp < Date.now() / 1000) return null;
    return { id: typeof data.id === 'number' ? data.id : null, email: data.email };
  } catch {
    return null;
  }
}

export function setSessionCookie(res: NextResponse, session: Session): void {
  res.cookies.set(SESSION_COOKIE, createToken(session), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE, '', { httpOnly: true, path: '/', maxAge: 0 });
}
