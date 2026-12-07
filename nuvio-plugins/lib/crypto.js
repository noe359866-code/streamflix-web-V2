/**
 * crypto.js — SHA-256 / AES-256-CBC / base64 en JS puro.
 *
 * Necesario porque los players "vidurl/embed69" derivan la clave como
 * SHA-256(LINK_CHALLENGE + LINK_SALT) y cifran cada embed con AES-256-CBC
 * y el IV en los primeros 16 bytes del base64.
 *
 * Sin `crypto`, sin `Buffer`, sin `atob`/`btoa` (QuickJS no los trae), sin
 * `TextDecoder`: solo typed arrays y strings.
 */

/* ------------------------------------------------------------------ base64 */

var B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64ToBytes(input) {
  var clean = String(input || "").replace(/[\r\n\s]/g, "").replace(/-/g, "+").replace(/_/g, "/");
  var out = [];
  var buffer = 0;
  var bits = 0;
  for (var i = 0; i < clean.length; i++) {
    var ch = clean.charAt(i);
    if (ch === "=") break;
    var value = B64_CHARS.indexOf(ch);
    if (value === -1) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return out;
}

function bytesToB64(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i];
    var b1 = bytes[i + 1];
    var b2 = bytes[i + 2];
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
    out += b1 === undefined ? "=" : B64_CHARS[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
    out += b2 === undefined ? "=" : B64_CHARS[b2 & 63];
  }
  return out;
}

/**
 * Base64 -> texto UTF-8. No usa `atob`: el QuickJS de Nuvio no lo expone (el
 * de Node sí, por eso las pruebas locales no lo detectaban).
 */
function b64ToUtf8(input) {
  return bytesToUtf8(b64ToBytes(input));
}

/** Texto -> base64. Tampoco usa `btoa` (misma razón que b64ToUtf8). */
function utf8ToB64(text) {
  return bytesToB64(utf8ToBytes(text));
}

