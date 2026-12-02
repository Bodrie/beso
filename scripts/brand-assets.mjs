/**
 * The one source of the brand drawing. `pnpm brand` writes:
 *   - apps/web/src/components/logo-paths.ts: the wordmark "Be•So" as SVG paths;
 *   - apps/web/public/favicon.ico (16/32/48), icon.svg (follows the tab's theme),
 *     apple-touch-icon.png (180, white on the accent), the installed app's icons for
 *     manifest.webmanifest (icon-192.png, icon-512.png, icon-maskable-512.png with the icon inside
 *     the safe circle) and badge-96.png (white on nothing: Android's status bar icon for a push
 *     notification), all of them the open o;
 *   - apps/web/public/mail-logo.png: the wordmark on a white tile, the picture every mail shows
 *     in its header (hosted by the web app, see apps/api/src/email/brand.ts), and
 *     apps/api/src/email/mail-logo.ts with its path and CSS size;
 *   - apps/web/public/auth-poster.svg and auth-poster-dark.svg: the sign-in pages' poster, the
 *     open o at architectural scale with "Be social." set inside it (placed by `.auth-poster`
 *     in apps/web/src/index.css).
 * Rendering uses the API's `sharp`; the generated modules go through Prettier, so the tree
 * stays clean. `--preview <file.png>` also writes a sheet with the wordmark on both themes and
 * the icons.
 */
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'apps/api/package.json'));
const sharp = require('sharp');

const webPublic = path.join(root, 'apps/web/public');
const webPaths = path.join(root, 'apps/web/src/components/logo-paths.ts');
const mailPng = path.join(webPublic, 'mail-logo.png');
const emailModule = path.join(root, 'apps/api/src/email/mail-logo.ts');
const previewArg = process.argv.indexOf('--preview');
const preview = previewArg === -1 ? null : process.argv[previewArg + 1];

// The accent is the web's `--primary` in both themes; the foregrounds are `--foreground`.
const ACCENT = '#006aaf';
const ACCENT_DARK = '#4bc6fa';
const FG = '#121921';
const FG_DARK = '#e4e8ed';
const MAIL_TEXT = '#1c2330';

/**
 * The wordmark, "Be•So", is drawn rather than set (the owner's reference, 2026-10-22, was a
 * rounded monoline logotype): one even stroke with round ends, letters built from circles.
 * Everything is a centre line on a 48-tall box. The outer edges of the letters stand on y = 42;
 * the lowercase bowls reach up to 18, the capitals to 6. "Be" takes the text colour, "So" and
 * the dot the accent. The o is open: its top-right quarter breaks off and floats outward. That
 * o on its own is the icon.
 */
const STROKE = 4.05;
/** Space between two letters, outer edge to outer edge. */
const GAP = 4.8;

const f = (n) => Number(n.toFixed(2));
const at = (cx, cy, r, deg) => [
  f(cx + r * Math.cos((deg * Math.PI) / 180)),
  f(cy + r * Math.sin((deg * Math.PI) / 180)),
];
const circle = (cx, cy, r) =>
  `M${f(cx - r)} ${f(cy)} A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)} A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)} Z`;

/** B: a stem and two bowls, the lower one larger; the bowls' straight runs make it as wide as the e. */
function letterB(x, top, base) {
  const middle = top + 0.47 * (base - top);
  const r1 = (middle - top) / 2;
  const r2 = (base - middle) / 2;
  const x1 = x + 8;
  const x2 = x + 9.5;
  return {
    d: `M${f(x)} ${f(top)} V${f(base)} M${f(x)} ${f(top)} H${f(x1)} A${f(r1)} ${f(r1)} 0 0 1 ${f(x1)} ${f(middle)} H${f(x)} M${f(x1)} ${f(middle)} H${f(x2)} A${f(r2)} ${f(r2)} 0 0 1 ${f(x2)} ${f(base)} H${f(x)}`,
    right: x2 + r2,
  };
}

/** The open o: the circle without its top-right quarter, which floats outward on a wider one. */
function openO(cx, cy, r, stroke) {
  const [a1x, a1y] = at(cx, cy, r, -100);
  const [a2x, a2y] = at(cx, cy, r, 2);
  const R = r + stroke + (1.6 * r) / 9.7;
  const [b1x, b1y] = at(cx, cy, R, -68);
  const [b2x, b2y] = at(cx, cy, R, -24);
  const ring = `M${a1x} ${a1y} A${f(r)} ${f(r)} 0 1 0 ${a2x} ${a2y}`;
  const quarter = `M${b1x} ${b1y} A${f(R)} ${f(R)} 0 0 1 ${b2x} ${b2y}`;
  return { d: `${ring} ${quarter}`, ring, quarter, right: Math.max(cx + r, b2x) };
}

