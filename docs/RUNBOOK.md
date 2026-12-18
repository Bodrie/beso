# Runbook – running BeSo on one Ubuntu box

Target: Ubuntu Server 24.04 on an Intel Core i5-6500 (64-bit x86; the images are built for
`linux/amd64` only), Docker Engine, no static IP, inbound traffic through a Cloudflare Tunnel
(plan §2.11, decision D12). Everything lives in `/opt/beso`.
The public address is **https://social.bodrie.dev**, a subdomain of `bodrie.dev` (domain at
Cloudflare Registrar, DNS on Cloudflare). The apex and `www` stay free for other sites.

The box never builds anything and holds no source code. CI builds three images, the API, the
web app (the built frontend inside Caddy) and the one-shot migrations (`beso-migrate`, run before
every start of the API), and publishes them to GHCR; the box keeps only the `deploy/` files
(compose file, scripts, `.env`) and pulls those images, together with the stock `postgres` and
`cloudflared` images (§4).

## 1. One-time server setup

From your own account on the box (the one with sudo). `dpkg --print-architecture` prints
`amd64`, Debian's name for 64-bit x86 on Intel and AMD alike; `arm64` would mean an ARM board,
for which no images are built.

The box is shared: Frigate, Cockpit and an MQTT broker already run there. BeSo sits next to
them as its own compose project (`beso`: its own network, volumes and containers) and needs
nothing from them; the steps below only make sure it does not collide with them.

### 1.1 Docker

Docker is already installed for the other services. BeSo needs Docker Engine with the
Compose v2 plugin, and not the snap (the snap only reads files under `$HOME`, so it cannot use
`/opt/beso`):

```bash
sudo docker version --format '{{.Server.Version}}'   # the engine answers
docker compose version                                # "Docker Compose version v2.…"
snap list docker 2>/dev/null                          # prints nothing: not the snap
```

If `docker compose` is unknown, add the plugin: `sudo apt-get install docker-compose-plugin`
with Docker's repository, `docker-compose-v2` with Ubuntu's `docker.io` package. On a box
without Docker, install it from Docker's apt repository first (as on
docs.docker.com/engine/install/ubuntu):

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin unattended-upgrades
```

### 1.2 Service user and deploy directory

```bash
sudo useradd -r -m -s /bin/bash -G docker beso
sudo mkdir -p /opt/beso && sudo chown beso:beso /opt/beso
```

While there, make sure the clock is disciplined: `timedatectl` must say `System clock
synchronized: yes` and `NTP service: active`, otherwise `sudo timedatectl set-ntp true`
(the box of 2026-10-20 was 95 s slow with NTP off). Tokens, `timestamptz` columns, the
daily 04:00 UTC job and the backup stamps all read this clock.

### 1.3 Firewall (optional)

BeSo needs no inbound port: cloudflared dials out, and the stack publishes nothing but
`127.0.0.1:8080`. If ufw is already active (`sudo ufw status verbose`), there is nothing to
add. Turning it on for the first time on this shared box blocks every service that listens on
the host itself without an `allow` rule: Cockpit (9090/tcp), a broker installed on the host
rather than in a container, containers with `network_mode: host`, and containers that reach
such a service through the host (their traffic comes from the Docker subnets,
172.16.0.0/12). Ports that Docker publishes bypass ufw either way. List the listeners first
(`sudo ss -tulpn`), allow each one, and make sure your own address (first field of
`echo $SSH_CLIENT`) is inside the SSH range, or `ufw enable` drops the session:

```bash
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow from 10.0.10.0/24 to any port 22 proto tcp     # SSH from the LAN
sudo ufw allow from 10.0.10.0/24 to any port 9090 proto tcp   # Cockpit; one rule per host-level service
sudo ufw enable
```

### 1.4 Deploy files and `.env`

Switch to the service user (`sudo -iu beso`; it has no password and no SSH key), fetch this
repository's `deploy/` directory from `main` (dotfiles included) and create `.env`:

```bash
cd /opt/beso
curl -fsSL https://github.com/Bodrie/beso/archive/refs/heads/main.tar.gz \
  | tar -xz -C /opt/beso --strip-components=2 beso-main/deploy
