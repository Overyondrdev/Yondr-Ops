// Decrypt an offsite backup copy (src/offsite.js, README "Restore from the offsite copy"). Plain Node, no dependencies.
//
//   OFFSITE_BACKUP_KEY='<the key you kept>' node scripts/decrypt-offsite.mjs <file>.sql.gz.enc [out.sql.gz]
//   (or: node scripts/decrypt-offsite.mjs --key-file key.txt <file>.sql.gz.enc [out.sql.gz])
//
// Writes the original gzip'd SQL backup (default: the input name without .enc); then follow README "Restore".
// File format: "YOB1" | 8-byte key fingerprint | 12-byte IV | AES-256-GCM ciphertext | 16-byte tag.
import { createDecipheriv, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
let keyB64 = process.env.OFFSITE_BACKUP_KEY || '';
const kf = args.indexOf('--key-file');
if (kf >= 0) { keyB64 = readFileSync(args[kf + 1], 'utf8'); args.splice(kf, 2); }
const [input, output = String(args[0] || '').replace(/\.enc$/, '')] = args;
const fail = (msg) => { console.error(msg); process.exit(1); };
if (!input) fail('usage: OFFSITE_BACKUP_KEY=… node scripts/decrypt-offsite.mjs <file>.sql.gz.enc [out.sql.gz]');
if (!keyB64.trim()) fail('Set OFFSITE_BACKUP_KEY (or pass --key-file): the key the owner kept outside Cloudflare.');
if (output === input) fail('Give an output file name.');

export function decrypt(data, key) {
  if (key.length !== 32) throw new Error(`The key must be 32 bytes (base64); it is ${key.length}.`);
  if (data.length < 40 || data.subarray(0, 4).toString('latin1') !== 'YOB1') throw new Error('Not an offsite backup file (YOB1).');
  const fp = createHash('sha256').update(key).digest().subarray(0, 8);
  if (!fp.equals(data.subarray(4, 12))) throw new Error('This file was encrypted with a different key (fingerprint mismatch).');
  const d = createDecipheriv('aes-256-gcm', key, data.subarray(12, 24));
  d.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([d.update(data.subarray(24, data.length - 16)), d.final()]);
}

try {
  const key = Buffer.from(keyB64.trim(), 'base64');
  const plain = decrypt(readFileSync(input), key);
  writeFileSync(output, plain);
  console.error(`ok: ${output} (${plain.length} bytes, key fingerprint ${createHash('sha256').update(key).digest('hex').slice(0, 16)}). Next: gunzip it and follow README "Restore".`);
} catch (e) {
  fail(`Could not decrypt: ${e.message}`);
}
