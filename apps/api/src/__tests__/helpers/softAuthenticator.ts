/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 *
 * A minimal software WebAuthn authenticator (ES256, "none" attestation) for passkey tests.
 * It produces the same JSON a browser's credential.toJSON() would, and lets a test bend any
 * field an attacker could: origin, rpId, UV flag, counter.
 */
import crypto from 'crypto';

type Cbor = number | Buffer | string | Map<Cbor, Cbor>;

function cborHead(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}
function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([cborHead(2, v.length), v]);
  if (typeof v === 'string') { const s = Buffer.from(v, 'utf8'); return Buffer.concat([cborHead(3, s.length), s]); }
  const parts = [cborHead(5, v.size)];
  for (const [k, val] of v) parts.push(cbor(k), cbor(val));
  return Buffer.concat(parts);
}

const b64u = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();

export interface SoftAuthOptions {
  origin: string;
  rpId: string;
}

export class SoftAuthenticator {
  readonly credentialId = crypto.randomBytes(32);
  private readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  counter = 0;
  userHandle: Buffer | null = null;

  constructor(private readonly opts: SoftAuthOptions) {}

  get id(): string { return b64u(this.credentialId); }

  private authData(rpId: string, flags: number, attested?: Buffer): Buffer {
    const c = Buffer.alloc(4); c.writeUInt32BE(this.counter >>> 0);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), c, attested ?? Buffer.alloc(0)]);
  }

  /** Answer navigator.credentials.create(). */
  create(options: { challenge: string; user: { id: string } }, over: Partial<SoftAuthOptions & { uv: boolean }> = {}) {
    const rpId = over.rpId ?? this.opts.rpId;
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(this.credentialId.length);
    const attested = Buffer.concat([Buffer.alloc(16), idLen, this.credentialId, cose]);
    const flags = 0x01 | ((over.uv ?? true) ? 0x04 : 0) | 0x40; // UP | UV | AT
    const authData = this.authData(rpId, flags, attested);
    const attestationObject = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    const clientDataJSON = Buffer.from(JSON.stringify({
      type: 'webauthn.create', challenge: options.challenge, origin: over.origin ?? this.opts.origin, crossOrigin: false,
    }));
    this.userHandle = Buffer.from(options.user.id, 'base64url');
    return {
      id: this.id, rawId: this.id, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal'] },
    };
  }

  /** Answer navigator.credentials.get(). Increments the counter unless told otherwise. */
  get(options: { challenge: string }, over: Partial<SoftAuthOptions & { uv: boolean; counter: number }> = {}) {
    this.counter = over.counter ?? this.counter + 1;
    const flags = 0x01 | ((over.uv ?? true) ? 0x04 : 0);
    const authData = this.authData(over.rpId ?? this.opts.rpId, flags);
    const clientDataJSON = Buffer.from(JSON.stringify({
      type: 'webauthn.get', challenge: options.challenge, origin: over.origin ?? this.opts.origin, crossOrigin: false,
    }));
    const signature = crypto.sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), this.keys.privateKey);
    return {
      id: this.id, rawId: this.id, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature),
        userHandle: this.userHandle ? b64u(this.userHandle) : undefined,
      },
    };
  }
}
