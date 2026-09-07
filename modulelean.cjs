'use strict';

let encode, decode, buffer, bufferSize, u64, u32;

const SAFE_BITS = 53;

function setup(schema) {
  let totalBits = 0;

  for (const field of schema) {
    field.bitStart = totalBits;
    totalBits += field.bits;
    field.isBigInt = field.bits > SAFE_BITS || field.type === 'uint64' || field.type === 'int64';
  }

  const total64BitBlocks = Math.ceil(totalBits / 64);
  bufferSize = total64BitBlocks * 8; 
  buffer = new ArrayBuffer(bufferSize);
  u64 = new BigUint64Array(buffer);
  u32 = new Uint32Array(buffer); 

  encode = function(obj) {
    u32.fill(0);

    for (const f of schema) {
      let val = obj[f.name] || 0;
      const precision = f.precision || 1;

      if (precision !== 1) {
        val = Math.round(val * precision);
      }

      if (f.isBigInt) {
        let bVal = BigInt(val);
        if (f.type === 'int64' && bVal < 0n) {
          bVal += 1n << BigInt(f.bits);
        }
        
        let bitsLeft = f.bits;
        let shift = 0;
        let absBit = f.bitStart;

        while (bitsLeft > 0) {
          const blockPos = Math.floor(absBit / 64);
          const bitPos = absBit % 64;
          const take = Math.min(64 - bitPos, bitsLeft);
          const mask = (1n << BigInt(take)) - 1n;

          const chunkVal = (bVal >> BigInt(shift)) & mask;
          u64[blockPos] |= chunkVal << BigInt(bitPos);

          bitsLeft -= take;
          shift += take;
          absBit += take;
        }
      } else {
        let numVal = val | 0;
        if (f.type === 'int' && numVal < 0) {
          numVal += f.bits === 32 ? 4294967296 : (1 << f.bits);
        }

        let bitsLeft = f.bits;
        let shift = 0;
        let absBit = f.bitStart;

        while (bitsLeft > 0) {
          const blockPos = Math.floor(absBit / 64);
          const bitPos = absBit % 64;
          const take = Math.min(64 - bitPos, bitsLeft);
          const mask = take === 32 ? 0xFFFFFFFF : (1 << take) - 1;

          const chunkVal = (numVal >>> shift) & mask;
          u64[blockPos] |= BigInt(chunkVal) << BigInt(bitPos);

          bitsLeft -= take;
          shift += take;
          absBit += take;
        }
      }
    }
  };

  decode = function() {
    const out = {};

    for (const f of schema) {
      if (f.isBigInt) {
        let bVal = 0n;
        let bitsLeft = f.bits;
        let shift = 0;
        let absBit = f.bitStart;

        while (bitsLeft > 0) {
          const blockPos = Math.floor(absBit / 64);
          const bitPos = absBit % 64;
          const take = Math.min(64 - bitPos, bitsLeft);
          const mask = (1n << BigInt(take)) - 1n;

          const chunkVal = (u64[blockPos] >> BigInt(bitPos)) & mask;
          bVal |= chunkVal << BigInt(shift);

          bitsLeft -= take;
          shift += take;
          absBit += take;
        }

        if (f.type === 'int64' && (bVal & (1n << BigInt(f.bits - 1)))) {
          bVal -= 1n << BigInt(f.bits);
        }

        out[f.name] = f.precision ? Number(bVal) / f.precision : Number(bVal);
      } else {
        let numVal = 0;
        let bitsLeft = f.bits;
        let shift = 0;
        let absBit = f.bitStart;

        while (bitsLeft > 0) {
          const blockPos = Math.floor(absBit / 64);
          const bitPos = absBit % 64;
          const take = Math.min(64 - bitPos, bitsLeft);
          const mask = take === 32 ? 0xFFFFFFFF : (1 << take) - 1;

          const chunkVal = Number((u64[blockPos] >> BigInt(bitPos)) & BigInt(mask));
          numVal |= chunkVal << shift;

          bitsLeft -= take;
          shift += take;
          absBit += take;
        }

        if (f.type === 'int' && (numVal & (1 << (f.bits - 1)))) {
          numVal -= f.bits === 32 ? 4294967296 : (1 << f.bits);
        }

        out[f.name] = f.precision ? numVal / f.precision : numVal;
      }
    }

    return out;
  };

  return schema;
}

module.exports = {
  setup,
  get encode() { return encode; },
  get decode() { return decode; },
  get buffer() { return buffer; },
  get bufferSize() { return bufferSize; },
};
