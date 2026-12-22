# Bioptime for Windows and macOS

The desktop app is one window that shows Bioptime: the built-in site, the member, coach and administrator portals,
everything the browser version has. It can show either of two things:

- **This computer** (the built-in demo). The app starts its own Bioptime server on this computer and shows that. It
  works at once and without the internet, and it holds its own invented demo data: nobody else sees it, and it is not
  the data the phone app shows.
- **A Bioptime server.** The app shows a Bioptime server somewhere else, for example the hosted demo. This is the same
  data the phone app shows, so a change made on the phone appears here. It needs that server to be awake: a server on a
  free host sleeps when nobody uses it and takes a minute or two to wake up.

The app is unsigned (no paid certificate exists for it), so Windows and macOS warn before the first start. The steps
below say how to get past that, and what is not tried yet. If those warnings are a problem, the portal also runs in an
ordinary browser and can be installed from there: no installer, no warning.

## Which file to download

All files are on the releases page: `https://github.com/tanujbagai/bioptime-platform/releases/latest`.

| Computer | File |
| --- | --- |
| Windows 10 or 11, 64-bit | `Bioptime-windows-x64-setup.exe` |
| Mac with an Apple chip (M1 or later) | `Bioptime-mac-arm64.dmg` |
| Mac with an Intel processor | `Bioptime-mac-x64.dmg` |

To tell the two Macs apart: Apple menu, About This Mac. "Chip: Apple M..." needs the arm64 file; "Processor: ...
Intel ..." needs the x64 file. The Intel file does open on a Mac with an Apple chip, translated by Rosetta, but it
starts very slowly: on GitHub's Apple-chip test Mac the app from it took 102 to 122 seconds to answer (with the demo
data already prepared), the app from the Apple-chip file 7 or 8 seconds. The app needs macOS 13 or later.
`SHA256SUMS.txt` beside the files holds their checksums.

## Installing on Windows

1. Download `Bioptime-windows-x64-setup.exe`. The browser may say the file is not commonly downloaded; choose to keep
   it (the exact wording in Edge and Chrome was not checked).
2. Double-click it. Microsoft Defender SmartScreen shows a blue window, "Windows protected your PC". Click **More
   info**, then **Run anyway**. Microsoft's page on SmartScreen says that for a program with no signature the "User
   must choose "Run anyway" before the app can run"; the **More info** step comes from other sources and was not tried
   on a current Windows.
3. The installer puts the app in your own user folder (`%LOCALAPPDATA%\Programs\bioptime-desktop`) without asking
   for administrator rights, makes a Start menu entry and a desktop shortcut, and starts the app.

What to expect:

- **Smart App Control** (Windows 11) blocks unsigned programs outright, and there is no exception for one program.
  It judges a program every time it runs, not only when it is installed. Where it is on, use the portal in the
  browser instead (Microsoft's answer for unsigned programs is to turn Smart App Control off in Windows Security,
  App & browser control, which is each person's own decision).
- Every new version starts with no reputation, so the SmartScreen warning comes back with each update.
- A computer managed by an organisation may forbid **Run anyway**, and some antivirus programs quarantine unsigned
  installers.
- Removing the app (Settings, Apps) keeps its demo data; see "Where the data lives" to delete that too.

## Installing on macOS

1. Download the disk image for your Mac (see the table above) and open it. Drag **Bioptime** into **Applications**.
2. Double-click Bioptime in Applications. macOS refuses to open it, because it is not notarised by Apple. Close that
   message; do not choose Move to Trash.
3. Open the Apple menu, **System Settings**, **Privacy & Security**. Scroll down to **Security**: next to the message
   about Bioptime, click **Open Anyway**. (Apple's support page says the button is offered for about an hour after
   the blocked attempt; that detail was not reconfirmed.)
4. macOS asks once more; click **Open** and confirm with your password or Touch ID. From then on the app opens
   normally, until the next version, which needs the same approval.

Since macOS 15 the old shortcut (Control-click, Open) no longer gets past this warning. Apple's announcement: users
"will no longer be able to Control-click to override Gatekeeper" and "They'll need to visit System Settings >
Privacy & Security".

**If macOS says that Bioptime "is damaged and can't be opened"**, the only remedy is a command in Terminal
(`xattr -dr com.apple.quarantine /Applications/Bioptime.app`), and that is not something to ask of an ordinary user.
Use the portal in the browser instead.

The honest position: the app carries an ad-hoc signature (without any signature an Apple-chip Mac reports every app
as damaged), but not a developer certificate. electron-builder's own documentation is of two minds about such a
build: one page says of an ad-hoc signature "(app will only run on the machine that built it)", another says unsigned
apps "can still be run locally by approving them in System Settings". Apple's documented way is the Open Anyway
button above. Nobody has opened a downloaded copy on a real Mac yet, so which of the two messages appears (blocked,
or damaged) is not known. Removing the warnings needs paid signing (the Apple Developer Program, 99 US dollars a
year) or, on Windows, the Microsoft Store route (registering is free; Microsoft signs the package). Both are the
owner's decision; neither is built.

## The two modes, and how to switch

At the very first start the app shows the build's default server when the build carries one (the release workflow
gives it the address in the repository variable `BIOPTIME_API_BASE`, else the one line of `release-server.txt` at
the repository root), and this computer when it carries none. After that it remembers the last choice.

