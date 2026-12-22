/* The preview login a tester types on the Server screen (app/settings/server.tsx), for an address behind a preview
   password (the shared demo link's gate, apps/api/src/http/previewGate.ts). The gate's own page asks visitors for the
   password alone and fills in the user name its operator set, bioptime unless they chose another (PREVIEW_GATE_USER).
   The app sends both, so a password typed without a user name goes with bioptime; both fields left empty mean no
   preview login. lib/config setGateCredentials saves what this gives. No imports at all, so the API's tests load this
   file as it is. */

/** The gate's user name when its operator set none (PREVIEW_GATE_USER's default). */
export const PREVIEW_GATE_DEFAULT_USER = 'bioptime';

/** The user name to save with a preview login: the one typed (without spaces around it), else the gate's default when
 *  a password was typed alone; '' when both are empty, which removes the saved login. */
export function previewLoginUser(user: string, password: string): string {
  return user.trim() || (password ? PREVIEW_GATE_DEFAULT_USER : '');
}
