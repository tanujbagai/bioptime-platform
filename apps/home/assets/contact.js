/* The contact page's script (apps/home, /contact). Without it the form is a plain post that the server answers by
   sending the visitor back to /contact#sent or /contact#error. With it the same fields go to POST /api/contact as
   JSON, each problem appears under its field, and the result is shown in place. The page also tells the API when the
   form was opened: the API takes a form sent within three seconds for a program's, not a person's. */
import { $, ApiError, api, busy, clearFieldErrors, clearNotice, config, el, focusFirstError, notice, opensWithoutSignIn, setFieldError, show, whoAmI, WORKSPACE_OF } from './site.js';

const form = $('#contactForm');
const status = $('#status');
const intro = $('#intro');
const input = { name: $('#name'), email: $('#email'), topic: $('#topic'), message: $('#message') };
let openedAt = Date.now();

function check() {
  clearFieldErrors(form);
  const name = input.name.value.trim();
  const email = input.email.value.trim();
  const message = input.message.value.trim();
  if (name.length < 2 || name.length > 80) setFieldError(input.name, 'Please tell us your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) setFieldError(input.email, 'Please enter your email address, like name@example.com.');
  if (message.length < 10 || message.length > 3000) setFieldError(input.message, 'Please write between 10 and 3,000 characters.');
  return { name, email, message };
}

function received(demo) {
  show(form, false); show(intro, false);
  const again = el('button', { class: 'btn btn-secondary', type: 'button' }, 'Another message');
  again.addEventListener('click', () => {
    input.message.value = '';
    openedAt = Date.now();
    clearNotice(status); show(form); show(intro);
    input.message.focus();
  });
  notice(status, 'success', 'Your message was received', demo
    ? 'It is kept on this server as an enquiry that only the people who run the server can read. On a free host it may be deleted when the server restarts. This demonstration sends no email, so no reply will arrive by email.'
    : 'Thank you. It has reached the Bioptime team.', again);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearNotice(status);
  // a result left in the address by an earlier plain post no longer applies
  if (window.location.hash) { try { window.history.replaceState(null, '', window.location.pathname); } catch { /* the address stays */ } }
  const v = check();
  if (focusFirstError(form)) return;
  const button = $('#submit');
  busy(button, true);
  try {
    const answer = await api('POST', '/contact', { name: v.name, email: v.email, topic: input.topic.value, message: v.message, company_website: $('#company_website').value, startedAt: openedAt });
    received(answer.demo === true);
  } catch (err) {
    const problems = err instanceof ApiError && err.body && typeof err.body.errors === 'object' && err.body.errors ? err.body.errors : null;
    if (problems) {
      for (const key of ['name', 'email', 'message']) { if (typeof problems[key] === 'string') setFieldError(input[key], problems[key]); }
      if (!focusFirstError(form)) notice(status, 'error', 'Your message was not sent', 'Check the form and send it again.');
    } else {
      notice(status, 'error', 'Your message was not sent', err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
    }
  } finally {
    busy(button, false);
  }
});

// someone signed in to their own account does not have to type who they are (not where a door opens by itself: that
// session is a sample account shared by every visitor; and not when the server's answer about its doors could not be
// read, because the page cannot tell then)
Promise.all([config(), whoAmI()]).then(([cfg, me]) => {
  if (!cfg || !me || opensWithoutSignIn(cfg, WORKSPACE_OF[me.role])) return;
  if (!input.name.value) input.name.value = me.name || '';
  if (!input.email.value) input.email.value = me.email || '';
});