To switch, open the **Server** menu:

- **This computer (built-in demo)** starts the server on this computer and shows it.
- Below it, the server the app knows (the build's default and the last one connected to), by its name.
- **Connect to a server...** asks for an address. It must start with `https://` and name a host, for example
  `https://bioptime-demo.example.com`; nothing may follow the host name except a port. (`http://` is accepted only for
  `localhost` and `127.0.0.1`, for testing.)

While a server elsewhere is waking up, the window says "Connecting to ..." and what it has heard so far. It asks the
server every three seconds for up to three minutes; a server that is still preparing its demo data counts as not
ready yet. When three minutes pass, a message offers **Try again**, **Use this computer**, **Connect to another
server** and **Quit**. A server with a password page in front of it shows that page in the window. A certificate
that fails the check is never accepted.

The app keeps no password and fills in none: signing in happens in the page, as in a browser. Only one copy of the
app runs at a time; starting it again brings the open window to the front.

## The menu

- **File**: Home; Open in browser (the page shown, in the system browser); Print...; Show data folder; Open without
  signing in (on by default: the member, coach and administrator portals of the demo open without a sign-in, the
  administrator portal signed in as the demo's owner; switching it off restarts the demo on this computer with
  sign-in required); Reset demo data...; Quit. The last three before Quit apply only to "This computer" and are
  switched off while a server elsewhere is shown.
- **Edit**: the usual cut, copy, paste.
- **View**: Back, Forward, Reload, zoom, Full screen.
- **Server**: see above.
- **Window**, and **Help**: Downloads page (the releases page, in the system browser) and About Bioptime (version,
  commit, data folder, log file).

Closing the window ends the app, and with it the server on this computer.

## Where the data lives

| System | The app's folder |
| --- | --- |
| Windows | `%APPDATA%\Bioptime` |
| macOS | `~/Library/Application Support/Bioptime` |
| Linux (for development only) | `~/.config/Bioptime` |

In that folder: `data` (the demo's database, its generated secrets and its files), `settings.json` (the chosen mode,
the server, the window's place; never a password) and `bioptime.log` (what the app and its server printed, kept
small: it is renamed to `bioptime.log.1` when it grows past its limit). The folder is named after the product, which
is why the product name must never change: existing users would start again with empty data. Removing the app keeps
this folder; delete it by hand to remove the data too.

## Resetting the demo

The demo data is invented at the first start, and its appointments and streaks are counted from that day, so after
some time the demo looks stale. **File, Reset demo data...** asks first, then stops the server on this computer,
deletes the demo's data (only the server's own files in the `data` folder) and starts it again with fresh data.
Whatever the pages kept in the window for the old data, a sign-in for example, goes too.

## When something goes wrong

The very first start prepares the demo data, which takes a few seconds, and longer on a slow computer. The Intel
version on a Mac with an Apple chip is much slower still (see "Which file to download"). While the window waits, it
says how long it has been waiting, and the app gives up only after four minutes.

If the server on this computer cannot start, or stops while the app is open, the app says so in a message with the
last lines of its log and a plain explanation where it knows one (another program took the port, the disk is full,
the data folder cannot be written), and offers **Try again**, **Show log** and **Quit**. The app uses port 3817 on
`127.0.0.1` and, when another program holds it, the next free one of the nineteen after it. That address belongs to this
computer only: a phone cannot use it, and the "Connect the phone app" section of the built-in site says so.

