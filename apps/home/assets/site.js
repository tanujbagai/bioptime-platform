/* Shared helpers of the built-in site's page scripts (apps/home). Each page that talks to the service loads its own
   small module, and they all import this one: one way to call the API, one way to show a result, one way to mark a
   field. Text is always written with textContent, never as HTML, so nothing a person or the server sends can become
   markup. The server's policy allows scripts from files only, which is why no page carries script of its own. */

/** A refusal from the API in the product's own shape: { error: { code, message, details } }. */
export class ApiError extends Error {
  constructor(status, code, message, details, body, retryAfter) {
    super(message);
    this.status = status; this.code = code; this.details = details; this.body = body; this.retryAfter = retryAfter;
  }
}

/* A hosted server may sit behind a preview password. Its cookie can run out while a page is open; the API then
   answers 401 with a GATE_ code, and loading the page again brings up the password page. At most once a minute, so
   a server that keeps refusing cannot send the page round in circles. */
function reloadForGate() {
  const key = 'bp.gateReload';
  let last = 0;
  try { last = Number(window.sessionStorage.getItem(key)) || 0; } catch { /* storage blocked: no reload */ return; }
  if (Date.now() - last < 60000) return;
  try { window.sessionStorage.setItem(key, String(Date.now())); } catch { return; }
  window.location.reload();
}

/** Calls the API on this server with the browser's session. Returns the JSON answer or throws an ApiError. */
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method, credentials: 'same-origin', cache: 'no-store',
      // the client header marks a deliberate call from this site: the API refuses changes without it
      headers: { accept: 'application/json', 'x-bioptime-client': 'web', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'The service could not be reached. Check the connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON: a host's waking page, or nothing at all */ }
  if (res.ok && data !== null && typeof data === 'object') return data;
  const e = data && typeof data === 'object' && data.error && typeof data.error === 'object' ? data.error : {};
  const code = typeof e.code === 'string' ? e.code : res.ok ? 'BAD_ANSWER' : 'HTTP_' + res.status;
  if (res.status === 401 && code.startsWith('GATE_')) reloadForGate();
  const retryAfter = Number(res.headers.get('retry-after')) || 0;
  let message = typeof e.message === 'string' && e.message ? e.message : 'The service gave an answer this page could not read. Try again in a minute.';
  if (res.status === 429) {
    // the limits here count over ten minutes, so the wait comes from the server's own header when it sends one
    const minutes = Math.ceil(retryAfter / 60);
    message = minutes > 1 ? `Too many tries from this connection. Try again in about ${minutes} minutes.` : 'Too many tries from this connection. Try again in a minute.';
  }
  throw new ApiError(res.status, code, message, e.details, data, retryAfter);
}

let configPromise = null;
/** What this server says about itself (GET /api/public/config); null when it cannot be read. A good answer is kept
    for the life of the page. A failed read is not: the next caller asks again, because a host that was asleep has
    woken by then and a second try from the same page must be able to work. */
export function config() {
  if (!configPromise) configPromise = api('GET', '/public/config').catch(() => { configPromise = null; return null; });
  return configPromise;
}

/** Whether the server opens this workspace ('member', 'coach' or 'admin') without signing in. A server that sends
    no list opens all three, as the portal reads it. */
export function opensWithoutSignIn(cfg, workspace) {
  if (!cfg || cfg.openPreview !== true) return false;
  return Array.isArray(cfg.openPreviewWorkspaces) ? cfg.openPreviewWorkspaces.includes(workspace) : true;
}

/** Whether this server keeps its messages in an outbox instead of sending them, as every demonstration does. The
    pages then show the link a message would have carried, when the API hands it over (demoToken). */
export function sendsNoEmail(cfg) {
  return !cfg || cfg.emailDelivered !== true;
}

/** A mobile number as the API takes it: without the spaces, brackets and dashes people write it with, and without a
    "(0)" after the country code, the trunk digit dialled only from inside the country (+44 (0)20 is +4420). */
export function phoneForApi(value) {
  return String(value).trim().replace(/^(\(?\+\d{1,3}\)?)\s*\(0\)/, '$1').replace(/[\s()-]/g, '');
}

/** Where someone signs in to their own account, by the kind of account. The member page's ?account=own shows the
    sign-in form even where the member door opens the shared sample account without signing in; elsewhere the page is
    the same as without it. The doors themselves stay plain links to the three pages. */
export const SIGN_IN_OF = { member: '/login/client?account=own', coach: '/login/coach', admin: '/login/admin', owner: '/login/admin' };

/** The readable cookie the server sets beside the session cookie. It holds no secret: it only says a session may exist. */
export function signedInHint() {
  return document.cookie.split(';').some((c) => c.trim() === 'bp_signed_in=1');
}

