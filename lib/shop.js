/**
 * The shop.
 *
 * Everything about what a basket costs lives here, and nothing about it lives
 * in the browser. The page shows prices so a customer can decide; the server
 * works them out again from the product ids alone before a card is charged.
 * That is not belt and braces — it is the only arrangement in which a
 * customer cannot edit a price in devtools and pay it.
 *
 * Money is in whole pounds throughout, as it is everywhere else in this app,
 * and is converted to pence once, at the Stripe boundary.
 */
import { stockFor, isSellable } from './seed.js';

export { stockFor, isSellable };

/** Nobody needs ninety brushes, and a typo should not become an order. */
export const MAX_QTY = 10;

/**
 * Is the shop open at all?
 *
 * Postage has to be set before anything can be sold, because an order with no
 * postage figure is one she pays to post herself. An unset postage closes the
 * shop in exactly the way an unpriced product hides itself: quietly, and
 * without ever presenting a wrong number to a customer.
 */
export function shopOpen(db) {
  if (!postageOptions(db).length) return false;
  return (db.products || []).some((p) => isSellable(p, db.products));
}

/**
 * The catalogue as a customer may see it.
 *
 * Draft, unpriced and sold-out products are not quietly greyed out — they are
 * absent. A shop whose shelves are mostly "unavailable" reads as a shop that
 * does not work.
 */
export function publicCatalogue(db) {
  const all = db.products || [];
  return all.filter((p) => isSellable(p, all)).map((p) => ({
    id: p.id,
    name: p.name,
    variant: p.variant || '',
    kind: p.kind || 'single',
    price: Number(p.price),
    blurb: p.blurb || '',
    details: Array.isArray(p.details) ? p.details : [],
    images: Array.isArray(p.images) ? p.images : [],
    /*
     * How many may go in a basket — not a stock count to display.
     *
     * The page needs this so the + button can stop at what she can actually
     * post, rather than letting somebody build a basket the checkout will
     * reject. It is capped at MAX_QTY, which does mean a stock level below
     * ten is inferable from this number; that is the honest cost of a basket
     * that cannot overshoot, and it is a hairbrush count, not a secret. What
     * is NOT published is a "3 left" badge: scarcity framing is a nudge
     * dressed up as information, and she is not running that shop.
     */
    maxQty: Math.min(stockFor(p, all), MAX_QTY),
  }));
}

/**
 * The postage choices a customer may actually pick, cheapest first.
 *
 * An option is offered only once it has a price. The explicit null/blank
 * check in front of Number() is doing real work: `Number(null)` is 0, and 0 is
 * a perfectly valid postage price meaning free delivery — so without it an
 * unpriced option silently became a promise to post for nothing.
 *
 * Returns [] for "she has not priced any", which closes the shop.
 */
export function postageOptions(db) {
  const raw = Array.isArray(db?.shop?.postageOptions) ? db.shop.postageOptions : legacyOptions(db);

  return raw
    .map((o) => {
      const price = priceOf(o?.price);
      if (price == null) return null;
      const id = String(o?.id ?? '').trim().slice(0, 40);
      const name = String(o?.name ?? '').trim().slice(0, 60);
      if (!id || !name) return null;
      return { id, name, price, note: String(o?.note ?? '').trim().slice(0, 140) };
    })
    .filter(Boolean)
    .sort((a, b) => a.price - b.price);
}

