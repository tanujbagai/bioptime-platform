/* The open preview (GET /public/config → openPreview: the server's owner offers a prepared member account for a
   preview).
   - The client app (STAFF_APP off; BUILD §7.4, owner decision D4): the member sign-in draws its form as always and,
     while the server offers the preview, a one-tap "Continue without signing in" card (usePreviewOffer, drawn by
     src/flow/auth/PreviewCard). Nothing is asked of the server until that tap: then one POST /auth/open-preview with
     the member workspace, and Home. A refusal (too many attempts, no answer) is said under the card's button and the
     form stays usable. The phone code, registration and password reset draw their forms too; a screen opened with a
     session already on this device goes to that session's home instead (usePreviewAway).
   - A staff build keeps the earlier behaviour (usePreviewDoor, OpeningPreview, PreviewDoorScreen): a sign-in screen
     reached with no session asks the server for a session of its workspace (lib/auth openPreview) and goes to that
     workspace's home, showing only "Opening Bioptime…" meanwhile, never the form. When that fails, the screen shows
     the reason and one "Open Bioptime" button instead. A failure the app already met by itself (on start or on
     sign-out) is shown the same way instead of being tried again at once. Reached with a session of its own workspace,
     the screen goes to that session's home; with another workspace's session (the chooser keeps its doors while one is
     on the device) it opens its own workspace, which replaces that session (lib/auth ends it on the server), so a door
     never leads into the workspace of another. Until the app has read the server's settings (useAuth().ready) the
     screen shows a spinner.
   - A staff build and the server's list (openPreviewWorkspaces; lib/openPreview holds the rules): all of the above
     holds only for a workspace the preview opens. A workspace the server does not list is treated exactly as on a
     server without the open preview: its screen draws the normal sign-in form (no door, no card, no redirect of the
     flows around it), so an administrator signs in with a password and an authenticator code as usual. On a server
     that opens only some workspaces, a door reached before any sign-in is chosen on this device leads to the chooser
     instead of opening by itself, and the "did not open" screen keeps a link to the chooser, so a sign-in the server
     kept stays within reach. A server that sends no list opens all three, as before.
   When the server stops offering the open preview, a 404 makes lib/auth read its settings again: openPreview is then
   absent, the card goes (client) and the forms come back (staff). A staff build does the same when the server says
   the workspace is not one it opens (lib/auth previewWithdrawn). */
import { Link } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { ApiError } from '@/lib/api';
import { CHOOSER, homeFor, openPreviewFailure, previewWithdrawn, useAuth, WORKSPACE_SIGN_IN, type Workspace } from '@/lib/auth';
import { SERVER_OVERRIDE_ALLOWED, STAFF_APP } from '@/lib/config';
import { previewDoorGoesHome, previewNarrowed, previewOpens, previewTakesFlows, previewWaitsForChoice } from '@/lib/openPreview';
import { Button, Loading, Notice, Screen } from '@/components/ui';
import { ServerNotice } from '@/components/serverNotice';
import { colors, font, space } from '@/theme';

/** What PreviewDoorScreen says when the server gave no reason it can show. */
const NOT_OPENED = 'Bioptime could not be opened just now. Try again in a moment.';

export type PreviewDoor = {
  /** Where to go now instead of drawing this screen, or null: the workspace home (the open preview, with a session of
   *  this workspace), or the chooser (a server that opens only some workspaces, before any sign-in is chosen on this
   *  device). */
  home: string | null;
  /** Show OpeningPreview instead of the form: the session is being opened, or the app is still starting. */
  opening: boolean;
  /** The open preview is opening a session (OpeningPreview says so); false while the app is only starting. */
  announce: boolean;
  /** The open preview could not open a session: show PreviewDoorScreen (the reason and one button), never the form. */
  failed: boolean;
  /** Why the session could not be opened, while `failed`; null otherwise. */
  error: string | null;
  retry: () => void;
};

export function usePreviewDoor(workspace: Workspace): PreviewDoor {
  const { ready, config, user, openPreview, previewError, lastWorkspace } = useAuth();
  const on = STAFF_APP && !!config?.openPreview; // the client app opens the preview only on a tap (usePreviewOffer)
  // a workspace the server's preview does not open keeps its sign-in form, exactly as on a server without the preview
  const opens = on && previewOpens(config, workspace);
  // a server that opens only some workspaces, and no sign-in chosen on this device: the chooser comes first
  const choose = opens && !user && previewWaitsForChoice(config, lastWorkspace);
  // a session of this door's workspace goes on to its home; another workspace's session is replaced by one of this
  // workspace, which the door opens as it does with no session (lib/openPreview previewDoorGoesHome)
  const own = !!user && previewDoorGoesHome(workspace, user.role);
  const tried = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async () => {
    tried.current = true;
    setBusy(true); setError(null);
    try { await openPreview(workspace); }
    catch (e) { setError(previewWithdrawn(e) ? null : openPreviewFailure(e)); }
    finally { setBusy(false); }
  }, [openPreview, workspace]);
  useEffect(() => {
    if (!ready || !opens || choose || own || tried.current) return;
    tried.current = true;
    if (previewError) return; // met by the app a moment ago (on start or sign-out): shown with the button, not tried again at once
    void open();
  }, [ready, opens, choose, own, previewError, open]);
  const waiting = opens && !choose && !own && (busy || (!tried.current && !previewError));
  const failed = ready && opens && !choose && !own && !waiting;
  return {
    home: opens && own && user ? homeFor(user.role) : ready && choose ? CHOOSER : null,
    opening: !ready || waiting,
    announce: waiting,
    failed,
    error: failed ? error ?? previewError ?? NOT_OPENED : null,
    retry: () => { void open(); },
  };
}

