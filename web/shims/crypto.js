// Browser stand-in for crypto.createHash('sha1'): the collector only uses it to make short, stable item ids,
// and the browser's own SHA-1 is async, so this is a small synchronous version (same output as Node's).
'use strict';
function sha1Hex(str) {
  const b = new TextEncoder().encode(str), n = b.length, words = ((n + 8) >> 6) + 1, w = new Uint32Array(words * 16);
  for (let i = 0; i < n; i++) w[i >> 2] |= b[i] << (24 - (i % 4) * 8);
  w[n >> 2] |= 0x80 << (24 - (n % 4) * 8);
  w[words * 16 - 1] = n * 8; w[words * 16 - 2] = Math.floor(n * 8 / 2 ** 32);
  let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
  const x = new Uint32Array(80), rol = (v, s) => (v << s) | (v >>> (32 - s));
  for (let o = 0; o < w.length; o += 16) {
    for (let t = 0; t < 80; t++) x[t] = t < 16 ? w[o + t] : rol(x[t - 3] ^ x[t - 8] ^ x[t - 14] ^ x[t - 16], 1);
    let a = h0, bb = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (bb & c) | (~bb & d) : t < 40 ? bb ^ c ^ d : t < 60 ? (bb & c) | (bb & d) | (c & d) : bb ^ c ^ d;
      const k = t < 20 ? 0x5A827999 : t < 40 ? 0x6ED9EBA1 : t < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
      const tmp = (rol(a, 5) + f + e + k + x[t]) >>> 0; e = d; d = c; c = rol(bb, 30) >>> 0; bb = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + bb) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map(v => v.toString(16).padStart(8, '0')).join('');
}
function createHash(alg) {
  if (alg !== 'sha1') throw new Error('only sha1 is available in the web version');
  let s = ''; const h = { update(v) { s += v; return h; }, digest() { return sha1Hex(s); } }; return h;
}
module.exports = { createHash, sha1Hex };
