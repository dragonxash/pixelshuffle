/*!
 * pixelshuffle — 界面与流程编排
 * 图片读取、降采样、渲染均在本页完成；置换与像素搬运交给 Worker。
 */
(function () {
  'use strict';

  var FQ = window.FQ;
  var PSZip = window.PSZip;
  var MAX_ROUNDS = 5;
  var BATCH_LIMIT = 20;
  var BATCH_MAX_PIXELS = 4000000;

  var el = {
    algo: document.getElementById('algoSelect'),
    seed: document.getElementById('seedInput'),
    rounds: document.getElementById('roundInput'),
    hint: document.getElementById('algoHint'),
    dropzone: document.getElementById('dropzone'),
    previewWrap: document.getElementById('previewWrap'),
    canvas: document.getElementById('canvas'),
    tag: document.getElementById('previewTag'),
    progressWrap: document.getElementById('progressWrap'),
    progressBar: document.getElementById('progressBar'),
    progressNote: document.getElementById('progressNote'),
    cancelBtn: document.getElementById('cancelBtn'),
    fileInput: document.getElementById('fileInput'),
    pickBtn: document.getElementById('pickBtn'),
    sampleBtn: document.getElementById('sampleBtn'),
    encodeBtn: document.getElementById('encodeBtn'),
    decodeBtn: document.getElementById('decodeBtn'),
    restoreBtn: document.getElementById('restoreBtn'),
    downloadBtn: document.getElementById('downloadBtn'),
    meta: document.getElementById('meta'),
    algoGrid: document.getElementById('algoGrid'),
    themeToggle: document.getElementById('themeToggle'),
    queue: document.getElementById('queue'),
    queueList: document.getElementById('queueList'),
    queueSummary: document.getElementById('queueSummary'),
    queueClear: document.getElementById('queueClear')
  };

  var state = {
    w: 0,
    h: 0,
    original: null,
    current: null,
    name: 'image',
    busy: false,
    lastMs: 0,
    pending: null,
    batch: [],
    mode: 'single'
  };

  var worker = null;

  /* ---------- 主题 ---------- */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    el.themeToggle.setAttribute('aria-label', theme === 'dark' ? '切换到浅色' : '切换到深色');
  }

  (function initTheme() {
    var saved = null;
    try {
      saved = localStorage.getItem('pixelshuffle-theme');
    } catch (_e) {
      saved = null;
    }
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved || (prefersDark ? 'dark' : 'light'));
  })();

  el.themeToggle.addEventListener('click', function () {
    var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem('pixelshuffle-theme', next);
    } catch (_e) {
      /* 忽略隐私模式下的写入失败 */
    }
  });

  /* ---------- 算法列表 ---------- */

  var algoKeys = Object.keys(FQ.ALGORITHMS);

  algoKeys.forEach(function (key) {
    var opt = document.createElement('option');
    opt.value = key;
    opt.textContent = FQ.ALGORITHMS[key].label;
    el.algo.appendChild(opt);
  });

  var strengthText = { low: '弱', medium: '中', high: '强' };

  algoKeys.forEach(function (key, i) {
    var meta = FQ.ALGORITHMS[key];
    var card = document.createElement('article');
    card.className = 'algo-card';
    var h3 = document.createElement('h3');
    var idx = document.createElement('span');
    idx.className = 'idx';
    idx.textContent = String(i + 1).padStart(2, '0');
    h3.appendChild(idx);
    h3.appendChild(document.createTextNode(meta.label));
    var badge = document.createElement('span');
    badge.className = 'badge badge-' + (meta.strength || 'medium');
    badge.textContent = strengthText[meta.strength] || '中';
    h3.appendChild(badge);
    var p = document.createElement('p');
    p.textContent = meta.hint;
    card.appendChild(h3);
    card.appendChild(p);
    el.algoGrid.appendChild(card);
  });

  function currentAlgo() {
    return FQ.ALGORITHMS[el.algo.value] ? el.algo.value : 'gilbert';
  }

  function currentRounds() {
    var v = parseInt(el.rounds.value, 10);
    if (!isFinite(v) || v < 1) v = 1;
    if (v > MAX_ROUNDS) v = MAX_ROUNDS;
    return v;
  }

  function syncHint() {
    el.hint.textContent = FQ.ALGORITHMS[currentAlgo()].hint;
  }

  el.algo.addEventListener('change', syncHint);
  syncHint();

  /* ---------- 状态与渲染 ---------- */

  function setMeta(text, isError) {
    el.meta.textContent = text;
    el.meta.style.color = isError ? 'var(--danger)' : '';
  }

  function refreshButtons() {
    var batchMode = state.mode === 'batch';
    var hasBatch = state.batch.length > 0;
    var anyDone = false;
    for (var i = 0; i < state.batch.length; i++) {
      if (state.batch[i].status === 'done') {
        anyDone = true;
        break;
      }
    }
    var hasSingle = !!state.current;
    var canProcess = batchMode ? hasBatch : hasSingle;

    el.encodeBtn.disabled = state.busy || !canProcess;
    el.decodeBtn.disabled = state.busy || !canProcess;
    el.restoreBtn.hidden = batchMode;
    el.restoreBtn.disabled = state.busy || !hasSingle;
    el.pickBtn.disabled = state.busy;
    el.sampleBtn.disabled = state.busy || batchMode;
    el.algo.disabled = state.busy;
    el.seed.disabled = state.busy;
    el.rounds.disabled = state.busy;

    if (batchMode) el.downloadBtn.hidden = !anyDone;
  }

  function render() {
    if (!state.current) return;
    var canvas = el.canvas;
    canvas.width = state.w;
    canvas.height = state.h;
    var ctx = canvas.getContext('2d');
    var img = new ImageData(new Uint8ClampedArray(state.current.buffer), state.w, state.h);
    ctx.putImageData(img, 0, 0);
    el.dropzone.hidden = true;
    el.previewWrap.hidden = false;
    refreshButtons();
    updateMeta();
  }

  function updateMeta() {
    if (!state.current) return;
    var parts = [
      state.name,
      state.w + '×' + state.h,
      FQ.ALGORITHMS[currentAlgo()].label.toLowerCase(),
      '种子 "' + (el.seed.value || '空') + '"',
      '轮数 ' + currentRounds()
    ];
    if (state.lastMs) parts.push('耗时 ' + state.lastMs + ' ms');
    setMeta(parts.join(' · '));
  }

  /* ---------- Worker ---------- */

  function ensureWorker() {
    if (worker) return worker;
    /* 单文件离线版在 file:// 下无法用 Worker，构建时置 __PS_NO_WORKER__ 走主线程 */
    if (window.__PS_NO_WORKER__) return null;

    try {
      worker = new Worker(window.__PS_WORKER_URL__ || 'assets/worker.js');
    } catch (_e) {
      worker = null;
      return null;
    }

    worker.onmessage = onWorkerMessage;
    worker.onerror = function (e) {
      /* Worker 加载失败（多见于 file:// 打开的单文件版）：终止并退回主线程 */
      if (worker) {
        worker.terminate();
        worker = null;
      }
      var pending = state.pending;
      state.pending = null;

      if (pending && pending.mode === 'batch') {
        pending.reject(new Error('Worker 不可用'));
        return;
      }

      if (pending) {
        setMeta('Worker 不可用，已切换为主线程处理（大图会短暂卡顿）…');
        processMainThread(
          pending.payload,
          pending.algo,
          pending.seed,
          pending.rounds,
          pending.direction
        );
      } else {
        finishBusy();
        setMeta('处理线程出错：' + (e.message || '未知错误'), true);
      }
    };
    return worker;
  }

  /* 主线程兜底：界面会短暂冻结，仅用于不支持 Worker 的离线场景 */
  function processMainThread(payload, algo, seedValue, rounds, direction) {
    setTimeout(function () {
      try {
        var t0 = Date.now();
        var built = FQ.buildPerm({ algo: algo, seed: seedValue, rounds: rounds, w: state.w, h: state.h });
        var out = new Uint32Array(state.w * state.h);
        var onProgress = function (done, total) {
          onWorkerMessage({
            data: { type: 'progress', phase: 'apply', pct: Math.round((done / total) * 100) }
          });
        };

        if (algo === 'channel') {
          var k = direction === 'decode' ? (3 - built.channelShift) % 3 : built.channelShift;
          FQ.applyChannelShift(payload, k, out, onProgress);
        } else if (direction === 'decode') {
          FQ.applyPermInverse(payload, built.perm, out, onProgress);
        } else {
          FQ.applyPerm(payload, built.perm, out, onProgress);
        }

        onWorkerMessage({ data: { type: 'done', buffer: out.buffer, ms: Date.now() - t0 } });
      } catch (err) {
        onWorkerMessage({
          data: { type: 'error', message: err && err.message ? err.message : String(err) }
        });
      }
    }, 30);
  }

  function onWorkerMessage(e) {
    var msg = e.data;
    if (!msg || msg.type === 'ready') return;

    if (msg.type === 'progress') {
      if (state.mode === 'batch') return; /* 批量用自己的「第 n / N 张」文案 */
      el.progressBar.style.width = (msg.pct || 0) + '%';
      if (msg.note) el.progressNote.textContent = msg.note + (msg.pct ? ' ' + msg.pct + '%' : '…');
      return;
    }

    if (msg.type === 'error') {
      var failed = state.pending;
      state.pending = null;
      if (failed && failed.mode === 'batch') {
        failed.reject(new Error(msg.message));
        return;
      }
      finishBusy();
      setMeta('失败：' + msg.message, true);
      return;
    }

    if (msg.type === 'done') {
      var pending = state.pending;

      if (pending && pending.mode === 'batch') {
        state.pending = null;
        pending.resolve(new Uint32Array(msg.buffer));
        return;
      }

      state.pending = null;
      state.current = new Uint32Array(msg.buffer);
      state.lastMs = msg.ms;
      finishBusy();
      render();
      el.tag.textContent = state.tagText || '已处理';
      el.tag.classList.toggle('is-enc', !!state.tagEnc);
      el.downloadBtn.hidden = false;
      el.downloadBtn.setAttribute(
        'download',
        state.name.replace(/\.[^.]+$/, '') + '-' + state.opTag + '.png'
      );
      setMeta(
        state.name +
          ' · ' +
          state.w +
          '×' +
          state.h +
          ' · ' +
          FQ.ALGORITHMS[currentAlgo()].label +
          ' · 种子 "' +
          (el.seed.value || '空') +
          '" · 轮数 ' +
          currentRounds() +
          ' · ' +
          msg.ms +
          ' ms'
      );
    }
  }

  /* 同步计算：主线程兜底，批量与单图共用 */
  function computeSync(payload, w, h, algo, seedValue, rounds, direction, onProgress) {
    var built = FQ.buildPerm({ algo: algo, seed: seedValue, rounds: rounds, w: w, h: h });
    var out = new Uint32Array(w * h);

    if (algo === 'channel') {
      var k = direction === 'decode' ? (3 - built.channelShift) % 3 : built.channelShift;
      FQ.applyChannelShift(payload, k, out, onProgress);
    } else if (direction === 'decode') {
      FQ.applyPermInverse(payload, built.perm, out, onProgress);
    } else {
      FQ.applyPerm(payload, built.perm, out, onProgress);
    }
    return out;
  }

  /* Promise 化的单次处理，供批量串行调用 */
  function processOne(payload, w, h, algo, seedValue, rounds, direction) {
    return new Promise(function (resolve, reject) {
      var wk = ensureWorker();
      if (!wk) {
        setTimeout(function () {
          try {
            resolve(computeSync(payload, w, h, algo, seedValue, rounds, direction));
          } catch (err) {
            reject(err);
          }
        }, 0);
        return;
      }

      state.pending = {
        mode: 'batch',
        payload: payload,
        algo: algo,
        seed: seedValue,
        rounds: rounds,
        direction: direction,
        resolve: resolve,
        reject: reject
      };

      wk.postMessage({
        type: 'process',
        w: w,
        h: h,
        buffer: payload.buffer,
        algo: algo,
        seed: seedValue,
        rounds: rounds,
        direction: direction
      });
    });
  }

  function startBusy() {
    state.busy = true;
    el.progressWrap.hidden = false;
    el.progressBar.style.width = '0%';
    el.progressNote.textContent = '准备中…';
    refreshButtons();
  }

  function finishBusy() {
    state.busy = false;
    el.progressWrap.hidden = true;
    refreshButtons();
  }

  function cancelProcessing() {
    if (!state.busy) return;
    if (worker) {
      worker.terminate();
      worker = null;
    }
    finishBusy();
    setMeta('已取消。当前显示的是取消前的图像。');
  }

  el.cancelBtn.addEventListener('click', cancelProcessing);

  function processImage(direction) {
    if (!state.current || state.busy) return;

    var rounds = currentRounds();
    el.rounds.value = String(rounds);

    var payload = state.current.slice();
    var algo = currentAlgo();

    state.opTag =
      algo +
      '-r' +
      rounds +
      '-' +
      (direction === 'decode' ? 'dec' : 'enc');
    state.tagText =
      direction === 'decode'
        ? '已解混淆'
        : algo === 'channel'
          ? '通道已置换'
          : '已混淆';
    state.tagEnc = direction !== 'decode';

    startBusy();
    setMeta('正在处理 ' + state.w + '×' + state.h + '（' + payload.length + ' 像素）…');

    var w = ensureWorker();
    if (w) {
      /* 不转移 buffer：Worker 万一加载失败，主线程还能用同一份数据重试 */
      state.pending = {
        mode: 'single',
        payload: payload,
        algo: algo,
        seed: el.seed.value,
        rounds: rounds,
        direction: direction
      };
      w.postMessage({
        type: 'process',
        w: state.w,
        h: state.h,
        buffer: payload.buffer,
        algo: algo,
        seed: el.seed.value,
        rounds: rounds,
        direction: direction
      });
    } else {
      processMainThread(payload, algo, el.seed.value, rounds, direction);
    }
  }

  el.encodeBtn.addEventListener('click', function () {
    if (state.mode === 'batch') processBatch('encode');
    else processImage('encode');
  });

  el.decodeBtn.addEventListener('click', function () {
    if (state.mode === 'batch') processBatch('decode');
    else processImage('decode');
  });

  el.restoreBtn.addEventListener('click', function () {
    if (!state.original) return;
    state.current = state.original.slice();
    state.lastMs = 0;
    el.tag.textContent = '原图';
    el.tag.classList.remove('is-enc');
    el.downloadBtn.hidden = true;
    render();
    setMeta('已还原为最初载入的图像（' + state.w + '×' + state.h + '）。');
  });

  /* ---------- 载入图片 ---------- */

  function loadBitmap(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () {
        return createImageBitmap(file);
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('浏览器无法解码该图片'));
      };
      img.src = url;
    });
  }

  function adoptBitmap(bmp, name, note) {
    var srcW = bmp.width || bmp.naturalWidth;
    var srcH = bmp.height || bmp.naturalHeight;
    if (!srcW || !srcH) throw new Error('图片尺寸无效');

    var scale = Math.min(
      1,
      Math.sqrt(FQ.MAX_PIXELS / (srcW * srcH)),
      FQ.MAX_EDGE / srcW,
      FQ.MAX_EDGE / srcH
    );

    var w = Math.max(1, Math.round(srcW * scale));
    var h = Math.max(1, Math.round(srcH * scale));

    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);

    var img = ctx.getImageData(0, 0, w, h);
    state.w = w;
    state.h = h;
    state.original = new Uint32Array(img.data.buffer);
    state.current = state.original.slice();
    state.name = name || 'image';
    state.lastMs = 0;
    state.opTag = 'enc';

    el.tag.textContent = '原图';
    el.tag.classList.remove('is-enc');
    el.downloadBtn.hidden = true;

    render();

    var msg = '已载入 ' + state.name + ' · ' + w + '×' + h + ' · ' + w * h + ' 像素';
    if (scale < 1) {
      msg += ' · 原图 ' + srcW + '×' + srcH + ' 超出上限，已等比缩小（缩小后不可逆回原尺寸）';
    } else if (note) {
      msg += ' · ' + note;
    }
    setMeta(msg, scale < 1);
  }

  function handleFile(file) {
    if (!file) return;
    if (file.type && file.type.indexOf('image/') !== 0) {
      setMeta('这不是图片文件：' + (file.type || '未知类型'), true);
      return;
    }
    state.busy = true;
    refreshButtons();
    setMeta('正在解码 ' + (file.name || '图片') + '…');

    loadBitmap(file)
      .then(function (bmp) {
        adoptBitmap(bmp, file.name || 'image');
        if (bmp.close) bmp.close();
      })
      .catch(function (err) {
        setMeta('载入失败：' + (err && err.message ? err.message : '无法解码'), true);
      })
      .finally(function () {
        state.busy = false;
        refreshButtons();
      });
  }

  /* ---------- 批量队列 ---------- */

  function isImageFile(f) {
    return !f.type || f.type.indexOf('image/') === 0;
  }

  function statusLabel(item) {
    if (item.status === 'done') {
      return '已完成 · ' + item.w + '×' + item.h + ' · ' + item.bytesKB + ' KB';
    }
    if (item.status === 'error') return '失败：' + (item.error || '未知错误');
    if (item.status === 'working') return '处理中…';
    return '待处理';
  }

  function renderQueue() {
    el.queue.hidden = state.mode !== 'batch';
    if (state.mode !== 'batch') return;

    el.queueList.innerHTML = '';
    for (var i = 0; i < state.batch.length; i++) {
      var item = state.batch[i];

      var li = document.createElement('li');
      li.className = 'queue-item';

      var img = document.createElement('img');
      img.className = 'queue-thumb';
      img.src = item.thumb;
      img.alt = '';

      var info = document.createElement('div');
      info.className = 'queue-info';

      var name = document.createElement('span');
      name.className = 'queue-name';
      name.textContent = item.name;

      var st = document.createElement('span');
      st.className =
        'queue-status' +
        (item.status === 'done'
          ? ' is-done'
          : item.status === 'error'
            ? ' is-error'
            : item.status === 'working'
              ? ' is-working'
              : '');
      st.textContent = statusLabel(item);

      info.appendChild(name);
      info.appendChild(st);
      li.appendChild(img);
      li.appendChild(info);
      el.queueList.appendChild(li);
    }

    var done = 0;
    for (var j = 0; j < state.batch.length; j++) {
      if (state.batch[j].status === 'done') done++;
    }
    el.queueSummary.textContent = '共 ' + state.batch.length + ' 张 · 已完成 ' + done + ' 张';
  }

  function updateActionLabels() {
    var batchMode = state.mode === 'batch';
    var bridge = hasAndroidBridge();
    el.encodeBtn.textContent = batchMode ? '全部混淆' : '混淆';
    el.decodeBtn.textContent = batchMode ? '全部解混淆' : '解混淆';
    el.downloadBtn.textContent = batchMode
      ? bridge
        ? '全部保存到相册'
        : '打包下载 ZIP'
      : bridge
        ? '保存到相册'
        : '下载 PNG';
  }

  function clearQueue() {
    for (var i = 0; i < state.batch.length; i++) {
      if (state.batch[i].thumb) URL.revokeObjectURL(state.batch[i].thumb);
    }
    state.batch = [];
    state.mode = 'single';
    el.queue.hidden = true;
    el.queueList.innerHTML = '';
    el.dropzone.hidden = false;
    el.previewWrap.hidden = true;
    el.downloadBtn.hidden = true;
    updateActionLabels();
    refreshButtons();
    setMeta('队列已清空。');
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList).filter(isImageFile);
    if (!files.length) {
      setMeta('没有可用的图片文件。', true);
      return;
    }

    /* 单张且队列为空时，走原有的单图流程 */
    if (files.length === 1 && state.batch.length === 0) {
      handleFile(files[0]);
      return;
    }

    var room = BATCH_LIMIT - state.batch.length;
    if (room <= 0) {
      setMeta('队列已满（上限 ' + BATCH_LIMIT + ' 张），请先清空队列。', true);
      return;
    }
    var take = files.slice(0, room);

    for (var i = 0; i < take.length; i++) {
      var f = take[i];
      state.batch.push({
        file: f,
        name: f.name || 'image',
        status: 'pending',
        thumb: URL.createObjectURL(f)
      });
    }

    state.mode = 'batch';
    el.dropzone.hidden = true;
    el.previewWrap.hidden = true;
    renderQueue();
    updateActionLabels();
    refreshButtons();

    var skipped = files.length - take.length;
    setMeta(
      '已加入 ' + take.length + ' 张，队列共 ' + state.batch.length + ' 张。' +
        (skipped > 0 ? '另有 ' + skipped + ' 张因超出上限未加入。' : '') +
        '选好参数后点「全部混淆」。'
    );
  }

  /* 解码并降采样到指定像素上限，返回可交给 worker 的像素数组 */
  function decodeToPixels(file, maxPixels) {
    return loadBitmap(file).then(function (bmp) {
      var srcW = bmp.width || bmp.naturalWidth;
      var srcH = bmp.height || bmp.naturalHeight;
      if (!srcW || !srcH) throw new Error('图片尺寸无效');

      var scale = Math.min(
        1,
        Math.sqrt(maxPixels / (srcW * srcH)),
        FQ.MAX_EDGE / srcW,
        FQ.MAX_EDGE / srcH
      );
      var w = Math.max(1, Math.round(srcW * scale));
      var h = Math.max(1, Math.round(srcH * scale));

      var cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      var ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = scale < 1;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();

      var img = ctx.getImageData(0, 0, w, h);
      return { data: new Uint32Array(img.data.buffer), w: w, h: h };
    });
  }

  function pixelsToPngBlob(pixels, w, h) {
    return new Promise(function (resolve, reject) {
      var cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      cv.getContext('2d').putImageData(
        new ImageData(new Uint8ClampedArray(pixels.buffer), w, h),
        0,
        0
      );
      cv.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(new Error('PNG 编码失败'));
      }, 'image/png');
    });
  }

  function processBatch(direction) {
    if (state.busy || !state.batch.length) return;

    var algo = currentAlgo();
    var seedValue = el.seed.value;
    var rounds = currentRounds();
    var suffix = '-' + algo + '-r' + rounds + (direction === 'decode' ? '-dec' : '-enc');
    var total = state.batch.length;
    var index = 0;

    state.busy = true;
    startBusy();
    refreshButtons();

    function finishAll() {
      state.busy = false;
      finishBusy();
      renderQueue();
      var done = 0;
      for (var k = 0; k < state.batch.length; k++) {
        if (state.batch[k].status === 'done') done++;
      }
      setMeta(
        '批量完成：' + done + ' / ' + total + ' 张成功。' +
          (hasAndroidBridge() ? '点「全部保存到相册」写入相册。' : '点「打包下载 ZIP」导出。')
      );
    }

    function step() {
      if (index >= total) {
        finishAll();
        return;
      }

      var item = state.batch[index];
      var pos = index + 1;
      index++;

      item.status = 'working';
      renderQueue();
      el.progressBar.style.width = Math.round(((pos - 1) / total) * 100) + '%';
      el.progressNote.textContent = '第 ' + pos + ' / ' + total + ' 张：' + item.name;

      decodeToPixels(item.file, BATCH_MAX_PIXELS)
        .then(function (decoded) {
          return processOne(decoded.data, decoded.w, decoded.h, algo, seedValue, rounds, direction).then(
            function (out) {
              return pixelsToPngBlob(out, decoded.w, decoded.h).then(function (blob) {
                item.blob = blob;
                item.w = decoded.w;
                item.h = decoded.h;
                item.bytesKB = Math.round(blob.size / 1024);
                item.outName = item.name.replace(/\.[^.]+$/, '') + suffix + '.png';
                item.status = 'done';
              });
            }
          );
        })
        .catch(function (err) {
          item.status = 'error';
          item.error = err && err.message ? err.message : '未知错误';
        })
        .then(function () {
          renderQueue();
          el.progressBar.style.width = Math.round((pos / total) * 100) + '%';
          setTimeout(step, 0);
        });
    }

    step();
  }

  function saveBatch() {
    var done = [];
    for (var i = 0; i < state.batch.length; i++) {
      if (state.batch[i].status === 'done' && state.batch[i].blob) done.push(state.batch[i]);
    }
    if (!done.length) {
      setMeta('还没有处理结果，请先点「全部混淆」。', true);
      return;
    }
    if (state.busy) return;

    if (hasAndroidBridge()) saveBatchToGallery(done);
    else saveBatchAsZip(done);
  }

  function saveBatchToGallery(items) {
    state.busy = true;
    startBusy();
    refreshButtons();

    var i = 0;
    function step() {
      if (i >= items.length) {
        state.busy = false;
        finishBusy();
        setMeta('已保存 ' + items.length + ' 张到相册：Pictures/pixelshuffle/');
        return;
      }
      var it = items[i];
      el.progressBar.style.width = Math.round((i / items.length) * 100) + '%';
      el.progressNote.textContent = '保存 ' + (i + 1) + ' / ' + items.length + '：' + it.outName;

      saveBlobToGallery(it.blob, it.outName).then(function () {
        i++;
        setTimeout(step, 0);
      });
    }
    step();
  }

  function saveBatchAsZip(items) {
    if (!PSZip) {
      setMeta('ZIP 模块未加载，无法打包。', true);
      return;
    }

    state.busy = true;
    startBusy();
    refreshButtons();

    var entries = [];
    var i = 0;

    function step() {
      if (i >= items.length) {
        var zip = PSZip.createZip(entries);
        var stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        downloadBlob(zip, 'pixelshuffle-' + stamp + '.zip');
        state.busy = false;
        finishBusy();
        setMeta('已打包 ' + items.length + ' 张为 ZIP（store 模式，PNG 原样存放）。');
        return;
      }

      var it = items[i];
      el.progressBar.style.width = Math.round((i / items.length) * 100) + '%';
      el.progressNote.textContent = '打包 ' + (i + 1) + ' / ' + items.length + '…';

      it.blob
        .arrayBuffer()
        .then(function (buf) {
          entries.push({ name: it.outName, bytes: new Uint8Array(buf) });
        })
        .catch(function () {
          /* 单张读失败就跳过，不影响其余 */
        })
        .then(function () {
          i++;
          setTimeout(step, 0);
        });
    }

    step();
  }

  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 8000);
  }

  el.queueClear.addEventListener('click', clearQueue);

  el.fileInput.addEventListener('change', function () {
    if (el.fileInput.files && el.fileInput.files.length) {
      addFiles(el.fileInput.files);
      el.fileInput.value = '';
    }
  });

  function openPicker() {
    if (!state.busy) el.fileInput.click();
  }

  el.pickBtn.addEventListener('click', openPicker);
  el.dropzone.addEventListener('click', openPicker);
  el.dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openPicker();
    }
  });

  ['dragenter', 'dragover'].forEach(function (type) {
    el.dropzone.addEventListener(type, function (e) {
      e.preventDefault();
      el.dropzone.classList.add('dragover');
    });
  });

  ['dragleave', 'dragend'].forEach(function (type) {
    el.dropzone.addEventListener(type, function () {
      el.dropzone.classList.remove('dragover');
    });
  });

  el.dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    el.dropzone.classList.remove('dragover');
    var files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) addFiles(files);
  });

  /* 页面其他位置也接受拖放，避免浏览器直接打开图片 */
  ['dragover', 'drop'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      if (e.target === el.dropzone) return;
      e.preventDefault();
    });
  });

  /* ---------- 示例图 ---------- */

  function makeSample() {
    var w = 760;
    var h = 500;
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var c = cv.getContext('2d');

    var g = c.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#1e3a8a');
    g.addColorStop(0.45, '#0ea5e9');
    g.addColorStop(1, '#f59e0b');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);

    c.strokeStyle = 'rgba(255,255,255,0.18)';
    c.lineWidth = 1;
    for (var x = 0; x <= w; x += 40) {
      c.beginPath();
      c.moveTo(x + 0.5, 0);
      c.lineTo(x + 0.5, h);
      c.stroke();
    }
    for (var y = 0; y <= h; y += 40) {
      c.beginPath();
      c.moveTo(0, y + 0.5);
      c.lineTo(w, y + 0.5);
      c.stroke();
    }

    var colors = ['#ef4444', '#22c55e', '#eab308', '#a855f7', '#06b6d4', '#f97316'];
    for (var i = 0; i < colors.length; i++) {
      c.fillStyle = colors[i];
      c.fillRect(52 + i * 112, 46, 92, 92);
    }

    c.beginPath();
    c.arc(w / 2, 268, 96, 0, Math.PI * 2);
    c.fillStyle = 'rgba(255,255,255,0.92)';
    c.fill();

    c.beginPath();
    c.arc(w / 2, 268, 64, 0, Math.PI * 2);
    c.fillStyle = '#0f172a';
    c.fill();

    c.beginPath();
    c.moveTo(w / 2 - 34, 268);
    c.lineTo(w / 2 + 34, 268);
    c.moveTo(w / 2, 234);
    c.lineTo(w / 2, 302);
    c.strokeStyle = '#f59e0b';
    c.lineWidth = 5;
    c.stroke();

    c.fillStyle = '#ffffff';
    c.textAlign = 'center';
    c.font = '600 34px system-ui, -apple-system, "Segoe UI", sans-serif';
    c.fillText('PIXEL SHUFFLE', w / 2, 410);
    c.font = '15px ui-monospace, Consolas, monospace';
    c.fillStyle = 'rgba(255,255,255,0.78)';
    c.fillText('SAMPLE 760 × 500', w / 2, 438);

    var img = c.getImageData(0, 0, w, h);
    return { w: w, h: h, data: new Uint32Array(img.data.buffer) };
  }

  el.sampleBtn.addEventListener('click', function () {
    if (state.busy) return;
    try {
      var s = makeSample();
      state.w = s.w;
      state.h = s.h;
      state.original = s.data;
      state.current = s.data.slice();
      state.name = 'sample.png';
      state.lastMs = 0;
      el.tag.textContent = '原图';
      el.tag.classList.remove('is-enc');
      el.downloadBtn.hidden = true;
      render();
      setMeta('已载入内置示例图 760×500。可直接点「混淆」对比效果。');
    } catch (err) {
      setMeta('示例图生成失败：' + (err && err.message ? err.message : '未知错误'), true);
    }
  });

  /* ---------- 下载 / 保存 ---------- */

  function exportName() {
    return state.name.replace(/\.[^.]+$/, '') + '-' + (state.opTag || 'shuffle') + '.png';
  }

  function hasAndroidBridge() {
    return !!(window.PSAndroid && typeof window.PSAndroid.beginSave === 'function');
  }

  /*
   * WebView 不处理 <a download> 与 blob: URL，点下载毫无反应。
   * 这里把 PNG 转 base64 分段交给原生侧写入系统相册。
   */
  function saveBlobToGallery(blob, name) {
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onerror = function () {
        resolve('error:read');
      };
      reader.onload = function () {
        try {
          var raw = String(reader.result || '');
          var b64 = raw.substring(raw.indexOf(',') + 1);
          var CHUNK = 262144; /* 4 的倍数，保证每段可独立 base64 解码 */
          window.PSAndroid.beginSave(name);
          for (var i = 0; i < b64.length; i += CHUNK) {
            window.PSAndroid.appendChunk(b64.substring(i, i + CHUNK));
          }
          resolve(String(window.PSAndroid.endSave() || ''));
        } catch (err) {
          resolve('error:' + (err && err.message ? err.message : 'unknown'));
        }
      };
      reader.readAsDataURL(blob);
    });
  }

  function reportSaveResult(res, name) {
    if (res.indexOf('ok:') === 0) {
      setMeta('已保存到相册：Pictures/pixelshuffle/' + name);
    } else if (res === 'need_permission') {
      setMeta('需要存储权限：请在系统弹窗中允许，然后再点一次保存。', true);
    } else {
      setMeta('保存失败：' + res, true);
    }
  }

  el.downloadBtn.addEventListener('click', function (e) {
    e.preventDefault();

    if (state.mode === 'batch') {
      saveBatch();
      return;
    }

    if (!state.current) return;
    var name = exportName();

    el.canvas.toBlob(function (blob) {
      if (!blob) {
        setMeta('导出失败：浏览器未返回图像数据', true);
        return;
      }

      if (hasAndroidBridge()) {
        saveBlobToGallery(blob, name).then(function (res) {
          reportSaveResult(res, name);
        });
        return;
      }

      downloadBlob(blob, name);
    }, 'image/png');
  });

  /* 底部外链：WebView 内不放行外部导航，改由系统浏览器打开 */
  var repoLink = document.getElementById('repoLink');
  if (repoLink && hasAndroidBridge() && window.PSAndroid.openExternal) {
    repoLink.addEventListener('click', function (e) {
      e.preventDefault();
      window.PSAndroid.openExternal(repoLink.href);
    });
  }

  updateActionLabels();
  refreshButtons();
})();
