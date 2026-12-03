/*!
 * pixelshuffle worker — 在后台线程完成置换构建与像素搬运
 */
importScripts('algorithms.js');

/* 握手：主线程据此判断 Worker 是否真的可用，不可用则降级到主线程 */
self.postMessage({ type: 'ready' });

function fail(err) {
  self.postMessage({
    type: 'error',
    message: err && err.message ? err.message : String(err)
  });
}

self.onmessage = function (e) {
  var msg = e.data;
  if (!msg || msg.type !== 'process') return;

  try {
    var t0 = Date.now();
    var w = msg.w | 0;
    var h = msg.h | 0;
    var n = w * h;
    var src = new Uint32Array(msg.buffer);

    if (w <= 0 || h <= 0) throw new Error('图像尺寸非法');
    if (src.length !== n) throw new Error('像素缓冲长度与尺寸不符');

    self.postMessage({ type: 'progress', phase: 'perm', pct: 0, note: '构建置换表' });

    var built = FQ.buildPerm({
      algo: msg.algo,
      seed: msg.seed,
      rounds: msg.rounds,
      w: w,
      h: h
    });

    self.postMessage({ type: 'progress', phase: 'apply', pct: 0, note: '搬运像素' });

    var out = new Uint32Array(n);
    var onProgress = function (done, total) {
      self.postMessage({
        type: 'progress',
        phase: 'apply',
        pct: Math.round((done / total) * 100)
      });
    };

    if (msg.algo === 'channel') {
      var k = msg.direction === 'decode' ? (3 - built.channelShift) % 3 : built.channelShift;
      FQ.applyChannelShift(src, k, out, onProgress);
    } else if (msg.direction === 'decode') {
      FQ.applyPermInverse(src, built.perm, out, onProgress);
    } else {
      FQ.applyPerm(src, built.perm, out, onProgress);
    }

    self.postMessage(
      {
        type: 'done',
        buffer: out.buffer,
        ms: Date.now() - t0,
        channelShift: built.channelShift,
        rounds: built.rounds
      },
      [out.buffer]
    );
  } catch (err) {
    fail(err);
  }
};
