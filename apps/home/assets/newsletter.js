/* The home page's newsletter links (apps/home, /). The product's newsletter messages carry two links, and both land
   on the home page: /?newsletter=confirm&token=... confirms a sign-up, and /?newsletter=unsubscribe&id=...&token=...
   takes an address off the list. A demonstration sends no email, but an administrator reads those messages in the
   outbox, so the links have to do their work here too. This file sends the link's values to the API and says how it
   went. Without one of the two links in the address it does nothing. */
import { $, ApiError, api, dropQuery, notice, queryValue } from './site.js';

const box = $('#newsletter');
const action = queryValue('newsletter');

function say(kind, title, text) {
  notice(box, kind, title, text);
  box.scrollIntoView({ block: 'center' });
  box.focus({ preventScroll: true });
}

/** A link the API refuses is said in this page's words; anything else (no connection, too many tries) in the API's. */
function refused(err, title, notValid) {
  const code = err instanceof ApiError ? err.code : '';
  if (code === 'TOKEN_EXPIRED') say('error', title, 'This link has expired. A confirmation link works for three days.');
  else if (code === 'TOKEN_INVALID' || code === 'VALIDATION_FAILED') say('error', title, notValid);
  else say('error', title, err instanceof ApiError ? err.message : 'Something went wrong on this page. Load it again and try once more.');
  // a link that can never work is taken out of the address; one that failed for another reason stays, to try again
  if (code === 'TOKEN_EXPIRED' || code === 'TOKEN_INVALID' || code === 'VALIDATION_FAILED') dropQuery();
}

async function run() {
  const token = queryValue('token');
  if (action === 'confirm') {
    try {
      await api('POST', '/public/newsletter/confirm', { token });
      say('success', 'Your newsletter sign-up is confirmed', 'This address is now on the newsletter list.');
      dropQuery();
    } catch (err) {
      refused(err, 'This sign-up was not confirmed', 'This link is not valid. It may have been used already, or cut short when it was copied.');
    }
  } else if (action === 'unsubscribe') {
    try {
      await api('POST', '/public/newsletter/unsubscribe', { id: queryValue('id'), token });
      say('success', 'You are off the newsletter list', 'No newsletter will be sent to this address.');
      dropQuery();
    } catch (err) {
      refused(err, 'This address was not taken off the list', 'This link is not valid. It may have been cut short when it was copied.');
    }
  }
}

if (box && (action === 'confirm' || action === 'unsubscribe')) run();
