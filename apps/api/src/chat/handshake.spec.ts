import { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import { AccessTokensService } from '../tokens/access-tokens.service.js';
import type { SignInsService } from '../tokens/sign-ins.service.js';
import { authenticateSocket, handshakeToken, parseCookies } from './handshake.js';

const jwt = new JwtService({
  secret: 'unit-test-secret-unit-test-secret-unit-test',
  signOptions: { expiresIn: 60 },
});
const SIGN_IN = '01a13ed6-d3ec-71cb-b39f-fbc256a293b1';
const ENDED_SIGN_IN = '01a13ed6-d3ec-71cb-b39f-fbc256a293b2';
const tokens = new AccessTokensService(jwt, {
  isOpen: (signInId: string) => Promise.resolve(signInId !== ENDED_SIGN_IN),
} as SignInsService);

function socketWith(headers: Record<string, string>, auth: Record<string, unknown> = {}): Socket {
  return { handshake: { headers, auth } } as unknown as Socket;
}

describe('parseCookies', () => {
  it('parses and decodes a cookie header', () => {
    expect(parseCookies('a=1; access_token=x%2Ey; empty=')).toEqual({
      a: '1',
      access_token: 'x.y',
      empty: '',
    });
    expect(parseCookies(undefined)).toEqual({});
  });
});

describe('handshakeToken', () => {
  it('prefers the cookie and falls back to auth.token', () => {
    expect(handshakeToken(socketWith({ cookie: 'access_token=c' }, { token: 'h' }))).toBe('c');
    expect(handshakeToken(socketWith({}, { token: 'h' }))).toBe('h');
    expect(handshakeToken(socketWith({}, { token: 42 }))).toBeUndefined();
  });
});

describe('authenticateSocket', () => {
  it('resolves the user id for a valid token and refuses anything else', async () => {
    const sub = '01a13ed6-d3ec-71cb-b39f-fbc256a293b9';
    const token = await jwt.signAsync({ sub, sid: SIGN_IN });
    const session = await authenticateSocket(socketWith({}, { token }), tokens);
    expect(session?.userId).toBe(sub);
    expect(session?.signInId).toBe(SIGN_IN);
    expect(session?.expiresAt?.getTime()).toBeGreaterThan(Date.now());
    // A session that was ended opens no socket, whatever is left of its token's time.
    const ended = await jwt.signAsync({ sub, sid: ENDED_SIGN_IN });
    await expect(
      authenticateSocket(socketWith({}, { token: ended }), tokens),
    ).resolves.toBeUndefined();
    const noSub = await jwt.signAsync({ role: 'admin' });
    await expect(
      authenticateSocket(socketWith({}, { token: noSub }), tokens),
    ).resolves.toBeUndefined();
    await expect(
      authenticateSocket(socketWith({}, { token: 'nope' }), tokens),
    ).resolves.toBeUndefined();
    await expect(authenticateSocket(socketWith({}), tokens)).resolves.toBeUndefined();
  });
});
