/**
 * MD5 of a UTF-8 string as lowercase hex. Only for the Subsonic token (`md5(password + salt)`),
 * which the protocol fixes; Web Crypto has no MD5.
 */
export function md5(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const length = bytes.length;
  const words = new Uint32Array((((length + 8) >>> 6) + 1) << 4);
  for (let i = 0; i < length; i++)
    words[i >> 2] = at(words, i >> 2) | (at(bytes, i) << ((i % 4) << 3));
  words[length >> 2] = at(words, length >> 2) | (0x80 << ((length % 4) << 3));
  words[words.length - 2] = (length << 3) >>> 0;
  words[words.length - 1] = Math.floor(length / 0x20000000);

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;
  for (let offset = 0; offset < words.length; offset += 16) {
    const [a0, b0, c0, d0] = [a, b, c, d];
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + at(K, i) + at(words, offset + g)) | 0;
      const shift = at(SHIFTS, (i >> 4) * 4 + (i % 4));
      a = d;
      d = c;
      c = b;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }
    a = (a + a0) | 0;
    b = (b + b0) | 0;
    c = (c + c0) | 0;
    d = (d + d0) | 0;
  }
  return [a, b, c, d].map(hexLittleEndian).join("");
}

/** Per-round left rotations, four per round. */
const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

/** `floor(2^32 * abs(sin(i + 1)))` for the 64 steps. */
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000));

/** `list[index]`, 0 past the end (never reached: every index here is in range). */
function at(list: ArrayLike<number>, index: number): number {
  return list[index] ?? 0;
}

function hexLittleEndian(word: number): string {
  let out = "";
  for (let i = 0; i < 4; i++) out += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
  return out;
}
