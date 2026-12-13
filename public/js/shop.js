/**
 * The shop.
 *
 * Two pages' worth of behaviour: the catalogue and basket on shop.html, and
 * the receipt on order.html.
 *
 * NOTHING HERE DECIDES WHAT ANYTHING COSTS. The basket shows a total so
 * somebody can make up their mind, and then sends product ids and quantities
 * to the server, which prices the order again from the catalogue before a
 * card is touched. The number on this page is a quotation; the number on the
 * card is the server's.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const money = (n) => {
  const v = Number(n) || 0;
  if (v === 0) return 'Free';
  return `£${Math.round(v).toLocaleString('en-GB')}`;
};

const label = (p) => [p.name, p.variant].filter(Boolean).join(' — ');

const BASKET_KEY = 'hbc-basket';

/**
 * The basket lives in this browser and nowhere else.
 *
 * Every read and write is wrapped, because localStorage throws rather than
 * returning nothing in a locked-down private window — and a shop that will
 * not render at all because somebody has site data switched off is a worse
 * failure than a basket that forgets itself between visits.
 */
function loadBasket() {
  try {
    const raw = JSON.parse(localStorage.getItem(BASKET_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .map((l) => ({ id: String(l?.id || ''), qty: Math.floor(Number(l?.qty) || 0) }))
      .filter((l) => l.id && l.qty > 0);
  } catch {
    return [];
  }
}

function saveBasket(lines) {
  try {
    localStorage.setItem(BASKET_KEY, JSON.stringify(lines));
  } catch { /* nothing to do, and nothing worth breaking the page for */ }
}

function clearBasket() {
  try {
    localStorage.removeItem(BASKET_KEY);
  } catch { /* as above */ }
}

/* ------------------------------------------------------------- catalogue */

export function createShop({ site, live, api, photos = [] }) {
  const root = document.querySelector('#shopRoot');
  if (!root) return;

  const closed = document.querySelector('#shopClosed');
  const shop = site.shop || {};
  const products = Array.isArray(site.products) ? site.products : [];

  /*
   * Open means: she has priced at least one way of posting it, and at least
   * one priced, in-stock product is switched on. `live` is in here too, because the
   * published snapshot can describe an open shop that no API is listening
   * behind, and a basket you cannot check out of is worse than a holding page.
   */
  if (!live || !shop.open || !products.length) {
    root.hidden = true;
    if (closed) closed.hidden = false;
    return;
  }

  if (closed) closed.remove();
  root.hidden = false;

  let basket = loadBasket().filter((l) => products.some((p) => p.id === l.id));
  saveBasket(basket);

  const grid = document.querySelector('#shopGrid');
  const basketBox = document.querySelector('#shopBasket');
  const form = document.querySelector('#orderForm');
  const notice = document.querySelector('#shopNotice');
  const postChoice = document.querySelector('#postChoice');
  const postOptions = document.querySelector('#postOptions');
  const postage = Array.isArray(shop.postageOptions) ? shop.postageOptions : [];

  const have = (file) => photos.includes(file);
  const qtyOf = (id) => basket.find((l) => l.id === id)?.qty || 0;

  /* ------------------------------------------------------------ products */

  function productCard(p) {
    const shots = (p.images || []).filter(have);
    const media = shots.length
      ? `<img class="prod-shot" src="./images/${esc(shots[0])}" alt="${esc(label(p))}" width="440" height="550" loading="lazy" decoding="async">`
      : '<div class="media-placeholder" aria-hidden="true"></div>';

    const details = (p.details || []).length
      ? `<ul class="prod-details">${p.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`
      : '';

    return `
      <article class="prod" data-id="${esc(p.id)}">
        <div class="prod-media">${media}</div>
        <div class="prod-body">
          <h3>${esc(p.name)}</h3>
          ${p.variant ? `<p class="prod-variant">${esc(p.variant)}</p>` : ''}
          <p class="prod-price">${money(p.price)}</p>
          <p class="prod-blurb">${esc(p.blurb)}</p>
          ${details}
          <div class="prod-actions">
            <button class="btn btn-sm prod-add" type="button" data-add="${esc(p.id)}">Add to basket</button>
            <span class="prod-inbasket" data-count="${esc(p.id)}" role="status"></span>
          </div>
        </div>
      </article>`;
  }

  function renderGrid() {
    grid.innerHTML = products.map(productCard).join('');
  }

  /** The "2 in your basket" line beside each Add button. */
  function renderCounts() {
    for (const el of grid.querySelectorAll('[data-count]')) {
      const n = qtyOf(el.dataset.count);
      el.textContent = n ? `${n} in your basket` : '';
    }
    for (const btn of grid.querySelectorAll('[data-add]')) {
      const p = products.find((x) => x.id === btn.dataset.add);
      const full = p && qtyOf(p.id) >= p.maxQty;
      btn.disabled = Boolean(full);
      btn.textContent = full ? 'That is all she has' : 'Add to basket';
    }
  }

  /* -------------------------------------------------------------- basket */

  function totals() {
    const lines = basket.map((l) => {
      const p = products.find((x) => x.id === l.id);
      return { ...l, product: p, lineTotal: (p?.price || 0) * l.qty };
    });
    const goods = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    const chosen = chosenPostage();
    const post = chosen ? chosen.price : 0;
    return { lines, goods, chosen, postage: post, total: goods + post };
  }

  /*
   * Whichever service is ticked. The page only ever shows a price for a
   * service somebody has actually chosen, so nothing here quietly assumes the
   * cheapest — the server will not price a basket without a choice either.
   */
  function chosenPostage() {
    const picked = form.querySelector('input[name="postage"]:checked');
    return postage.find((o) => o.id === picked?.value) || null;
  }

  /*
   * Her postage options, cheapest first as the API sorts them. The first is
   * pre-selected: somebody who never touches this still gets the cheapest
   * delivery rather than a form that refuses to submit, and the radio makes
   * the choice visible either way.
   */
  function renderPostage() {
    if (!postChoice || !postOptions) return;
    if (!postage.length) {
      postChoice.hidden = true;
      return;
    }
    postChoice.hidden = false;
    postOptions.innerHTML = postage.map((o, i) => `
      <label class="pay-option">
        <input type="radio" name="postage" value="${esc(o.id)}"${i === 0 ? ' checked' : ''}>
        <span class="t">${esc(o.name)}</span>
        <span class="post-price">${money(o.price)}</span>
        ${o.note ? `<span class="s">${esc(o.note)}</span>` : ''}
      </label>`).join('');
  }

  function renderBasket() {
    if (!basket.length) {
      basketBox.hidden = true;
      return;
    }
    basketBox.hidden = false;

    const { lines, goods, chosen, postage: post, total } = totals();

    basketBox.querySelector('#basketLines').innerHTML = lines.map((l) => `
      <li class="bk-line">
        <div class="bk-what">
          <span class="bk-name">${esc(label(l.product))}</span>
          <span class="bk-each">${money(l.product.price)} each</span>
        </div>
        <div class="bk-qty">
          <button class="bk-step" type="button" data-step="-1" data-id="${esc(l.id)}"
                  aria-label="One fewer ${esc(label(l.product))}">&minus;</button>
          <span class="bk-n" aria-live="polite">${l.qty}</span>
          <button class="bk-step" type="button" data-step="1" data-id="${esc(l.id)}"
                  ${l.qty >= l.product.maxQty ? 'disabled' : ''}
                  aria-label="One more ${esc(label(l.product))}">+</button>
        </div>
        <span class="bk-total">${money(l.lineTotal)}</span>
      </li>`).join('');

    basketBox.querySelector('#basketGoods').textContent = money(goods);
    basketBox.querySelector('#basketPostageLabel').textContent = chosen ? chosen.name : 'Delivery';
    basketBox.querySelector('#basketPostage').textContent = money(post);
    basketBox.querySelector('#basketTotal').textContent = money(total);

    // The same figure beside the pay button, for the narrow screens where the
    // summary has scrolled out of sight by the time somebody is ready to pay.
    const payTotal = basketBox.querySelector('#payTotal');
    if (payTotal) payTotal.textContent = money(total);
  }

  function setQty(id, qty) {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    const next = Math.max(0, Math.min(qty, p.maxQty));
    basket = basket.filter((l) => l.id !== id);
    if (next > 0) basket.push({ id, qty: next });
    saveBasket(basket);
    renderCounts();
    renderBasket();
  }

  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add]');
    if (!btn) return;
    setQty(btn.dataset.add, qtyOf(btn.dataset.add) + 1);
    basketBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  basketBox.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-step]');
    if (!btn) return;
    setQty(btn.dataset.id, qtyOf(btn.dataset.id) + Number(btn.dataset.step));
  });

  /* ------------------------------------------------------------ checkout */

  function say(message, kind = 'error') {
    notice.className = `notice notice-${kind}`;
    notice.textContent = message;
    notice.hidden = false;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.dataset.busy === '1') return;
    if (!basket.length) return say('Your basket is empty.');

    const submit = form.querySelector('[type="submit"]');
    form.dataset.busy = '1';
    submit.disabled = true;
    submit.textContent = 'Opening the card page…';
    notice.hidden = true;

    const data = Object.fromEntries(new FormData(form).entries());

    try {
      const res = await api('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ ...data, lines: basket }),
      });
      /*
       * The basket is cleared on the way OUT to the card page, not on the way
       * back from it. Somebody who abandons checkout and returns should find
       * their brushes still there; somebody who pays should not be able to
       * come back and pay again for a basket the browser still remembers.
       * Clearing here loses the first case, so it waits for order.html.
       */
      try { sessionStorage.setItem('hbc-order-ref', res.order.ref); } catch { /* optional */ }
      window.location.href = res.checkoutUrl;
    } catch (err) {
      form.dataset.busy = '0';
      submit.disabled = false;
      submit.textContent = 'Pay by card';
      say(err.message || 'That could not be sent. Please try again.');
    }
  });

  /* ---------------------------------------------------------------- boot */

  /*
   * Dispatch and returns, stated beside the total rather than behind a link.
   * The 14 days is not a policy she chose — it is what the Consumer Contracts
   * Regulations give every UK online buyer — so it belongs where somebody can
   * read it before they pay, not in a page they would have to go looking for.
   */
  const terms = document.querySelector('#shopTerms');
  if (terms) {
    terms.textContent = [
      shop.dispatchNote,
      shop.returnsNote ? `Returns: ${shop.returnsNote.toLowerCase()}` : '',
    ].filter(Boolean).join(' ');
  }

  renderGrid();
  renderPostage();
  renderCounts();
  renderBasket();

  // Switching service changes the total, so the summary has to follow it.
  if (postOptions) postOptions.addEventListener('change', renderBasket);

  // Back from an abandoned Stripe checkout. Says so rather than dropping
  // somebody on a page that looks as though nothing happened.
  const cancelled = new URLSearchParams(window.location.search).get('cancelled');
  if (cancelled) say('That payment was cancelled. Nothing has been taken — your basket is as you left it.', 'warn');
}

