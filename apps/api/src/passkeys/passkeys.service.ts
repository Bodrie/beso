import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Paginated } from '@beso/shared';
import {
  type AddPasskeyData,
  PASSKEY_CHALLENGE_MINUTES,
  PASSKEY_MAX_PER_ACCOUNT,
  type Passkey,
  type PasskeyCredential,
  type PasskeyOptions,
} from '@beso/shared/passkeys';
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { type AuthResult, AuthService } from '../auth/auth.service.js';
import type { RequestMeta } from '../auth/auth.types.js';
import { assertPassword } from '../auth/password.js';
import { badRequest, conflict, notFound, unauthorized } from '../common/errors.js';
import type { Env } from '../config/env.js';
import { EmailService } from '../email/email.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

const RP_NAME = 'BeSo';
const CHALLENGE_TTL_MS = PASSKEY_CHALLENGE_MINUTES * 60 * 1000;

const passkeySelect = {
  id: true,
  name: true,
  createdAt: true,
  lastUsedAt: true,
  synced: true,
} satisfies Prisma.PasskeySelect;
type PasskeyRow = Prisma.PasskeyGetPayload<{ select: typeof passkeySelect }>;

const toPasskey = (row: PasskeyRow): Passkey => ({
  id: row.id,
  name: row.name,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  synced: row.synced,
});

/**
 * Passkeys (ADR 0027): WebAuthn credentials as a second way in. The checking is the library's
 * (`@simplewebauthn/server`); what is decided here is around it: the relying party is the web
 * app's host, a challenge is a row good for one answer, adding a passkey starts with the
 * password, both ceremonies require the device to verify its user (a passkey stands in for the
 * password, so holding the device is not enough), and a sign-in goes through the same door as
 * the password's (`AuthService.signInAs`).
 */
@Injectable()
export class PasskeysService {
  private readonly logger = new Logger(PasskeysService.name);
  private readonly rpId: string;
  private readonly origins: string[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly email: EmailService,
    config: ConfigService<Env, true>,
  ) {
    const webUrl = new URL(config.get('WEB_URL', { infer: true }));
    // The relying party is the address members type: a passkey made there works only there.
    this.rpId = webUrl.hostname;
    this.origins = [...new Set([webUrl.origin, ...config.get('WEB_ORIGINS', { infer: true })])];
  }

