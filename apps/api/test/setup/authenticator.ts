import { type KeyObject, createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

const b64url = (data: Uint8Array): string => Buffer.from(data).toString('base64url');
const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();
const uint32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** The bits of the authenticator data's flags byte (WebAuthn §6.1). */
const FLAG = {
  userPresent: 0x01,
  userVerified: 0x04,
  backupEligible: 0x08,
  backedUp: 0x10,
  attested: 0x40,
};

type Challenge = { challenge: string };
type Behaviour = {
  /** The page the "browser" is on; what the signed client data names. */
  origin: string;
  /** The relying party the authenticator believes it is talking to. */
  rpId: string;
  /** Whether the device checked who is holding it (a fingerprint, a PIN). On by default. */
  userVerified?: boolean;
  /** A passkey its provider syncs between devices. Off by default. */
  synced?: boolean;
};

/**
 * A passkey authenticator in software, for the integration tests (ADR 0027): a real P-256 key
 * pair and real signatures, shaped as a browser hands them over, so the API verifies them with
 * the same code it runs in production. Each instance is one credential.
 */
export class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  /** What the next signature reports, counted up like a hardware key does. */
  counter = 0;
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;

  constructor(private readonly behaviour: Behaviour) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
  }

  get id(): string {
    return b64url(this.credentialId);
  }

  private flags(attested: boolean): Buffer {
    const { userVerified = true, synced = false } = this.behaviour;
    return Buffer.from([
      FLAG.userPresent |
        (userVerified ? FLAG.userVerified : 0) |
        (synced ? FLAG.backupEligible | FLAG.backedUp : 0) |
        (attested ? FLAG.attested : 0),
    ]);
  }

  private clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string): Buffer {
    const { origin } = this.behaviour;
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  /** What `navigator.credentials.create` would answer to the API's registration options. */
  register(options: Challenge): Record<string, unknown> {
    const jwk = this.publicKey.export({ format: 'jwk' });
    // The public key as COSE says it: an EC2 key (1: 2) for ES256 (3: -7) on P-256 (-1: 1).
    const coseKey = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x ?? '', 'base64url')],
        [-3, Buffer.from(jwk.y ?? '', 'base64url')],
      ]),
    );
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      sha256(this.behaviour.rpId),
      this.flags(true),
      uint32(this.counter),
      Buffer.alloc(16),
      length,
      this.credentialId,
      coseKey,
    ]);
    const attestationObject = isoCBOR.encode(
      new Map<string, string | Uint8Array | Map<string, never>>([
        ['fmt', 'none'],
        ['attStmt', new Map<string, never>()],
        ['authData', authData],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      response: {
        clientDataJSON: b64url(this.clientData('webauthn.create', options.challenge)),
        attestationObject: b64url(attestationObject),
        transports: ['internal'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }

  /** What `navigator.credentials.get` would answer to the API's sign-in options. */
  signIn(options: Challenge): Record<string, unknown> {
    this.counter += 1;
    const clientData = this.clientData('webauthn.get', options.challenge);
    const authData = Buffer.concat([
      sha256(this.behaviour.rpId),
      this.flags(false),
      uint32(this.counter),
    ]);
    // ES256 over the authenticator data and the hash of the client data, DER-encoded.
    const signature = sign(
      'sha256',
      Buffer.concat([authData, sha256(clientData)]),
      this.privateKey,
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      response: {
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }
}
