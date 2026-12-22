# CI workflows

Six GitHub Actions workflows live in `.github/workflows/`. Each action is pinned to its current major version:
checkout v7, setup-node v7, setup-java v6, upload-artifact v7, cache v6 and gradle/actions v6 (wrapper-validation and
setup-gradle), checked 15 Nov 2026, and download-artifact v8, checked 19 Dec 2026 (one major ahead of upload-artifact;
v8 fails on a digest mismatch). gitleaks is not an action: it runs as a pinned, checksum-verified release binary
(8.30.1). Node is 24 (the Mac has 24.22) and Java is Temurin 21 (the Mac's release build uses Temurin 21.0.12).

| Workflow | What it does |
| --- | --- |
| `ci.yml` | Typecheck, API tests and the dashboard build, for every push and pull request; and the container image, built and started as Render runs it, when something that goes into it changes |
| `release.yml` | Builds the files people download and publishes them on the Releases page |
| `android.yml` | The Android app, `Bioptime-android.apk` (called by `release.yml`, or by hand) |
| `desktop.yml` | The desktop app for Windows and Mac (called by `release.yml`, or by hand) |
| `ios.yml` | An unsigned iOS archive |
| `secret-scan.yml` | gitleaks over the whole history |

This repository is public. Anyone signed in to GitHub can read the logs and download the artifacts, and anyone at all
can download a release, so nothing private goes into a build. **The link-relay topic is never passed**: both relay
variables are set to empty on purpose. Every workflow checks out without keeping the token, and every job has only
`contents: read` permission, with one exception: the `publish` job of `release.yml` has `contents: write`, because it
makes the release. That job checks out nothing and runs none of the repository's code: it downloads the run's
artifacts and calls `gh`. No workflow uses a secret, with one exception: the Android build reads four optional signing
secrets (see "Signing the APK"). They stay unused until the owner adds them, and GitHub never gives them to a run for a
pull request from a fork.

## ci.yml: typecheck, tests, dashboard build, container image

Runs on every push, every pull request, and by hand. It uses Ubuntu 24.04 and Node 24. A newer push to the same branch
or pull request cancels the older run; on `main` every commit runs to the end.

| Step | Command |
| --- | --- |
| Install | `npm ci` at the root (api, dashboard, packages/*), then `npm ci` in `apps/mobile` (not a workspace; the API tests use its React) |
| Typecheck | `npm run typecheck` (api, dashboard, packages/domain) |
| Mobile typecheck | `npx --no-install tsc --noEmit` in `apps/mobile` (the command in its AGENTS.md; the app has no typecheck script) |
| API tests | `node --import tsx --test --test-skip-pattern="website registration sends the code from the link" "tests/**/*.test.ts"` in `apps/api` |
| Dashboard build | `npm run dashboard:build` |

Each command was run on a clean copy of the sources before it was added to CI (fresh `npm ci`, no website folder
next to the repository, also with `TZ=UTC`), and all of them passed; on 15 Nov 2026 that copy was checked file by file
against the staged sources (apps/api, apps/dashboard, apps/mobile/src, packages, root files): identical. The API tests
were last run here on 21 Dec 2026, with the command above, Node 24.24.0 and `TZ=UTC`, on the working tree of that day
(82 test files): 780 tests, 778 passed, 0 failed, 2 skipped. The two skipped themselves: a website test, because the
website folder is not next to the repository, and a test of a data folder that cannot be written, because the run was
as root, which no file permission stops. The referral test skipped by name (below) is not counted.

A second job, `image` ("Build and start the container image"), runs on the same events. It builds only when something
that goes into the image changed (Dockerfile, .dockerignore, package.json, package-lock.json, tsconfig.base.json,
packages, apps/api without its tests, apps/dashboard, apps/home) or ci.yml itself:
- in a pull request, compared with its base;
- in a push to `main`, compared with the commit before it;
- in a push to any other branch, compared with where that branch left `main` (a newer push there cancels the older run,
  so each run looks at everything the branch changed).

A run started by hand always builds; otherwise its steps are skipped and it passes. It builds the image and runs it as
Render does (PORT=10000, RENDER_EXTERNAL_URL, 512 MB of memory). It waits for the server itself on /api/health and fails
if a health check goes unanswered once the port has answered. It checks /, /portal/, the web-app manifest's content type
and /api/public/config, requires docker stop to end it with exit code 0 within 10 seconds, and prints the container's
log on failure. Its commands were run on 21 Dec 2026 against an image built from the same Dockerfile with one line added
for that machine's network proxy. The choice of which runs build was tried on scratch commits, not on GitHub.

These checks are not in CI:
- **Lint.** No workspace has a lint script. The app's only lint script is `expo lint`, and it is deliberately not run.
- **One referral test.** It reads the public website from `../../drive`, which is outside this repository, so it is
  skipped by name. Another website test already skips itself when that folder is missing. If that test is renamed,
  the skip pattern no longer matches and CI fails until the pattern is updated.
- **packages/design-system.** It has no scripts.

## release.yml: the downloads

This workflow builds the files people download and publishes them on the repository's Releases page.
- **When it runs:** on a push to `main` that changes `apps/**`, `packages/**`, the root `package.json`,
  `package-lock.json` or `tsconfig.base.json`, `release-server.txt`, or one of `release.yml`, `android.yml` and
  `desktop.yml`; on every pull request that changes one of those paths, when it is opened, gets new commits, is reopened
  or is given a label; and by hand (Actions > Release > Run workflow, possible only once this file is on `main`). A
  change to documents alone builds nothing, and neither does a change to `Dockerfile` or `render.yaml` alone: no file
  of a release is built from them.
- **The builds:** it calls `android.yml` with the variant `all-in-one`, and `desktop.yml`, each with read-only
  permission. Then the `publish` job decides what happens to the files.
- **A normal release:** after a push to `main`, or a run by hand on `main`, and only when both workflows passed.
  (`desktop.yml` passes only when its Linux tests and smoke test passed, the Windows installer was installed and
  started on Windows, and each Mac app was started on an Apple-chip Mac: the Intel one translated by Rosetta, and not
  at all, with a warning, when Rosetta is missing.) Tag `build-<run number>`, title "Bioptime build <run number>
  (<commit>)", marked as the latest release (unless a newer build is, see "Re-running an older run" below), with all
  five files: `Bioptime-android.apk`, `Bioptime-windows-x64-setup.exe`, `Bioptime-mac-arm64.dmg`,
  `Bioptime-mac-x64.dmg` and `SHA256SUMS.txt`. The stable links
  `https://github.com/tanujbagai/bioptime-platform/releases/latest/download/<file name>` (in `docs/DOWNLOADS.md`, the
  README and the download page of the built-in site) then fetch them. Such a link is a plain redirect to the newest
  normal release and does not check that the file is there, which is why a release never goes out with a file missing,
  and why these file names must never change.
- **A preview:** a pull request from a branch of this repository that carries the label `preview-release` also gets a
  pre-release: tag `preview-pr-<number>`, title "Preview of pull request #<number> (<commit>): not a release", never
  marked latest, so the stable links never point at it. Its notes open by saying it is an unreviewed preview. Every run
  replaces it: the old release goes first, then its tag (two calls that tolerate a missing tag), and the new one is
  made with all its files at once (never `--clobber`). It is published when at least one of the two workflows passed:
  the files of a workflow that failed are left out, and the notes list them. Its links are
  `https://github.com/tanujbagai/bioptime-platform/releases/download/preview-pr-<number>/<file name>`. Nothing deletes
  a preview when its pull request closes: delete it by hand on the Releases page, and its tag on the Tags page.
- **Pull requests from forks:** built only. The `publish` condition requires a branch of this repository, GitHub gives
  such a run a read-only token and no secrets, and `pull_request_target` is never used.
- **Labels:** adding `preview-release` starts a run that publishes the preview at once. Adding any other label builds
  nothing, and that run has a concurrency group of its own, so it cannot cancel a build in progress. Only people with
  triage access or more can add labels. Re-running an old run after adding the label does not publish: a re-run
  repeats the original event, which had no label.
- **Concurrency:** a newer push to a pull request cancels its older run. On `main` a release that has started is never
  cancelled; one more run waits behind it, and a newer push replaces the waiting one (its commit contains the older
  ones).
- **The tag** goes on the commit that was built: the pushed commit, or the pull request's head commit for a preview.
  GitHub accepted that for pull request #1 on 19 and 21 Dec 2026, although its commits add and change workflow files. If
  GitHub ever refuses the tag on that commit, or the release on that tag (an HTTP 403 or 404 answer), the tag is made
  from the head of `main` instead, and the run's warning and the notes quote GitHub's answer: the "Source code"
  archives GitHub adds to every release are of the tagged commit, so in that case they are not the files' source, and
  the notes name the commit that was built. That fallback is a safety net and has not been needed so far. Any other
  failure, such as a network error, an HTTP 502 or a rate limit (GitHub may answer that with 403 too), never leads to
  it: the step tries again, up to three times, counts a release that turns out to be published all the same, and
  otherwise stops with gh's error and leaves the tag on the built commit. A tag of the same name that names another
  commit stops the job (delete it by hand).
- **The notes** say which commit was built, what each file is and for which system, where the install steps are
  (`docs/DOWNLOADS.md` at that commit), what each system shows for a file without a publisher's signature, which key
  signed the APK, the server address built into the apps (or that there is none), the SHA-256 of every file, and the
  run.
- **Permissions:** `publish` is the only job with `contents: write`. It downloads this run's artifacts whose names
  start with `Bioptime-` (`actions/download-artifact@v8`; the match is case-sensitive, so the Linux job's screenshot is
  not among them), writes `SHA256SUMS.txt` and calls `gh release create` with the run's own token. With files, gh makes
  a draft, uploads every file and only then publishes, so a release is never seen half uploaded. A release made with
  that token starts no other workflow.
- **Re-running a run that published:** it stops with an error, because the release `build-<run number>` exists
  already. Start a new run instead.
- **Re-running an older run on `main`** (one that failed, after a newer run has published): its release is published,
  but not marked latest when the latest release is a newer `build-<n>`, so the stable links never go back to an older
  build. The run shows a warning saying so. A re-run of an older run of a pull request with the label replaces that
  pull request's preview with the older build: re-run only its newest run.
- **Keep the file name `release.yml`.** The tags `build-<run number>` and the "latest" rule above use the run numbers
  GitHub gives this workflow, counted from 1. A renamed file would probably count as a new workflow and start again
  from 1 (not tried here): its runs would stop wherever an old `build-<n>` tag exists already, and the others would not
  be marked latest until their numbers passed the old ones.
- **Release immutability**, a repository setting that is off unless someone turns it on, must stay off: with it on, a
  deleted preview's tag name can never be used again, so the second preview of a pull request would fail.
- **First runs on GitHub:** 19 Dec 2026, for pull request #1. Run 50528026043 was cancelled by run 50528826725, which
  started when the label was added, built every file and published the pre-release `preview-pr-1` on the pull
  request's head commit. On 21 Dec 2026 run 50790812887 replaced that preview for the first time: the old release and
  its tag went, and both were made again on the new head commit. Its macOS job never got a runner ("The job was not
  acquired by Runner of type hosted even after multiple attempts"), so the desktop workflow did not pass and the
  preview went out with only the APK and `SHA256SUMS.txt`, its notes listing the three missing files. "Re-run failed
  jobs" then built and checked the disk images and published the preview again, with all five files. No normal release
  has run yet: the first should start with the merge into `main`. Before its first run, the workflow was checked here
  with actionlint 1.7.12 and shellcheck 0.12.0, by evaluating its conditions and group names with GitHub's own
  expression library (`@actions/expressions`) for each kind of event, and by running each script of the `publish` job
  on this machine with a stand-in for `gh`.

## android.yml: the Android APK

This workflow builds `Bioptime-android.apk`.
- **When it runs:** when `release.yml` calls it, and by hand (Actions > Android APK > Run workflow, which asks for the
  variant). It no longer runs on its own for a push to `main`: `release.yml` builds the same commit there, and a second
  build would only cost another 13 to 18 minutes of runner time (what the Android job took on 19 and 21 Dec 2026).
- **Variants:** `all-in-one`, the default and what `release.yml` builds: the member app with the coach and
  administrator workspaces behind the three-door chooser (`EXPO_PUBLIC_STAFF_APP=1`). `client`: the member app alone
  (`EXPO_PUBLIC_STAFF_APP=0`), as this workflow built it before. Both have the application ID `com.bioptime.app`, so a
  phone holds one of them at a time.
- **Toolchain:** Ubuntu 24.04, Temurin 21 and Node 24. It installs NDK 27.1.12297006 and CMake 3.22.1, the same
  versions the Mac uses (the runner image ships NDK 27.3/29/30 and CMake 3.31/4.1 only). It first deletes a few large
  toolchains the job never uses (.NET, GHC, Boost, Swift, CodeQL) to leave room for the native build.
- **Build:** `npm ci` in `apps/mobile` (Gradle calls node to find react-native, Expo autolinking, hermesc and codegen),
  then `./gradlew --no-daemon assembleRelease` in `apps/mobile/android`. `gradle/actions/wrapper-validation` checks
  the repository's own `gradle-wrapper.jar` before `npm ci`. Gradle caching comes from `gradle/actions/setup-gradle`
  with the open-source `basic` provider, set up after `npm ci` so that the libraries' build files are part of its cache
  key. The step that names the APK fails if the APK has no `assets/index.android.bundle` (the Hermes bundle). The Gradle
  output also goes to a file: when the job fails, its last 80 lines become one error annotation, readable through the
  checks API without downloading the logs.
- **Build-time values:** `EXPO_PUBLIC_ALLOW_SERVER_OVERRIDE=1`, as in the local tester build, and
  `EXPO_PUBLIC_STAFF_APP` from the variant. `EXPO_PUBLIC_API_BASE`, the server address built into the app, is the
  optional repository variable **`BIOPTIME_API_BASE`** (Settings > Secrets and variables > Actions > Variables) when it
  is not empty, else the one line of a file `release-server.txt` at the root of the repository, else none. It must be
  `https://`, a host name and an optional port, with nothing after it; anything else stops the job within its first
  minute and says why. The rule is the desktop app's own (`apps/desktop/lib/address.js`), so the apps of one release
  carry the same address. It is compiled into the app, so it is a variable or a committed file, never a secret. Without
  one, the app has no built-in server, and testers set one in the app (on its first screen, "Change the server address
  (testers)"; `docs/DOWNLOADS.md` has the steps).
- **Signing:** with the four signing secrets, the Bioptime upload key (next section). Without them,
  `app/build.gradle` signs a release with `android/app/debug.keystore`, which is not in the repository. If the file is
  missing, the workflow generates a standard, throwaway Android debug key on the runner. The key lives only for that
  job (it is never cached or uploaded), so **every such run produces a different signature, and none matches an APK
  built on the Mac.** Android refuses to install one over another: uninstall the app first (this clears its data).
- **Artifact:** `Bioptime-android.apk`, kept for 14 days, holding one file of the same name. The job summary gives the
  variant, the key, the server address, the commit and the SHA-256. A re-run replaces the artifact of the earlier
  attempt.
- **Outputs for release.yml:** the server address and where it came from, and whether the upload key signed the APK.
  GitHub drops an output that contains the text of a secret; the release notes then say that the address was hidden.

### Signing the APK

Android installs a new build over an old one only when both carry the same signature. With the throwaway key, every
new build needs the old app removed first, which deletes what it kept on the phone. To sign every build with the same
key, the owner adds four repository secrets (Settings > Secrets and variables > Actions > New repository secret):

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The keystore file, written as base64 text |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore's password |
| `ANDROID_KEY_ALIAS` | The key's name in the keystore |
| `ANDROID_KEY_PASSWORD` | The key's password (for a keystore made as below, the same as the keystore's) |

1. Make the key once, on your own computer and outside the repository (keytool comes with every JDK):
   `keytool -genkeypair -v -keystore bioptime-upload.jks -alias bioptime-upload -keyalg RSA -keysize 2048 -validity 10000`.
   It asks for a password and a few lines about the owner. The alias is then `bioptime-upload`. Make a new key like
   this, and never use a debug keystore (a `debug.keystore`, or a key whose certificate says "Android Debug"): the
   earlier Bioptime app 2.16.0 is signed with React Native's public template debug key, which anyone can download and
   sign apps with.
2. Keep the file and its password safe, with a copy somewhere else: a build signed with any other key does not install
   over the apps people already have.
3. Write the file as base64 text. On a Mac, `base64 -i bioptime-upload.jks | pbcopy` puts it on the clipboard; on
   Linux, `base64 -w 0 bioptime-upload.jks` prints it on one line. Spaces and line breaks in the secret are ignored.
4. Add the four secrets. The next run's summary says "Signed with the Bioptime upload key".

With all four set, the job writes the keystore to the runner's temporary folder (outside the checkout, as
`app/build.gradle` requires), readable by the job's user only, and checks that it opens with the store password, holds
the alias, and that the key opens with the key password. It opens the key the way the Android Gradle plugin does (a
short Java check run with the job's JDK), so a keystore whose key has a password of its own works too, in the PKCS12
and the older JKS format. Only then does Gradle get `BIOPTIME_UPLOAD_STORE_FILE`,
`BIOPTIME_UPLOAD_STORE_PASSWORD`, `BIOPTIME_UPLOAD_KEY_ALIAS` and `BIOPTIME_UPLOAD_KEY_PASSWORD`. A wrong value stops
the job within minutes, naming the secret but never showing a value. A keystore of another kind that keytool opens, such
as JCEKS, stops it too, with a message that the build cannot read it. With one to three of them set, the job warns and
uses the throwaway key. A run for a pull request from a fork never receives secrets, so its APK always has the throwaway
key. GitHub hides secret values in the logs, but anyone with write access to this repository can still make a workflow
on a branch read them: that is how repository secrets work, and the reason to give write access sparingly.

Phones that hold a build with a throwaway key must remove it once more before the first build with the upload key.
After that, a new build should install over the previous one and keep its data. That has not been tried yet, and the
version code stays 2 (`app/build.gradle`).

The upload key lets later builds of this app replace earlier ones. It cannot make any of them update the earlier
Bioptime app 2.16.0: that app (version code 30) was built from source that is not in this repository and is signed
with another key, and Android does not install a lower version code over a higher one. A phone that has 2.16.0 must
remove it before it installs a build from here, which deletes what that app kept. Raising the version code above 30 is
the owner's decision.

## desktop.yml: the desktop app

`docs/DESKTOP.md` ("The workflow") describes it in full.
- **When it runs:** when `release.yml` calls it, and by hand (Actions > Desktop app > Run workflow).
- **Linux** (`ubuntu-24.04`): the app's unit tests and its whole smoke test under `xvfb`. It uploads only a screenshot,
  `bioptime-desktop-smoke-screenshot-<run number>`, kept for 7 days.
- **Windows** (`windows-2025`): builds `Bioptime-windows-x64-setup.exe` and uploads it (an artifact of the same name,
  14 days), then installs it silently, starts it, asks it for `/api/health`, `/`, `/login/client` and an exercise
  poster, closes it and checks that nothing of it is left running.
- **macOS** (`macos-26`, Apple chip): builds `Bioptime-mac-arm64.dmg` and `Bioptime-mac-x64.dmg` (up to three attempts),
  checks each app's ad-hoc signature and processor family, uploads both (14 days), then opens each image and starts the
  app once. The Intel one runs translated by Rosetta, which makes its first start slow, so its server gets five minutes
  to answer instead of two; when Rosetta is missing, that one start is skipped with a warning.
- **Into a release only when all three jobs passed.** Each file is uploaded before its installed-app check, so a failed
  check leaves an artifact behind, and `release.yml` never publishes it.
- **No secret and no signing:** the build steps remove `GH_TOKEN` and `GITHUB_TOKEN` and pass `--publish never`. The
  Windows installer is unsigned and the Mac apps carry only an ad-hoc signature, not notarised, so Windows and macOS
  warn before the first start (`docs/DOWNLOADS.md`).
- **Default server:** the same rule as the Android build (`BIOPTIME_API_BASE`, else `release-server.txt`, else none);
  without one, the app starts with the demo built into it.
- **First runs on GitHub:** 19 Dec 2026, called by Release runs 50528026043 and 50528826725. All three jobs passed in
  both. The installed app's server answered its health check 5.2 s and 6.4 s after the start on Windows, 7 s for the
  Apple-chip app, and 102 s and 122 s for the Intel app under Rosetta; in run 50790812887 on 21 Dec 2026, 8.6 s, 8 s
  and 111 s. Not run there yet: the steps that run only after a failure, the second and third macOS build attempts,
  and the start without Rosetta. The Linux job was run in full on a Linux machine first.

## ios.yml: unsigned .ipa

This workflow builds an **UNSIGNED** iOS archive.
- **When it runs:** on a push to `main` that changes `apps/mobile/**` or this workflow file, and by hand.
- **Runner and Xcode:** the `xcode-27` runner, which runs macOS 27 on arm64 and is a public-preview image in
  actions/runner-images. The workflow selects **Xcode 27.2 (27B52)**, the same build as the Mac, through
  `DEVELOPER_DIR`. The image's default Xcode is 27.1, which the workflow falls back to (with a warning) only if 27.2
  is missing. The stable `macos-26` image (Xcode 26.6) has not been tried with this app.
- **Build:** `npm ci` in `apps/mobile`, then `pod install` in `apps/mobile/ios` (CocoaPods 1.17.0, the same as the
  Mac). `Podfile.properties.json` is used as committed: precompiled Expo modules are on, and `expo-file-system` and
  `expo-video` are built from source (`expo.autolinking.ios.buildFromSource` in `apps/mobile/package.json`). Then
  `xcodebuild archive` runs for `generic/platform=iOS` with `CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO`, and
  `Payload/*.app` is zipped into an `.ipa`. The packaging step fails if the app has no `main.jsbundle`. The
  `EXPO_PUBLIC_*` values are those of the Android `client` variant: `EXPO_PUBLIC_STAFF_APP=0`, and the server address
  only from the variable.
- **Artifact:** `bioptime-ios-unsigned-<run number>`, kept for 14 days. **The .ipa is not signed and cannot be
  installed on a device as it is.** It must be re-signed with an Apple certificate and provisioning profile first, and
  the app's Sign in with Apple entitlement needs a profile that allows it. If the archive fails, the xcodebuild log is
  uploaded for 7 days (it holds build paths and settings only; the job has no secrets in its environment).
- **Swift crash risk:** on the Mac, building every Expo module from source makes Swift 6.4.2 (Xcode 27.2) crash in
  `AsyncFunctionDefinition`. The committed setup avoids this, since only the two modules above are built from source.
  The runner uses the same Swift, so the crash will come back if precompiled modules are turned off
  (`EXPO_USE_PRECOMPILED_MODULES=false`) or more modules are moved to `buildFromSource`. If the runner falls back to
  another Xcode, its Swift may also be unable to read the precompiled modules' interfaces.
- **Not yet run:** the local device build used `xcodebuild build`, not `archive`. The first run of this workflow is the
  first `archive` of the app.

## secret-scan.yml: gitleaks

This workflow downloads the gitleaks 8.30.1 Linux release, checks its SHA-256 against the value in the workflow, and
runs `gitleaks git --redact` with `.github/gitleaks.toml`.
- **When it runs:** on every push and pull request, by hand, and weekly (Mondays 03:17 UTC).
- **What it scans:** always the **whole history** of every branch and tag (`fetch-depth: 0`). The repository is small,
  so this takes seconds, and a cancelled or failed run never leaves commits unscanned. It needs no licence key and no
  token beyond read access.
- **Configuration:** `.github/gitleaks.toml` keeps every default rule and allows exactly two false positives of the
  `generic-api-key` rule: the SPEC CHECKSUMS in `Podfile.lock`, and the made-up `<prefix>_test_<n>` keys in
  `apps/api/tests/integration/labstackOps.test.ts`. Without it the first push fails on those three lines. A root
  `.gitleaksignore` is honoured if one is added. A root `.gitleaks.toml` would NOT be used: the workflow passes
  `--config .github/gitleaks.toml`.
- **Output:** findings are printed with the secret redacted. Nothing is uploaded and no comment is posted.
- **If it fails:** the secret is already public in the history. Revoke or rotate it first; rewriting history does not
  un-publish it. Only then add the finding's fingerprint (printed in the log) to a root `.gitleaksignore`.
- **To update gitleaks:** change `GITLEAKS_VERSION` and `GITLEAKS_SHA256` together, taking the hash for
  `gitleaks_<version>_linux_x64.tar.gz` from that release's `gitleaks_<version>_checksums.txt`.

## What the owner sets up on GitHub

- **The label `preview-release`**, once, before the first preview: the repository's Labels page
  (`https://github.com/tanujbagai/bioptime-platform/labels`), New label. Adding it to a pull request publishes that
  pull request's preview.
- **Optional, a server address for the apps:** the repository variable `BIOPTIME_API_BASE`, or a committed
  `release-server.txt` at the root holding one line, such as `https://bioptime-demo.onrender.com` (`docs/HOSTING.md`
  says where the hosted demo's address appears). The variable wins when both are set. The address goes into public
  apps, so it is never a secret. Setting the variable builds nothing by itself: the next Release run carries it, that
  is the next push to `main` that changes one of the paths under "When it runs", or a run started by hand (Actions >
  Release > Run workflow, branch `main`, possible once `release.yml` is on `main`). Each release's notes say which
  address its apps carry, or that there is none. Committing `release-server.txt` to `main` starts a Release run by
  itself, because that file is one of those paths.
- **Optional, the four signing secrets** ("Signing the APK" above).
- **Leave release immutability off** (see "Release immutability" under `release.yml` above).
- **Runs by hand** appear in the Actions tab only once a workflow file is on the default branch. Until the merge, the
  new workflows run through the pull request.

## Before the first push

- `apps/mobile/android/` and `apps/mobile/ios/` must be committed. Both are kept by hand and never regenerated. Both
  native workflows stop with a clear error if they are missing.
- macOS custom-icon files (`Icon` + carriage return) must not be committed. They break the Android build with a
  `META-INF/Icon` duplicate, and the Android workflow stops if it finds any.
- The root `.env.example` must be committed, because an API test checks it.
- Never commit `debug.keystore`, an upload key (or its base64 text or passwords: they belong in the four secrets),
  `apps/mobile/.env`, or the files of a local preview or link-sharing setup (tunnel, gate or relay settings).
- The five release file names (`Bioptime-android.apk`, `Bioptime-windows-x64-setup.exe`, `Bioptime-mac-arm64.dmg`,
  `Bioptime-mac-x64.dmg`, `SHA256SUMS.txt`) are links that people keep. Never rename one.
