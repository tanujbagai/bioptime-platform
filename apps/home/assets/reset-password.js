/* The password page's script (apps/home, /reset-password). Two steps on one page. Without a token the first form
   asks POST /api/auth/password/forgot for a link; a demonstration server sends no email, so the API hands back the
   link (demoToken) and this page offers it. With ?token= the second form sends the new password to POST
   /api/auth/password/reset. An invited owner's activation link ends here too: the API tells the two apart. */
import { $, ApiError, api, busy, clearFieldErrors, clearNotice, config, dropQuery, el, enable, focusFirstError, notice, opensWithoutSignIn, queryValue, sendsNoEmail, setFieldError, show, SIGN_IN_OF, WORKSPACE_OF } from './site.js';

const status = $('#status');
const title = $('#title');
const intro = $('#intro');
const actions = $('#doneActions');
const requestForm = $('#requestForm');
const resetForm = $('#resetForm');
const remembered = $('#remembered'); // "Remembered it after all?": a line for step one only
const email = $('#email');
const password = $('#password');
const repeat = $('#repeat');
const WORKSPACE_NAME = { member: 'member portal', coach: 'coach workspace', admin: 'administrative portal' };
let token = queryValue('token');

function offer(...links) {
  actions.replaceChildren(...links);
  show(actions, links.length > 0);
}

/** Step one: ask for a link. */
function showRequest() {
  title.textContent = 'Reset your password';
  intro.textContent = 'Enter the email address of your account to get a link for choosing a new password.';
  show(intro); show(resetForm, false); show(requestForm); show(remembered);
}

/** Step two: the link was opened, choose the new password. */
function showReset() {
  title.textContent = 'Choose a new password';
  // the same words serve a reset and an invited owner's first password: the page cannot tell the two links apart
  intro.textContent = 'It takes effect at once, and every device signed in to the account is signed out.';
  show(intro); show(requestForm, false); show(resetForm); show(remembered, false); offer();
}

/** The link no longer works: say why and go back to step one. */
function linkFailed(heading, text) {
  token = '';
  dropQuery();
  showRequest();
  notice(status, 'error', heading, text);
}

requestForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearNotice(status); clearFieldErrors(requestForm); offer();
  const address = email.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setFieldError(email, 'Enter the email address of your account, like name@example.com.'); focusFirstError(requestForm); return; }
  const button = $('#requestSubmit');
  busy(button, true);
  try {
    const [cfg, answer] = await Promise.all([config(), api('POST', '/auth/password/forgot', { email: address })]);
    const link = typeof answer.demoToken === 'string' ? answer.demoToken : '';
    if (link) {
      show(requestForm, false); show(intro, false);
      notice(status, 'success', 'Your reset link is ready', sendsNoEmail(cfg) ? 'This server sends no email, so the button below is the link the message would have carried.' : 'A message is on its way. Because this is a demonstration, the same link is also here.', 'It works once, for one hour.');
      offer(el('a', { class: 'btn btn-primary', href: `/reset-password?token=${encodeURIComponent(link)}` }, 'Choose a new password'));
    } else if (sendsNoEmail(cfg)) {
      notice(status, 'info', 'No link for this address', 'This server sends no email; a reset link would have appeared here. None did, so check the spelling of the address. On a shared demonstration, administrator passwords are set by whoever runs the server.');
    } else {
      notice(status, 'success', 'Check your inbox', typeof answer.message === 'string' ? answer.message : 'If that email has an account, a reset link is on its way.', 'The link works once, for one hour.');
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') { setFieldError(email, 'Enter the email address of your account, like name@example.com.'); focusFirstError(requestForm); }
    else notice(status, 'error', 'No reset link yet', err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
  } finally {
    busy(button, false);
  }
});

$('#showPassword').addEventListener('change', (e) => {
  password.type = repeat.type = e.target.checked ? 'text' : 'password';
});

resetForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearNotice(status); clearFieldErrors(resetForm);
  if (password.value.length < 10) setFieldError(password, 'Use at least 10 characters.');
  else if (repeat.value !== password.value) setFieldError(repeat, 'The two passwords are not the same.');
  if (focusFirstError(resetForm)) return;
  const button = $('#resetSubmit');
  busy(button, true);
  try {
    const [cfg, answer] = await Promise.all([config(), api('POST', '/auth/password/reset', { token, password: password.value })]);
    token = '';
    dropQuery();
    password.value = repeat.value = '';
    const user = answer.user || {};
    const workspace = WORKSPACE_OF[user.role];
    const lines = ['Every device that was signed in to this account has been signed out.'];
    if (workspace === 'admin' && user.mfaEnabled === false) lines.push('The administrator sign-in asks you to set up an authenticator app next.');
    // the member button leads to the form for the member's own account (SIGN_IN_OF), the other doors open as they are
    if (workspace === 'member' && opensWithoutSignIn(cfg, workspace)) lines.push('On this server the member door opens a shared sample account. To use your own account, sign in with the button below and this password.');
    else if (workspace && opensWithoutSignIn(cfg, workspace)) lines.push(`On this server the ${WORKSPACE_NAME[workspace]} opens without signing in, as a shared sample account, so you may not be asked for this password here.`);
    show(resetForm, false); show(intro, false);
    notice(status, 'success', 'Your new password is saved', ...lines);
    offer(el('a', { class: 'btn btn-primary', href: SIGN_IN_OF[user.role] || '/login' }, 'Sign in'));
  } catch (err) {
    const code = err instanceof ApiError ? err.code : '';
    const fields = err instanceof ApiError && Array.isArray(err.details) ? err.details.map((d) => String(d && d.path)) : [];
    if (code === 'TOKEN_USED') linkFailed('This link has already been used', 'A reset link works once. Ask for a new one below.');
    else if (code === 'TOKEN_EXPIRED') linkFailed('This link has expired', 'A reset link works for one hour. Ask for a new one below. If it was an invitation, ask the person who invited you for a new one.');
    else if (code === 'TOKEN_INVALID' || code === 'NOT_FOUND' || (code === 'VALIDATION_FAILED' && fields.includes('token'))) linkFailed('This link is not valid', 'It may have been cut short when it was copied. Ask for a new one below.');
    else if (code === 'VALIDATION_FAILED') { setFieldError(password, 'Use at least 10 characters, and no more than 200.'); focusFirstError(resetForm); }
    else notice(status, 'error', 'The password was not changed', err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
  } finally {
    busy(button, false);
  }
});

enable();
if (token) showReset(); else showRequest();