function bytesToUtf8(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b < 0xe0) out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[++i] & 0x3f));
    else if (b < 0xf0) {
      out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f));
    } else {
      var cp =
        (((b & 0x07) << 18) |
          ((bytes[++i] & 0x3f) << 12) |
          ((bytes[++i] & 0x3f) << 6) |
          (bytes[++i] & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function utf8ToBytes(text) {
  var str = String(text || "");
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      var next = str.charCodeAt(++i);
      var cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return out;
}

function bytesToHex(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 0xff;
    out += (b < 16 ? "0" : "") + b.toString(16);
  }
  return out;
}

function hexToBytes(hex) {
  var clean = String(hex || "");
  var out = [];
  for (var i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.substr(i, 2), 16));
  return out;
}

/* ----------------------------------------------------------------- SHA-256 */

var SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

var SHA_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/**
 * SHA-256 sobre una lista de bytes. Implementación con Uint32Array (rápida en
 * Hermes/QuickJS) y soporte de varios bloques.
 */
function sha256Bytes(input) {
  var bytes = input || [];
  var bitLen = bytes.length * 8;
  var total = bytes.length + 9;
  var blocks = Math.ceil(total / 64);
  var padded = new Uint8Array(blocks * 64);
  for (var i = 0; i < bytes.length; i++) padded[i] = bytes[i] & 0xff;
  padded[bytes.length] = 0x80;
  // Longitud en bits como entero de 64 bits big-endian (JS pierde precisión por
  // encima de 2^53, irrelevante para payloads de pocos MB).
  var high = Math.floor(bitLen / 0x100000000);
  var low = bitLen >>> 0;
  var end = blocks * 64;
  padded[end - 8] = (high >>> 24) & 0xff;
  padded[end - 7] = (high >>> 16) & 0xff;
  padded[end - 6] = (high >>> 8) & 0xff;
  padded[end - 5] = high & 0xff;
  padded[end - 4] = (low >>> 24) & 0xff;
  padded[end - 3] = (low >>> 16) & 0xff;
  padded[end - 2] = (low >>> 8) & 0xff;
  padded[end - 1] = low & 0xff;

  var h = new Uint32Array(SHA_INIT);
  var w = new Uint32Array(64);

  for (var block = 0; block < blocks; block++) {
    var off = block * 64;
    for (var t = 0; t < 16; t++) {
      var j = off + t * 4;
      w[t] = ((padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3]) >>> 0;
    }
    for (var t2 = 16; t2 < 64; t2++) {
      var x = w[t2 - 15];
      var y = w[t2 - 2];
      var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[t2] = (w[t2 - 16] + s0 + w[t2 - 7] + s1) >>> 0;
    }

    var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (var i2 = 0; i2 < 64; i2++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var temp1 = (hh + S1 + ch + SHA_K[i2] + w[i2]) >>> 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  var out = [];
  for (var k = 0; k < 8; k++) {
    out.push((h[k] >>> 24) & 0xff, (h[k] >>> 16) & 0xff, (h[k] >>> 8) & 0xff, h[k] & 0xff);
  }
  return out;
}

function sha256Hex(text) {
  return bytesToHex(sha256Bytes(utf8ToBytes(text)));
}

/* ---------------------------------------------------------------- AES-CBC */

var SBOX = [
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

var INV_SBOX = [];
var RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function xtime(value) {
  return ((value << 1) ^ (value & 0x80 ? 0x1b : 0)) & 0xff;
}

function mul(a, b) {
  var result = 0;
  var x = a & 0xff;
  var y = b & 0xff;
  while (y) {
    if (y & 1) result ^= x;
    x = xtime(x);
    y >>= 1;
  }
  return result & 0xff;
}

(function buildInvSbox() {
  for (var i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
})();

function expandKey(key) {
  var keyBytes = key.slice(0, 32);
  var Nk = 8; // AES-256
  var Nr = 14;
  var expanded = new Uint8Array(16 * (Nr + 1));
  for (var i = 0; i < keyBytes.length; i++) expanded[i] = keyBytes[i];
  var rconIndex = 0;
  for (var i2 = 32; i2 < expanded.length; i2 += 4) {
    var temp = [expanded[i2 - 4], expanded[i2 - 3], expanded[i2 - 2], expanded[i2 - 1]];
    if (i2 % 32 === 0) {
      temp = [temp[1], temp[2], temp[3], temp[0]];
      temp[0] = SBOX[temp[0]];
      temp[1] = SBOX[temp[1]];
      temp[2] = SBOX[temp[2]];
      temp[3] = SBOX[temp[3]];
      temp[0] ^= RCON[rconIndex++];
    } else if (i2 % 32 === 16) {
      temp[0] = SBOX[temp[0]];
      temp[1] = SBOX[temp[1]];
      temp[2] = SBOX[temp[2]];
      temp[3] = SBOX[temp[3]];
    }
    expanded[i2] = expanded[i2 - 32] ^ temp[0];
    expanded[i2 + 1] = expanded[i2 - 31] ^ temp[1];
    expanded[i2 + 2] = expanded[i2 - 30] ^ temp[2];
    expanded[i2 + 3] = expanded[i2 - 29] ^ temp[3];
  }
  return { roundKeys: expanded, rounds: Nr };
}

function addRoundKey(state, keys, offset) {
  for (var i = 0; i < 16; i++) state[i] ^= keys[offset + i];
}

function invShiftRows(state) {
  var tmp;
  tmp = state[13]; state[13] = state[9]; state[9] = state[5]; state[5] = state[1]; state[1] = tmp;
  tmp = state[2]; state[2] = state[10]; state[10] = tmp;
  tmp = state[6]; state[6] = state[14]; state[14] = tmp;
  tmp = state[3]; state[3] = state[7]; state[7] = state[11]; state[11] = state[15]; state[15] = tmp;
}

function invSubBytes(state) {
  for (var i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]];
}

function invMixColumns(state) {
  for (var c = 0; c < 4; c++) {
    var i = c * 4;
    var a0 = state[i], a1 = state[i + 1], a2 = state[i + 2], a3 = state[i + 3];
    state[i] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9);
    state[i + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13);
    state[i + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11);
    state[i + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14);
  }
}

function decryptBlock(block, expanded) {
  var keys = expanded.roundKeys;
  var state = new Uint8Array(16);
  for (var i = 0; i < 16; i++) state[i] = block[i];
  addRoundKey(state, keys, expanded.rounds * 16);
  for (var round = expanded.rounds - 1; round >= 1; round--) {
    invShiftRows(state);
    invSubBytes(state);
    addRoundKey(state, keys, round * 16);
    invMixColumns(state);
  }
  invShiftRows(state);
  invSubBytes(state);
  addRoundKey(state, keys, 0);
  return state;
}

/** AES-256-CBC con PKCS#7; devuelve bytes planos (o null si el padding no cuadra). */
function aesCbcDecrypt(cipherBytes, keyBytes, ivBytes) {
  try {
    var expanded = expandKey(keyBytes);
    var out = [];
    var prev = ivBytes.slice(0, 16);
    for (var off = 0; off + 16 <= cipherBytes.length; off += 16) {
      var block = cipherBytes.slice(off, off + 16);
      var plain = decryptBlock(block, expanded);
      for (var i = 0; i < 16; i++) out.push(plain[i] ^ prev[i]);
      prev = block;
    }
    if (out.length) {
      var pad = out[out.length - 1];
      if (pad > 0 && pad <= 16 && pad <= out.length) {
        var valid = true;
        for (var p = out.length - pad; p < out.length; p++) {
          if (out[p] !== pad) {
            valid = false;
            break;
          }
        }
        if (valid) out = out.slice(0, out.length - pad);
      }
    }
    return out;
  } catch (e) {
    return null;
  }
}

/** Descifra `base64(IV[16] + AES-256-CBC(cifrado))` y devuelve string UTF-8. */
function decryptIvPrefixed(cipherText, keyHexOrBytes) {
  try {
    var key =
      typeof keyHexOrBytes === "string" ? hexToBytes(keyHexOrBytes) : keyHexOrBytes;
    var raw = b64ToBytes(cipherText);
    if (!raw || raw.length < 32) return null;
    var iv = raw.slice(0, 16);
    var body = raw.slice(16);
    var plain = aesCbcDecrypt(body, key, iv);
    if (!plain) return null;
    return bytesToUtf8(plain).replace(/\u0060/g, "").trim();
  } catch (e) {
    return null;
  }
}


/* ------------------------------------------------------------ HMAC-SHA256 */

function hmacSha256Hex(secret, message) {
  var key = utf8ToBytes(secret);
  if (key.length > 64) key = sha256Bytes(key);
  var ipad = [];
  var opad = [];
  for (var i = 0; i < 64; i++) {
    var k = key[i] || 0;
    ipad.push(k ^ 0x36);
    opad.push(k ^ 0x5c);
  }
  var inner = sha256Bytes(ipad.concat(utf8ToBytes(message)));
  return bytesToHex(sha256Bytes(opad.concat(inner)));
}

/* --------------------------------------------------- keystream (youplex) */

/**
 * Keystream de youplex: bloques SHA-256(`${secret}:${ivHex}:${counter}`) que se
 * XOR con el cifrado. Devuelve bytes planos (Uint8Array/Array).
 */
function xorKeystream(cipherBytes, secret, ivHex) {
  var out = [];
  var counter = 0;
  while (out.length < cipherBytes.length) {
    var block = sha256Bytes(utf8ToBytes(secret + ":" + ivHex + ":" + counter));
    for (var i = 0; i < block.length && out.length < cipherBytes.length; i++) {
      out.push(cipherBytes[out.length] ^ block[i]);
    }
    counter += 1;
  }
  return out;
}

module.exports = {
  b64ToBytes: b64ToBytes,
  bytesToB64: bytesToB64,
  b64ToUtf8: b64ToUtf8,
  utf8ToB64: utf8ToB64,
  bytesToUtf8: bytesToUtf8,
  utf8ToBytes: utf8ToBytes,
  bytesToHex: bytesToHex,
  hexToBytes: hexToBytes,
  sha256Bytes: sha256Bytes,
  sha256Hex: sha256Hex,
  aesCbcDecrypt: aesCbcDecrypt,
  decryptIvPrefixed: decryptIvPrefixed,
  hmacSha256Hex: hmacSha256Hex,
  xorKeystream: xorKeystream,
};
