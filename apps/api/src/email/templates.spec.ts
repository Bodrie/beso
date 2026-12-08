import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { mailLogo } from './brand.js';
import { MAIL_LOGO } from './mail-logo.js';
import {
  accountDeletedEmail,
  escapeHtml,
  googleChangedEmail,
  passkeyChangedEmail,
  verificationEmail,
} from './templates.js';

const logo = mailLogo('https://app.test');

describe('email templates', () => {
  it('shows the logo the web app serves, with the name as its alt text', () => {
    const mail = verificationEmail(
      { name: 'Alice', link: 'https://x.test/v?token=t', hours: 24 },
      logo,
    );
    expect(mail.html).toContain(
      `<img src="https://app.test/mail-logo.png" width="${logo.width}" height="${logo.height}" alt="BeSo"`,
    );
    expect(mail.html).toContain('href="https://x.test/v?token=t"');
    expect(mail.text).toContain('https://x.test/v?token=t');
  });

  it('escapes what the member typed, in every template', () => {
    const name = 'A <b>bold</b> "name"';
    expect(verificationEmail({ name, link: 'https://x.test', hours: 1 }, logo).html).toContain(
      escapeHtml(name),
    );
    expect(accountDeletedEmail({ name }, logo).html).not.toContain('<b>bold</b>');
    expect(accountDeletedEmail({ name }, logo).text).toContain(name);
    // The passkey's name is the member's own words too (ADR 0027).
    const passkey = passkeyChangedEmail(
      { name, passkey: '<i>Phone</i>', added: true, link: 'https://x.test/forgot-password' },
      logo,
    );
    expect(passkey.html).not.toContain('<i>Phone</i>');
    expect(passkey.html).toContain(escapeHtml('<i>Phone</i>'));
    expect(passkey.text).toContain('The passkey "<i>Phone</i>" was just added to');
  });

  it('says whether a passkey was added or removed, and how to undo either', () => {
    const input = { name: 'Alice', passkey: 'Phone', link: 'https://x.test/forgot-password' };
    const added = passkeyChangedEmail({ ...input, added: true }, logo);
    expect(added.subject).toBe('A passkey was added to your BeSo account');
    expect(added.text).toContain('that removes every passkey and signs out every device');
    expect(added.html).toContain('href="https://x.test/forgot-password"');
    const removed = passkeyChangedEmail({ ...input, added: false }, logo);
    expect(removed.subject).toBe('A passkey was removed from your BeSo account');
    expect(removed.text).toContain('was just removed from your BeSo account');
  });

  it('says whether Google was connected or disconnected, and how to undo either', () => {
    const input = {
      name: 'A <b>bold</b> name',
      googleEmail: 'alice@gmail.test',
      link: 'https://x.test/forgot-password',
    };
    const connected = googleChangedEmail({ ...input, connected: true }, logo);
    expect(connected.subject).toBe('Google sign-in was connected to your BeSo account');
    expect(connected.text).toContain(
      'The Google account alice@gmail.test was just connected to your BeSo account',
    );
    // A new password is the way back (ADR 0028): the reset takes Google off again.
    expect(connected.text).toContain('that disconnects Google and signs out every device');
    expect(connected.html).toContain('href="https://x.test/forgot-password"');
    expect(connected.html).not.toContain('<b>bold</b>');
    const disconnected = googleChangedEmail({ ...input, connected: false }, logo);
    expect(disconnected.subject).toBe('Google sign-in was disconnected from your BeSo account');
    expect(disconnected.text).toContain('was just disconnected from your BeSo account');
  });

  it('links to a picture the web app ships, drawn at 4× the size the layout shows', async () => {
    // Both sides come from `pnpm brand`: this fails when one was regenerated without the other.
    const png = await readFile(
      fileURLToPath(new URL('../../../web/public/mail-logo.png', import.meta.url)),
    );
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    // IHDR: width, then height, big-endian, right after the signature and the chunk header.
    expect(png.readUInt32BE(20)).toBe(MAIL_LOGO.height * 4);
    expect(Math.abs(png.readUInt32BE(16) / 4 - MAIL_LOGO.width)).toBeLessThanOrEqual(1);
    expect(png.length).toBeLessThan(24 * 1024);
  });
});
