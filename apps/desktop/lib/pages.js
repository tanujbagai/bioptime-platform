/* The few pages the app shows by itself: "Starting Bioptime", "Connecting to <host>", and the small form of
   Server > Connect to a server.

   Each is a static data: address made here: no file is loaded from disk, no script runs in them, and their own
   policy line forbids everything except their inline style (and, for the form, sending itself to one address that
   does not exist: the main program catches that navigation and reads the address from it, so the form needs no
   script, no preload and no channel to the main program). Text that comes from outside (a host name, an address a
   person typed) is escaped before it goes in. The look follows the brand kit: black, white, and red for the one
   main action. No Electron here. */
'use strict';

/** Where the connect form sends itself. The name ends in .invalid, which by the rules of the internet is never a
 *  real host: if the main program ever failed to catch the navigation, nothing would be reachable there. */
const FORM_ACTION = 'https://bioptime.invalid/connect';

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const STYLE = `
html { background: #000000; color: #FFFFFF; font: 16px/24px Montserrat, "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; }
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
main { width: min(34rem, 86vw); padding: 2rem 0; }
h1 { font-size: 1.75rem; line-height: 2.25rem; margin: 0 0 1rem; font-weight: 700; overflow-wrap: anywhere; }
p { margin: 0 0 0.75rem; color: rgba(255, 255, 255, 0.64); }
label { display: block; margin: 1.25rem 0 0.375rem; font-weight: 700; }
input { box-sizing: border-box; width: 100%; padding: 0.75rem; font: inherit; color: #FFFFFF; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.64); border-radius: 6px; }
input:focus-visible, button:focus-visible { outline: 3px solid #FFFFFF; outline-offset: 2px; }
.actions { display: flex; gap: 0.75rem; margin-top: 1.5rem; }
button { font: inherit; font-weight: 700; padding: 0.75rem 1.5rem; border-radius: 6px; cursor: pointer; }
.primary { font-size: 19px; color: #FFFFFF; background: #EE3324; border: 1px solid #EE3324; }
.secondary { color: #FFFFFF; background: transparent; border: 1px solid #FFFFFF; }
`.trim();

function dataPage(policy, body) {
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Bioptime</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
  return `data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`;
}

/** A page that only says something: a heading and a few lines. */
function messagePage(heading, lines = []) {
  const body = `<h1>${escapeHtml(heading)}</h1>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}`;
  return dataPage("default-src 'none'; style-src 'unsafe-inline'", body);
}

/** The form of Server > Connect to a server. `current` is the address shown in the field to start with. */
function connectFormPage(current = '') {
  const body = `<h1>Connect to a Bioptime server</h1>
<p>Type the address of the server, as your browser shows it when the site is open. This window then shows that server: the same people and the same data as the phone app that uses it.</p>
<form method="get" action="${FORM_ACTION}">
<label for="address">Server address</label>
<input id="address" name="address" type="text" value="${escapeHtml(current)}" placeholder="https://" maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" required autofocus>
<div class="actions"><button class="primary" type="submit">Connect</button><button class="secondary" type="submit" name="cancel" value="1" formnovalidate>Cancel</button></div>
</form>`;
  return dataPage(`default-src 'none'; style-src 'unsafe-inline'; form-action ${FORM_ACTION}`, body);
}

/** What a navigation of the form's window means: { cancel: true }, { address } or null when it is not the form. */
function readConnectSubmission(navigatedTo) {
  let url;
  try { url = new URL(String(navigatedTo)); } catch { return null; }
  if (`${url.origin}${url.pathname}` !== FORM_ACTION) return null;
  if (url.searchParams.get('cancel') === '1') return { cancel: true };
  return { address: url.searchParams.get('address') || '' };
}

module.exports = { FORM_ACTION, escapeHtml, messagePage, connectFormPage, readConnectSubmission };
