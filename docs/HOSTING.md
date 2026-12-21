# Hosting the Bioptime demo

This guide puts the Bioptime demo on the internet, so that you and the people you invite can open it in a browser
and in the phone app. It is written for a person who is not a developer. You need a GitHub account that can see this
repository and an email address for a free Render account.

The facts about Render and Railway below were checked on 19 December 2026. Hosting companies change their plans
often. Where a fact could not be checked, the text says "not checked" and gives you a way out if it turns out wrong.
The names of Render's pages and buttons were not checked on Render itself and may differ slightly.

Words used in this guide:

- **Host**: the company whose computers run the demo for you (here Render, or Railway as the fallback).
- **Deploy**: the host fetches this repository, builds the demo from it and starts it.
- **Repository**: the project's files on GitHub. A **branch** is one line of work in it; the main one is the default.
- **Blueprint**: the file `render.yaml` in this repository. It tells Render what to build, so you do not have to.
- **Environment variable**: a named setting you type into the host's pages, such as a password. The demo reads it
  when it starts.
- **Authenticator app**: a phone app that shows a new six-digit code every 30 seconds, such as Google Authenticator or
  Microsoft Authenticator.
- **Log**: the lines the demo writes while it runs. The host shows them on a page called Logs.

## What you get

- One address, such as `https://bioptime-demo.onrender.com`, with the website, the member portal, the coach
  workspace and the administrator workspace.
- The demo data: synthetic members, coaches, packages, blood tests and bookings. Nothing in it is real, payments are
  simulated and no email or text message is sent.
- The member and coach workspaces open without signing in. The administrator workspace stays closed unless you choose
  an administrator password (step 4 below).
- It is a demo, not a product for real people: see "What this demo is not" at the end.

## Deploy on Render (the recommended way)

1. Open this link in a browser:
   `https://render.com/deploy?repo=https://github.com/tanujbagai/bioptime-platform`
2. Sign in to Render, or create a free account. If Render asks to connect your GitHub account, allow it: Render needs
   it to read the repository.
3. Render shows the Blueprint: one web service called `bioptime-demo` on the free plan, and two boxes to fill in.
4. Fill in the two boxes, or leave either one empty (empty means "off"):
   - **PREVIEW_GATE_PASSWORD**: one password in front of the whole site. Everyone you invite then needs it once per
     browser. Use at least 8 characters. Leave it empty for a site that anyone with the address can open.
   - **DEMO_ADMIN_PASSWORD**: the password of the administrator door. Use 10 to 200 characters, and choose a new one:
     the passwords printed in the README do not work here, and the demo refuses to start with one of them. Leave it
     empty to keep the administrator door closed.
