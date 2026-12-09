import { JwtService } from '@nestjs/jwt';
import { AccessTokensService } from './access-tokens.service.js';
import type { SignInsService } from './sign-ins.service.js';
import { accessTokenJwtOptions } from './tokens.module.js';

const SECRET = 'unit-test-secret-unit-test-secret-unit-test';
const USER_ID = '01a13ed6-d3ec-71cb-b39f-fbc256a293b9';
const SIGN_IN = '01a13ed6-d3ec-71cb-b39f-fbc256a293b1';
const ENDED_SIGN_IN = '01a13ed6-d3ec-71cb-b39f-fbc256a293b2';

/** The sessions as the tests want them: one sign-in is over, every other one is open. */
const signIns = {
  isOpen: (signInId: string) => Promise.resolve(signInId !== ENDED_SIGN_IN),
} as SignInsService;

describe('AccessTokensService', () => {
  const tokens = new AccessTokensService(
    new JwtService(accessTokenJwtOptions(SECRET, 60)),
    signIns,
  );

  it('verifies what it signs', async () => {
    const token = await tokens.sign({ sub: USER_ID, ev: true, role: 'admin', sid: SIGN_IN });
    const payload = await tokens.verify(token);
    expect(payload).toMatchObject({ sub: USER_ID, ev: true, role: 'admin', sid: SIGN_IN });
    expect(payload?.exp).toBeGreaterThan(Date.now() / 1000);
  });

  it('refuses a token whose session has ended, however long it would still have run', async () => {
    const claims = { sub: USER_ID, ev: true, role: 'member' } as const;
    const ended = await tokens.sign({ ...claims, sid: ENDED_SIGN_IN });
    await expect(tokens.verify(ended)).resolves.toBeUndefined();
    // The same member on another device is not touched by it.
    const open = await tokens.sign({ ...claims, sid: SIGN_IN });
    await expect(tokens.verify(open)).resolves.toMatchObject({ sid: SIGN_IN });
  });

  it('leaves an unanswered question about the session to the caller, not to a refusal', async () => {
    const down = new AccessTokensService(new JwtService(accessTokenJwtOptions(SECRET, 60)), {
      isOpen: () => Promise.reject(new Error('database is away')),
    } as unknown as SignInsService);
    const token = await down.sign({ sub: USER_ID, ev: true, role: 'member', sid: SIGN_IN });
    await expect(down.verify(token)).rejects.toThrow('database is away');
  });

  it('refuses another issuer, another secret, another algorithm and expired tokens', async () => {
    const claims = { sub: USER_ID, ev: true, role: 'member', sid: SIGN_IN };
    const otherIssuer = new JwtService({ ...accessTokenJwtOptions(SECRET, 60), signOptions: {} });
    const otherSecret = new JwtService(accessTokenJwtOptions(`${SECRET}-other`, 60));
    const hs512 = new JwtService({
      secret: SECRET,
      signOptions: { algorithm: 'HS512', issuer: 'beso' },
    });
    const expired = new JwtService(accessTokenJwtOptions(SECRET, -10));

    const foreign = await Promise.all(
      [otherIssuer, otherSecret, hs512, expired].map((jwt) => jwt.signAsync(claims)),
    );
    const verified = await Promise.all(foreign.map((token) => tokens.verify(token)));
    expect(verified).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('refuses a correctly signed token whose claims have the wrong shape', async () => {
    const jwt = new JwtService(accessTokenJwtOptions(SECRET, 60));
    await expect(tokens.verify(await jwt.signAsync({ role: 'admin' }))).resolves.toBeUndefined();
    await expect(
      tokens.verify(await jwt.signAsync({ sub: 'not-a-uuid', sid: SIGN_IN })),
    ).resolves.toBeUndefined();
    // Without a sign-in there is no session to ask about: such a token opens nothing.
    await expect(tokens.verify(await jwt.signAsync({ sub: USER_ID }))).resolves.toBeUndefined();
    await expect(tokens.verify('garbage')).resolves.toBeUndefined();
  });
});
