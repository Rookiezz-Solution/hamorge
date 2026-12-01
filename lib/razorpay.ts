import Razorpay from 'razorpay';

// Built on first use, not at module load — the constructor throws when key_id is missing,
// and Next evaluates route modules while collecting page data during `next build`.
let client: Razorpay | null = null;

export function getRazorpay(): Razorpay {
  if (!client) {
    client = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID!,
      key_secret: process.env.RAZORPAY_KEY_SECRET!,
    });
  }
  return client;
}
