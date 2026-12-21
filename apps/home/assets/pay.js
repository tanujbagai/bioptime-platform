/* The payment simulator page's script (apps/home, /checkout/pay?checkout=<id>). It finds the order behind the
   checkout among the signed-in member's own orders (GET /api/me/orders), shows what is being paid, and sends the
   member's choice to POST /api/payments/simulator/complete: "captured" for Pay, "failed" for Decline. The two buttons
   are offered only while the order still waits for its payment, so an order that is already settled cannot be
   settled twice from here. Afterwards the page leads back to the member portal, where the order shows as paid. */
import { $, ApiError, api, busy, el, enable, notice, queryValue, show, whoAmI } from './site.js';

const status = $('#status');
const choices = $('#choices');
const actions = $('#doneActions');
const payButton = $('#pay');
const declineButton = $('#decline');
// a checkout id is made by the service from letters, digits, dashes and underscores; anything else is not one
const checkoutId = /^[A-Za-z0-9_-]{4,200}$/.test(queryValue('checkout')) ? queryValue('checkout') : '';
const here = `/checkout/pay?checkout=${checkoutId}`;
const PORTAL = '/client/program';

function money(inr) {
  return '\u20B9' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(inr) || 0);
}

/** Where the member goes back to: a bespoke plan is paid from its own page, everything else from My program. */
function backPath(order) {
  return order && order.customPlanId ? '/client/bespoke' : PORTAL;
}

function offer(...links) {
  actions.replaceChildren(...links);
  show(actions, links.length > 0);
  // the plain link under the card says the same as a button here, so it steps aside
  show($('#below'), links.length === 0);
}

function backButton(order, main = true) {
  return el('a', { class: main ? 'btn btn-primary' : 'btn btn-secondary', href: backPath(order) }, 'Back to the portal');
}

function showOrder(order, member) {
  $('#amount').textContent = money(order.totalInr);
  $('#orderFor').textContent = order.packageName || 'Your order';
  $('#orderRef').textContent = order.reference || '';
  $('#orderMember').textContent = member.name || member.email || '';
  const discounted = Number(order.discountInr) > 0;
  $('#discount').textContent = discounted ? `${money(order.discountInr)}${order.couponCode ? ` (${order.couponCode})` : ''}` : '';
  show($('#discountLabel'), discounted); show($('#discount'), discounted);
  show($('#order'));
}

/** What the page says and offers for an order in each state. */
function showState(order, justNow) {
  show(choices, false);
  const ref = order.reference ? `Order ${order.reference}` : 'This order';
  if (order.status === 'pending_payment') {
    show(choices); offer();
    return;
  }
  if (order.status === 'activated' || order.status === 'paid') {
    notice(status, 'success', justNow ? 'Payment received (simulated)' : 'This order is already paid', `${ref} is paid and what you bought is active. No money moved.`);
  } else if (order.status === 'failed') {
    notice(status, 'info', justNow ? 'Payment declined (simulated)' : 'This payment was declined', `${ref} was not paid and nothing was charged. You can start again from the member portal.`);
  } else if (order.status === 'cancelled') {
    notice(status, 'info', 'This order was cancelled', `${ref} can no longer be paid. You can start again from the member portal.`);
  } else if (order.status === 'refund_pending' || order.status === 'refunded') {
    notice(status, 'info', order.status === 'refunded' ? 'This order was refunded' : 'A refund is on its way', `${ref} needs no payment.`);
  } else {
    notice(status, 'info', 'This order cannot be paid here', `${ref} is in a state this page does not know. Look at it in the member portal.`);
  }
  offer(backButton(order));
}

/** The member's order with this checkout, looked for page by page among their own orders (newest first). */
async function findOrder() {
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const r = await api('GET', `/me/orders?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    const items = Array.isArray(r.items) ? r.items : [];
    const found = items.find((o) => o && o.payment && o.payment.checkoutId === checkoutId);
    if (found) return found;
    if (typeof r.nextCursor !== 'string' || !r.nextCursor) return null;
    cursor = r.nextCursor;
  }
  return null;
}

/* The member sign-in with the form for the member's own account (?account=own: also where the member door opens the
   shared sample account without signing in), coming back to this page afterwards. */
function askToSignIn() {
  show(choices, false); show($('#order'), false);
  notice(status, 'info', 'Sign in to pay', 'Sign in as the member who started this order. You come straight back to this page.');
  offer(el('a', { class: 'btn btn-primary', href: `/login/client?account=own&next=${encodeURIComponent(here)}` }, 'Sign in as a member'));
}

function failed(err, heading) {
  notice(status, 'error', heading, err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
}

async function settle(outcome, button) {
  busy(button, true);
  const other = button === payButton ? declineButton : payButton;
  other.disabled = true;
  let keep = false;
  try {
    // the page may have stood open a while: an order settled meanwhile (in the portal, or in another tab) is not
    // settled a second time, the page shows how it stands instead
    const fresh = await findOrder();
    if (fresh && fresh.status !== 'pending_payment') { showState(fresh, false); return; }
    const r = await api('POST', '/payments/simulator/complete', { checkoutId, outcome });
    if (r.order) showState(r.order, r.outcome !== 'already_paid' && r.outcome !== 'duplicate_ignored');
    else { show(choices, false); notice(status, 'info', 'The payment was reported', 'Look at the order in the member portal.'); offer(backButton(null)); }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) askToSignIn();
    else if (err instanceof ApiError && err.status === 403) { show(choices, false); notice(status, 'error', 'This order belongs to another account', 'Only the member who started it can pay for it.'); offer(backButton(null, false)); }
    else if (err instanceof ApiError && err.status === 404) { show(choices, false); notice(status, 'error', 'This order was not found', 'It may have been removed. Start again from the member portal.'); offer(backButton(null)); }
    else { keep = true; failed(err, outcome === 'captured' ? 'The payment was not recorded' : 'The decline was not recorded'); }
  } finally {
    busy(button, false);
    other.disabled = false;
    if (keep) show(choices);
  }
}

async function start() {
  enable();
  if (!checkoutId) {
    notice(status, 'error', 'No order to pay', 'This page settles one order from the member portal, and the order is named in the address. The address that brought you here names none.');
    offer(backButton(null));
    return;
  }
  notice(status, 'info', 'Looking for your order');
  const me = await whoAmI();
  if (!me) { askToSignIn(); return; }
  if (me.role !== 'member') {
    notice(status, 'info', 'This order belongs to a member', 'This browser is signed in to a coach or administrator account. Sign in as the member who started the order to pay for it; that replaces the account this browser is signed in to.');
    offer(el('a', { class: 'btn btn-primary', href: `/login/client?account=own&next=${encodeURIComponent(here)}` }, 'Sign in as a member'));
    return;
  }
  let order;
  try {
    order = await findOrder();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) { askToSignIn(); return; }
    failed(err, 'Your order could not be read');
    const again = el('button', { class: 'btn btn-secondary', type: 'button' }, 'Try again');
    again.addEventListener('click', () => { start(); });
    offer(again);
    return;
  }
  if (!order) {
    notice(status, 'error', 'This order is not on your account', `This browser is signed in as ${me.name}. The order may belong to another account, or the address may be incomplete.`);
    offer(el('a', { class: 'btn btn-primary', href: `/login/client?account=own&next=${encodeURIComponent(here)}` }, 'Sign in as another member'), backButton(null, false));
    return;
  }
  status.replaceChildren();
  showOrder(order, me);
  showState(order, false);
}

payButton.addEventListener('click', () => settle('captured', payButton));
declineButton.addEventListener('click', () => settle('failed', declineButton));
start();
