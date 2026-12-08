import {
  addPasskeySchema,
  passkeyOptionsRequestSchema,
  passkeySignInSchema,
} from '@beso/shared/passkeys';
import { HttpResponse, http } from 'msw/http';
import { TEST_PASSWORD, testId } from '../fixtures';
import { API, apiError, unauthorized } from './auth';
import { mockDb } from './db';

const param = (value: string | readonly string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? '';
/** What the fake API hands a browser to sign; the fake browser (the mocked library) ignores it. */
const options = () => HttpResponse.json({ challenge: 'bW9jay1jaGFsbGVuZ2U', rpId: 'localhost' });
/** What the list answers: the passkey without whose it is and its credential's id. */
const listed = (stored: (typeof mockDb.passkeys)[number]) => ({
  id: stored.id,
  name: stored.name,
  createdAt: stored.createdAt,
  lastUsedAt: stored.lastUsedAt,
  synced: stored.synced,
});

/** Passkeys as the fake API keeps them (ADR 0027): no cryptography, the same rules around it. */
export const passkeyHandlers = [
  http.get(`${API}/auth/passkeys`, () => {
    if (!mockDb.user) return unauthorized();
    const mine = mockDb.passkeys.filter((passkey) => passkey.userId === mockDb.user?.id);
    return HttpResponse.json({ items: mine.map(listed), nextCursor: null });
  }),

  http.post(`${API}/auth/passkeys/options`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const body = passkeyOptionsRequestSchema.safeParse(await request.json());
    if (!body.success || body.data.password !== TEST_PASSWORD) {
      return apiError(400, 'VALIDATION_ERROR', 'Validation failed', { password: 'Wrong password' });
    }
    return options();
  }),

  http.post(`${API}/auth/passkeys/sign-in/options`, () => options()),

  http.post(`${API}/auth/passkeys/sign-in`, async ({ request }) => {
    const body = passkeySignInSchema.parse(await request.json());
    const passkey = mockDb.passkeys.find((item) => item.credentialId === body.response.id);
    const user = mockDb.users.find((item) => item.id === passkey?.userId);
    if (!passkey || !user) {
      return apiError(401, 'UNAUTHORIZED', 'This passkey could not be used to sign in');
    }
    passkey.lastUsedAt = new Date().toISOString();
    mockDb.user = user;
    return HttpResponse.json({ user });
  }),

  http.post(`${API}/auth/passkeys`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const body = addPasskeySchema.parse(await request.json());
    const passkey = {
      id: testId('passkey', mockDb.passkeys.length + 1),
      name: body.name,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      synced: false,
      userId: mockDb.user.id,
      credentialId: body.response.id,
    };
    mockDb.passkeys.push(passkey);
    return HttpResponse.json(listed(passkey), { status: 201 });
  }),

  http.delete(`${API}/auth/passkeys/:id`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const before = mockDb.passkeys.length;
    mockDb.passkeys = mockDb.passkeys.filter(
      (passkey) => !(passkey.id === param(params.id) && passkey.userId === mockDb.user?.id),
    );
    return before === mockDb.passkeys.length
      ? apiError(404, 'NOT_FOUND', 'Passkey not found')
      : new HttpResponse(null, { status: 204 });
  }),
];
