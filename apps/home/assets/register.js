/* The registration page's script (apps/home, /register): sends the form to POST /api/auth/register, shows each
   problem under the field it belongs to, and then offers the step that follows: confirming the email address. A
   demonstration server sends no email, so the API hands back the link the message would have carried (demoToken) and
   this page offers it. A friend's code from /register?ref=CODE travels with the form. */
import { $, ApiError, api, busy, clearFieldErrors, clearNotice, config, el, enable, focusFirstError, notice, opensWithoutSignIn, phoneForApi, queryValue, setFieldError, show, showValidation, SIGN_IN_OF } from './site.js';

const form = $('#registerForm');
const status = $('#status');
const input = { name: $('#name'), email: $('#email'), phone: $('#phone'), password: $('#password'), acceptTerms: $('#acceptTerms'), acceptPrivacy: $('#acceptPrivacy'), marketing: $('#marketing') };

// the code of a friend's link: letters, digits, dashes and underscores, as the product makes them; anything else is dropped
const referral = /^[A-Za-z0-9_-]{1,32}$/.test(queryValue('ref')) ? queryValue('ref') : '';
if (referral) {
  const note = $('#referralNote');
  note.append('You opened a friend\'s link. Their code ', el('strong', {}, referral), ' is sent along with this form.');
  show(note);
}

$('#showPassword').addEventListener('change', (e) => { input.password.type = e.target.checked ? 'text' : 'password'; });

/** The same rules the API applies, checked here first so a slip costs no request. */
function check() {
  clearFieldErrors(form);
  const name = input.name.value.trim();
  const email = input.email.value.trim();
  const phone = phoneForApi(input.phone.value);
  const password = input.password.value;
  if (name.length < 2) setFieldError(input.name, 'Enter your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) setFieldError(input.email, 'Enter an email address, like name@example.com.');
  if (phone && !/^\+?[1-9]\d{7,14}$/.test(phone)) setFieldError(input.phone, 'Enter the number with its country code, like +919812345678, or leave it empty.');
  if (password.length < 10) setFieldError(input.password, 'Use at least 10 characters.');
  if (!input.acceptTerms.checked) setFieldError(input.acceptTerms, 'You need to accept the terms to continue.');
  if (!input.acceptPrivacy.checked) setFieldError(input.acceptPrivacy, 'You need to accept the privacy notice to continue.');
  return { name, email, phone, password };
}

function done(cfg, answer, email) {
  show(form, false); show($('#intro'), false); show($('#madeUp'), false); show($('#referralNote'), false); show($('#below'), false); clearNotice(status);
  const token = answer.verification && typeof answer.verification.demoToken === 'string' ? answer.verification.demoToken : '';
  const lines = ['This browser is now signed in to it. One step is left: confirming your email address.'];
  if (token) lines.push('This server sends no email, so the button below is the link the message would have carried.');
  else lines.push(`A message with a link is on its way to ${email}. Open the link to confirm the address.`);
  if (opensWithoutSignIn(cfg, 'member')) lines.push('On this server the member door opens a shared sample account. Your own account stays open in this browser until you sign out, use another door or go back to a tab with a sample account open. After that, sign in to it again with your password.');
  notice($('#doneNote'), 'success', 'Your account is ready', ...lines);
  const actions = $('#doneActions');
  if (token) actions.append(el('a', { class: 'btn btn-primary', href: `/verify?token=${encodeURIComponent(token)}` }, 'Confirm my email'));
  actions.append(el('a', { class: token ? 'btn btn-secondary' : 'btn btn-primary', href: '/client' }, 'Go to the portal'));
  show($('#done'));
  $('#doneNote').setAttribute('tabindex', '-1');
  $('#doneNote').focus();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearNotice(status);
  const v = check();
  if (focusFirstError(form)) return;
  const button = $('#submit');
  busy(button, true);
  try {
    const cfg = await config();
    if (!cfg || typeof cfg.termsVersion !== 'string') throw new ApiError(0, 'NETWORK', 'The service could not be reached. Check the connection and try again.');
    const answer = await api('POST', '/auth/register', {
      name: v.name, email: v.email, password: v.password, ...(v.phone ? { phone: v.phone } : {}),
      acceptTerms: true, acceptPrivacy: true, termsVersion: cfg.termsVersion, marketingConsent: input.marketing.checked,
      ...(referral ? { referralCode: referral } : {}),
    });
    done(cfg, answer, v.email);
  } catch (err) {
    const placed = showValidation(err, {
      name: { input: input.name, say: 'Enter your name, between 2 and 120 characters.' },
      email: { input: input.email, say: 'Enter an email address, like name@example.com.' },
      phone: { input: input.phone },
      password: { input: input.password },
      acceptTerms: { input: input.acceptTerms },
      acceptPrivacy: { input: input.acceptPrivacy },
    });
    if (err instanceof ApiError && err.code === 'EMAIL_IN_USE') {
      setFieldError(input.email, 'An account with this email already exists.');
      notice(status, 'error', 'This email already has an account', el('p', {}, el('a', { href: SIGN_IN_OF.member }, 'Sign in'), ' or ', el('a', { href: '/reset-password' }, 'reset your password'), '.'));
      input.email.focus();
    } else if (placed) {
      focusFirstError(form);
    } else {
      notice(status, 'error', 'The account was not created', err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
    }
  } finally {
    busy(button, false);
  }
});

enable(form);
