/*
 * ZIP 写入器测试：生成一个包含中文名与二进制文件的 zip，
 * 再由 Python 的 zipfile 校验（外部实现验证，避免自己验自己）。
 */
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../assets/zip.js', import.meta.url), 'utf8');
const sandbox = { Blob, TextEncoder };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'zip.js' });
const PSZip = sandbox.PSZip;

if (!PSZip) throw new Error('PSZip 未导出');

function bytes(n, seed) {
  const a = new Uint8Array(n);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    a[i] = s & 0xff;
  }
  return a;
}

const enc = new TextEncoder();
const entries = [
  { name: '图片-01.png', bytes: bytes(5000, 7) },
  { name: 'ascii-02.png', bytes: bytes(1, 9) },
  { name: 'empty.bin', bytes: new Uint8Array(0) },
  { name: 'big-03.png', bytes: bytes(300000, 11) }
];

const blob = PSZip.createZip(entries);
const buf = Buffer.from(await blob.arrayBuffer());
const out = new URL('./_zip_sample.zip', import.meta.url);
fs.writeFileSync(out, buf);
console.log(`wrote ${out.pathname} (${buf.length} bytes)`);

// 同时导出期望的 CRC，供 Python 侧比对
const manifest = entries.map((e, i) => ({
  name: e.name,
  size: e.bytes.length,
  crc: PSZip.crc32(e.bytes).toString(16)
}));
fs.writeFileSync(new URL('./_zip_manifest.json', import.meta.url), JSON.stringify(manifest, null, 2));
console.log('manifest:', JSON.stringify(manifest));