cp .env.example .env && chmod 600 .env
# Hex for the database password: it is placed inside DATABASE_URL, where the `/` that most
# base64 strings contain breaks the URL. It is fixed at the first start (the volume keeps it).
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 32)|" .env
sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -base64 48)|" .env
nano .env   # SMTP_URL (Resend API key, §2.6), TUNNEL_TOKEN (§2.2) and TURNSTILE_SECRET (§2.7, the placeholder is refused); PUBLIC_URL is already right
```

Running the `curl … | tar` line again later refreshes the compose file and the scripts after
`deploy/` changed on `main`; it never touches `.env` (copy changed unit files to
`/etc/systemd/system` again, §3).

## 2. Domain and Cloudflare Tunnel (`social.bodrie.dev`)

Everything in this section can be done before the box exists: the tunnel, its hostname, the
zone settings and the Resend domain only need the Cloudflare and Resend dashboards. Keep the
two secrets they produce (`TUNNEL_TOKEN`, the Resend API key) for the server's `.env`; until
the connector runs, visitors to `social.bodrie.dev` see Cloudflare's "tunnel not running"
page (error 1033), which is expected.

The box has a dynamic IP and no open inbound ports. That is fine: `cloudflared` runs
inside the compose stack and dials **out** to Cloudflare; Cloudflare's edge terminates TLS
for `social.bodrie.dev` and forwards requests through that connection. An IP change, a router
reboot or a new ISP lease only causes the connector to reconnect. No port forwarding, no
dynamic-DNS client, no certificate on the box.

### 2.1 DNS (Cloudflare dashboard → `bodrie.dev` → DNS → Records)

1. The `social` record is created by the tunnel in step 2.2; if an `A`, `AAAA` or `CNAME`
   record named `social` already exists, delete it first, otherwise the tunnel refuses to
   add its route ("an A, AAAA, or CNAME record with that host already exists").
2. The apex `bodrie.dev` and the `CNAME www` you created are not part of this app. Leave
   them for whatever goes on the root later (a personal page can ride the same tunnel as a
   second public hostname pointing at another container). The app answers on exactly one
   host: cookies, `WEB_ORIGINS` and the uploads URL are all `social.bodrie.dev`, so do not
   add aliases such as `www.social` or the apex as extra tunnel hostnames.
3. Nothing else is needed for the app. (Mail records, if you ever use the domain for email,
   are independent.)

### 2.2 Create the tunnel (dash.cloudflare.com → account → **Networking → Tunnels**; older UIs: Zero Trust / Cloudflare One → Networks → Tunnels)

1. **Create a tunnel** → type *Cloudflared* → name it (`social.bodrie.dev` or `beso`) →
   **Save**. The tunnel's **Overview** shows *Install cloudflared connector*: pick **Docker**
   and copy the long `eyJ…` value after `--token` from the shown command. That is
   `TUNNEL_TOKEN` for `/opt/beso/.env`; the box never installs cloudflared itself, the
   compose container runs it. (*Refresh token → Rotate token* on the right invalidates it.)
2. Still in the tunnel: **Routes** tab, or the **Add route** button in the *Routes* panel at
   the bottom of the Overview (older UIs: *Published application routes* / *Public hostname*)
   → route type **Published application route** (hostname):
   - Subdomain `social`, Domain `bodrie.dev` (the *Full hostname* preview must read
     `social.bodrie.dev`), Path empty.
   - Service URL `http://web:80` (one field with the scheme in it; older UIs split it into
     Type HTTP + URL `web:80`). `web` is the compose service name; cloudflared is on the same
     Docker network, so this resolves inside the box only. Leave *Additional application
     settings* alone.
   - Save. Cloudflare adds the proxied `CNAME social → <tunnel-id>.cfargotunnel.com`.
3. Start the stack with the tunnel profile (section 3). The connector shows up as
   **Healthy** in the Tunnels list within a few seconds.

### 2.3 `.env`

```
PUBLIC_URL=https://social.bodrie.dev
```

`docker-compose.yml` derives everything else from it: `WEB_ORIGINS=https://social.bodrie.dev`
(CORS allow-list and the API's `Origin` check: a browser on any other host gets 403s on
writes, by design) and `PUBLIC_ASSETS_URL=https://social.bodrie.dev/api/v1/uploads`. Cookies are
`Secure`, `TRUST_PROXY=1` trusts the one hop (Caddy rewrites `X-Forwarded-For` from
`CF-Connecting-IP`, so rate limits see the visitor's address, not Cloudflare's).