/** The signed-in account, or null. Asks the server only when the hint cookie is there, so a signed-out visitor makes
    no failing request; a hint that outlived its session is removed. A refusal by the preview password (a GATE_ code)
    says nothing about the session, so the hint stays. */
export async function whoAmI() {
  if (!signedInHint()) return null;
  try {
    const r = await api('GET', '/auth/me');
    return r && r.user ? r.user : null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401 && !e.code.startsWith('GATE_')) document.cookie = 'bp_signed_in=; Max-Age=0; path=/';
    return null;
  }
}

/** Where each kind of account works. */
export const WORKSPACE_OF = { member: 'member', coach: 'coach', admin: 'admin', owner: 'admin' };
export const HOME_OF = { member: '/client', coach: '/coach', admin: '/admin', owner: '/admin' };

/* ---------- the page ---------- */

export function $(selector, root = document) { return root.querySelector(selector); }

/** Makes an element; children are text or elements, never markup. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : String(v)); }
  for (const c of children) { if (c !== undefined && c !== null && c !== false) node.append(c); }
  return node;
}

export function show(node, on = true) { if (node) node.hidden = !on; }

/** Shows one notice in a status box, in place of what was there. kind: 'info', 'success' or 'error'. Lines are text or
    elements. Returns the notice so a caller can add a button to it. */
export function notice(box, kind, title, ...lines) {
  const n = el('div', { class: kind === 'info' ? 'notice' : `notice notice-${kind}` }, el('strong', { class: 'noticeTitle' }, title));
  for (const line of lines) { if (line) n.append(typeof line === 'string' ? el('p', {}, line) : line); }
  box.replaceChildren(n);
  return n;
}

export function clearNotice(box) { if (box) box.replaceChildren(); }

/** Marks a field as wrong and says why, right under it; screen readers hear the reason with the field. */
export function setFieldError(input, message) {
  clearFieldError(input);
  const id = `${input.id}-error`;
  input.setAttribute('aria-invalid', 'true');
  const described = (input.getAttribute('aria-describedby') || '').split(' ').filter(Boolean);
  input.setAttribute('aria-describedby', [...described, id].join(' '));
  // right under the field: after its hint when it has one, after the label that wraps a tick box, else after the field
  const hint = described.map((d) => document.getElementById(d)).find(Boolean);
  (hint || input.closest('label') || input).insertAdjacentElement('afterend', el('p', { class: 'fieldError', id }, message));
}

export function clearFieldError(input) {
  const id = `${input.id}-error`;
  input.removeAttribute('aria-invalid');
  const described = (input.getAttribute('aria-describedby') || '').split(' ').filter((d) => d && d !== id);
  if (described.length) input.setAttribute('aria-describedby', described.join(' ')); else input.removeAttribute('aria-describedby');
  const old = document.getElementById(id);
  if (old) old.remove();
}

export function clearFieldErrors(form) {
  for (const input of form.querySelectorAll('[aria-invalid="true"]')) clearFieldError(input);
}

/** Puts the first wrong field in view and under the cursor. */
export function focusFirstError(form) {
  const first = form.querySelector('[aria-invalid="true"]');
  if (first) first.focus();
  return !!first;
}

/** A button while its request runs: no second press, and a spinner in place of the label. */
export function busy(button, on) {
  if (!button) return;
  if (on) { button.setAttribute('aria-busy', 'true'); button.disabled = true; } else { button.removeAttribute('aria-busy'); button.disabled = false; }
}

/** The forms are sent by script, so their buttons start switched off in the page (a note says why when script is
    off). This switches them on once the page's script runs. */
export function enable(root = document) {
  for (const b of root.querySelectorAll('[data-needs-script]')) b.disabled = false;
}

/** The API's field problems (400 VALIDATION_FAILED: details [{ path, message }]) put under the fields they name.
    names maps an API field to its input and to plain words for the usual problems. Returns whether any was placed. */
export function showValidation(err, names) {
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_FAILED' || !Array.isArray(err.details)) return false;
  let placed = false;
  for (const d of err.details) {
    const entry = names[String(d && d.path)];
    if (!entry || !entry.input) continue;
    if (entry.input.getAttribute('aria-invalid') === 'true') continue; // the first problem of a field is enough
    setFieldError(entry.input, entry.say || String(d.message || 'Check this field.'));
    placed = true;
  }
  return placed;
}

/** A query value such as ?token=, trimmed; '' when absent. */
export function queryValue(name) {
  return (new URLSearchParams(window.location.search).get(name) || '').trim();
}

/** Takes a one-time token out of the address bar once it has been used, so it is not kept in the history or copied by
    mistake with the address. */
export function dropQuery() {
  try { window.history.replaceState(null, '', window.location.pathname); } catch { /* an old browser: the address stays */ }
}
