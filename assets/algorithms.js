/*!
 * pixelshuffle — reversible pixel permutation algorithms
 * MIT License
 *
 * 统一抽象：所有位置类混淆都是一张双射表 perm[0..n)
 *   encode: out[i]      = src[perm[i]]
 *   decode: out[perm[i]] = src[i]
 * 同一个 perm 既用于混淆（正写）也用于解混淆（反写），可逆性由双射保证。
 */
(function (root) {
  'use strict';

  var MAX_PIXELS = 8000000;
  var MAX_EDGE = 4000;

  var ALGORITHMS = {
    gilbert: {
      label: 'Gilbert 曲线',
      hint: '按 Hilbert 曲线遍历像素，再以与像素数互质的步长散布到全图：保留曲线确定性，避免只剩局部条纹。',
      kind: 'perm',
      strength: 'medium'
    },
    snake: {
      label: '蛇形扫描',
      hint: '沿反对角线交替方向扫描重排，形成规则斜纹，结构破坏程度中等。',
      kind: 'perm',
      strength: 'medium'
    },
    zorder: {
      label: 'Z-order 曲线',
      hint: '按 Morton 码位交错遍历后全局散布，局部性弱于蛇形，纹理呈细碎方块感。',
      kind: 'perm',
      strength: 'medium'
    },
    block: {
      label: '分块打乱',
      hint: '按 32px 块为单位整体换位，块内像素保持相邻，因此能抵抗有损压缩。',
      kind: 'perm',
      strength: 'medium'
    },
    channel: {
      label: 'RGB 通道混淆',
      hint: '只循环置换颜色通道，画面结构完整保留、颜色错位。需隐藏内容时请配合位置类算法。',
      kind: 'channel',
      strength: 'low'
    },
    password: {
      label: '密码像素打乱',
      hint: '以密码为种子生成整图随机置换，视觉接近噪声；无密码或种子不一致无法还原。',
      kind: 'perm',
      strength: 'high'
    },
    light: {
      label: '轻度混淆',
      hint: '逐行循环移位、位移随行号线性递增，画面呈轻微斜切，主体结构仍可辨认。',
      kind: 'perm',
      strength: 'low'
    },
    strong: {
      label: '强混合混淆',
      hint: '密码置换 → 曲线置换 → 分块置换三级复合，扩散最彻底，耗时也最高。',
      kind: 'perm',
      strength: 'high'
    }
  };

  function hashSeed(str) {
    var h = 2166136261 >>> 0;
    str = String(str == null ? '' : str);
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /* splitmix32：确定性、无状态依赖、够快 */
  function makeRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x9e3779b9) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 16), 0x21f0aaad);
      t = Math.imul(t ^ (t >>> 15), 0x735a2d97);
      t ^= t >>> 15;
      return t >>> 0;
    };
  }

  function identityPerm(n) {
    var p = new Uint32Array(n);
    for (var i = 0; i < n; i++) p[i] = i;
    return p;
  }

  /* 热路径：内联 xorshift32，避免每个元素一次闭包调用与乘法开销 */
  function shuffledPerm(n, seed) {
    var p = identityPerm(n);
    var s = (seed >>> 0) || 0x9e3779b9;
    for (var i = n - 1; i > 0; i--) {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      var r = s % (i + 1);
      var t = p[i];
      p[i] = p[r];
      p[r] = t;
    }
    return p;
  }

  function log2ceil(v) {
    var k = 0;
    while ((1 << k) < v) k++;
    return k;
  }

  /* Hilbert / Gilbert 空间填充曲线：枚举曲线序 d，保留落在图像内的坐标 */
  function hilbertPerm(w, h) {
    var n = 1 << log2ceil(Math.max(w, h));
    var total = w * h;
    var perm = new Uint32Array(total);
    var limit = n * n;
    var k = 0;
    for (var d = 0; d < limit && k < total; d++) {
      var t = d, x = 0, y = 0;
      for (var s = 1; s < n; s <<= 1) {
        var rx = (t >>> 1) & 1;
        var ry = (t ^ rx) & 1;
        if (ry === 0) {
          if (rx === 1) {
            x = s - 1 - x;
            y = s - 1 - y;
          }
          var tmp = x;
          x = y;
          y = tmp;
        }
        x += s * rx;
        y += s * ry;
        t >>>= 2;
      }
      if (x < w && y < h) perm[k++] = y * w + x;
    }
    if (k !== total) {
      throw new Error('hilbert 覆盖不足：' + k + '/' + total);
    }
    return perm;
  }

  function compactBits(v) {
    var x = v & 0x55555555;
    x = (x | (x >>> 1)) & 0x33333333;
    x = (x | (x >>> 2)) & 0x0f0f0f0f;
    x = (x | (x >>> 4)) & 0x00ff00ff;
    x = (x | (x >>> 8)) & 0x0000ffff;
    return x >>> 0;
  }

  function zorderPerm(w, h) {
    var k = log2ceil(Math.max(w, h));
    var total = w * h;
    var perm = new Uint32Array(total);
    var limit = 1 << (2 * k);
    var idx = 0;
    for (var d = 0; d < limit && idx < total; d++) {
      var x = compactBits(d);
      var y = compactBits(d >>> 1);
      if (x < w && y < h) perm[idx++] = y * w + x;
    }
    if (idx !== total) {
      throw new Error('zorder 覆盖不足：' + idx + '/' + total);
    }
    return perm;
  }

  /* 反对角线蛇形扫描：s = x + y 分组，方向逐条交替 */
  function snakePerm(w, h) {
    var perm = new Uint32Array(w * h);
    var k = 0;
    for (var s = 0; s < w + h - 1; s++) {
      var xmin = s >= h ? s - (h - 1) : 0;
      var xmax = s < w ? s : w - 1;
      if ((s & 1) === 0) {
        for (var x = xmin; x <= xmax; x++) perm[k++] = (s - x) * w + x;
      } else {
        for (var x2 = xmax; x2 >= xmin; x2--) perm[k++] = (s - x2) * w + x2;
      }
    }
    return perm;
  }

  function gcdInt(a, b) {
    while (b) {
      var t = a % b;
      a = b;
      b = t;
    }
    return a;
  }

  /* 取与 n 互质的奇数步长，保证 k -> k*step mod n 是满射（即双射） */
  function coprimeStep(n, h) {
    if (n <= 1) return 1;
    var p = 1 + (h % (n - 1));
    if ((p & 1) === 0) p += 1;
    if (p >= n) p = 1;
    var guard = 0;
    while (gcdInt(p, n) !== 1 && guard++ < 8192) {
      p += 2;
      if (p >= n) p = 1;
    }
    return gcdInt(p, n) === 1 ? p : 1;
  }

  /*
   * 把曲线遍历得到的源序散布到全局目标地址：
   *   perm[(k*step) mod n] = base[k]
   * 曲线本身局部性强，直接线性落位会让渐变图只剩下条带；互质步长把
   * 曲线序均匀打散，同时保持完全确定性。
   */
  function scatterPerm(base, seed) {
    var n = base.length;
    var step = coprimeStep(n, hashSeed(seed + ':scatter'));
    var perm = new Uint32Array(n);
    var pos = 0;
    for (var k = 0; k < n; k++) {
      perm[pos] = base[k];
      pos += step;
      if (pos >= n) pos -= n;
    }
    return perm;
  }

  /*
   * 分块换位：块尺寸统一取 B，边缘块尺寸不一时按「同尺寸分组」各自洗牌，
   * 保证每对块尺寸相同、像素一一对应，因此整体仍是双射。
   */
  function blockPerm(w, h, B, rng) {
    var perm = identityPerm(w * h);
    var bxCount = Math.ceil(w / B);
    var byCount = Math.ceil(h / B);
    var groups = new Map();
    for (var by = 0; by < byCount; by++) {
      for (var bx = 0; bx < bxCount; bx++) {
        var x0 = bx * B, y0 = by * B;
        var bw = Math.min(B, w - x0), bh = Math.min(B, h - y0);
        var key = bw + 'x' + bh;
        var g = groups.get(key);
        if (!g) {
          g = [];
          groups.set(key, g);
        }
        g.push({ x: x0, y: y0, w: bw, h: bh });
      }
    }
    groups.forEach(function (blocks) {
      var order = blocks.slice();
      for (var i = order.length - 1; i > 0; i--) {
        var r = rng() % (i + 1);
        var t = order[i];
        order[i] = order[r];
        order[r] = t;
      }
      for (var j = 0; j < blocks.length; j++) {
        var src = blocks[j], dst = order[j];
        for (var v = 0; v < src.h; v++) {
          for (var u = 0; u < src.w; u++) {
            perm[(dst.y + v) * w + dst.x + u] = (src.y + v) * w + src.x + u;
          }
        }
      }
    });
    return perm;
  }

  function lightPerm(w, h, seed) {
    var perm = new Uint32Array(w * h);
    var a = 1 + (hashSeed(seed + ':slope') % 2);
    var b = hashSeed(seed + ':phase') % w;
    for (var y = 0; y < h; y++) {
      var shift = (y * a + b) % w;
      var row = y * w;
      for (var x = 0; x < w; x++) {
        perm[row + x] = row + ((x + shift) % w);
      }
    }
    return perm;
  }

  function blockSizeFor(w, h) {
    var half = Math.floor(Math.min(w, h) / 3);
    return Math.max(4, Math.min(32, half || 4));
  }

  /* c[i] = a[b[i]]：先应用 b，再应用 a */
  function compose(a, b) {
    var n = a.length;
    var c = new Uint32Array(n);
    for (var i = 0; i < n; i++) c[i] = a[b[i]];
    return c;
  }

  function invertPerm(p) {
    var n = p.length;
    var inv = new Uint32Array(n);
    for (var i = 0; i < n; i++) inv[p[i]] = i;
    return inv;
  }

  /* 置换的 k 次幂，按循环分解，O(n) 与轮数无关 */
  function powerPerm(p, k) {
    if (k === 1) return p;
    var n = p.length;
    var out = new Uint32Array(n);
    var seen = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      if (seen[i]) continue;
      var cyc = [];
      var j = i;
      while (!seen[j]) {
        seen[j] = 1;
        cyc.push(j);
        j = p[j];
      }
      var L = cyc.length;
      var sh = ((k % L) + L) % L;
      for (var t = 0; t < L; t++) out[cyc[t]] = cyc[(t + sh) % L];
    }
    return out;
  }

  function normalize(spec) {
    var w = spec.w | 0, h = spec.h | 0;
    if (!(w > 0 && h > 0)) throw new Error('图像尺寸非法');
    if (w * h > MAX_PIXELS) throw new Error('像素数超过上限 ' + MAX_PIXELS);
    if (w > MAX_EDGE || h > MAX_EDGE) throw new Error('单边超过上限 ' + MAX_EDGE);
    var algo = spec.algo || 'gilbert';
    if (!ALGORITHMS[algo]) throw new Error('未知算法：' + algo);
    var rawRounds = spec.rounds;
    var rounds =
      rawRounds === undefined || rawRounds === null || rawRounds === ''
        ? 1
        : Math.round(Number(rawRounds));
    if (!isFinite(rounds) || rounds < 1 || rounds > 8) {
      throw new Error('轮数需在 1–8 之间');
    }
    return {
      w: w,
      h: h,
      algo: algo,
      seed: spec.seed == null ? '' : String(spec.seed),
      rounds: rounds
    };
  }

  /*
   * 返回 { perm, channelShift, algo, rounds, seed }
   * channelShift 仅 channel 模式非零，取值 0/1/2，表示 RGB 循环左移量。
   */
  function buildPerm(spec) {
    var s = normalize(spec);
    var n = s.w * s.h;
    var perm, channelShift = 0;

    switch (s.algo) {
      case 'gilbert':
        perm = scatterPerm(hilbertPerm(s.w, s.h), s.seed);
        break;
      case 'snake':
        perm = snakePerm(s.w, s.h);
        break;
      case 'zorder':
        perm = scatterPerm(zorderPerm(s.w, s.h), s.seed);
        break;
      case 'block':
        perm = blockPerm(s.w, s.h, blockSizeFor(s.w, s.h), makeRng(hashSeed(s.seed + ':block')));
        break;
      case 'channel':
        perm = identityPerm(n);
        /* 通道循环群阶为 3，只有两种非平凡状态，轮数对通道不产生额外效果 */
        channelShift = 1 + (hashSeed(s.seed + ':channel') % 2);
        break;
      case 'password':
        perm = shuffledPerm(n, hashSeed(s.seed + ':password'));
        break;
      case 'light':
        perm = lightPerm(s.w, s.h, s.seed);
        break;
      case 'strong':
        var pw = shuffledPerm(n, hashSeed(s.seed + ':password'));
        var hil = hilbertPerm(s.w, s.h);
        var blk = blockPerm(s.w, s.h, blockSizeFor(s.w, s.h), makeRng(hashSeed(s.seed + ':block')));
        perm = compose(pw, compose(hil, blk));
        break;
      default:
        throw new Error('未知算法：' + s.algo);
    }

    if (s.algo !== 'channel') perm = powerPerm(perm, s.rounds);
    return { perm: perm, channelShift: channelShift, algo: s.algo, rounds: s.rounds, seed: s.seed };
  }

  function chunkLoop(n, fn) {
    var CHUNK = 262144;
    for (var start = 0; start < n; start += CHUNK) {
      fn(start, Math.min(n, start + CHUNK));
    }
  }

  /* 混淆方向：out[i] = src[perm[i]] */
  function applyPerm(src, perm, out, onProgress) {
    var n = perm.length;
    chunkLoop(n, function (start, end) {
      for (var i = start; i < end; i++) out[i] = src[perm[i]];
      if (onProgress) onProgress(end, n);
    });
    return out;
  }

  /* 解混淆方向：out[perm[i]] = src[i] */
  function applyPermInverse(src, perm, out, onProgress) {
    var n = perm.length;
    chunkLoop(n, function (start, end) {
      for (var i = start; i < end; i++) out[perm[i]] = src[i];
      if (onProgress) onProgress(end, n);
    });
    return out;
  }

  /* k 为混淆时的左移量；解混淆传 3-k。按三个分支展开，避免逐像素构造数组 */
  function applyChannelShift(src, k, out, onProgress) {
    var n = src.length;
    k = ((k % 3) + 3) % 3;
    chunkLoop(n, function (start, end) {
      var i, v, a, c0, c1, c2;
      if (k === 0) {
        for (i = start; i < end; i++) out[i] = src[i];
      } else if (k === 1) {
        /* 新 r<-g, g<-b, b<-r */
        for (i = start; i < end; i++) {
          v = src[i];
          c0 = v & 255;
          c1 = (v >>> 8) & 255;
          c2 = (v >>> 16) & 255;
          a = v >>> 24;
          out[i] = ((a << 24) | (c0 << 16) | (c2 << 8) | c1) >>> 0;
        }
      } else {
        /* 新 r<-b, g<-r, b<-g */
        for (i = start; i < end; i++) {
          v = src[i];
          c0 = v & 255;
          c1 = (v >>> 8) & 255;
          c2 = (v >>> 16) & 255;
          a = v >>> 24;
          out[i] = ((a << 24) | (c1 << 16) | (c0 << 8) | c2) >>> 0;
        }
      }
      if (onProgress) onProgress(end, n);
    });
    return out;
  }

  root.FQ = {
    MAX_PIXELS: MAX_PIXELS,
    MAX_EDGE: MAX_EDGE,
    ALGORITHMS: ALGORITHMS,
    hashSeed: hashSeed,
    makeRng: makeRng,
    buildPerm: buildPerm,
    invertPerm: invertPerm,
    powerPerm: powerPerm,
    compose: compose,
    applyPerm: applyPerm,
    applyPermInverse: applyPermInverse,
    applyChannelShift: applyChannelShift
  };
})(typeof self !== 'undefined' ? self : globalThis);