### 2.4 Cloudflare settings for the zone

| Where | Setting | Value | Why |
|---|---|---|---|
| dash.cloudflare.com → `bodrie.dev` → SSL/TLS → Overview → *Configure* | Encryption mode | **Full (strict)** | the tunnel is the origin so this is not exercised today, but it keeps a future direct origin safe |
| SSL/TLS → Edge Certificates | Always Use HTTPS | on | plain `http://social.bodrie.dev` → `https://` |
| SSL/TLS → Edge Certificates | Minimum TLS version | 1.2 | drop legacy clients |
| SSL/TLS → Edge Certificates | HSTS | leave **off** | `.dev` is on the browsers' HSTS preload list already (subdomains included); the API sends the header itself |
| Network | WebSockets | on (default) | socket.io |
| Speed → Optimization → Content Optimization | Rocket Loader | **off** | it rewrites script tags and breaks the SPA |
| Security → Settings → Bot traffic (older UI: Security → Bots) | Bot Fight Mode | off to start | it can challenge `fetch` and the socket.io polling fallback; turn it on later and watch the logs |
| Caching | defaults | – | `/api/*` responses carry no cacheable extension and are not cached; `/api/v1/uploads/*.webp` is cached at the edge and is immutable by key, which is what we want. The one exception is `/api/v1/uploads/story/*`: a story's picture is deleted after its day, so the web server answers it `Cache-Control: private, max-age=3600`, and Cloudflare does not cache a response marked `private`. To see it, share a story with a picture, copy the picture's address and run `curl -sI <address>`: `cf-cache-status` must not be `HIT` on a second request, and `cache-control` should read as above (if it shows a longer `max-age`, set Caching → Configuration → Browser Cache TTL to *Respect Existing Headers*). Do not add a Cache Rule that caches everything under `/api/v1/uploads/`: it would bring the edge copy back |

These are zone-wide settings: they also apply to whatever you put on the apex later.
Nothing on the box needs to know about TLS or the public IP.

### 2.5 Verify from anywhere

```bash
curl -sI https://social.bodrie.dev | head -5              # 200, a cf-ray header, text/html
curl -s  https://social.bodrie.dev/api/v1/auth/me         # {"statusCode":401,...}: edge → tunnel → Caddy → API
curl -sI http://social.bodrie.dev | grep -i location      # 301 → https://social.bodrie.dev/
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'Origin: https://evil.example' -X POST https://social.bodrie.dev/api/v1/auth/login   # 403 (origin check)
```

Then register the first member in the browser and open two sessions (or two browsers):
the "Online now" card proves the WebSocket path through Cloudflare works.

Without a tunnel (LAN only, or a VPS with a public IP) skip this section; the stack is
reachable on `http://<box>:8080` only from the box itself unless you change `ports`.

### 2.6 Outbound email (Resend, `noreply@social.bodrie.dev`)

The app mails a confirmation link at registration (the account is closed until it is used)
and password reset links. The box never sends mail itself: the API submits it to Resend
over SMTP, and Resend sends it as `social.bodrie.dev` once that subdomain is verified.

1. <https://resend.com> → sign up → **Domains → Add domain** → `social.bodrie.dev`, region
   of your choice (EU keeps the data close). Resend shows a handful of DNS records.
2. Easiest: press **Auto configure** on the domain page; Resend's Cloudflare integration
   creates the records in the `bodrie.dev` zone itself (this is what was done for
   `social.bodrie.dev`, verified within three minutes). By hand instead: Cloudflare dashboard
   → `bodrie.dev` → DNS → add them exactly as shown, all **DNS only** (grey cloud; mail
   records are never proxied). As of 2026-10 Resend asks for:
   - `TXT  resend._domainkey.social`  →  `p=MIGf…` – the DKIM public key
   - `CNAME send.social`  →  `send.forge.rmta.net` and `CNAME rsend.social` →
     `rsend-<region>.forge.rmta.net` – return path and bounce handling (older setups used an
     MX plus an SPF TXT on `send.social` instead; follow whatever Resend lists)
   - `TXT  _dmarc.social`  →  `v=DMARC1; p=none;` – listed as optional and **not** created by
     Auto configure (Resend shows the name as `_dmarc`, relative to the domain); add it by
     hand, and move to `p=quarantine` once mail has flowed for a while
   Back in Resend press **Verify**; it usually turns green within minutes. The tunnel's own
   `social` record stays *Proxied*; it is unrelated to mail.
