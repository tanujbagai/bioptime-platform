# The built-in site (`apps/home`)

The pages the Bioptime server shows when the real website folder is absent: on a hosted demonstration and inside
the desktop app. Plain HTML, one stylesheet and a few small script files. There is no build step and nothing is
fetched from another site.

The server serves this folder as its website folder (`WEBSITE_DIR`). It is read when the server starts, so the
folder must exist before the start, and `_headers` and `.assetsignore` are read only then.

## Pages

| Address | File | What it does |
| --- | --- | --- |
| `/` | `index.html` | What runs here, the three doors, the way to the downloads; also where the newsletter's confirm and unsubscribe links land (`?newsletter=`) |
| `/login` | `login.html` | The sign-in chooser; the installed web app starts here |
| `/download` | `download.html` | One button per release file, install notes, "Connect the phone app" |
| `/register` | `register.html` | Create a member account (`?ref=CODE` carries a friend's code) |
| `/verify` | `verify.html` | Confirm an email address (`?token=`), or ask for a new link |
| `/reset-password` | `reset-password.html` | Ask for a reset link; with `?token=` set the new password (an invited owner's link ends here too) |
| `/checkout/pay` | `checkout/pay.html` | The payment simulator (`?checkout=<id>`): pay or decline, no money moves |
| `/contact` | `contact.html` | The enquiry form; works as a plain form post without script |
| `/privacy`, `/terms` | `privacy.html`, `terms.html` | What the demonstration keeps, and what it is and is not |
| any unknown address | `404.html` | The body of every "not found" answer |

`robots.txt` asks search engines to list nothing.

## Rules these files follow

- The pages describe a demonstration: invented people, simulated payments, no email sent. Serve them only from a
  server in demo mode. The real website replaces this folder.
- No inline script and no inline event handlers: the policy in `_headers` refuses them. A page that needs script
  loads one small module from `assets/` (the home page two), and the modules share `assets/site.js`; the privacy,
  terms and "not found" pages load none. Text from a person or from the API is written with `textContent`.
- `_headers` holds one policy line. The server applies it to the portal as well, so it must stay equal to the
  server's default portal policy.
- Every address in a page starts at the root (`/assets/...`), because `404.html` is sent for addresses at any depth
  and `checkout/pay.html` lives one folder down.
- A demonstration hands back the links that email would have carried (`demoToken`); the pages offer them.
- No file here holds a password or the name of a sample account. What a page shows about the person who is signed
  in comes from the API, and where a door opens without signing in (a shared sample account) the pages neither
  greet that account nor fill its details into a form.
- Nothing links to `/checkout/pay` today: the portal and the phone app settle a simulated payment in their own
  screens. The page answers the address the API returns as `checkout.url`, for whoever follows it.
- A file here wins over the portal for the same address. Never add `client.html`, `coach.html`, `admin.html` or
  `dashboard.html`; `login.html` is the one deliberate case (the chooser at `/login`).

## Look

The owner's current brand: black ground, white text, one red (`#EE3324`) for the single main action of a view.
Greys are white at 4, 8, 12 or 64 per cent over black, never colours of their own. Bebas Neue for titles, always in
capitals; Montserrat for everything else; the system's sans-serif behind both.

| Files | Where they come from |
| --- | --- |
| `favicon.ico`, `assets/brand/*` | The owner's brand kit, copied byte for byte. Never redraw, recolour or stretch the logo. |
| `assets/fonts/BebasNeue-Regular.ttf` | Bebas Neue 2.000, SIL Open Font License 1.1 (`OFL-BebasNeue.txt`) |
| `assets/fonts/montserrat-latin*.woff2` | Montserrat, SIL Open Font License 1.1 (`OFL-Montserrat.txt`); the same files the portal serves |

## Try it

Give the server this folder and data of its own, then open http://localhost:3911. The four paths keep the trial
away from the data of your usual server; any empty folder will do for `D`.

```
cd apps/api
D=/tmp/bioptime-home
DATABASE_PATH=$D/db.sqlite ASSETS_DIR=$D/assets PRIVATE_FILES_DIR=$D/private REPORTS_DIR=$D/reports BIOPTIME_MODE=demo npx tsx src/cli.ts reset-demo
DATABASE_PATH=$D/db.sqlite ASSETS_DIR=$D/assets PRIVATE_FILES_DIR=$D/private REPORTS_DIR=$D/reports BIOPTIME_MODE=demo WEBSITE_DIR=../home PORT=3911 PUBLIC_ORIGIN=http://localhost:3911 npx tsx src/server.ts
```

The first command fills the database with invented people; the second starts the server. To see the pages as a
hosted demonstration shows them, add `OPEN_PREVIEW=1 OPEN_PREVIEW_WORKSPACES=member,coach DEMO_STAFF_HELPERS=0` to
both commands: the member and coach doors then open without signing in, and "Sign out" in the portal comes back to
the home page.
