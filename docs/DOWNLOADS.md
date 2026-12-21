# Downloading and installing Bioptime

Bioptime comes in four forms: an app for Android phones and tablets, a desktop app for Windows, a desktop app for Mac,
and the portal in a web browser, which the browser can also keep as an app. This page says where to get each one, how
to install it, and how to point the phone app at a Bioptime server. It is written for a person who is not a developer.

None of the files carries a publisher's signature yet, so every system warns before the first start. The steps below
say what you will see and what to press. The Windows and Mac steps follow Microsoft's and Apple's own descriptions and
have not yet been tried with these files, so what you see may differ a little.

## Where the files are

Each link below always fetches the file from the newest release:

| For | File | Link |
| --- | --- | --- |
| An Android phone or tablet (Android 7 or later) | `Bioptime-android.apk` | https://github.com/tanujbagai/bioptime-platform/releases/latest/download/Bioptime-android.apk |
| A Windows computer (Windows 10 or 11, 64-bit) | `Bioptime-windows-x64-setup.exe` | https://github.com/tanujbagai/bioptime-platform/releases/latest/download/Bioptime-windows-x64-setup.exe |
| A Mac with an Apple chip (M1 or later), macOS 13 or later | `Bioptime-mac-arm64.dmg` | https://github.com/tanujbagai/bioptime-platform/releases/latest/download/Bioptime-mac-arm64.dmg |
| A Mac with an Intel processor, macOS 13 or later | `Bioptime-mac-x64.dmg` | https://github.com/tanujbagai/bioptime-platform/releases/latest/download/Bioptime-mac-x64.dmg |
| Checking a download (optional) | `SHA256SUMS.txt` | https://github.com/tanujbagai/bioptime-platform/releases/latest/download/SHA256SUMS.txt |

Every release, with its notes, is on the releases page: https://github.com/tanujbagai/bioptime-platform/releases.
The notes of each release say which commit it was built from, which key signed the Android app and which server
address, if any, is built into the apps.

- **A link answers "Not Found":** no release has been published yet. The first one appears after the work is merged
  into the main branch and every file has been built and checked.
- **A release called "Preview of pull request #...":** a test build of work that nobody has reviewed or merged yet.
  It is marked as a pre-release, the links above never point at it, and it may lack some files. Use it only when you
  were asked to try that pull request. Its files have links of their own: the address
  `https://github.com/tanujbagai/bioptime-platform/releases/download/preview-pr-<number>/<file name>`, with the pull
  request's number and a file name from the table. For example, the APK of the preview of pull request 1, while that
  preview exists: https://github.com/tanujbagai/bioptime-platform/releases/download/preview-pr-1/Bioptime-android.apk
- **A hosted Bioptime demo** has the same buttons on its own website, at its address followed by `/download`.

## Android

The app holds all three doors of Bioptime: the member app, and the coach and administrator workspaces.

1. Open the Android link above on the phone itself. If the browser asks whether to keep the file, keep it.
2. Open the file when the download ends: the browser offers it, and it is also in the phone's Downloads.
3. Android first asks whether this browser may install apps. The setting is called "Install unknown apps": allow it,
   go back, and press Install. You can switch the setting off again afterwards.
4. The phone may also say that it does not know this app, because it does not come from the Play Store. That is
   expected for this file.
5. Open the app and connect it to a server (see "Point the phone app at a server" below), unless the release notes say
   that a server address is built in.

**A phone with the earlier Bioptime app, version 2.16.0,** must remove that app first, then install this one. This
app is version 1.0.0, built from this project's own source: it has a lower version number and another signature, so
Android will not install it over 2.16.0. Removing 2.16.0 deletes what that app kept on the phone.

**If the phone refuses to install it over a Bioptime app that is already there,** remove the old app first, then
install again. Removing it clears what that app kept on the phone.

Why that happens: Android installs a new version over an old one only when both were signed with the same key, and the
new one's version number is not lower. Until the project's owner gives GitHub a Bioptime upload key, made as
`.github/CI.md` describes ("Signing the APK"), every build is signed with a key made for that build alone, so every new
build needs the old app removed first. Once the key is there, every build is signed with it, and a new build should
install over the previous one and keep its data; that has not been tried yet, and it never applies to 2.16.0. The
notes of each release say which key signed its APK.

## Windows

1. Open the downloaded file. If the browser warns that the file is not commonly downloaded, choose to keep it.
2. Windows shows a blue box headed "Windows protected your PC", because the installer has no publisher's signature.
   Press "More info", then "Run anyway".
3. The installer asks nothing more. It installs the app for you alone, without asking for administrator rights. When
   it has finished, open Bioptime from the Start menu if it has not opened by itself.

