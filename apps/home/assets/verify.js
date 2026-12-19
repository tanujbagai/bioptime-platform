/* The email confirmation page's script (apps/home, /verify). A link from the message carries ?token=: the page hands
   it to POST /api/auth/verify-email as soon as it opens and says how that went. Without a token, or when the link no
   longer works, the form asks POST /api/auth/resend-verification for a new one. A demonstration server sends no
   email, so the API hands back the new link (demoToken) and this page offers it. */
import { $, ApiError, api, busy, clearFieldErrors, clearNotice, config, dropQuery, el, enable, focusFirstError, HOME_OF, notice, opensWithoutSignIn, queryValue, sendsNoEmail, setFieldError, show, SIGN_IN_OF, whoAmI, WORKSPACE_OF } from './site.js';

const form = $('#resendForm');
const status = $('#status');
const email = $('#email');
const actions = $('#doneActions');
const intro = $('#intro');

function offer(...links) {
  actions.replaceChildren(...links);
  show(actions, links.length > 0);
}

/** The link was opened: confirm the address with its token. */
async function confirmWith(token) {
  show(form, false); show(intro, false); offer();
  notice(status, 'info', 'Confirming your email address');
  let answer;
  try {
    answer = await api('POST', '/auth/verify-email', { token });
  } catch (err) {
    const code = err instanceof ApiError ? err.code : '';
    if (code === 'TOKEN_USED') {
      dropQuery();
      notice(status, 'info', 'This link has already been used', 'If you opened it before, your address is confirmed and you can sign in. If not, ask for a new link below.');
      offer(el('a', { class: 'btn btn-secondary', href: '/login/client' }, 'Sign in'));
    } else if (code === 'TOKEN_EXPIRED') {
      dropQuery();
      notice(status, 'error', 'This link has expired', 'A link works for three days. Ask for a new one below.');
    } else if (code === 'TOKEN_INVALID' || code === 'VALIDATION_FAILED' || code === 'NOT_FOUND') {
      dropQuery();
      notice(status, 'error', 'This link is not valid', 'It may have been cut short when it was copied. Ask for a new one below.');
    } else {
      // the service did not answer, or asked to wait: the link may still be good, so it stays in the address bar
      const again = el('button', { class: 'btn btn-secondary', type: 'button' }, 'Try again');
      again.addEventListener('click', () => confirmWith(token));
      notice(status, 'error', 'The address could not be confirmed just now', err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
      offer(again);
      return;
    }
    show(form);
    return;
  }
  dropQuery();
  const user = answer.user || {};
  const me = await whoAmI();
  const here = me && me.id === user.id;
  notice(status, 'success', 'Your email address is confirmed', here ? 'Thank you. You can carry on in the portal.' : 'Thank you. Sign in to carry on.');
  const where = here ? HOME_OF[user.role] : SIGN_IN_OF[user.role];
  offer(el('a', { class: 'btn btn-primary', href: where || '/login' }, here ? 'Go to the portal' : 'Sign in'));
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearNotice(status); clearFieldErrors(form); offer();
  const address = email.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setFieldError(email, 'Enter the email address of your account, like name@example.com.'); focusFirstError(form); return; }
  const button = $('#submit');
  busy(button, true);
  try {
    const [cfg, answer] = await Promise.all([config(), api('POST', '/auth/resend-verification', { email: address })]);
    const token = typeof answer.demoToken === 'string' ? answer.demoToken : '';
    if (token) {
      show(form, false);
      notice(status, 'success', 'Your new link is ready', sendsNoEmail(cfg) ? 'This server sends no email, so the button below is the link the message would have carried.' : 'A message is on its way. Because this is a demonstration, the same link is also here.');
      offer(el('a', { class: 'btn btn-primary', href: `/verify?token=${encodeURIComponent(token)}` }, 'Confirm my email'));
    } else if (sendsNoEmail(cfg)) {
      notice(status, 'info', 'No link for this address', 'This server sends no email; a new link would have appeared here. None did, so either this address is already confirmed or the account is under another spelling.');
      offer(el('a', { class: 'btn btn-secondary', href: '/login/client' }, 'Sign in'));
    } else {
      notice(status, 'success', 'Check your inbox', typeof answer.message === 'string' ? answer.message : 'If that email has an unverified account, a new link is on its way.');
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') { setFieldError(email, 'Enter the email address of your account, like name@example.com.'); focusFirstError(form); }
    else notice(status, 'error', 'The link was not sent', err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
  } finally {
    busy(button, false);
  }
});

async function start() {
  enable(form);
  const token = queryValue('token');
  if (token) { await confirmWith(token); return; }
  // someone signed in to their own account gets their address filled in, and is told when nothing is left to do (not
  // where a door opens by itself: that session may be the sample account shared by every visitor; and not when the
  // server's answer about its doors could not be read, because the page cannot tell then)
  const [cfg, me] = await Promise.all([config(), whoAmI()]);
  if (!cfg || !me || opensWithoutSignIn(cfg, WORKSPACE_OF[me.role])) return;
  if (!email.value) email.value = me.email || '';
  if (me.emailVerified) {
    notice(status, 'success', 'Your email address is already confirmed', `Nothing is left to do for ${me.email}.`);
    offer(el('a', { class: 'btn btn-secondary', href: HOME_OF[me.role] || '/login' }, 'Go to the portal'));
  }
}
start();
