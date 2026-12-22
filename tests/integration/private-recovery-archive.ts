import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { expect } from 'vitest';

export interface EvidenceObject {
  path: string;
  base64: string;
}
export interface RawMetadata {
  path: string;
  digest: string;
  size: number;
}
const signature = Buffer.from('SERIMECHAN-D09-V1\n');
export const checksum = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');

function isInside(root: string, candidate: string) {
  const path = relative(root, candidate);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

// Only a replay may use the portable dummy kit. Bind each key to its exact
// encrypted download and country. Never include malformed key data in errors.
export function dummyReplayKey(bytes: Buffer, name: string, currency: string | undefined) {
  try {
    if (currency === 'BDT' || currency === 'MYR') {
      const kit: unknown = JSON.parse(bytes.toString('utf8'));
      if (
        kit &&
        typeof kit === 'object' &&
        'format' in kit &&
        kit.format === 'SERIMECHAN-D09-V1' &&
        'archives' in kit &&
        kit.archives &&
        typeof kit.archives === 'object'
      ) {
        const item: unknown = Object.entries(kit.archives).find(([site]) => site === currency)?.[1];
        if (
          item &&
          typeof item === 'object' &&
          'file' in item &&
          item.file === name &&
          'keyBase64' in item &&
          typeof item.keyBase64 === 'string' &&
          /^[A-Za-z0-9+/]{43}=$/.test(item.keyBase64)
        ) {
          const key = Buffer.from(item.keyBase64, 'base64');
          if (key.length === 32 && key.toString('base64') === item.keyBase64) return key;
          key.fill(0);
        }
      }
    }
  } catch {
    // JSON parser errors may include a fragment of the secret input.
  } finally {
    bytes.fill(0);
  }
  throw Error('Expected a matching offline key for this synthetic country archive');
}

export function privateRecoveryFiles(replayName?: string) {
  const dir = process.env.ERP_RECOVERY_EVIDENCE_DIR;
  const keyFile = process.env.ERP_RECOVERY_KEY_FILE;
  if (!dir || !keyFile || !isAbsolute(dir) || !isAbsolute(keyFile))
    throw Error('Provide absolute outside-Git recovery evidence and independent key file paths');
  const workspace = realpathSync(process.cwd());
  const keyPath = realpathSync(keyFile);
  if (!existsSync(dir)) {
    const parent = realpathSync(dirname(resolve(dir)));
    if (isInside(workspace, parent)) throw Error('Encrypted evidence must be outside Git');
    mkdirSync(dir, { mode: 0o700 });
  }
  const output = realpathSync(dir);
  if (isInside(workspace, output) || isInside(workspace, keyPath) || isInside(output, keyPath))
    throw Error('Keep rehearsal key and encrypted archive separate and outside Git');
  const key = () => {
    const bytes = readFileSync(keyPath);
    if (bytes.length !== 32 && replayName)
      return dummyReplayKey(bytes, replayName, process.env.ERP_RECOVERY_EXPECTED_CURRENCY);
    if (bytes.length !== 32) throw Error('Recovery key must be a 32-byte test-only secret');
    return bytes;
  };
  return { key, output };
}

// Only the disposable, bounded synthetic fixture is materialized in memory.
// The only persisted form is authenticated ciphertext. Check the tag before parsing or restoring.
export function seal(output: string, key: Buffer, plaintext: Buffer) {
  const nonce = randomBytes(12);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(signature);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const bytes = Buffer.concat([signature, nonce, cipher.getAuthTag(), ciphertext]);
    const path = join(output, 'private-recovery-' + checksum(bytes) + '.enc');
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
    return path;
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}
export function unseal(bytes: Buffer, key: Buffer) {
  try {
    if (!bytes.subarray(0, signature.length).equals(signature))
      throw Error('Invalid archive format');
    const offset = signature.length;
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(offset, offset + 12));
    decipher.setAAD(signature);
    decipher.setAuthTag(bytes.subarray(offset + 12, offset + 28));
    return Buffer.concat([decipher.update(bytes.subarray(offset + 28)), decipher.final()]);
  } finally {
    key.fill(0);
  }
}

export function verifyObjectSet(metadata: RawMetadata[], actual: EvidenceObject[]) {
  const inventory = new Map(actual.map((object) => [object.path, object]));
  if (inventory.size !== actual.length) throw Error('Duplicate private object');
  for (const row of metadata) {
    const object = inventory.get(row.path);
    if (!object) throw Error('Missing private object');
    const bytes = Buffer.from(object.base64, 'base64');
    if (bytes.length !== row.size || checksum(bytes) !== row.digest)
      throw Error('Private object digest or size mismatch');
    inventory.delete(row.path);
  }
  if (inventory.size) throw Error('Orphan private object');
}

export function checkObjectControls(metadata: RawMetadata[], actual: EvidenceObject[]) {
  const first = actual[0];
  if (!first) throw Error('Expected populated private evidence');
  expect(() => {
    verifyObjectSet(metadata, actual.slice(1));
  }).toThrow('Missing private object');
  expect(() => {
    verifyObjectSet(metadata, [...actual, { ...first, path: first.path + '-orphan' }]);
  }).toThrow('Orphan private object');
  const changed = Buffer.from(first.base64, 'base64');
  changed[0] = (changed[0] ?? 0) ^ 1;
  expect(() => {
    verifyObjectSet(metadata, [
      { ...first, base64: changed.toString('base64') },
      ...actual.slice(1),
    ]);
  }).toThrow('digest or size mismatch');
}
