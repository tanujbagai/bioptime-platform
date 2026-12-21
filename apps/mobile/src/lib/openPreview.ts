/* Which workspaces the server's open preview opens (GET /public/config → openPreviewWorkspaces, beside openPreview:
   true), and what a staff build does about it. Plain functions with no imports at all (no React, no React Native), so
   the API's tests load this file as it is and run it beside the portal's own reading of the same settings
   (apps/dashboard/src/lib/openPreview.ts): the two must agree.
   - A server that does not send the list opens all three workspaces, as before. One that sends it opens only the known
     names it lists (the shared link: member and coach, owner decision of 15 November 2026); anything that is not a list
     opens none.
   - A workspace the preview does not open is treated exactly as on a server without the open preview: its sign-in
     screen draws its form, and the app never asks for a session of it by itself (on start, on sign-out, at its door).
   - A server that opens all three keeps the earlier behaviour: a session of the workspace chosen last time (the
     member's before any choice) on start, a fresh one of the same workspace on sign-out.
   - A server that opens only some (previewNarrowed) leaves the choice of door to the person, as the portal's three
     doors do: before any choice the chooser comes first, and a sign-out from a workspace the preview opens ends at
     the chooser with that choice forgotten. A chosen workspace the preview opens still opens by itself afterwards.
   - An answer is used only if nothing changed on the device since it was asked (previewRequests): no other door was
     chosen, nobody signed in, nobody signed out. A later answer is dropped. Two taps of the same door share one
     request, and so do two taps on Sign out (lib/auth); a door of another workspace sends its own.
   - A door reached with a session of another workspace on the device opens its own workspace, which replaces that
     session (previewDoorGoesHome): a door never leads into the workspace of the session it found. lib/auth ends the
     session replaced on the server.
   Only a staff build asks any of this (STAFF_APP in lib/config; lib/auth.tsx and components/openPreview.tsx call these
   behind that switch). The client app opens the preview on a tap and reads none of it. The server enforces the list
   whatever the app does (403 OPEN_PREVIEW_WORKSPACE_OFF). */

export type PreviewWorkspace = 'member' | 'coach' | 'admin';
export const PREVIEW_WORKSPACES: readonly PreviewWorkspace[] = ['member', 'coach', 'admin'];

/** The workspaces the open preview opens, from GET /public/config: all three when the list is absent; only the known
    names it lists otherwise (anything that is not a list opens none). */
export function previewWorkspacesFrom(config: unknown): PreviewWorkspace[] {
  const list = config && typeof config === 'object' ? (config as { openPreviewWorkspaces?: unknown }).openPreviewWorkspaces : undefined;
  if (list === undefined) return [...PREVIEW_WORKSPACES];
  if (!Array.isArray(list)) return [];
  return PREVIEW_WORKSPACES.filter((w) => list.includes(w));
}

/** Whether the server offers the open preview at all, read as lib/auth.tsx and the sign-in screens read it. */
function previewOffered(config: unknown): boolean {
  return !!(config && typeof config === 'object' && (config as { openPreview?: unknown }).openPreview);
}

/** Whether a workspace opens without signing in: the open preview is on and lists it. */
export function previewOpens(config: unknown, workspace: PreviewWorkspace): boolean {
  return previewOffered(config) && previewWorkspacesFrom(config).includes(workspace);
}

/** A server whose open preview leaves at least one workspace with its sign-in. */
export function previewNarrowed(config: unknown): boolean {
  return previewOffered(config) && previewWorkspacesFrom(config).length < PREVIEW_WORKSPACES.length;
}

/** Nobody is signed in on this device (a cold start, a session the server ended): the workspace to ask the server for a
 *  session of, or null to ask for none (the sign-in screens take over). `remembered`: the sign-in chosen last time on
 *  this device, null before any choice.
 *  - Every workspace opens: the remembered one, else the member's (the earlier behaviour).
 *  - Only some open: the remembered one when the preview opens it. Null when it does not (its sign-in form), and null
 *    before any choice (the chooser). */
export function previewOnStart(config: unknown, remembered: PreviewWorkspace | null): PreviewWorkspace | null {
  if (!previewOffered(config)) return null;
  if (!previewNarrowed(config)) return remembered ?? 'member';
  return remembered !== null && previewOpens(config, remembered) ? remembered : null;
}

/** A sign-out the person chose, from the workspace `was` (null when nobody was signed in): the workspace to open a
 *  fresh session of, or null for a plain sign-out (the caller goes to a sign-in or to the chooser).
 *  - Every workspace opens: the same workspace again, the member's when nobody was signed in (the earlier behaviour).
 *  - Only some open: null, whichever workspace it was. */