5. Press the button that creates the service (its exact label was not checked; it may say "Apply" or "Deploy
   Blueprint").
6. Wait. The first build takes several minutes (not measured on Render). Then the demo starts and prepares its
   data, which takes about a minute more (see "How long a start takes").
7. Open the address Render shows (see "Where the address appears"). You see the website, or first the preview
   password page if you set one.

Keep both passwords somewhere safe, such as a password manager. Render keeps them for you too, on the service's
Environment page.

## The two passwords in more detail

**The preview password** (`PREVIEW_GATE_PASSWORD`) hides everything behind one page that asks for it. Visitors type
only the password. The phone app asks for a user name as well: it is `bioptime`. Without the preview password, anyone
who learns the address can use the member and coach workspaces. With it, only the people you give it to can.

**The administrator password** (`DEMO_ADMIN_PASSWORD`) opens the administrator and owner accounts of the demo. Signing
in also needs a code from an authenticator app (see "Sign in as administrator"). Without this password the
administrator door is closed, and no password from the README opens it.

## Where the address appears

- In Render, open the Dashboard and then the `bioptime-demo` service: its page shows the address.
- It comes from the service name. If `bioptime-demo` is already taken by someone else, Render adds a few random
  letters to the end. The address cannot be changed later (checked 19 December 2026).
- The demo also writes it in its log when it starts, on the line `public origin https://...`.

## Sleeping, waking and data that resets

These are the limits of Render's free plan (checked 19 December 2026):

- **It sleeps when idle.** After 15 minutes without visitors the service stops. The next visitor wakes it. Render says
  waking takes about one minute. After that the demo prepares its data again (next section), so expect one to two
  minutes in all. Meanwhile a browser shows a waiting page, and the phone app shows "Service not reached".
- **The data resets.** The service's disk is wiped at every sleep, every restart and every deploy. Each start begins
  again from the same demo data, so anything you or your visitors changed is gone, and everyone is signed out.
- **Every push redeploys.** When someone pushes a change to the server's files on the branch the service follows, Render
  builds and starts it again, which also resets the data. Changes to only the phone app, the desktop app or the
  documents should not start a deploy (the Blueprint says so; not checked on a live service).
- **Keeping it awake.** No published rule from Render allows or forbids sending the demo a request every few minutes to
  stop it sleeping: Render's own article says such a service never reaches the idle limit and uses 720 to 744 of the
  750 free hours a month, while an old answer on Render's community forum calls it abuse and Render's acceptable-use
  policy forbids getting round usage limits in general. Nothing like that is built in, and the choice is yours.
- **Paying.** A paid instance (about 7 US dollars a month) stops the sleeping only. It does not keep the data: the disk
  is still wiped at every restart and deploy. Keeping the data needs a persistent disk as well (about 0.25 US dollars
  per GB a month, paid plans only), mounted at `/data`. A disk also rules out deploys without a short pause. Whether
  the demo can write to a Render disk was not checked here; if it cannot, its log says "/data cannot be written to by
  this server's user" (see "Settings the demo refuses").
- **Email.** Free services cannot send email. That changes nothing today: the demo sends no email.

## How long a start takes

Measured here on 19 December 2026 with the same image, limited to a tenth of a processor and 512 MB of memory, as on
Render's free plan:

- The address answers within about 2 seconds of the start, with a page that says "Starting, about a minute" and
  reloads itself every 5 seconds. Render's health check (its regular "are you there" request) is answered from then on.
- The demo itself was ready after 48 to 56 seconds (four starts: 47.6, 52.4, 55.9 and 56.0 seconds). Most of that is
  preparing the demo data.
- A start that finds its data already there (only possible with a persistent disk) was ready after 13 seconds.

These numbers do not include Render's own wake-up time.

## Connect the phone app

The phone app needs the demo's address once. The download page of the demo's own website explains it too: open the
address and add `/download#connect`.

1. Open the app. On its first screen press "Change the server address (testers)" at the bottom. If the app says
   "Service not reached", press "Set the server address" instead.
2. Type the demo's address, such as `https://bioptime-demo.onrender.com`, into "Address".
3. If you set a preview password: type `bioptime` into "Preview username" and the preview password into "Preview
   password". Otherwise leave both empty.
4. Press "Use this address". The app answers with a line that starts "Now using", followed by the address.

Already signed in? Members find the same screen under Profile, Settings, About, "Server (testers)". Coaches and
administrators find it under More, Account, "Server (testers)".

What you then see in the all-in-one app: three doors. Member and coach open a prepared account without signing in.
The administrator door shows the sign-in form; it takes your administrator password and then an authenticator code.
Each sign-out returns to the three doors. After the host has slept, a phone that chose member or coach gets a fresh
session by itself, and an administrator sees the form with "Your session ended". While the demo wakes, the app shows
"Service not reached" and looks again by itself after 3, 5 and 8 seconds and then every 15 seconds, as long as nobody
is signed in.

These steps follow the app's own screens; they were not walked on a real phone here. A check worth doing once on a
phone: first launch shows three doors; member and coach open without signing in; the administrator door accepts your
password and a code; each sign-out returns to the three doors; close the app completely and open it again after each.

## Sign in as administrator

This needs the administrator password you chose (`DEMO_ADMIN_PASSWORD`) and an authenticator app on your phone.

Add the demo to the authenticator app once. The key is the demo's published key, the same for every copy of the demo:
`JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP`

- **Google Authenticator**: tap the + button, tap "Enter a setup key", type a name such as "Bioptime demo", type the
  key above, leave the type on "Time based", tap "Add".
- **Microsoft Authenticator**: tap the + button, tap "Other account (Google, Facebook, etc.)", tap "Or enter code
  manually", type a name such as "Bioptime demo" and the key above, tap "Finish".

The button names are those of the apps' recent versions and were not checked on a phone here; if yours differ, look
for "enter a key" or "enter manually", and choose a time-based code.

Then sign in:

1. Open the demo's address followed by `/login/admin`, such as `https://bioptime-demo.onrender.com/login/admin`.
2. Email: `admin@demo.bioptime.test`. Password: your administrator password. Press "Continue".
3. The page asks for the "Authenticator code". Type the six digits your app shows now. Press "Verify and sign in".

The same password and code also open the owner accounts listed in the README (`owner@demo.bioptime.test` and the
two placeholders). Because the key is published, the password is the only secret here: keep it to yourself.

Five wrong passwords or codes in a row lock that account for 10 minutes, and then it unlocks by itself. Anyone who can
reach the sign-in page can do that on purpose to keep you out for a while; with a preview password set, only the
people who know it can reach the page.

## Change the passwords, or turn the preview password on or off later

1. In Render, open the `bioptime-demo` service and then its Environment page.
2. To turn the preview password on, add `PREVIEW_GATE_PASSWORD` with a password of at least 8 characters, or change
   its value. To turn it off, delete the variable or empty it.
3. To open, change or close the administrator door, do the same with `DEMO_ADMIN_PASSWORD`.
4. Save. Render then starts the demo again (the button may offer "Save and deploy"; that label was not checked).

Starting again resets the data and signs everyone out, as any restart does. Do not change or delete `SESSION_SECRET`
or `TOKEN_SECRET`: Render made them for you, and a new `SESSION_SECRET` also makes everyone type the preview password
again.

## Settings the demo refuses

The demo refuses to start, rather than start in a way that is unsafe or would not work. It then writes one line in
the log that starts `the server was not started:` and says what to change. In Render the log is on the service's Logs
page. The refusals you may meet:

- `DEMO_ADMIN_PASSWORD was refused (Use at least 10 characters)`: choose a longer administrator password.
- `DEMO_ADMIN_PASSWORD was refused (it is one of the demo passwords the README publishes)`: choose your own.
- `PREVIEW_GATE_PASSWORD is shorter than 8 characters`: choose a longer preview password.
- `OPEN_PREVIEW_WORKSPACES lists admin`: someone added `admin` to the list of workspaces that open without signing in.
  Without a preview password that would open the administrator workspace to the whole internet. Take `admin` out of
  the list, or set a preview password.
- `DEMO_STAFF_HELPERS=1 hands an administrator's reset link and authenticator code to anyone`: set it to 0 or delete
  it, or set a preview password.
- `/data cannot be written to by this server's user ...`, or another line with `cannot be written to` or `could not be
  saved in`: the folder the demo keeps its data in belongs to another user (on a host, usually the disk or volume
  mounted at `/data`). On Railway, see the note there.

## Good to know

- **Never put real people's data in the demo.** The member and coach accounts keep the passwords printed in the
  README, and with the default settings their workspaces open without signing in at all. Only the administrator and
  owner accounts are locked.
- **Rate limits.** The demo limits how often one visitor's address may try to sign in. On Render it reads the visitor's
  address from Render's own proxy, which is assumed to connect from a private network address. That assumption was not
  checked on a live Render service. If it is wrong, all visitors share one limit (for example about 20 sign-ins per 10
  minutes between them), which is a nuisance but not a risk.
- **Memory.** The demo used about 72 to 78 MB of memory at rest after its start and after 200 mixed requests, and at
  most 109 to 140 MB in these tests. The request guards' own tests put its peak at 331 MB under a deliberate flood of
  large requests, so the free plan's 512 MB is enough and 256 MB would not be.

## If something does not go as described

Four things about Render could not be checked on 19 December 2026. For each, the way out:

- **Render asks for a card.** Render says the free plan needs no card, but its fraud check sometimes asks for one (a
  small amount is held and then released). If you do not want to give one, use Railway instead (next section).
- **The region is refused.** The Blueprint asks for Singapore, the closest region to India; whether Render's free plan
  is offered there was not checked. If Render refuses it, open `render.yaml` on GitHub, press the pencil to edit it,
  change `region: singapore` to `region: oregon`, commit the change, and open the deploy link again. The region cannot
  be changed after the first deploy.
- **An empty box is refused.** If Render will not accept an empty preview or administrator password box, type a value
  of at least 10 characters that is not one of the README's passwords (the demo refuses shorter ones), finish the
  deploy, then delete that variable on the service's Environment page and save.
- **The demo is on another branch.** The link above deploys the default branch. For another branch, add
  `/tree/BRANCH-NAME` to the end of the repository address in the link. A branch name that contains a slash (such as
  `claude/something`) may not work in that form (not checked); then merge the work into the default branch first.

## The fallback: Railway

Railway's free plan suits you if Render insists on a card, or if the demo data must survive sleeping. Facts from
Railway's pages as returned by a search on 19 December 2026 (Railway's own site could not be opened from here, so
none of this was checked on the page itself): the free plan includes 5 US dollars of use a month with no card; one
project with up to three services, each with up to 0.5 GB of memory; one volume (a disk that is kept) of 0.5 GB;
services sleep after 5 to 10 minutes without traffic and wake on the next request, and the first request after a
sleep may fail.