function drawWordmark() {
  const s = STROKE;
  const r = (24 - s) / 2; // a lowercase bowl's outer edge spans the x-height
  const base = 42 - s / 2;
  const cy = base - r;
  const top = 6 + s / 2;
  const H = base - top;

  const B = letterB(s / 2 + 0.5, top, base);
  let right = B.right + s / 2;

  // e: a bar across the middle, then over the top and round to an open end at the lower right.
  const ecx = right + GAP + r + s / 2;
  const [ex, ey] = at(ecx, cy, r, 38);
  const E = `M${f(ecx - r)} ${f(cy)} H${f(ecx + r)} A${f(r)} ${f(r)} 0 1 0 ${ex} ${ey}`;
  right = ecx + r + s / 2;

  // The dot, a little wider than the stroke, in line with the bar of the e.
  const dotR = 0.75 * s;
  const dcx = right + GAP + dotR;
  const dot = circle(dcx, cy, dotR);
  right = dcx + dotR;

  // S: two arcs meeting on the centre line, the lower one larger.
  const rt = (0.47 * H) / 2;
  const rb = H / 2 - rt;
  const scx = right + GAP + rb + s / 2 + 0.4;
  const [sx, sy] = at(scx, top + rt, rt, -30);
  const [tx, ty] = at(scx, base - rb, rb, 150);
  const S = `M${sx} ${sy} A${f(rt)} ${f(rt)} 0 1 0 ${f(scx)} ${f(top + 2 * rt)} A${f(rb)} ${f(rb)} 0 1 1 ${tx} ${ty}`;
  right = scx + rb + s / 2;

  const O = openO(right + GAP + r + s / 2 - 0.4, cy, r, s);
  return {
    width: Math.ceil(O.right + s / 2 + 0.5),
    be: `${B.d} ${E}`,
    so: `${S} ${O.d}`,
    dot,
  };
}

const WORDMARK = drawWordmark();
const wordmarkPaths = ({ text, accent }) =>
  `<g fill="none" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round"><path d="${WORDMARK.be}" stroke="${text}"/><path d="${WORDMARK.so}" stroke="${accent}"/></g><path d="${WORDMARK.dot}" fill="${accent}"/>`;
const wordmarkSvg = (colors, background = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WORDMARK.width} 48">${background}${wordmarkPaths(colors)}</svg>`;

/**
 * The icon: the open o alone on a 48×48 canvas. Its gap is worked out for the stroke it is drawn
 * with, so the bolder small sizes keep the broken-off piece apart.
 */
const iconPath = (stroke) => openO(21.5, 26.5, 12.5, stroke).d;
const iconSvg = ({ color, stroke }, background = '', scale = 1) => {
  const offset = f(24 - 24 * scale);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${background}<g transform="translate(${offset} ${offset}) scale(${scale})"><path d="${iconPath(stroke)}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`;
};

/**
 * The sign-in poster (R16, proposal "Big blue"): the open o about 910 px across on a comp of
 * 1000 × 900 px, its floating quarter in peach, and "Be social." inside the ring: "Be so" in the
 * ink, "cial." in a tint of the ground, so the name explains itself. The page's CSS scales the
 * drawing and lets the screen's left and bottom edges crop it; the ground is CSS (`--poster`).
 *
 * The headline is Outfit Bold (SIL Open Font License 1.1) set at 150 px, line height 0.9,
 * tracking -0.04 em, its top-left corner at 56, 336, and outlined once, so no font is loaded for
 * it: these are the glyphs as paths in the comp's pixels (first baseline 459, second 594).
 */
