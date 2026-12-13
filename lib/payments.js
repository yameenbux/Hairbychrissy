/**
 * Payments.
 *
 * Two options are offered to every client, exactly as requested:
 *
 *   CASH — nothing is taken online. The booking is held and the full amount
 *          is paid in the studio on the day.
 *   CARD — a deposit is taken online to secure the slot; the balance is paid
 *          on the day (also by card or cash).
 *
 * With no STRIPE_SECRET_KEY set the card route runs in DEMO mode: a simulated
 * card page inside this app, so the whole flow is clickable without any Stripe
 * account. Set the key and it switches to real Stripe Checkout — no other
 * code changes needed.
 */

export function isLiveStripe() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function publicUrl() {
  return (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
}

/**
 * Create a Stripe Checkout Session with a plain form-encoded POST.
 * Avoids pulling in the Stripe SDK for what is a single API call.
 */
export async function createCheckoutSession(booking, service) {
  const amountPence = Math.round(booking.depositDue * 100);
  const body = new URLSearchParams({
    mode: 'payment',
    'payment_method_types[0]': 'card',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'gbp',
    'line_items[0][price_data][unit_amount]': String(amountPence),
    'line_items[0][price_data][product_data][name]': `Deposit — ${service.name}`,
    'line_items[0][price_data][product_data][description]':
      `${booking.date} at ${booking.start} · Booking ${booking.ref}`,
    client_reference_id: booking.ref,
    'metadata[ref]': booking.ref,
    customer_email: booking.client.email,
    success_url: `${publicUrl()}/confirmed?ref=${booking.ref}`,
    cancel_url: `${publicUrl()}/?cancelled=${booking.ref}`,
  });

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error?.message || `Stripe returned ${res.status}`);
  }
  return { url: json.url, sessionId: json.id };
}

/**
 * Checkout for a shop order.
 *
 * Every basket line becomes a Stripe line item and postage becomes one more,
 * so the breakdown on the card page matches the breakdown on the site. A
 * single "Order ORD-2001 — £64" line would be cheaper to build and would give
 * the customer nothing to check their basket against.
 *
 * The delivery address is collected on the site and passed to Stripe as the
 * customer's details rather than collected again at checkout: she needs the
 * address whether or not the card goes through, and asking twice loses sales.
 */
export async function createOrderCheckoutSession(order) {
  const body = new URLSearchParams({
    mode: 'payment',
    'payment_method_types[0]': 'card',
    client_reference_id: order.ref,
    'metadata[ref]': order.ref,
    'metadata[kind]': 'shop',
    customer_email: order.client.email,
    success_url: `${publicUrl()}/order?ref=${order.ref}`,
    cancel_url: `${publicUrl()}/shop?cancelled=${order.ref}`,
  });

  let i = 0;
  for (const line of order.lines) {
    const label = [line.name, line.variant].filter(Boolean).join(' — ');
    body.set(`line_items[${i}][quantity]`, String(line.qty));
    body.set(`line_items[${i}][price_data][currency]`, 'gbp');
    body.set(`line_items[${i}][price_data][unit_amount]`, String(Math.round(line.unitPrice * 100)));
    body.set(`line_items[${i}][price_data][product_data][name]`, label);
    i += 1;
  }

  if (order.postage > 0) {
    body.set(`line_items[${i}][quantity]`, '1');
    body.set(`line_items[${i}][price_data][currency]`, 'gbp');
    body.set(`line_items[${i}][price_data][unit_amount]`, String(Math.round(order.postage * 100)));
    body.set(`line_items[${i}][price_data][product_data][name]`, order.postageOption?.name || 'Delivery');
  }

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });

  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message || `Stripe returned ${res.status}`);
  return { url: json.url, sessionId: json.id };
}

/**
 * Read a Checkout Session back from Stripe to confirm the deposit really landed.
 *
 * The client is redirected to /confirmed after paying, and that page asks the
 * server to verify — so the booking is confirmed (and Chrissy notified) from
 * Stripe's own answer, never from anything the browser claims.
 *
 * A Stripe webhook is the belt-and-braces version of this, since it fires even
 * if the client closes the tab before the redirect. See README.
 */
export async function retrieveCheckoutSession(sessionId) {
  const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` },
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message || `Stripe returned ${res.status}`);
  return json;
}