1. Sign in at `railway.com` with your GitHub account.
2. Choose New Project, then Deploy from GitHub repo, then this repository. Railway finds the `Dockerfile` and builds
   it.
3. In the service, open Variables and add the ones you want: `PREVIEW_GATE_PASSWORD`, `DEMO_ADMIN_PASSWORD`, and
   `RAILWAY_RUN_UID` with the value `0`. The demo runs as an ordinary user, while Railway's volumes are said to belong
   to the system's main user; this setting runs the demo as the main user so that it can write to the volume. (Both
   are from memory and were not checked. Tested here with a folder of the main user in place of the volume: the demo
   refused to start, its log saying "/data cannot be written to by this server's user"; run as the main user, it
   started and kept its data.)
4. Open Settings, then Networking, and press Generate Domain. The demo reads this address by itself.
5. Add a volume to the service with the mount path `/data`.
6. In Settings, set the health check path to `/api/health`.
7. Deploy again so that the new settings are used.

On Railway the data is kept on the volume, so changes made by visitors stay, and the demo's dates (today's bookings,
yesterday's meals) slowly age. To start afresh, delete the volume and add a new one with the mount path `/data`.

## What this demo is not

This is a demo for showing the product. It is not set up for real members, real payments, real laboratory orders
or real health data: the passwords are published, the data resets, nothing is backed up, and several services are
stand-ins. What a real launch needs is listed in `docs/PRODUCTION_READINESS.md`.

