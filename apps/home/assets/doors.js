/* What this server says about the three doors, added to the home page and the sign-in chooser (apps/home). The doors
   are plain links and work without this file. With it, each card says whether its door opens without signing in
   (the server's open preview) or what its sign-in asks for, and someone who is already signed in to their own account
   gets a link straight to their workspace. Where the member door opens the shared sample account, the member card
   also shows its link to the sign-in form for an account made on this website (/login/client?account=own). */
import { $, config, el, HOME_OF, notice, opensWithoutSignIn, whoAmI, WORKSPACE_OF } from './site.js';

const SIGN_IN = {
  member: 'Sign in with your member account.',
  coach: 'Sign in with your coach account. Coach accounts are made by invitation.',
  admin: 'Sign in with your password and a code from your authenticator app.',
};
// a demonstration that keeps its staff helpers back (demoStaffHelpers: false) is one whose administrators are the
// people who run it
const ADMIN_RUN = 'For the people who run this server. It asks for a password and a code from an authenticator app.';
const OPEN = 'Opens without signing in on this server.';
const WORKSPACE_NAME = { member: 'member portal', coach: 'coach workspace', admin: 'administrative portal' };

async function start() {
  const cfg = await config();
  if (cfg) {
    for (const hint of document.querySelectorAll('[data-door-hint]')) {
      const workspace = hint.getAttribute('data-door-hint');
      hint.textContent = opensWithoutSignIn(cfg, workspace) ? OPEN : workspace === 'admin' && cfg.demoStaffHelpers === false ? ADMIN_RUN : SIGN_IN[workspace] || '';
      hint.hidden = !hint.textContent;
    }
    for (const own of document.querySelectorAll('[data-own-account]')) own.hidden = !opensWithoutSignIn(cfg, 'member');
  }
  const box = $('#signedIn');
  const me = box && cfg ? await whoAmI() : null;
  const workspace = me ? WORKSPACE_OF[me.role] : null;
  // where a door opens by itself the session is a sample account shared by every visitor: nobody to greet. When the
  // server's answer about its doors could not be read, the page cannot tell, so it greets nobody either
  if (me && workspace && !opensWithoutSignIn(cfg, workspace)) {
    notice(box, 'info', `You are signed in as ${me.name}`, el('p', {}, el('a', { class: 'textLink', href: HOME_OF[me.role] }, `Go to the ${WORKSPACE_NAME[workspace]}`)));
  }
}
start();
