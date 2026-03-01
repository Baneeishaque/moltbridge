/**
 * Ed25519 Key Management
 *
 * Handles signing key loading, JWKS generation, and dev keypair auto-generation.
 * Phase 1: Keys stored in env vars. Production should use vault.
 */

import * as ed from '@noble/ed25519';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

// noble/ed25519 v2 requires setting the SHA-512 hash
// Use Node's built-in crypto instead of @noble/hashes
ed.etc.sha512Sync = (...m) => {
  const h = crypto.createHash('sha512');
  for (const msg of m) h.update(msg);
  return new Uint8Array(h.digest());
};

interface KeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

let signingKeyPair: KeyPair | null = null;

function base64urlEncode(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

function base64urlDecode(str: string): Uint8Array {
  return Uint8Array.from(Buffer.from(str, 'base64url'));
}

/**
 * Load or generate the MoltBridge signing keypair.
 * In dev: auto-generates and caches to a local file.
 * In prod: loads from MOLTBRIDGE_SIGNING_KEY env var.
 */
export function getSigningKeyPair(): KeyPair {
  if (signingKeyPair) return signingKeyPair;

  const envKey = process.env.MOLTBRIDGE_SIGNING_KEY;

  if (envKey) {
    const privateKey = base64urlDecode(envKey);
    try {
      // Sanitize privateKey to ensure it's a plain Uint8Array for noble
      const publicKey = ed.getPublicKey(Uint8Array.from(privateKey));
      signingKeyPair = { privateKey, publicKey };
      return signingKeyPair;
    } catch (e: any) {
      throw e;
    }
  }

  // Dev mode: auto-generate and persist
  const devKeyPath = path.join(process.cwd(), '.dev-keys.json');

  if (fs.existsSync(devKeyPath)) {
    const stored = JSON.parse(fs.readFileSync(devKeyPath, 'utf-8'));
    const privateKey = base64urlDecode(stored.privateKey);
    const publicKey = base64urlDecode(stored.publicKey);
    signingKeyPair = { privateKey, publicKey };
    console.log('[Keys] Loaded dev signing keypair from .dev-keys.json');
    return signingKeyPair;
  }

  // Generate new keypair
  const privateKey = ed.utils.randomPrivateKey();
  const publicKey = ed.getPublicKey(privateKey);
  signingKeyPair = { privateKey, publicKey };

  fs.writeFileSync(devKeyPath, JSON.stringify({
    privateKey: base64urlEncode(privateKey),
    publicKey: base64urlEncode(publicKey),
    generatedAt: new Date().toISOString(),
    note: 'Dev-only signing key. Do NOT use in production.',
  }, null, 2));

  console.log('[Keys] Generated new dev signing keypair → .dev-keys.json');
  return signingKeyPair;
}

export function sign(message: Uint8Array): Uint8Array {
  try {
    console.error(`[Keys] sign() start`);
    const { privateKey } = getSigningKeyPair();
    console.error(`[Keys] creating private key object...`);
    const key = crypto.createPrivateKey({
      key: Buffer.concat([
        Buffer.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]),
        Buffer.from(privateKey)
      ]),
      format: 'der',
      type: 'pkcs8'
    });
    console.error(`[Keys] performing crypto.sign...`);
    const signature = crypto.sign(undefined, Buffer.from(message), key);
    console.error(`[Keys] sign() success`);
    return new Uint8Array(signature);
  } catch (err: any) {
    console.error(`[Keys] sign() failed: ${err.message}`);
    if (err.message === 'Uint8Array expected') {
      throw new Error(`Ed25519 signing: Uint8Array expected (Node crypto)`);
    }
    throw err;
  }
}

/**
 * Verify a signature using Node crypto.
 */
export function verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    const key = crypto.createPublicKey({
      key: Buffer.concat([
        Buffer.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]),
        Buffer.from(publicKey)
      ]),
      format: 'der',
      type: 'spki'
    });
    return crypto.verify(undefined, Buffer.from(message), key, Buffer.from(signature));
  } catch (err: any) {
    if (err.message === 'Uint8Array expected') {
      console.error(`Ed25519 verify: Uint8Array expected (Node crypto)`);
      return false;
    }
    return false;
  }
}

/**
 * Generate a Key ID (kid) as SHA256 thumbprint of the public key per RFC 7638.
 */
export function getKeyId(): string {
  const { publicKey } = getSigningKeyPair();
  // JWK thumbprint for OKP: {"crv":"Ed25519","kty":"OKP","x":"<base64url>"}
  const jwkThumbprintInput = `{"crv":"Ed25519","kty":"OKP","x":"${base64urlEncode(publicKey)}"}`;
  return crypto.createHash('sha256').update(jwkThumbprintInput).digest('base64url');
}

/**
 * Generate JWKS (JSON Web Key Set) for the /.well-known/jwks.json endpoint.
 */
export function getJWKS(): object {
  const { publicKey } = getSigningKeyPair();
  return {
    keys: [
      {
        kty: 'OKP',
        crv: 'Ed25519',
        x: base64urlEncode(publicKey),
        kid: getKeyId(),
        use: 'sig',
        alg: 'EdDSA',
      },
    ],
  };
}

/**
 * Get the public key as Base64url string.
 */
export function getPublicKeyBase64url(): string {
  const { publicKey } = getSigningKeyPair();
  return base64urlEncode(publicKey);
}

// Re-export utilities for external use
export { base64urlEncode, base64urlDecode };