export function previewAfterSignOut(config: unknown, was: PreviewWorkspace | null): PreviewWorkspace | null {
  if (!previewOffered(config) || previewNarrowed(config)) return null;
  return was ?? 'member';
}

/** Whether that plain sign-out also forgets the sign-in chosen on this device, so the chooser comes next (and at the
 *  next cold start) instead of the same workspace opening again by itself: only on a server that opens only some
 *  workspaces, and only when leaving one it opens. A workspace that keeps its sign-in stays remembered, as without
 *  the open preview. */
export function previewForgets(config: unknown, was: PreviewWorkspace | null): boolean {
  return previewNarrowed(config) && was !== null && previewOpens(config, was);
}

/** The sign-in screen of a workspace the preview opens, reached with no session: whether it leads to the chooser
 *  instead of opening that workspace by itself. Only on a server that opens only some workspaces, and only while no
 *  sign-in is chosen on this device (before any choice, or after a sign-out that forgot it). */
export function previewWaitsForChoice(config: unknown, remembered: PreviewWorkspace | null): boolean {
  return previewNarrowed(config) && remembered === null;
}

/** The workspace each role signs in to, as lib/auth WORKSPACE_OF_ROLE reads it (an owner uses the administrators'). */
const WORKSPACE_OF_ROLE: Readonly<Record<string, PreviewWorkspace>> = { member: 'member', coach: 'coach', admin: 'admin', owner: 'admin' };

/** A staff build's door of a workspace the preview opens, reached with a session on the device (the chooser shows
 *  "Signed in as …" and keeps its doors; components/openPreview usePreviewDoor): whether the door goes on to that
 *  session's home. Only a session of the door's own workspace does. Another workspace's session is replaced by one of
 *  the door's workspace, which the door opens as it does with no session (the chooser says that signing in as someone
 *  else replaces the session), so the coach door never leads into the member workspace. */
export function previewDoorGoesHome(workspace: PreviewWorkspace, role: string | null | undefined): boolean {
  return typeof role === 'string' && WORKSPACE_OF_ROLE[role] === workspace;
}

/** The member flows around signing in (the phone code, registration, password reset): whether the open preview takes
 *  them over, so they lead to the member sign-in, which opens the session. Only while the preview opens the member
 *  workspace, and the sign-in chosen on this device (the member's before any choice) is one it opens too: someone at
 *  a sign-in the preview leaves alone resets a password as on a server without the preview. */
export function previewTakesFlows(config: unknown, remembered: PreviewWorkspace | null): boolean {
  return previewOpens(config, 'member') && previewOpens(config, remembered ?? 'member');
}

/** A staff build's open-preview requests (lib/auth openPreview), one at a time.
 *  - ask(): the same workspace while its request is under way gets that request (two taps of one door send one); another
 *    workspace sends its own, and the earlier request is no longer wanted.
 *  - drop(): something changed on the device (someone signed in or out, or a door was chosen). The request under way is
 *    no longer wanted, unless it is for the workspace named: drop(workspace) keeps a request for that same workspace
 *    (the door chosen; in lib/auth also the workspace a sign-out leaves, which a second tap on Sign out asks for again).
 *  `send` makes the request and asks `wanted()` once the answer is in, before it keeps anything of it, and when it
 *  fails: false, and it keeps nothing (no session stored, no door remembered) and fails as dropped. */
export type PreviewRequests<T> = {
  ask: (workspace: PreviewWorkspace, send: (wanted: () => boolean) => Promise<T>) => Promise<T>;
  drop: (keep?: PreviewWorkspace) => void;
};

export function previewRequests<T>(): PreviewRequests<T> {
  let current: { workspace: PreviewWorkspace; request: Promise<T>; unwanted: () => void } | null = null;
  const drop = (keep?: PreviewWorkspace): void => {
    if (current && current.workspace !== keep) { current.unwanted(); current = null; }
  };
  const ask = (workspace: PreviewWorkspace, send: (wanted: () => boolean) => Promise<T>): Promise<T> => {
    if (current?.workspace === workspace) return current.request;
    drop(workspace);
    let wanted = true;
    const request: Promise<T> = send(() => wanted).finally(() => { if (current?.request === request) current = null; });
    current = { workspace, request, unwanted: () => { wanted = false; } };
    return request;
  };
  return { ask, drop };
}