/** Blank means "not offered". Zero means free. They are not the same thing. */
function priceOf(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const price = Number(raw);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

/*
 * A database written before postage became a choice held one flat figure.
 * Nothing has shipped with that shape, but her Supabase row may carry it, and
 * reading it as a single unnamed option is cheaper than a migration.
 */
function legacyOptions(db) {
  const flat = db?.shop?.postage;
  if (flat === null || flat === undefined || String(flat).trim() === '') return [];
  return [{ id: 'postage', name: db?.shop?.postageLabel || 'UK delivery', price: flat, note: '' }];
}

/**
 * The option a customer asked for, or null if it is not one she offers.
 *
 * Null is deliberately not "fall back to the cheapest". Picking a postage
 * service on somebody's behalf is picking how long they wait for their parcel,
 * and an unrecognised id means the page and the server disagree about what is
 * on sale — which is a thing to stop on, not to paper over.
 */
export function postageChoice(db, id) {
  const wanted = String(id ?? '').trim();
  return postageOptions(db).find((o) => o.id === wanted) || null;
}

/**
 * Price a basket from the product ids alone.
 *
 * Returns `{ ok: false, error }` for anything that cannot be sold as asked,
 * rather than silently dropping a line — somebody who put two brushes in a
 * basket and paid for one would rightly be upset, and so would she.
 */
export function priceBasket(db, rawLines, postageId) {
  const all = db.products || [];
  const offered = postageOptions(db);

  if (!offered.length) {
    return { ok: false, error: 'The shop is not open for orders just now.' };
  }

  const postageOption = postageChoice(db, postageId);
  if (!postageOption) {
    return { ok: false, error: 'Please choose how you would like it posted.' };
  }
  const postage = postageOption.price;

  const lines = [];
  const seen = new Set();

  for (const raw of Array.isArray(rawLines) ? rawLines.slice(0, 20) : []) {
    const id = String(raw?.id ?? '').trim().slice(0, 60);
    const qty = Math.floor(Number(raw?.qty));

    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!Number.isFinite(qty) || qty < 1) continue;

    const product = all.find((p) => p.id === id);
    if (!product || !isSellable(product, all)) {
      return { ok: false, error: 'One of the items in your basket is no longer available.' };
    }

    const available = stockFor(product, all);
    if (qty > Math.min(available, MAX_QTY)) {
      const label = [product.name, product.variant].filter(Boolean).join(' — ');
      return {
        ok: false,
        error: available > 0
          ? `There ${available === 1 ? 'is' : 'are'} only ${available} of ${label} left.`
          : `${label} has just sold out.`,
      };
    }

    lines.push({
      id: product.id,
      name: product.name,
      variant: product.variant || '',
      kind: product.kind || 'single',
      contains: product.kind === 'set' ? [...(product.contains || [])] : undefined,
      unitPrice: Number(product.price),
      qty,
      lineTotal: Number(product.price) * qty,
    });
  }

  if (!lines.length) return { ok: false, error: 'Your basket is empty.' };

  const goods = lines.reduce((sum, l) => sum + l.lineTotal, 0);
  return {
    ok: true,
    lines,
    goods,
    postage,
    // Named, so the alert can tell her which stamp to buy and the receipt can
    // tell the customer what they chose to pay for.
    postageOption: { id: postageOption.id, name: postageOption.name },
    total: goods + postage,
  };
}

/**
 * Take the sold items out of stock.
 *
 * Called once, when the money has actually arrived — not when the basket is
 * created. Holding stock at checkout would be the better shop and the worse
 * trade-off here: an abandoned basket would take a brush off sale for twenty
 * minutes, and she has a few dozen, not a warehouse.
 *
 * A set decrements each brush it contains, which is the whole reason a set's
 * availability is derived rather than counted.
 */
export function decrementStock(db, order) {
  for (const line of order.lines || []) {
    const ids = line.kind === 'set' ? (line.contains || []) : [line.id];
    for (const id of ids) {
      const product = (db.products || []).find((p) => p.id === id);
      if (!product) continue;
      product.stock = Math.max(0, (Number(product.stock) || 0) - line.qty);
      // Sold out stays listed in her dashboard but leaves the shop by itself,
      // because isSellable() counts stock. Nothing to switch off by hand.
    }
  }
}

/**
 * What an order looks like to the person who placed it.
 *
 * NO NAME AND NO ADDRESS.
 *
 * References run ORD-2001, 2002, 2003 — so knowing one is knowing all of
 * them, and this view is reachable by reference alone. It first returned the
 * customer's name and their town and postcode, which made the order endpoint
 * a way to count upwards and harvest a name and a postcode per order. What is
 * left is a receipt: what was bought, what it cost, and whether it is paid
 * for. The address she needs to post it goes to HER, through the alert and
 * the dashboard, neither of which is public.
 */
export function publicOrder(order) {
  if (!order) return null;
  return {
    ref: order.ref,
    status: order.status,
    paymentStatus: order.paymentStatus,
    lines: (order.lines || []).map((l) => ({
      name: l.name,
      variant: l.variant,
      qty: l.qty,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
    })),
    goods: order.goods,
    postage: order.postage,
    postageOption: order.postageOption || null,
    total: order.total,
    createdAt: order.createdAt,
    dispatchedAt: order.dispatchedAt || null,
  };
}
