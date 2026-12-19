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

/** The member flows around signing in (the phone code, registration, password reset): whether the open preview takes
 *  them over, so they lead to the member sign-in, which opens the session. Only while the preview opens the member
 *  workspace, and the sign-in chosen on this device (the member's before any choice) is one it opens too: someone at
 *  a sign-in the preview leaves alone resets a password as on a server without the preview. */
export function previewTakesFlows(config: unknown, remembered: PreviewWorkspace | null): boolean {
  return previewOpens(config, 'member') && previewOpens(config, remembered ?? 'member');
}
