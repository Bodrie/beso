# 0024 – Link cards: the API reads the page, behind an address guard, and keeps what it read

Date: 2026-12-07 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` §7a (R26)

## Context
A link in a post was a bare address. Every app the members know shows a card for it: the
page's title, a line about it, a picture. Somebody has to read the page for that, and it cannot
be the reader's browser: it would tell every linked site who opened the feed, and browsers
refuse to read other sites' pages anyway. So the server reads it, which makes this the first
feature where the API asks for an address a member chose. Four things follow from that:

- **Where the request can go.** The API sits inside networks the internet cannot reach: its own
  machine, the compose network with the database, the LAN around the box. An address from a
  member must never lead there, neither written plainly (`http://127.0.0.1/`,
  `http://postgres:5432/`), nor through a name that resolves there, nor through a public page
  that redirects there, nor through a name that answers "public" when checked and "private"
  when connected to.
- **What comes back.** Anything: a file of any size, a stream that never ends, a compressed
  body that unpacks to gigabytes, markup written to break a parser, a "picture" that is a script.
- **Who sees the server.** Every request shows the linked site the address it came from. Behind
  the tunnel (ADR 0006) nobody learns the box's own address today; a member who posts a link to
  a server of their own would.
- **Speed.** A page answers in a second or in ten. Saving a post must not wait for it.

## Decision
- **One row per address, shared.** `link_previews` holds what one web address shows (`url`
  unique, without its fragment; `status` pending / ready / failed; `site`, `title`,
  `description`, the picture's key and size). A post points at the row of its text's **first**
  link (`posts.link_preview_id`, SET NULL) and answers it as `post.link`
  (`{ url, site, title, description, image }`, null until the row is ready). Only a post with
  nothing else under its text has one: no pictures, poll, quote or shared badge. An edit points
  the post at the row of its new first link, or at none.
- **Read after the save.** While a post is saved the row is only named (`idFor`, an insert that
  does nothing on conflict, so two posts with one new address share it); nothing leaves the
  machine. Afterwards `settle` reads the page, detached from the request, through a line that
  lets three reads run at once and a hundred wait. A read starts with a claim, one `UPDATE` that
  stamps the time, so a row is read by one reader at a time. When a card is ready,
  `PostLinkResolvedEvent` → `post:link` brings it to the open tabs of the authors who just
  posted that address; everybody else gets it with their next read of the post.
- **How long it holds.** What was read stands for seven days; the next post with the address
  after that reads the page again, and until that finishes (or if it fails) the old card stays.
  A page that gave nothing is left alone for an hour. A read that never finished (a restart
  under it, a full line) is taken up by the frequent job after two minutes, and given up as
  failed after three starts, so a page that takes the process down cannot do it for ever. Rows
  no post carries any more go with their pictures in the daily job once they are a week old.
- **The address guard** (`links/`), in three layers that each hold alone:
  1. *The text* (`isFetchableUrl`): `http` or `https`, the default port only, no credentials, a
     name with a dot that is none of the private suffixes (`.local`, `.internal`,
     `.localhost`, `.home.arpa` …), and never an IP address, in any spelling (`URL` has already
     turned `0x7f.1` and `2130706433` into `127.0.0.1`). Links into the app itself get no card.
  2. *The connection* (`GuardedHttp`): the check is the socket's own name lookup, so the address
     that was checked is the address that is dialled; a name with a single address out of
     bounds is refused whole; the peer's address is looked at once more when the socket is up.
     Public (`isPublicAddress`) means outside loopback, the private ranges, link-local (cloud
     metadata), carrier NAT, multicast and the documentation and reserved ranges; for IPv6 it
     means global unicast, which also leaves out every form with an IPv4 address inside.
  3. *Redirects*: never followed by the library. Each one (four at most) goes through 1 and 2
     again as if a member had written it.
  The page's picture is an address from the page, and goes the same way.
- **What is kept of the answer.** A plain GET with our name in it (`BeSoBot/1.0 (link preview;
  +<WEB_URL>)`), no cookies, no referrer, a connection of its own each time. HTML only, the
  first megabyte after decompression (a card needs the head), eight seconds for everything.
  The page is decoded by its declared charset and read by a tokenizer (`htmlparser2`: no tree,
  nothing executed): Open Graph first, then the Twitter names, then `<title>` and the
  description. Texts lose control and direction-override characters and are cut to 200 and 300
  characters. The picture (5 MB, ten seconds) is decoded and re-encoded to WebP like an upload,
  so only pixels survive; one smaller than 400 × 200 is an icon and is left out. It is stored
  beside the uploads as `link/<uuid>.webp`, with no `uploads` row: no member owns it and none
  can attach it.
- **What the card says.** The title and the description are the page's words. The line that
  names the site is the **host the page was read from**, redirects followed; `og:site_name` is
  never shown, because a page may call itself "PayPal" and the host is what it is. International
  names stay in their ASCII form. The card leads to the address as the post carries it, in a new
  tab, `noopener noreferrer nofollow`.
- **A switch, off in production by default.** `LINK_PREVIEWS=on|off`; unset it means on in
  development and off everywhere else. Switched off, nothing is read and the cards that exist
  are still shown. The reason is the third point of the context: turning this on shows the
  server's own address to any site a member links to, and that is the operator's call, not a
  release's.

## Consequences
- With the switch on, the API makes requests to arbitrary public sites from the box's own
  address. Whoever must keep that address to themselves leaves it off, or sends the box's
  outgoing traffic through a VPN first (RUNBOOK §2.9). The privacy notice says that the pages
  members link to are read by the server.
- What a member can make the API do is bounded: thirty posts a minute (the route's limit), one
  page and one picture each, three requests out at any moment, each stopped at its size and
  time. The same address costs one read a week however often it is posted.
- A reader's browser contacts no linked site until the reader follows the link: the picture is
  ours. The cost is storage (one WebP of at most 1200 px per address with a picture) until the
  address is no longer carried.
- A card is the page as the API saw it. A site can show the API one thing and visitors another;
  the host line and the unchanged address in the text are what the reader can rely on.
- Pages that need JavaScript to have a title, that sit on another port, or that refuse unknown
  fetchers get no card. That is the accepted price of the guard and of reading as nobody.
- No test leaves the machine: the fetcher is a provider (`LINK_FETCHER`) that integration tests
  replace with a fake web, the guard is tested against a server on loopback with a policy of the
  test's own, and the Playwright API runs with the switch off and a seeded card.
- A crash between storing a picture and naming it in its row leaves a file no row names. Rare
  enough to accept until storage can be listed.
- Chat messages and comments have no cards. The row is the address's, so adding them later is a
  pointer on another table.
