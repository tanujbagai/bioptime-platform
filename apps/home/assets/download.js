/* The downloads page's script (apps/home, /download). The download buttons are plain links and need none of this. It
   only helps with "Connect the phone app": it shows this server's address ready to copy, and says so when the
   address belongs to this computer alone, which a phone cannot reach. */
import { $, show } from './site.js';

const address = window.location.origin;
const field = $('#serverAddress');
const copyStatus = $('#copyStatus');

field.value = address;
show($('#addressField'));
show($('#addressFallback'), false);

// localhost and the loopback addresses mean "this computer" on every device, the phone included
const host = window.location.hostname;
if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host)) show($('#loopbackNote'));

field.addEventListener('focus', () => field.select());

$('#copyAddress').addEventListener('click', async () => {
  let copied = false;
  try { await navigator.clipboard.writeText(address); copied = true; } catch { /* no clipboard access here: fall back to the selection */ }
  if (!copied) {
    field.focus(); field.select();
    try { copied = document.execCommand('copy'); } catch { copied = false; }
  }
  copyStatus.textContent = copied ? 'Copied.' : 'Select the address and copy it by hand.';
});
