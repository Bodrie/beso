import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { type UserRole, userRoleSchema } from '@beso/shared';
import { z } from 'zod';
import { SignInsService } from './sign-ins.service.js';

/**
 * Claims we sign; `exp`/`iat`/`iss` are added by the JWT library. `ev`: email verified;
 * `role`: so the roles guard needs no lookup (a demotion takes effect within the token's life);
 * `sid`: the sign-in the session descends from (ADR 0022), stable across refresh rotations.
 */
export type AccessTokenClaims = { sub: string; ev: boolean; role: UserRole; sid: string };

/** What a verified token must contain before it is trusted. */
export const accessTokenPayloadSchema = z.object({
  sub: z.uuid(),
  /** Absent on tokens signed before verification existed; those accounts were verified by migration. */
  ev: z.boolean().optional(),
  /** Absent on tokens signed before roles existed: a member. */
  role: z.optional(userRoleSchema),
  /** The sign-in it was made for: a token without one cannot be asked about and is refused. */
  sid: z.uuid(),
  exp: z.number().int().optional(),
});
export type AccessTokenPayload = z.infer<typeof accessTokenPayloadSchema>;

/**
 * The short-lived access token: signed at sign-in and refresh (AuthService), checked by the
 * global AuthGuard and at the socket handshake. The only holder of the JWT secret. A token is
 * good only while the sign-in it was made for is open (ADR 0031): a session ended from another
 * device, by a new password or by a suspension is over with the next request, not when the
 * token would have run out.
 */
@Injectable()
export class AccessTokensService {
  constructor(
    private readonly jwt: JwtService,
    private readonly signIns: SignInsService,
  ) {}

  sign(claims: AccessTokenClaims): Promise<string> {
    return this.jwt.signAsync(claims);
  }

  /**
   * Verifies signature, issuer and expiry, then the claim shape, then that the session behind
   * it has not ended; undefined when any of it fails. A database that cannot be asked is not a
   * verdict on the token, so that error is the caller's (a 500, never a sign-out).
   */
  async verify(token: string): Promise<AccessTokenPayload | undefined> {
    const payload = await this.read(token);
    if (!payload || !(await this.signIns.isOpen(payload.sid))) return undefined;
    return payload;
  }

  private async read(token: string): Promise<AccessTokenPayload | undefined> {
    try {
      const parsed = accessTokenPayloadSchema.safeParse(await this.jwt.verifyAsync<object>(token));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}