export type PreviewOffer = {
  /** Draw the "Continue without signing in" card: the server offers the open preview and nobody is signed in. */
  offer: boolean;
  /** The tap's request is under way. */
  busy: boolean;
  /** Why the last tap did not open the preview (shown under the card's button); null otherwise. */
  error: string | null;
  /** One POST /auth/open-preview for the member workspace; true once the session is open (the caller goes Home). */
  open: () => Promise<boolean>;
};

/** The client app's one-tap preview (BUILD §7.4): nothing is sent until open() is called, once per tap. A 404 means the
 *  server no longer offers it (lib/auth reads its settings again, so `offer` turns false and no reason is shown).
 *  A staff build draws the member form only where the preview does not open the member workspace (usePreviewDoor), and
 *  there the card is not offered: that sign-in is the normal one. */
export function usePreviewOffer(): PreviewOffer {
  const { ready, config, user, openPreview } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async () => {
    setBusy(true); setError(null);
    try { await openPreview('member'); return true; }
    catch (e) { setError(e instanceof ApiError && e.status === 404 ? null : openPreviewFailure(e)); return false; }
    finally { setBusy(false); }
  }, [openPreview]);
  if (STAFF_APP && !previewOpens(config, 'member')) return { offer: false, busy, error, open };
  return { offer: ready && !!config?.openPreview && !user, busy, error, open };
}

/** The member flows around signing in (the phone code, registration, password reset). `wait`: the app has not read the
 *  server's settings yet (on a phone the splash screen covers that moment). `to`:
 *  - the client app: the home of a session that was already on this device when the screen first knew (a link to it
 *    while signed in); a session the screen itself opens (registration, the phone code) does not move it, so its own
 *    next step (the email code, the Verified moment) still shows. Null otherwise: the form draws, preview or not.
 *  - a staff build in the open preview (nobody signs in there): with a session, its home; without one, the member
 *    sign-in, which opens the session (or says why it could not). Null without the open preview, and null where the
 *    preview does not open the member workspace or the sign-in chosen on this device (lib/openPreview
 *    previewTakesFlows): those sign in as usual, so the forms draw. */
export function usePreviewAway(): { to: string | null; wait: boolean } {
  const { ready, config, user, lastWorkspace } = useAuth();
  const arrived = useRef<boolean | null>(null); // a session was on the device when the screen first knew
  if (ready && arrived.current === null) arrived.current = !!user;
  if (!ready) return { to: null, wait: true };
  if (!STAFF_APP) return { to: arrived.current && user ? homeFor(user.role) : null, wait: false };
  if (!previewTakesFlows(config, lastWorkspace)) return { to: null, wait: false };
  return { to: user ? homeFor(user.role) : WORKSPACE_SIGN_IN.member, wait: false };
}

/** A staff build's sign-in while the open preview opens its session (announce), or while the app is starting. */
export function OpeningPreview({ announce = true }: { announce?: boolean }) {
  return <Screen>
    <View style={{ alignItems: 'center', justifyContent: 'center', paddingTop: space.xxl * 2, gap: space.sm }}>
      <Loading />
      {announce ? <Text style={{ color: colors.muted, fontSize: font.small }}>Opening Bioptime…</Text> : null}
    </View>
  </Screen>;
}

/** A staff build's sign-in when the open preview could not open a session: the reason and one button to try again.
 *  No email, password, Google, Apple or phone sign-in. ServerNotice and, for testers, the Server screen stay reachable.
 *  On a server that opens only some workspaces the chooser stays reachable too: the sign-in the server kept (the
 *  administrator's on the shared link) must not depend on another workspace opening. */
export function PreviewDoorScreen({ door }: { door: PreviewDoor }) {
  const { config } = useAuth();
  return <Screen>
    <View style={{ paddingTop: space.xxl, gap: space.md }}>
      <Notice kind="error" title="Bioptime did not open">
        <Text style={{ color: colors.muted, fontSize: font.small, lineHeight: 19 }}>{door.error ?? NOT_OPENED}</Text>
      </Notice>
      <Button title="Open Bioptime" onPress={door.retry} />
      <ServerNotice />
      {STAFF_APP && previewNarrowed(config) ? <Link href={CHOOSER} replace style={{ color: colors.accentText }}>Not you? Choose another sign-in</Link> : null}
      {SERVER_OVERRIDE_ALLOWED ? <Link href="/settings/server" style={{ color: colors.muted, marginTop: space.md }}>Change the server address (testers)</Link> : null}
    </View>
  </Screen>;
}