  async list(userId: string): Promise<Paginated<Passkey>> {
    const rows = await this.prisma.passkey.findMany({
      where: { userId },
      select: passkeySelect,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { items: rows.map(toPasskey), nextCursor: null };
  }

  /**
   * What the browser needs to make a passkey for the member. It starts with the password: a
   * session that fell into other hands must not be able to add a way in that outlives it.
   */
  async registrationOptions(
    userId: string,
    password: string,
    now = new Date(),
  ): Promise<PasskeyOptions> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        username: true,
        name: true,
        passwordHash: true,
        passkeys: { select: { credentialId: true, transports: true } },
      },
    });
    if (!user) throw notFound('User not found');
    await assertPassword(user.passwordHash, password, 'password');
    if (user.passkeys.length >= PASSKEY_MAX_PER_ACCOUNT) {
      throw badRequest(
        `An account can have ${PASSKEY_MAX_PER_ACCOUNT} passkeys. Remove one you no longer use first.`,
      );
    }
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: this.rpId,
      userName: user.username,
      userDisplayName: user.name,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      // The same authenticator twice would be two rows for one key.
      excludeCredentials: user.passkeys.map((passkey) => ({
        id: passkey.credentialId,
        transports: passkey.transports,
      })),
      // Discoverable, so signing in needs no name typed first; verified, see the class note.
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    await this.remember(options.challenge, userId, now);
    return { ...options };
  }

  /**
   * The browser's answer: checked against the challenge handed out, then kept, within the limit
   * again. `options` checks it when a ceremony starts, but several started below it and finished
   * together went past it (audit 2026-12-18); the count and the insert hold the member's row.
   */
  async add(userId: string, input: AddPasskeyData, now = new Date()): Promise<Passkey> {
    const info = await this.verifiedRegistration(userId, input.response, now);
    let row: PasskeyRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
        if ((await tx.passkey.count({ where: { userId } })) >= PASSKEY_MAX_PER_ACCOUNT) {
          throw badRequest(
            `An account can have ${PASSKEY_MAX_PER_ACCOUNT} passkeys. Remove one you no longer use first.`,
          );
        }
        return tx.passkey.create({
          data: {
            userId,
            credentialId: info.credential.id,
            publicKey: Buffer.from(info.credential.publicKey),
            counter: BigInt(info.credential.counter),
            transports: info.credential.transports ?? [],
            synced: info.credentialDeviceType === 'multiDevice',
            name: input.name,
            createdAt: now,
          },
          select: passkeySelect,
        });
      });
    } catch (error) {
      const taken = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (taken) throw conflict('This passkey is already in use');
      throw error;
    }
    this.notify(userId, row.name, true);
    this.logger.log({ userId, passkeyId: row.id }, 'Passkey added');
    return toPasskey(row);
  }

  private async verifiedRegistration(userId: string, response: PasskeyCredential, now: Date) {
    try {
      const result = await verifyRegistrationResponse({
        // Bounded by the shared schema; what it must contain is the library's to check.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- verified right here
        response: response as unknown as RegistrationResponseJSON,
        expectedChallenge: (challenge) => this.consume(challenge, userId, now),
        expectedOrigin: this.origins,
        expectedRPID: this.rpId,
        requireUserVerification: true,
      });
      if (result.verified) return result.registrationInfo;
    } catch (error) {
      this.logger.warn({ err: error, userId }, 'A passkey registration did not verify');
    }
    throw badRequest('This passkey could not be verified. Start again.');
  }

  async remove(userId: string, passkeyId: string): Promise<void> {
    const rows = await this.prisma.passkey.findMany({
      where: { id: passkeyId, userId },
      select: { name: true },
    });
    const [passkey] = rows;
    if (!passkey) throw notFound('Passkey not found');
    await this.prisma.passkey.deleteMany({ where: { id: passkeyId, userId } });
    this.notify(userId, passkey.name, false);
    this.logger.log({ userId, passkeyId }, 'Passkey removed');
  }

  /**
   * What the browser needs to sign in with whatever passkey the member picks: no list of
   * credentials, because nobody has said who they are yet.
   */
  async signInOptions(now = new Date()): Promise<PasskeyOptions> {
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      userVerification: 'required',
    });
    await this.remember(options.challenge, null, now);
    return { ...options };
  }

  /**
   * The browser's signature: the passkey is found by its id, the signature checked against its
   * public key and a challenge of ours, and the member let in as the password would let them.
   * Every way it can fail is one answer, so nothing is learned from the difference.
   */
  async signIn(
    response: PasskeyCredential,
    meta: RequestMeta,
    now = new Date(),
  ): Promise<AuthResult> {
    const passkey = await this.prisma.passkey.findUnique({
      where: { credentialId: response.id },
      select: {
        id: true,
        userId: true,
        credentialId: true,
        publicKey: true,
        counter: true,
        transports: true,
      },
    });
    const refused = unauthorized('This passkey could not be used to sign in');
    if (!passkey) throw refused;
    let counter: number;
    let synced: boolean;
    try {
      const result = await verifyAuthenticationResponse({
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- verified right here
        response: response as unknown as AuthenticationResponseJSON,
        expectedChallenge: (challenge) => this.consume(challenge, null, now),
        expectedOrigin: this.origins,
        expectedRPID: this.rpId,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: Number(passkey.counter),
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
      if (!result.verified) throw refused;
      counter = result.authenticationInfo.newCounter;
      synced = result.authenticationInfo.credentialDeviceType === 'multiDevice';
    } catch (error) {
      if (error !== refused) {
        this.logger.warn({ err: error, passkeyId: passkey.id }, 'A passkey sign-in did not verify');
      }
      throw refused;
    }
    await this.prisma.passkey.update({
      where: { id: passkey.id },
      data: { counter: BigInt(counter), synced, lastUsedAt: now },
    });
    return this.auth.signInAs(passkey.userId, meta);
  }

  private async remember(challenge: string, userId: string | null, now: Date): Promise<void> {
    await this.prisma.webauthnChallenge.create({
      data: { challenge, userId, expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS) },
    });
  }

  /** One answer per challenge: the row goes when it is used, and only its owner may use it. */
  private async consume(challenge: string, userId: string | null, now: Date): Promise<boolean> {
    const used = await this.prisma.webauthnChallenge.deleteMany({
      where: { challenge, userId, expiresAt: { gt: now } },
    });
    return used.count === 1;
  }

  /** Housekeeping (the daily jobs): challenges nobody answered. Returns the count. */
  async deleteExpiredChallenges(now: Date): Promise<number> {
    const { count } = await this.prisma.webauthnChallenge.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return count;
  }

  /** Not awaited: the change is done whether or not the notice can be delivered. */
  private notify(userId: string, passkey: string, added: boolean): void {
    void this.prisma.user
      .findUniqueOrThrow({ where: { id: userId }, select: { email: true, name: true } })
      .then((user) => this.email.sendPasskeyChanged(user, passkey, added))
      .catch((error: unknown) =>
        this.logger.warn({ err: error, userId }, 'Could not send the passkey notice'),
      );
  }
}
