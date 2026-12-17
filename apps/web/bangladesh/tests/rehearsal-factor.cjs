// Synthetic fixtures only. No MFA material is written to the repository.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {
  createHmac,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} = require('node:crypto');

module.exports = function rehearsalFactor(username, password) {
  const dir = process.env.BD_TEST_DIR;
  const rehearsal = process.env.BD_TEST_PROFILE;
  assert(['rehearsal', 'voucher-rehearsal'].includes(rehearsal));
  assert.equal(path.basename(dir).toLowerCase(), 'bangladesh-development-' + rehearsal);
  assert(/^bd-(admin|voucher-reviewer-[12])$/.test(username));
  const factor = path.join(dir, rehearsal === 'rehearsal' ? 'fixture.bin' : username + '.bin');
  const key = createHash('sha256').update(password).digest();
  return function fixtureCode(setup) {
    if (setup) {
      const iv = randomBytes(12);
      const enc = createCipheriv('aes-256-gcm', key, iv);
      const msg = Buffer.concat([enc.update(setup), enc.final()]);
      fs.writeFileSync(factor, Buffer.concat([iv, enc.getAuthTag(), msg]));
    }
    const blob = fs.readFileSync(factor);
    const dec = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
    dec.setAuthTag(blob.subarray(12, 28));
    const seed = Buffer.concat([dec.update(blob.subarray(28)), dec.final()]).toString();
    const bits = [...seed.replace(/=+$/, '')]
      .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
      .join('');
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((s) => parseInt(s, 2))))
      .update(buf)
      .digest();
    return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
  };
};