/* -------------------------------------------------------------- receipt */

export async function createOrderPage({ api, live }) {
  const root = document.querySelector('#orderRoot');
  if (!root) return;

  const body = document.querySelector('#orderBody');
  const ref = (new URLSearchParams(window.location.search).get('ref')
    || (() => { try { return sessionStorage.getItem('hbc-order-ref'); } catch { return null; } })()
    || '').toUpperCase();

  if (!live) {
    body.innerHTML = '<p class="notice notice-warn">This page is published as static files, so it cannot look an order up. Please use the link in your confirmation email.</p>';
    return;
  }
  if (!ref) {
    body.innerHTML = '<p class="notice notice-error">No order reference in the link.</p>';
    return;
  }

  try {
    /*
     * Ask the server to confirm with Stripe before reading the order back.
     *
     * The card page redirects here the moment it is done, which is sometimes
     * before anything else has told this app that the money arrived. Verify
     * first and the receipt is right on the first paint instead of saying
     * "awaiting payment" to somebody holding a card statement that disagrees.
     */
    await api('/api/pay/order/stripe/verify', { method: 'POST', body: JSON.stringify({ ref }) }).catch(() => null);
    const order = await api(`/api/orders/${encodeURIComponent(ref)}`);

    if (order.paymentStatus === 'paid') clearBasket();

    const lines = (order.lines || []).map((l) => `
      <li class="bk-line">
        <div class="bk-what"><span class="bk-name">${esc([l.name, l.variant].filter(Boolean).join(' — '))}</span></div>
        <div class="bk-qty"><span class="bk-n">× ${l.qty}</span></div>
        <span class="bk-total">${money(l.lineTotal)}</span>
      </li>`).join('');

    const paid = order.paymentStatus === 'paid';

    body.innerHTML = `
      <p class="label">${paid ? 'Order confirmed' : 'Order not paid'}</p>
      <h1 class="display-sm">${paid ? 'Thank you.' : 'This order is still waiting on payment.'}</h1>
      <p class="order-lede">${paid
        ? `Your reference is <strong>${esc(order.ref)}</strong>. A receipt is on its way to you by email.`
        : `Your reference is <strong>${esc(order.ref)}</strong>. Nothing has been taken. If you meant to pay, start again from the shop.`}</p>
      <ul class="bk-lines">${lines}</ul>
      <dl class="order-totals">
        <dt>Items</dt><dd>${money(order.goods)}</dd>
        <dt>${esc(order.postageOption?.name || 'Postage')}</dt><dd>${money(order.postage)}</dd>
        <dt class="order-grand">Total</dt><dd class="order-grand">${money(order.total)}</dd>
      </dl>
      ${paid ? '<p class="order-to">It will go to the address you gave at checkout.</p>' : ''}
      <div class="soon-actions">
        <a class="btn btn-cta" href="./book.html">Book your slot</a>
        <a class="link-underline" href="./shop.html">Back to the shop</a>
      </div>`;
  } catch (err) {
    body.innerHTML = `<p class="notice notice-error">${esc(err.message || 'That order could not be found.')}</p>`;
  }
}
