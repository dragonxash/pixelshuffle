/*
 * 可逆性往返测试：对每种算法、多种尺寸、多轮参数执行 encode → decode，
 * 要求逐像素完全还原。用 Node 内置 vm 加载浏览器/Worker 通用的 IIFE 模块。
 */
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../assets/algorithms.js', import.meta.url), 'utf8');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'algorithms.js' });
const FQ = sandbox.FQ;

if (!FQ) throw new Error('FQ 未导出');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    fail++;
    failures.push(`${name}: ${e.message}`);
    console.log(`  FAIL ${name} -> ${e.message}`);
  }
}

function makeImage(w, h, seed = 1) {
  const n = w * h;
  const a = new Uint32Array(n);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    a[i] = s >>> 0;
  }
  return a;
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return -1;
}

function roundtrip(algo, w, h, seed, rounds) {
  const spec = { algo, w, h, seed, rounds };
  const built = FQ.buildPerm(spec);
  const src = makeImage(w, h, 7);
  const enc = new Uint32Array(w * h);
  const dec = new Uint32Array(w * h);

  if (algo === 'channel') {
    FQ.applyChannelShift(src, built.channelShift, enc);
    FQ.applyChannelShift(enc, (3 - built.channelShift) % 3, dec);
  } else {
    if (built.perm.length !== w * h) throw new Error('perm 长度不符');
    FQ.applyPerm(src, built.perm, enc);
    FQ.applyPermInverse(enc, built.perm, dec);
  }

  if (!sameBytes(src, dec)) {
    throw new Error(`往返不一致 @${firstDiff(src, dec)} (seed=${seed} rounds=${rounds})`);
  }

  /*
   * 生效性检查：单行 / 单列 / 极小图在空间填充曲线上本身就是原序，属于合法退化，
   * 不做「必须改变」的断言；其余情况要求置换确实非恒等。
   */
  const degenerate = w < 8 || h < 8;
  if (!degenerate) {
    if (algo === 'channel') {
      if (built.channelShift === 0) throw new Error('通道移位为 0，算法未生效');
      if (sameBytes(src, enc)) throw new Error('通道混淆未改变像素');
    } else {
      let isIdentity = true;
      for (let i = 0; i < built.perm.length; i++) {
        if (built.perm[i] !== i) {
          isIdentity = false;
          break;
        }
      }
      if (isIdentity) throw new Error('置换为恒等，算法未生效');
    }
  }
}

const algorithms = Object.keys(FQ.ALGORITHMS);
const sizes = [
  [1, 1], [1, 9], [9, 1], [2, 3], [5, 7], [16, 16],
  [17, 13], [32, 33], [100, 37], [257, 129]
];

console.log('== 单轮往返：8 种算法 × 10 种尺寸 ==');
for (const algo of algorithms) {
  for (const [w, h] of sizes) {
    check(`${algo} ${w}x${h}`, () => roundtrip(algo, w, h, 'test-seed', 1));
  }
}

console.log('\n== 多轮往返：1–5 轮 ==');
for (const algo of ['gilbert', 'password', 'strong', 'block', 'channel']) {
  for (let r = 1; r <= 5; r++) {
    check(`${algo} rounds=${r}`, () => roundtrip(algo, 64, 48, 'p@ss 密码', r));
  }
}

console.log('\n== 双射性检查（perm 必须是 0..n-1 的排列）==');
for (const algo of algorithms) {
  if (algo === 'channel') continue;
  check(`${algo} 双射`, () => {
    const { perm } = FQ.buildPerm({ algo, w: 61, h: 43, seed: 'bij', rounds: 1 });
    const seen = new Uint8Array(perm.length);
    for (let i = 0; i < perm.length; i++) {
      const v = perm[i];
      if (v >= perm.length) throw new Error(`越界 ${v}`);
      if (seen[v]) throw new Error(`重复 ${v}`);
      seen[v] = 1;
    }
  });
}

console.log('\n== 种子敏感性 ==');
for (const algo of ['password', 'block', 'strong', 'light']) {
  check(`${algo} 不同 seed 结果不同`, () => {
    const a = FQ.buildPerm({ algo, w: 40, h: 40, seed: 'alpha', rounds: 1 }).perm;
    const b = FQ.buildPerm({ algo, w: 40, h: 40, seed: 'beta', rounds: 1 }).perm;
    if (sameBytes(a, b)) throw new Error('seed 未影响输出');
  });
}
check('channel 不同 seed 移位不同', () => {
  const s = new Set();
  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
    s.add(FQ.buildPerm({ algo: 'channel', w: 8, h: 8, seed, rounds: 1 }).channelShift);
  }
  if (s.size < 2) throw new Error('移位量未随 seed 变化');
});

console.log('\n== 参数校验 ==');
check('拒绝超大像素数', () => {
  try {
    FQ.buildPerm({ algo: 'gilbert', w: 4000, h: 4000, seed: '', rounds: 1 });
  } catch (e) {
    return;
  }
  throw new Error('未拒绝 1600 万像素');
});
check('拒绝非法轮数', () => {
  try {
    FQ.buildPerm({ algo: 'gilbert', w: 8, h: 8, seed: '', rounds: 0 });
  } catch (e) {
    return;
  }
  throw new Error('未拒绝 rounds=0');
});
check('拒绝未知算法', () => {
  try {
    FQ.buildPerm({ algo: 'nope', w: 8, h: 8, seed: '', rounds: 1 });
  } catch (e) {
    return;
  }
  throw new Error('未拒绝未知算法');
});

console.log('\n== 性能抽样（2048x1536 ≈ 314 万像素）==');
for (const algo of algorithms) {
  const t0 = process.hrtime.bigint();
  const built = FQ.buildPerm({ algo, w: 2048, h: 1536, seed: 'perf', rounds: 1 });
  const src = makeImage(2048, 1536, 3);
  const out = new Uint32Array(2048 * 1536);
  if (algo === 'channel') FQ.applyChannelShift(src, built.channelShift, out);
  else FQ.applyPerm(src, built.perm, out);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`  ${algo.padEnd(9)} ${ms.toFixed(0)} ms`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) {
  console.log(failures.join('\n'));
  process.exit(1);
}