## For developers

- The image is built from the `Dockerfile` at the root of the repository: `docker build -t bioptime-demo .`, then for
  example `docker run --network host -e PORT=3000 bioptime-demo`. It holds Node, the server as one file with its
  database migrations, the portal, the built-in website and the exercise media (357 MB unpacked, about 104 MB as a
  saved archive), and runs as the `node` user with `BIOPTIME_PROFILE=hosted`.
- The hosted profile (`apps/api/src/hosted.ts`) fills in what a host does not: the address (from
  `RENDER_EXTERNAL_URL`, `RAILWAY_PUBLIC_DOMAIN`, `FLY_APP_NAME` or `KOYEB_PUBLIC_DOMAIN`), port 3000 unless `PORT`
  is set, demo mode, member and coach without signing in, and the data folder: `DATA_DIR`, else `/data` when it can
  be written to, else `apps/api/data`. Secrets that are not set are generated once and kept in
  `<data folder>/hosted-secrets.json`, which belongs with the data.
- A first start seeds the demo data on a second thread while the port already answers: `GET /api/health` with
  `{"ok":true,"starting":true}`, other `/api/` addresses with 503 `STARTING` and `Retry-After: 5`, and pages with the
  "Starting" page. A stop asked for during that time ends the process at once with exit code 0. A stop asked for in the
  first two seconds or so of a container at a tenth of a processor, before the start-up code runs, is not seen (Node
  is process 1, which receives a stop only once it has a handler for it), and Docker ends the container after its
  grace period instead.
- Starting the hosted profile inside a checkout of this repository without `DATA_DIR` uses the checkout's own demo
  database and locks its administrator and owner accounts until `npm run api:reset-demo`.