3. **API Keys → Create** with *Sending access*, restricted to the domain. Copy it once.
4. On the box, in `/opt/beso/.env`:
   ```
   SMTP_URL=smtps://resend:re_xxxxxxxxxxxxxxxx@smtp.resend.com:465
   EMAIL_FROM="BeSo <noreply@social.bodrie.dev>"
   ```
   then `docker compose up -d api`. Compose sets `EMAIL_TRANSPORT=smtp` and
   `WEB_URL=$PUBLIC_URL` (where the links point). The API refuses to start in production
   without these.
5. Check: register a member with an address you can read; the confirmation mail should
   arrive within seconds, from `noreply@social.bodrie.dev`, and pass DKIM/SPF/DMARC ("show
   original" in Gmail). Resend → Emails shows every delivery and bounce.

`noreply` has no inbox; replies bounce. Nothing on `social.bodrie.dev` receives mail until
Cloudflare **Email Routing** (free) is set up for the subdomain: dashboard → `bodrie.dev` →
Email → Email Routing → enable it for the subdomain `social.bodrie.dev` (it adds MX and SPF
records on `social`, next to Resend's `send.social` / `rsend.social`, which it leaves alone) →
custom address `admin@social.bodrie.dev` → the mailbox you read (one destination per address;
several mailboxes need an Email Worker). Do that before publishing
`admin@social.bodrie.dev` as `VITE_CONTACT_EMAIL` on the legal pages.
Provider switch: any SMTP submission URL works (Postmark, Brevo, SES); only `.env` changes.

### 2.7 Bot check on registration (Cloudflare Turnstile)

Email confirmation alone does not stop scripted sign-ups, so the register form carries a
Turnstile widget (free, no puzzle for most people) and the API refuses a registration whose
token Cloudflare does not confirm. The widget is made once per site; its two halves go to
two different places (ADR 0012).

1. dash.cloudflare.com → account home → **Turnstile** → **Add widget**: name `BeSo`,
   hostname `social.bodrie.dev` (add `localhost` only on a widget you use for local trials),
   mode **Managed**, pre-clearance off. Copy the **site key** and the **secret key**.
2. The **site key** is public and is baked into the web bundle at build time: in the GitHub
   repository → Settings → Secrets and variables → Actions → **Variables**, add
   `VITE_TURNSTILE_SITE_KEY` (and, while there, `VITE_OPERATOR_NAME`, `VITE_CONTACT_EMAIL`,
   `VITE_REPOSITORY_URL` for the legal pages). The next CI run on `main` builds a web image
   that shows the widget. Nothing changes on the box for this half.
3. The **secret key** goes into `/opt/beso/.env` as `TURNSTILE_SECRET=…`, then
   `docker compose up -d api`. The API refuses to start in production without it; to run the
   site deliberately without a bot check (a closed trial), set `CAPTCHA=off` instead.
4. Check: open `/register` in a private window; the widget appears under the password field
   and the button stays disabled until it has passed. Register with a throwaway address. In
   the dashboard, Turnstile → the widget → **Analytics** shows the solve.

Mismatched halves (a site key from one widget, the secret of another) fail every registration
with "Please complete the bot check"; a Cloudflare outage answers 503 `CAPTCHA_UNAVAILABLE`
and nobody can register until it is back, by design.

### 2.8 Push notifications (VAPID keys)

Web push (ADR 0022) needs a key pair that identifies this server to the browsers' push services.
Without the three variables push is simply off and Settings says so; nothing else changes.
Once the release with push runs, make the pair in the api container (or anywhere with the repo:
`pnpm --filter @beso/api push:keys`):

```bash
cd /opt/beso
docker compose exec -w /app/apps/api api node node_modules/web-push/src/cli.js generate-vapid-keys
nano .env    # VAPID_PUBLIC_KEY=…, VAPID_PRIVATE_KEY=…, VAPID_SUBJECT=mailto:<the contact address of the legal pages>
./update.sh  # the .env changed: the API restarts with push on
docker compose logs api | grep -c 'push notifications are switched off'   # 0 since this start
```

Settings → Notifications then offers "Push notifications on this device".

The private key is a secret like `JWT_SECRET`: only in `.env`. Keep the pair: replacing it makes
every device subscribe again the next time it opens BeSo (it happens by itself, but a device that
is not opened gets nothing until then). Browsers allow push only on https (and localhost).
Members switch it on per device in Settings → Notifications; on iPhone and iPad only after
"Add to Home Screen" (iOS 16.4+).

### 2.9 Link cards (`LINK_PREVIEWS`)

A post with a link can show a card: the page's title, a line about it and a picture (ADR 0024).
For that the API opens the linked page itself, and **that request leaves from this box's own
address**, not through the tunnel. Today nobody outside learns that address; with cards on,
whoever runs a site a member links to sees it in their log (and any member can link to a
server of their own to find it out). That is why the release leaves cards **off** until you
decide:

- **Off** (the default, `LINK_PREVIEWS=` empty or `off`): links stay plain addresses. Nothing
  else changes.
- **On**, accepting the above: `LINK_PREVIEWS=on` in `.env`, then `./update.sh`.
- **On, with the address kept private:** first make the box's outgoing traffic, the
  containers' included, leave through a VPN (not set up here; how depends on the provider).
  Check from inside the API container which address the world sees, and set `LINK_PREVIEWS=on`
  only when it is the VPN's:
  `docker compose exec api node -e "fetch('https://api.ipify.org').then(r=>r.text()).then(console.log)"`

```bash
cd /opt/beso
nano .env    # LINK_PREVIEWS=on
./update.sh  # the .env changed: the API restarts
docker compose logs api | grep -c 'Link cards are switched off'   # 0 since this start
```

What the API will and will not open is fixed in the code, not here: public web addresses on the
default ports only, never this machine, the compose network or the LAN, whatever a link, a
redirect or a DNS answer says. Pictures of cards are stored in the uploads volume under `link/`
(the backup takes them along); cards of addresses no post carries any more are removed by the
daily job after a week. Switching off later keeps the cards that exist and reads no new ones.

### 2.10 Passkeys (nothing to set)

Members can add passkeys and sign in with them (ADR 0027). There is no key or switch for it:
the host of `WEB_URL` is the "relying party" the members' devices bind their passkeys to, and
`WEB_URL` plus `WEB_ORIGINS` are the only addresses an answer is accepted from.

- **The public address is part of every passkey.** If the site moves to another host name,
  the passkeys made under the old one stop working there. Nothing is lost that matters: the
  passwords still sign everyone in, and members add new passkeys. Tell them before a move.
- It needs HTTPS in the browser, which the tunnel gives (`localhost` is the one exception
  browsers make, so development works).
- A password reset by mail removes the account's passkeys on purpose (it is how an owner takes
  an account back). That is the answer to "my passkey is gone after I reset my password".

### 2.11 Sign in with Google (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`)

"Continue with Google" on the sign-in and register pages, and a Google card in Settings
(ADR 0028). **Off until both variables are set**: no button, no card, nothing asked of Google.

1. [console.cloud.google.com](https://console.cloud.google.com) → a project (a new one is
   fine) → **APIs & Services → OAuth consent screen**: user type *External*, the app's name,
   your support address, the site's address and its `/privacy` and `/terms` pages. Scopes:
   only `openid`, `email` and `profile` (none of them needs Google's review). Publish it
   ("In production"); while it is "Testing", only the test users you list can sign in.
2. **Credentials → Create credentials → OAuth client ID** → *Web application*.
   **Authorized redirect URI**, exactly: `https://social.bodrie.dev/api/v1/auth/google/callback`
   (it is `WEB_URL` + `/api/v1/auth/google/callback`; no JavaScript origin is needed, the
   browser never talks to Google's API itself).
3. Copy the client id and the secret into `.env`, then `./update.sh`:

```bash
cd /opt/beso
nano .env    # GOOGLE_CLIENT_ID=….apps.googleusercontent.com  GOOGLE_CLIENT_SECRET=…
./update.sh  # the .env changed: the API restarts
curl -s https://social.bodrie.dev/api/v1/auth/providers   # {"google":true}
```

- Both or neither: the API refuses to start with only one of them.
- For development, add `http://localhost:5173/api/v1/auth/google/callback` to the same client
  (or make a second one) and put the pair into `apps/api/.env`.
- **The public address is registered with Google.** If the site moves, add the new redirect
  address in the console before switching `WEB_URL`, or every sign-in ends at Google's
  "redirect_uri_mismatch" page.
- A person whose address already has an account here is told to sign in with the password and
  connect Google in Settings; that is on purpose (Google's word alone opens no existing
  account). An account made through Google has no password until its owner asks for the link
  in Settings → Password. A password reset by mail disconnects Google, like the passkeys.
- Switching it off again (both variables empty) hides the button; accounts keep their
  connection, and members who have only Google get in through "Forgot password".

## 3. First start

As `beso`:

```bash
cd /opt/beso
ss -ltn | grep ':8080 '           # prints nothing; if another service holds 8080, set WEB_PORT=8081 in .env and use that port below
docker compose --profile tunnel pull
docker compose --profile tunnel up -d
docker compose logs migrate       # ends with "All migrations have been successfully applied."
docker compose logs -f api        # "API listening on port 3000 (production)"; Ctrl-C
docker compose ps                 # within a minute: postgres, api and web "(healthy)", cloudflared "Up"
curl -s http://127.0.0.1:8080/api/v1/auth/me   # {"statusCode":401,...} means Caddy → API works
docker compose logs cloudflared | grep -i 'registered tunnel connection'   # four lines: the tunnel is up
```

The site is now live; run the checks of §2.5 from another machine. At home, use
https://social.bodrie.dev as well: the stack has no LAN port (cloudflared reaches Caddy over the
Docker network, which is why the tunnel route is `http://web:80` and never the box's LAN
address). The `migrate` service applies pending Prisma migrations and exits; compose runs it
to completion before it starts the API (and `docker compose ps -a` lists it as "Exited (0)").
There is no seed in production; the first member registers through the
app. An address listed in `ADMIN_EMAILS` is promoted at API start and at **sign-in** only, and
only once it is **confirmed** (ADR 0033): registration plus the confirmation link signs the
browser in without a sign-in, so the first admin signs out and in once after confirming before
**Admin** appears in the account menu.

Enable the timers (updates every 5 minutes, backups nightly) from your own account, since
`beso` has no sudo:

```bash
sudo cp /opt/beso/systemd/*.service /opt/beso/systemd/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now beso-update.timer beso-backup.timer
systemctl list-timers 'beso-*'
sudo systemctl start beso-backup.service && sudo ls -lh /home/beso/beso-backups   # one backup now: the unit works
```

Enabling `beso-update.timer` runs `update.sh` at once (`OnUnitActiveSec` counts from the last
run, and there was none), so let `systemctl status beso-update.service` say "Deactivated
successfully" before starting the backup by hand: both scripts drive Docker, and `update.sh`
ends with `docker image prune -f`. The backup pulls no image of its own (the uploads archive
is streamed out of the api container), so the nightly runs cannot collide with the updater.

## 4. Releases (pull-based)

1. Merge to `main`: once every CI job (checks, integration, e2e) has passed, CI runs
   `.github/workflows/docker.yml`, which pushes `ghcr.io/<owner>/beso-api`, `beso-web` and
   `beso-migrate` as `sha-<short>` and, once all three are there, points `latest` at them
   (migrate first). A git tag `vX.Y.Z` gets `X.Y.Z` and `X.Y` the same way: the image tags
   drop the `v`, so git tag `v2.0.0` is image `2.0.0`; a tag never moves `latest`. A red run
   moves no name, so the box keeps what it has, and a run on `main` is never cancelled by the
   next push: that one waits (ADR 0033).
2. The box runs `update.sh` every 5 minutes (output in `journalctl -u beso-update`). It pulls
   `migrate`, `api` and `web` only, all or nothing (a failed pull restarts nothing and fails
   the unit), and starts them only when all three are images of one commit (the
   `org.opencontainers.image.revision` label): otherwise it says "… are not one release
   (commits: …)", restarts nothing, fails the unit and tries again 5 minutes later. If that
   message stays, the three names point at different commits on GHCR: run the last green CI
   run's `release` job again, or pin `TAG=sha-<short>` of one commit. When an image, the
   compose file or `.env` changed since its last successful run,
   or a service is not running, it runs the migrations on their own
   (`docker compose run --rm migrate`) and then `docker compose up -d`. Otherwise it does
   nothing. It remembers what it applied as a hash in `.update-state`; delete that file to
   force the next run to apply everything again. `postgres` and `cloudflared` are never pulled
   by it (§6, "Update Postgres or cloudflared").
3. To pin a release: `TAG=2.0.0` in `.env` (no `v`), then `./update.sh`. Rollback = set the
   previous tag and run it again (migrations are forward-only; see §6 before rolling back
   across one). After any other `.env` change, `./update.sh` applies it the same way.
4. GHCR packages are private by default on first push: make them public (package settings)
   or create a read token on the box (`docker login ghcr.io`). `beso-api` and `beso-web` are
   new packages since the rename (2026-10-20), `beso-migrate` since slice E4 (2026-10-22):
   after the first push to `main` that publishes one, make it public in the package settings
   (as the old `the-mesh-*` ones were) so the box pulls without a login. Until then every
   `update.sh` run fails at the pull and keeps the running release.

### 4.1 Moving to the migrate service (once, with the E4 release)

Up to E4 the API image ran the migrations itself (`MIGRATE_ON_START`); since E4 the API image no
longer carries the Prisma CLI and the `migrate` service does it. The new API image still starts
under the old compose file (it logs that `MIGRATE_ON_START` is ignored), but nothing would apply
a later migration until `deploy/` is refreshed. Once the E4 images are on GHCR:

```bash
# GitHub → your profile → Packages → beso-migrate → Package settings → Change visibility → Public
cd /opt/beso
curl -fsSL https://github.com/Bodrie/beso/archive/refs/heads/main.tar.gz \
  | tar -xz -C /opt/beso --strip-components=2 beso-main/deploy
./update.sh                       # pulls beso-migrate, runs it ("No pending migrations to apply."), recreates the stack
docker compose ps -a              # migrate "Exited (0)", the rest "(healthy)" / "Up"
ps -eo args | grep -c '[t]unnel.*--token'   # 0: the tunnel token is no longer on a command line
```

## 5. Backups and restore

`backup.sh` writes `db-<stamp>.sql.gz` (`pg_dump --clean --if-exists`) and
`uploads-<stamp>.tar.gz` to `$BACKUP_DIR` (default `~/beso-backups`) and keeps 14 days. Copy
that directory off the box (rclone to object storage, a second disk, …).

A restore replaces the database as a whole. Never pipe a dump into the live database as it
is: without dropping first, every `CREATE` fails, `psql` carries on, and each `COPY` into a
table that still has rows aborts on the first duplicate key while the empty ones fill up, so
the result is a mix of current and backup data that looks restored. The drill below starts
from an empty database and stops at the first error (`ON_ERROR_STOP`, one transaction), which
also works for dumps made before `--clean` was added:

```bash
cd /opt/beso && docker compose stop api
# An empty database (the API is stopped; --force ends any other connection, PostgreSQL 13+).
docker compose exec -T postgres sh -c \
  'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
gunzip -c ~/beso-backups/db-<stamp>.sql.gz | docker compose exec -T postgres sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 --single-transaction -q'
docker run --rm -v beso_uploads:/data -v ~/beso-backups:/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/uploads-<stamp>.tar.gz -C /data'
docker compose up -d       # the migrate service applies any migration newer than the backup, then the API starts
```

If `psql` stops with an error, nothing of the dump was applied: fix the cause and run the
restore again from `dropdb`. Rehearse the drill once on the box (or on a copy of the
volumes) before it is needed.

## 6. Day-to-day

| Task | Command |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f api` / `web` / `cloudflared`. Each API request line has `req.ip`, the visitor's address as Cloudflare reports it (`CF-Connecting-IP`, passed on by Caddy); a request made on the box itself shows Caddy's container address. All requests of one visitor: `docker compose logs --since 24h api \| grep '"ip":"203.0.113.7"'` |
| Health (from the box) | `curl -s http://127.0.0.1:8080/api/v1/auth/me` (401 = healthy chain); `docker inspect --format '{{.State.Health.Status}}' beso-api-1` |
| Health (public) | `curl -s https://social.bodrie.dev/api/v1/auth/me` (401); tunnel status in the Cloudflare One dashboard or `docker compose logs cloudflared` ("Registered tunnel connection") |
| Tunnel reconnects | normal after an IP change; if it stays "Down", `docker compose --profile tunnel restart cloudflared` and check the token in `.env` |
| Migrations manually | `docker compose run --rm migrate` (= `prisma migrate deploy`); any other Prisma command through the same image, e.g. `docker compose run --rm migrate migrate status` |
| Update Postgres or cloudflared | not done by `update.sh`; when you choose to (a Postgres minor release, a cloudflared fix): `docker compose --profile tunnel pull postgres cloudflared && docker compose --profile tunnel up -d`. `postgres:17-alpine` stays on major 17; a major upgrade needs a dump and restore (§5) |
| Updater output | `journalctl -u beso-update --since today`; `systemctl status beso-update` shows a failed run (a pull that failed, images of different commits, migrations that failed); which commit an image is: `docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' ghcr.io/bodrie/beso-api:latest` |
| Database shell | `docker compose exec postgres psql -U beso -d beso` |
| Disk | `df -h /var/lib/docker /home/beso` and `docker system df`: if Frigate records to the same disk it can fill it, and a full disk takes Postgres down. `update.sh` runs `docker image prune -f`, which is host-wide but removes only untagged images that no container uses |
| Mail not arriving | `docker compose logs --since 1h api \| grep -iE 'mail\|smtp'`: `EAUTH` = wrong API key in `SMTP_URL`; a connection timeout = the network blocks port 465, use `smtp.resend.com:2465` (also implicit TLS). A registration whose mail failed still created the account: sign in and press *Send the email again*. Resend → Emails for bounces; DNS records still DNS-only and verified |
| Rotate `JWT_SECRET` | change it in `.env`, `docker compose up -d api` (every member must sign in again) |
| Cache headers (after a web change) | `curl -sI http://127.0.0.1:8080/ \| grep -i cache-control` → `no-cache`; `curl -sI http://127.0.0.1:8080/assets/does-not-exist.js \| grep -iE 'HTTP\|content-type\|cache'` → `404`, `no-store`, never `text/html` |
| Log size | each container keeps at most 5 × 20 MB (`logging` in `docker-compose.yml`); `docker compose logs --since 1h api` |
| Admins | `ADMIN_EMAILS=you@example.com,other@example.com` in `.env`, then `docker compose up -d api`: the listed accounts with a confirmed address become admins at the next start (or at their next sign-in), every other admin becomes a member. An admin who changes their address to one that is not listed is a member from the confirmation on: list the new address and restart first (ADR 0033). Admins get **Admin** in their account menu: the reports queue at `/admin`, where they settle reports, delete reported posts or comments and suspend members (`docker compose logs api \| grep -E 'Member (un)?suspended\|Report filed'` for the trail; `admin_actions` in the database keeps every action) |
| Daily housekeeping | runs inside the API at 04:00 UTC (`JobsService`: expired email and refresh tokens, accounts unconfirmed for 30 days after one warning mail at day 23, uploads nobody attached within 24 h, notifications older than 90 days, and the size of uploads stored before sizes were kept, read once from the files). `docker compose logs --since 24h api \| grep -E 'Job (finished\|failed)'` shows one line per job with its count. Several API containers: `JOBS_ENABLED=false` in `.env` for all but one, or every job runs once per container |

Migrations are applied before the new API starts. `update.sh` runs them on their own first,
so when one fails the unit fails (`systemctl status beso-update`, the error in
`journalctl -u beso-update`) and the running release keeps serving; a plain
`docker compose up -d` would have removed the old API container before the migration ran and
left none. Fix forward (new migration) rather than rolling the image back, because the schema
may already be partly ahead of the old code. Prisma records the failed migration as started and
refuses every later `migrate deploy` with `P3009` until it is told what became of it, so first
mark it: `docker compose run --rm migrate migrate resolve --rolled-back <migration_name>`
(after undoing by hand whatever part of it did apply; `--applied` instead if all of it did),
then ship the fixing migration and run `./update.sh`. A `P1013` ("invalid database string")
from the migrate service means `POSTGRES_PASSWORD` holds a character that breaks the URL (§1.4).

## 7. What is not in place yet

- Off-box backup copies (pick rclone + a bucket; add it to `backup.sh`).
- Monitoring/alerts beyond Docker health checks (uptime check on the public URL is cheap).
- Traffic between `cloudflared` and Caddy is plain HTTP on the private Docker network of the box (the tunnel itself is encrypted). An origin certificate only becomes relevant if the tunnel is ever replaced by a directly reachable origin.
