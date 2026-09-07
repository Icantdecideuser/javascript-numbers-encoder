'use strict';

let encode, decode, buffer, bufferSize, u64, u32;

const SAFE_BITS = 53; 

function isValidIdentifier(name) {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name);
}

function precomputeSchema(schema) {
  let offset = 0;

  for (const field of schema) {
    field.bitStart = offset;
    offset += field.bits;
    field.isBigInt = field.bits > SAFE_BITS || field.type === 'uint64' || field.type === 'int64';

    const chunks = [];
    let bitsLeft = field.bits;
    let shift = 0;

    while (bitsLeft > 0) {
      const absBit = field.bitStart + shift;
      const blockPos = Math.floor(absBit / 64);
      const bitPos = absBit % 64;
      const bitsInThisBlock = Math.min(64 - bitPos, bitsLeft);

      const mask = field.isBigInt 
        ? ((1n << BigInt(bitsInThisBlock)) - 1n) 
        : (bitsInThisBlock === 32 ? 0xFFFFFFFF : (1 << bitsInThisBlock) - 1);

      chunks.push({
        blockPos,
        bitPos,
        subIndex: (blockPos * 2) + (bitPos >= 32 ? 1 : 0),
        localizedBitPos: bitPos % 32,
        mask,
        shift
      });

      bitsLeft -= bitsInThisBlock;
      shift += bitsInThisBlock;
    }
    field.chunks = chunks;
  }

  const total64BitBlocks = Math.ceil(offset / 64);
  bufferSize = total64BitBlocks * 8; 
  buffer = new ArrayBuffer(bufferSize);
  u64 = new BigUint64Array(buffer);
  u32 = new Uint32Array(buffer); 

  return schema;
}

function generateEncoder(fields) {
  let prepCode = '';
  const writes32 = {};
  const writes64 = {};

  fields.forEach((f, idx) => {
    const prop = isValidIdentifier(f.name) ? `obj.${f.name}` : `obj["${f.name}"]`;
    const precision = f.precision || 1;
    const localRef = `v${idx}`;

    // Extract property exactly ONCE into a fast local variable
    if (f.isBigInt) {
      if (precision === 1) {
        prepCode += `  let ${localRef} = BigInt(${prop}|0);\n`;
      } else {
        prepCode += `  let ${localRef} = BigInt(Math.round((${prop}||0)*${precision}));\n`;
      }
      if (f.type === 'int64') {
        prepCode += `  if (${localRef} < 0n) ${localRef} += 1n << ${BigInt(f.bits)}n;\n`;
      }
    } else {
      if (precision === 1) {
        prepCode += `  let ${localRef} = (${prop}|0);\n`;
      } else {
        prepCode += `  let ${localRef} = Math.round((${prop}||0)*${precision});\n`;
      }
      if (f.type === 'int') {
        prepCode += `  if (${localRef} < 0) ${localRef} += (1 << ${f.bits});\n`;
      }
    }

    // Map the simple local primitive register to its byte locations
    f.chunks.forEach((c) => {
      if (f.isBigInt) {
        if (!writes64[c.blockPos]) writes64[c.blockPos] = [];
        writes64[c.blockPos].push(`((${localRef} >> ${BigInt(c.shift)}n) & ${c.mask}n) << ${BigInt(c.bitPos)}n`);
      } else {
        if (!writes32[c.subIndex]) writes32[c.subIndex] = [];
        writes32[c.subIndex].push(`((${localRef} >>> ${c.shift}) & ${c.mask}) << ${c.localizedBitPos}`);
      }
    });
  });

  let code = `return function encode(obj) {\n${prepCode}\n`;

  // Write out combined masks using single assignments (=)
  for (const [idx, expressions] of Object.entries(writes32)) {
    code += `  u32[${idx}] = ${expressions.join(' | ')};\n`;
  }
  for (const [idx, expressions] of Object.entries(writes64)) {
    code += `  u64[${idx}] = ${expressions.join(' | ')};\n`;
  }

  code += `}`;
  return new Function('u64', 'u32', code)(u64, u32);
}

function generateDecoder(fields) {
  let code = `
return function decode() {
  const out = {};
  let val;
`;

  fields.forEach((f) => {
    const prop = isValidIdentifier(f.name) ? `out.${f.name}` : `out["${f.name}"]`;
    const precision = f.precision || 1;
    code += `\n  // field: ${f.name}\n`;

    if (f.isBigInt) {
      let readExprs = f.chunks.map(c => 
        `(((u64[${c.blockPos}] >> ${BigInt(c.bitPos)}n) & ${c.mask}n) << ${BigInt(c.shift)}n)`
      ).join(' | ');

      code += `  val = ${readExprs};\n`;
      if (f.type === 'int64') {
        code += `  if (val & (1n << ${BigInt(f.bits - 1)}n)) val -= 1n << ${BigInt(f.bits)}n;\n`;
      }
      code += precision === 1 ? `  ${prop} = Number(val);\n` : `  ${prop} = Number(val) / ${precision};\n`;
    } else {
      let readExprs = f.chunks.map(c => 
        `(((u32[${c.subIndex}] >>> ${c.localizedBitPos}) & ${c.mask}) << ${c.shift})`
      ).join(' | ');

      code += `  val = ${readExprs};\n`;
      if (f.type === 'int') {
        code += `  if (val & (1 << ${f.bits - 1})) val -= 1 << ${f.bits};\n`;
      }
      code += precision === 1 ? `  ${prop} = val;\n` : `  ${prop} = val / ${precision};\n`;
    }
  });

  code += `\n  return out;\n}`;
  return new Function('u64', 'u32', code)(u64, u32);
}

function setup(schema) {
  const processed = precomputeSchema(schema);
  encode = generateEncoder(processed);
  decode = generateDecoder(processed);
}

module.exports = {
  setup,
  get encode() { return encode; },
  get decode() { return decode; },
  get buffer() { return buffer; },
  get bufferSize() { return bufferSize; },
};

