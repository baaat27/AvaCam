// GLB（glTF のバイナリ形式）を読み書きする小さな道具。make-vrm*.mjs から使います。

import { readFileSync, writeFileSync } from 'node:fs';

/** GLB を読み、{ json, bin } を返す */
export function readGlb(path) {
  const glb = readFileSync(path);
  if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error('GLB ファイルではありません');
  const jsonLen = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
  const binHeader = 20 + jsonLen;
  const binLen = glb.readUInt32LE(binHeader);
  const bin = glb.subarray(binHeader + 8, binHeader + 8 + binLen);
  return { json, bin };
}

/** { json, bin } を GLB として書き出し、書いたバイト数を返す */
export function writeGlb(path, json, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binBuf = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  const o = 20 + jsonBuf.length;
  out.writeUInt32LE(binBuf.length, o);
  out.writeUInt32LE(0x004e4942, o + 4);
  binBuf.copy(out, o + 8);
  writeFileSync(path, out);
  return total;
}