## What the app does not do

- **No automatic update.** An unsigned build cannot update itself safely: macOS allows automatic updates only for
  signed apps, and on Windows an update would be installed with no check of who made it. To update, download the new
  version and install it over the old one; the data stays.
- PDFs open as downloads (the system's save dialog), not inside the window.
- Spell checking is off: Chromium would fetch its dictionaries from a Google server, and the app talks only to its
  Bioptime server.
- Links to other sites open in the system browser, and only `https` ones, and only when you have just clicked or
  pressed a key in the page (one link for each click, and a few in any ten seconds at most). A page cannot send
  your browser anywhere by itself.
- A page cannot ask "Leave this page?": the window always goes where you or the app send it, and Quit always quits.
  (The portal and the built-in site never ask this anyway.)

## How it is kept safe

The pages in the window are ordinary web pages: no Node, no preload script, no channel to the app. The window shows
pages of one address only (the server in use); requests, redirects, new windows, downloads and permission requests
are each checked against it, and the only permission granted is the clipboard write the copy buttons need. Every
page also gets the rule that it may connect to its own server only, which WebTransport obeys; WebRTC (the browser's
way of making calls) may not use UDP at all; and service workers are refused, because one could make up a page
without that rule.

Two ways out stay open. The first is WebRTC over TCP, which none of Electron's settings for WebRTC closes. A page of
the server shown can make the app open a TCP connection to another address, on the internet, on your home network or
on this computer: to a relay server for calls, or to an address it names as the other end of a call. Such a
connection speaks only WebRTC's own protocols, not ordinary web requests, but it can knock on machines that the page
should not reach, and through a relay server a page can exchange data with another machine. The second is looking up
names (DNS, the internet's address book). A page can make the computer look up names of its choosing, for example by
asking for a name to be looked up ahead of time, or through a link that the mouse pointer passes over. Whoever runs
the name server for those names sees the lookups arrive, through the computer's usual DNS service, and can tell from
them that the app is open; the names themselves can carry a little data out. A lookup on its own opens no
connection. Both were measured on Linux; Windows and macOS were not tried. Both matter only for a server elsewhere
that is hostile or has been broken into: the demo on this computer shows only the app's own pages.

The server on this computer listens on `127.0.0.1` only, answers only requests addressed to that address (the
host-name guard), and gets an environment made from a short allow list rather than a copy of the user's. Electron's
fuses are set in the program itself: it cannot be made to run as plain Node, takes no Node options or debugger from
the environment or the command line, loads its code only from its archive, and checks that archive against a
hash.

## Building it yourself

Needs Node 24. From the repository root:

```sh
npm ci
npm run dashboard:build
npm run api:bundle
cd apps/desktop
npm ci --ignore-scripts
npm run stage        # copies the server, the portal, the built-in site and the exercise media into payload/
npm test             # the unit tests (node --test)
npm run pack:win     # dist/Bioptime-windows-x64-setup.exe (on Windows)
npm run pack:mac     # dist/Bioptime-mac-arm64.dmg and dist/Bioptime-mac-x64.dmg (on a Mac)
npm run pack:linux   # dist/linux-unpacked (for testing only; never shipped)
npm start            # the app from the sources (Electron fetches its program on the first run)
```

`npm run stage` writes `build-info.json` with the build's commit and default server: `BIOPTIME_API_BASE` when it is
set and not empty, else `release-server.txt` at the repository root, else none. It refuses any address that is not
`https://` plus a host name, and it stops when a piece of the payload is missing. Every build passes
`--publish never`; never run one with a GitHub token in its environment.

**The smoke test** (`npm run smoke`, Linux only) builds the Linux folder target with one fuse left on so that
Playwright can drive it, starts it under `xvfb-run`, and goes through first start, second start, a second copy, a
killed and a frozen server, a slow first start, a taken port, both modes, the connect form, downloads, a bad
certificate, a page that acts without a click or asks to be kept, the ways out of a page that are not requests (also
a service worker left behind by an earlier version of the app), quitting by every route (also while a window will
not close), and the build with every fuse as shipped. It ends with "smoke test passed: N checks". Options:
`-- --no-build` (use the build that is there), `-- --long` (also wait the full three minutes for a server that never
answers), `-- --only=C,D` (some parts only, while working on them), `-- --host-guard=report` (report the server's
host-name guard instead of requiring it). `BIOPTIME_SMOKE_PORT` moves its ports (3817 and the fourteen after it by
default); `BIOPTIME_ELECTRON_CACHE` names a folder where Electron's download is kept.

**For testers:** `BIOPTIME_DESKTOP_USER_DATA` (an absolute path) gives the app another folder of its own, so a second
copy with another folder can run beside the first; `BIOPTIME_DESKTOP_PORT` sets the first port the server on this
computer tries.

On Linux: as root, Electron needs `--no-sandbox`. Start the app with a UTF-8 locale (for example
`LC_ALL=C.UTF-8`): under the plain POSIX locale Chromium loses what a page stored when the app's folder has a
non-ASCII name.

## The workflow (`.github/workflows/desktop.yml`)

The release workflow calls it; it can also be started by hand (Actions, Desktop app, Run workflow). Three jobs:

- **Linux** (`ubuntu-24.04`): the unit tests and the whole smoke test under `xvfb`. It uploads only the screenshot.
- **Windows** (`windows-2025`): builds `Bioptime-windows-x64-setup.exe`, uploads it, then installs it silently,
  starts it, asks it for `/api/health`, `/`, `/login/client` and an exercise poster, closes it the polite way and
  checks that nothing of it is left running.
- **macOS** (`macos-26`, Apple chip): builds both disk images (up to three attempts, because the disk image tool fails
  now and then on these runners), checks each app's ad-hoc signature and processor family, uploads both, then opens
  each image, starts the app, asks it the same questions and quits it. The Intel image runs under Rosetta; when
  Rosetta is missing, that one start is skipped with a warning.

These installed-app checks are the only real start the Windows and macOS builds get before a person downloads them.
They do not exercise SmartScreen or Gatekeeper: a file built on the same machine carries no download mark. The
workflow first ran on 19 December 2026, inside the release run 50528026043, and its three jobs passed there and in
the next release runs (50528826725 the same day, 50790812887 on 21 December 2026).

## What was built and started where

- **Linux:** built and started on the project's own Linux machine, over and over, and by the workflow's Linux job:
  the smoke test and the unit tests pass there.
- **Windows:** the installer was first cross-built on Linux up to the step that needs Windows itself (packaging, the
  fuses, the icon in seven sizes from 16 to 256 pixels, the compressed app). The workflow then built it, installed
  it and started the app on GitHub's Windows Server 2025 runner (the three runs above): the server answered after
  5.2, 6.4 and 8.6 seconds, the pages answered, and closing the app left nothing running. Nobody has installed it on
  a person's own Windows 10 or 11 PC yet.
- **macOS:** the workflow built both disk images on GitHub's macOS 26 runner, which has an Apple chip, checked their
  signatures and processor families, opened each one and started the app (the same three runs): the Apple-chip
  image answered after 7, 7 and 8 seconds; the Intel image, translated by Rosetta, after 102, 122 and 111 seconds.
  No Intel Mac has started it, and nobody has opened a downloaded copy on a Mac yet.
- **The unknown-publisher steps** above (SmartScreen, Gatekeeper, Smart App Control) come from Microsoft's and Apple's
  own documents and are untried.

## Versions, and what to retest

Electron 45.8.2 and electron-builder 26.18.0 are pinned exactly. Electron supports three major versions at a time,
about eight weeks apart, so a build that is left alone is out of security support in roughly six months, and there is
no automatic update to rescue its users: plan a new release with a newer Electron before then. electron-builder 27
renames the signing settings; read its notes before moving.

**Electron 46 changes how a helper process is ended** (no hard kill two seconds after `kill()`). The app does not rely
on the old behaviour: it asks the server to stop, waits up to five seconds, calls `kill()`, ends the process by its
number one and a half seconds later, and stops waiting after one more second; quitting never takes more than eight
seconds. (The server's own stop waits for its open connections, and Chromium opens some ahead of time that it may
never use; the app's start file for the server closes whatever is still open one and a half seconds after the stop
was asked for, so that the stop can finish. The server itself does the same after 1.75 seconds; the app's must stay
the shorter one, and a unit test checks that.) When moving to Electron 46, run the unit tests and the whole smoke
test again; parts B and C stop a frozen server, kill the server and kill the app itself, and must still pass with
nothing left running.