const POSTER = {
  // The wordmark's o (r 9.97, stroke 4.05) enlarged 38.1 times, centred where the comp has it.
  o: openO(196, 500, 380, 154),
  stroke: 154,
  // Everything the drawing can reach: the ring's left edge to the quarter's far cap.
  viewBox: '-261 -131 1080 1088',
  ink: 'M111.3 459L84.2 459L84.2 440.7L109.1 440.7Q116 440.7 119.9 436.6Q123.8 432.6 123.8 426.8L123.8 426.8Q123.8 422.7 122 419.6Q120.2 416.4 117.0 414.6Q113.8 412.8 109.1 412.8L109.1 412.8L84.2 412.8L84.2 394.9L107.2 394.9Q113 394.9 116.6 392.0Q120.2 389.1 120.2 383.1L120.2 383.1Q120.2 377.3 116.6 374.3Q113 371.4 107.2 371.4L107.2 371.4L84.2 371.4L84.2 353.1L111.7 353.1Q121.8 353.1 129.0 356.9Q136.1 360.6 139.8 366.9Q143.6 373.2 143.6 380.9L143.6 380.9Q143.6 390.6 137.3 397.4Q131 404.1 118.7 406.6L118.7 406.6L119.3 398.7Q132.6 401.3 139.9 409.1Q147.2 416.9 147.2 428.3L147.2 428.3Q147.2 436.9 142.9 443.9Q138.6 450.9 130.6 454.9Q122.6 459 111.3 459L111.3 459ZM89.4 459L66.2 459L66.2 353.1L89.4 353.1L89.4 459ZM190.2 460.6L190.2 460.6Q178.4 460.6 169.2 455.8Q159.9 450.9 154.7 442.2Q149.4 433.5 149.4 422.6L149.4 422.6Q149.4 411.6 154.6 403.0Q159.8 394.4 168.6 389.4Q177.5 384.4 188.6 384.4L188.6 384.4Q199.4 384.4 207.6 389.1Q215.9 393.8 220.6 402Q225.3 410.3 225.3 420.9L225.3 420.9Q225.3 422.9 225.1 425.0Q224.9 427.2 224.3 430.1L224.3 430.1L161.4 430.2L161.4 414.4L214.5 414.3L204.6 420.9Q204.5 414.6 202.7 410.5Q200.9 406.4 197.4 404.2Q193.8 402 188.7 402L188.7 402Q183.3 402 179.4 404.5Q175.4 406.9 173.2 411.4Q171.0 415.9 171.0 422.4L171.0 422.4Q171.0 428.9 173.4 433.4Q175.7 438 180.0 440.5Q184.2 442.9 190.1 442.9L190.1 442.9Q195.5 442.9 199.8 441.1Q204.2 439.2 207.5 435.4L207.5 435.4L220.1 448.1Q214.7 454.4 207.0 457.5Q199.4 460.6 190.2 460.6ZM90.7 595.8L90.7 595.8Q84.2 595.8 78.0 594.1Q71.8 592.5 66.4 589.4Q61.1 586.4 57.4 582.3L57.4 582.3L70.4 569.1Q74 573 79.0 575.2Q83.9 577.4 89.8 577.4L89.8 577.4Q93.8 577.4 96.0 576.1Q98.2 575.0 98.2 572.9L98.2 572.9Q98.2 570.1 95.5 568.7Q92.9 567.3 88.8 566.2Q84.8 565.0 80.3 563.7Q75.8 562.4 71.8 560.0Q67.7 557.5 65.2 553.3Q62.6 549 62.6 542.4L62.6 542.4Q62.6 535.4 66.2 530.2Q69.8 525 76.4 522Q83 519 91.8 519L91.8 519Q101.2 519 109.0 522.2Q116.9 525.5 121.8 531.8L121.8 531.8L108.8 545.0Q105.3 540.9 101.1 539.3Q96.8 537.6 92.8 537.6L92.8 537.6Q88.8 537.6 86.9 538.7Q85.0 539.9 85.0 542.0L85.0 542.0Q85.0 544.2 87.5 545.5Q90.0 546.9 94.1 548.0Q98.2 549 102.7 550.5Q107.2 552 111.2 554.5Q115.3 557.1 117.8 561.4Q120.3 565.6 120.3 572.5L120.3 572.5Q120.3 583.2 112.3 589.5Q104.3 595.8 90.7 595.8ZM161.9 595.6L161.9 595.6Q150.7 595.6 141.6 590.6Q132.5 585.6 127.3 576.9Q122 568.2 122 557.4L122 557.4Q122 546.6 127.3 538.0Q132.5 529.5 141.5 524.5Q150.5 519.5 161.9 519.5L161.9 519.5Q173.3 519.5 182.3 524.4Q191.3 529.4 196.6 538.0Q201.8 546.6 201.8 557.4L201.8 557.4Q201.8 568.2 196.6 576.9Q191.3 585.6 182.3 590.6Q173.3 595.6 161.9 595.6ZM161.9 574.8L161.9 574.8Q166.8 574.8 170.6 572.6Q174.3 570.5 176.4 566.5Q178.4 562.5 178.4 557.4L178.4 557.4Q178.4 552.3 176.3 548.5Q174.2 544.6 170.5 542.5Q166.8 540.3 161.9 540.3L161.9 540.3Q157.1 540.3 153.3 542.5Q149.6 544.6 147.5 548.5Q145.4 552.5 145.4 557.5L145.4 557.5Q145.4 562.5 147.5 566.5Q149.6 570.5 153.3 572.6Q157.1 574.8 161.9 574.8Z',
  tint: 'M242.4 595.6L242.4 595.6Q231.2 595.6 222.0 590.7Q212.9 585.8 207.7 577.0Q202.4 568.4 202.4 557.5L202.4 557.5Q202.4 546.6 207.7 538.0Q213.0 529.4 222.2 524.4Q231.3 519.5 242.8 519.5L242.8 519.5Q251.3 519.5 258.4 522.4Q265.6 525.3 271.1 531.1L271.1 531.1L256.4 545.9Q253.8 543 250.5 541.6Q247.1 540.3 242.8 540.3L242.8 540.3Q237.8 540.3 234.0 542.5Q230.1 544.6 228.0 548.5Q225.8 552.3 225.8 557.4L225.8 557.4Q225.8 562.5 228.0 566.4Q230.1 570.3 234.0 572.5Q237.9 574.8 242.8 574.8L242.8 574.8Q247.3 574.8 250.8 573.2Q254.3 571.6 256.9 568.8L256.9 568.8L271.4 583.5Q265.7 589.5 258.5 592.6Q251.3 595.6 242.4 595.6ZM298.6 594L275.6 594L275.6 521.1L298.6 521.1L298.6 594ZM287.1 511.1L287.1 511.1Q281.8 511.1 278.2 507.4Q274.7 503.7 274.7 498.4L274.7 498.4Q274.7 493.1 278.2 489.4Q281.8 485.9 287.1 485.9L287.1 485.9Q292.6 485.9 296 489.4Q299.4 493.1 299.4 498.4L299.4 498.4Q299.4 503.7 296 507.4Q292.6 511.1 287.1 511.1ZM339.2 595.5L339.2 595.5Q329.1 595.5 321.3 590.5Q313.4 585.6 308.8 577.0Q304.3 568.5 304.3 557.5L304.3 557.5Q304.3 546.6 308.8 538.0Q313.4 529.5 321.3 524.5Q329.1 519.6 339.2 519.6L339.2 519.6Q346.5 519.6 352.5 522.5Q358.4 525.3 362.1 530.3Q365.9 535.4 366.3 541.8L366.3 541.8L366.3 573.3Q365.9 579.8 362.2 584.8Q358.5 589.8 352.5 592.6Q346.5 595.5 339.2 595.5ZM343.8 574.8L343.8 574.8Q351.2 574.8 355.7 569.9Q360.2 565.0 360.2 557.5L360.2 557.5Q360.2 552.5 358.2 548.5Q356.1 544.6 352.5 542.5Q348.8 540.3 344 540.3L344 540.3Q339.2 540.3 335.5 542.5Q331.8 544.6 329.7 548.5Q327.5 552.5 327.5 557.5L327.5 557.5Q327.5 562.5 329.6 566.4Q331.7 570.3 335.4 572.5Q339.2 574.8 343.8 574.8ZM381.8 594L359.3 594L359.3 574.4L362.8 556.6L359.3 539.0L359.3 521.1L381.8 521.1L381.8 594ZM414.9 594L392 594L392 485.1L414.9 485.1L414.9 594ZM439.5 595.6L439.5 595.6Q433.7 595.6 429.8 591.6Q425.9 587.5 425.9 581.9L425.9 581.9Q425.9 575.9 429.8 571.9Q433.7 567.9 439.5 567.9L439.5 567.9Q445.5 567.9 449.4 571.9Q453.2 575.9 453.2 581.9L453.2 581.9Q453.2 587.5 449.4 591.6Q445.5 595.6 439.5 595.6Z',
};
/** Peach, `oklch(0.86 0.09 58)`: the one warm colour, from the ready-made avatars' grounds. */
const PEACH = '#fec396';
const posterSvg = ({ ring, ink, tint }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${POSTER.viewBox}"><g fill="none" stroke-width="${POSTER.stroke}" stroke-linecap="round"><path d="${POSTER.o.ring}" stroke="${ring}"/><path d="${POSTER.o.quarter}" stroke="${PEACH}"/></g><path d="${POSTER.ink}" fill="${ink}"/><path d="${POSTER.tint}" fill="${tint}"/></svg>\n`;

const png = (svg, size) =>
  sharp(Buffer.from(svg), { density: 600 }).resize(size, size).png().toBuffer();
/** The generated modules go through Prettier (root config), so `pnpm brand` leaves a clean tree. */
const writeModule = async (file, code) =>
  writeFile(
    file,
    await prettier.format(code, { ...(await prettier.resolveConfig(file)), filepath: file }),
  );

// The web component reads the same paths.
await writeModule(
  webPaths,
  `// Generated by scripts/brand-assets.mjs (\`pnpm brand\`); do not edit by hand.\n\n/**\n * "Be•So" as centre lines on a 48-tall box (outer edges: capitals 6..42, lowercase 18..42),\n * drawn with a round stroke \`strokeWidth\` wide; the dot is a fill.\n */\nexport const WORDMARK = {\n  viewBox: '0 0 ${WORDMARK.width} 48',\n  strokeWidth: ${STROKE},\n  be: '${WORDMARK.be}',\n  so: '${WORDMARK.so}',\n  dot: '${WORDMARK.dot}',\n} as const;\n`,
);

// favicon.ico: the open o in the accent, bolder at the small sizes.
const sizes = [16, 32, 48];
const pngs = await Promise.all(
  sizes.map((size) =>
    png(iconSvg({ color: ACCENT, stroke: size === 16 ? 7 : size === 32 ? 6 : 5.5 }), size),
  ),
);
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const directory = sizes.map((size, index) => {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size, 0);
  entry.writeUInt8(size, 1);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(pngs[index].length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += pngs[index].length;
  return entry;
});
await writeFile(
  path.join(webPublic, 'favicon.ico'),
  Buffer.concat([header, ...directory, ...pngs]),
);

// icon.svg follows the tab bar's theme; the touch icon is opaque: white on the accent.
await writeFile(
  path.join(webPublic, 'icon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><style>.o{stroke:${ACCENT}}@media (prefers-color-scheme:dark){.o{stroke:${ACCENT_DARK}}}</style><path class="o" d="${iconPath(5.5)}" fill="none" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>\n`,
);
const onAccent = `<rect width="48" height="48" fill="${ACCENT}"/>`;
await writeFile(
  path.join(webPublic, 'apple-touch-icon.png'),
  await png(iconSvg({ color: '#ffffff', stroke: 5.5 }, onAccent, 0.8), 180),
);

// The installed app (manifest.webmanifest): the touch icon's look at the sizes stores and
// launchers ask for. A maskable icon may be cut to any shape down to the inner 80 % circle, so
// its o is drawn at 60 % around the centre, with a bolder line so it does not thin out.
await writeFile(
  path.join(webPublic, 'icon-192.png'),
  await png(iconSvg({ color: '#ffffff', stroke: 5.5 }, onAccent, 0.8), 192),
);
await writeFile(
  path.join(webPublic, 'icon-512.png'),
  await png(iconSvg({ color: '#ffffff', stroke: 5.5 }, onAccent, 0.8), 512),
);
await writeFile(
  path.join(webPublic, 'icon-maskable-512.png'),
  await png(iconSvg({ color: '#ffffff', stroke: 6.5 }, onAccent, 0.6), 512),
);
// Android draws a notification's badge from its alpha channel alone: a white o, bolder.
await writeFile(
  path.join(webPublic, 'badge-96.png'),
  await png(iconSvg({ color: '#ffffff', stroke: 6 }), 96),
);

// The poster: white on the accent in the light theme (the tint is `oklch(0.86 0.07 238)`); on
// the dark theme's navy the ring takes the accent and the headline its own ink and tint
// (`oklch(0.97 0.01 240)`, `oklch(0.7 0.11 235)`).
await writeFile(
  path.join(webPublic, 'auth-poster.svg'),
  posterSvg({ ring: '#ffffff', ink: '#ffffff', tint: '#a6d8fa' }),
);
await writeFile(
  path.join(webPublic, 'auth-poster-dark.svg'),
  posterSvg({ ring: ACCENT_DARK, ink: '#eff6fb', tint: '#50a9d9' }),
);

// The mail header: the wordmark 26 px tall (as in the web's header) on a white tile with the
// card's border, rendered at 4× for sharp screens. The tile is part of the picture because a
// mail client in dark mode (Gmail on Android above all) turns the HTML's light background dark
// and leaves pictures alone: dark letters on a transparent PNG would vanish. Hosted by the web
// app rather than attached (see apps/api/src/email/brand.ts).
const MAIL_HEIGHT = 26;
const MAIL_PAD = { x: 18, y: 12 };
const MAIL_BORDER = 2;
const mailBox = { width: WORDMARK.width + 2 * MAIL_PAD.x, height: 48 + 2 * MAIL_PAD.y };
const mailSvg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${mailBox.width} ${mailBox.height}"><rect x="${MAIL_BORDER / 2}" y="${MAIL_BORDER / 2}" width="${mailBox.width - MAIL_BORDER}" height="${mailBox.height - MAIL_BORDER}" rx="14" fill="#ffffff" stroke="#e3e7ee" stroke-width="${MAIL_BORDER}"/><g transform="translate(${MAIL_PAD.x} ${MAIL_PAD.y})">${wordmarkPaths({ text: MAIL_TEXT, accent: ACCENT })}</g></svg>`;
const mailSize = {
  width: Math.round((mailBox.width / 48) * MAIL_HEIGHT),
  height: Math.round((mailBox.height / 48) * MAIL_HEIGHT),
};
const mail = await sharp(Buffer.from(mailSvg()), { density: 600 })
  .resize({ height: mailSize.height * 4 })
  .png()
  .toBuffer();
await writeFile(mailPng, mail);
await writeModule(
  emailModule,
  `// Generated by scripts/brand-assets.mjs (\`pnpm brand\`); do not edit by hand.\n/** The logo every mail shows: its path on the web app (\`apps/web/public\`) and its CSS size. */\nexport const MAIL_LOGO = {\n  path: '/mail-logo.png',\n  width: ${mailSize.width},\n  height: ${mailSize.height},\n} as const;\n`,
);

if (preview) {
  const tile = (svg, width) =>
    sharp(Buffer.from(svg), { density: 600 }).resize({ width }).png().toBuffer();
  const bg = (color) => `<rect width="100%" height="100%" fill="${color}"/>`;
  const tiles = await Promise.all([
    tile(wordmarkSvg({ text: FG, accent: ACCENT }, bg('#f6f7f9')), 420),
    tile(wordmarkSvg({ text: FG_DARK, accent: ACCENT_DARK }, bg('#141619')), 420),
    tile(iconSvg({ color: ACCENT, stroke: 6 }, bg('#dddddd')), 120),
    tile(iconSvg({ color: '#ffffff', stroke: 5.5 }, onAccent, 0.8), 120),
    // The mail logo as a light client and a dark one (Gmail's inverted page) show it.
    sharp(mail).resize({ height: 78 }).png().toBuffer(),
  ]);
  const mailTile = (color) =>
    sharp({ create: { width: 420, height: 120, channels: 4, background: color } })
      .composite([{ input: tiles[4], left: 20, top: 21 }])
      .png()
      .toBuffer();
  await sharp({ create: { width: 900, height: 470, channels: 4, background: '#ffffff' } })
    .composite([
      { input: tiles[0], left: 10, top: 20 },
      { input: tiles[1], left: 440, top: 20 },
      { input: tiles[2], left: 10, top: 190 },
      { input: tiles[3], left: 140, top: 190 },
      { input: await mailTile('#f4f6f9'), left: 10, top: 330 },
      { input: await mailTile('#1f2937'), left: 440, top: 330 },
    ])
    .png()
    .toFile(preview);
}

console.log(
  `written: ${path.relative(root, webPaths)}, favicon.ico, icon.svg, apple-touch-icon.png, icon-192.png, icon-512.png, icon-maskable-512.png, badge-96.png, auth-poster.svg, auth-poster-dark.svg, mail-logo.png (${mail.length} bytes, ${mailSize.width}×${mailSize.height}), ${path.relative(root, emailModule)}${preview ? `, ${preview}` : ''}`,
);