The blue box comes back with every new version. On a computer with Smart App Control switched on (some Windows 11
computers), Windows blocks the installer, and the app each time it starts, and offers no "Run anyway". A computer
managed by an organisation may forbid it as well. In both cases use the portal in the browser instead (see "The portal
in a browser" below).

## Mac

Which file: open the Apple menu and choose "About This Mac". A chip called Apple M1, M2 and so on needs
`Bioptime-mac-arm64.dmg`; an Intel processor needs `Bioptime-mac-x64.dmg`.

1. Open the downloaded file and drag Bioptime into Applications.
2. Open Bioptime once. macOS refuses, because no publisher's signature on the app has been checked by Apple. Close
   that message, and do not choose to move the app to the Bin.
3. Open the Apple menu, then "System Settings", then "Privacy & Security". Scroll down to "Security" and press
   "Open Anyway" beside the line about Bioptime. The button stays there for about an hour after the refusal.
4. Confirm with your password or Touch ID. From then on the app opens like any other.

These steps are for macOS 15 and later. On macOS 13 or 14, hold the Control key and click Bioptime in Applications,
choose "Open", then press "Open" in the message. Expect the same after each new version you download.

If macOS says instead that Bioptime is damaged, or a Mac managed by a company offers no "Open Anyway", there is no
simple way round it: use the portal in the browser instead.

## Updating

- **Android:** download the new APK and install it. With a build signed by a key of its own, remove the old app first
  (see "Android" above).
- **Windows and Mac:** the desktop app does not update itself. Download the new version and install it over the old
  one; the app's data stays.

## Check a download (optional)

`SHA256SUMS.txt` lists a checksum, a long code, for every file of the release. If the code your computer works out for
a download matches the one in the list, the file arrived unchanged.

- **Windows:** open PowerShell and type `Get-FileHash`, a space, and the path of the file. PowerShell shows the code in
  capital letters; the list has small ones, and that difference does not matter.
- **Mac:** open Terminal and type `shasum -a 256`, a space, and the path of the file.

Dragging the file into the window types its path for you.

## The portal in a browser

No download is needed: every Bioptime server shows the portal in any modern browser, and a browser can keep it as an
app with its own window and its own icon. It is the same portal, so it still needs the server and a connection;
nothing works offline. The installed app opens at the sign-in chooser.

- **Chrome or Edge on a computer:** open the server's address and look for the install button at the right end of the
  address bar, or open the browser's menu and choose "Install Bioptime". In Chrome the entry sits under "Cast, save
  and share", in Edge under "Apps".
- **Safari on a Mac with macOS 14 or later:** open the File menu and choose "Add to Dock".
- **Chrome on Android:** open the menu with the three dots and choose "Add to Home screen", then "Install".
- **Safari on an iPhone or iPad:** press the Share button and choose "Add to Home Screen".

A browser offers to install only from an address that starts with `https://`, or from the computer's own address.
Installing was tried in Chromium on a computer; the Safari, iPhone and Android steps come from those browsers' own
descriptions and were not tried.

## Point the phone app at a server

The Android app finds its server by an address, such as `https://bioptime-demo.onrender.com` for a demo hosted as
`docs/HOSTING.md` describes. A release built while the owner had set a server address starts with that one; the
release notes say which. To set or change it:

1. Open the app. On its first screen press "Change the server address (testers)" at the bottom. If the app says
   "Service not reached", press "Set the server address" instead.
2. Type the server's address into "Address": `https://` and the host name, nothing after it.
3. Leave "Preview username" and "Preview password" empty, unless the person who runs the server gave you a preview
   password. Then type `bioptime` into "Preview username" and that password into "Preview password".
4. Press "Use this address". The app answers with a line that starts "Now using", followed by the address. If it says
   instead that the address could not be reached, the server may be asleep (see below): the address is kept all the
   same.
5. Go back to the first screen and choose your door.

Already signed in? Members find the same screen under Profile, Settings, About, "Server (testers)". Coaches and
administrators find it under More, Account, "Server (testers)".

A server on a free hosting plan goes to sleep when nobody uses it. Waking takes about a minute, and the hosted demo
then starts again with fresh sample data, which signs everyone out. While it wakes, the app's first screen says
"Service not reached" and looks again by itself; if you were signed in, the app says that it is offline and does not
look again by itself, so wait about a minute and try again. On the hosted demo the member and coach doors open without signing in,
and the administrator door asks for the administrator password and an authenticator code (`docs/HOSTING.md`, "Sign in
as administrator").

These steps follow the app's own screens; they have not been walked on a real phone yet.

The desktop app chooses its server in its **Server** menu: "This computer (built-in demo)" runs everything on the
computer itself, and "Connect to a server..." takes an address. `docs/DESKTOP.md` explains both.

## For developers

`.github/CI.md` explains how these files are built and published (the workflows `release.yml`, `android.yml` and
`desktop.yml`), `docs/DESKTOP.md` how the desktop app works and `docs/HOSTING.md` how to put the demo on the internet.
