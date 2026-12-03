/*!
 * pixelshuffle — 界面与流程编排
 * 图片读取、降采样、渲染均在本页完成；置换与像素搬运交给 Worker。
 */
(function () {
  'use strict';

  var FQ = window.FQ;
  var MAX_ROUNDS = 5;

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
    themeToggle: document.getElementById('themeToggle')
  };

  var state = {
    w: 0,
    h: 0,
    original: null,
    current: null,
    name: 'image',
    busy: false,
    lastMs: 0,
    pending: null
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
    var has = !!state.current;
    el.encodeBtn.disabled = !has || state.busy;
    el.decodeBtn.disabled = !has || state.busy;
    el.restoreBtn.disabled = !has || state.busy;
    el.pickBtn.disabled = state.busy;
    el.sampleBtn.disabled = state.busy;
    el.algo.disabled = state.busy;
    el.seed.disabled = state.busy;
    el.rounds.disabled = state.busy;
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
    if (!msg) return;

    if (msg.type === 'progress') {
      el.progressBar.style.width = (msg.pct || 0) + '%';
      if (msg.note) el.progressNote.textContent = msg.note + (msg.pct ? ' ' + msg.pct + '%' : '…');
      return;
    }

    if (msg.type === 'error') {
      state.pending = null;
      finishBusy();
      setMeta('失败：' + msg.message, true);
      return;
    }

    if (msg.type === 'done') {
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
    processImage('encode');
  });

  el.decodeBtn.addEventListener('click', function () {
    processImage('decode');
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

  el.fileInput.addEventListener('change', function () {
    if (el.fileInput.files && el.fileInput.files[0]) {
      handleFile(el.fileInput.files[0]);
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
    if (files && files.length) handleFile(files[0]);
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
  function saveViaAndroid(blob, name) {
    var reader = new FileReader();
    reader.onerror = function () {
      setMeta('读取图像数据失败，请重试。', true);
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
        var res = String(window.PSAndroid.endSave() || '');
        if (res.indexOf('ok:') === 0) {
          setMeta('已保存到相册：Pictures/pixelshuffle/' + name);
        } else if (res === 'need_permission') {
          setMeta('需要存储权限：请在系统弹窗中允许，然后再点一次保存。', true);
        } else {
          setMeta('保存失败：' + res, true);
        }
      } catch (err) {
        setMeta('保存失败：' + (err && err.message ? err.message : '未知错误'), true);
      }
    };
    reader.readAsDataURL(blob);
  }

  el.downloadBtn.addEventListener('click', function (e) {
    if (!state.current) return;
    e.preventDefault();
    var name = exportName();

    el.canvas.toBlob(function (blob) {
      if (!blob) {
        setMeta('导出失败：浏览器未返回图像数据', true);
        return;
      }

      if (hasAndroidBridge()) {
        saveViaAndroid(blob, name);
        return;
      }

      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 4000);
    }, 'image/png');
  });

  if (hasAndroidBridge()) {
    el.downloadBtn.textContent = '保存到相册';
  }

  refreshButtons();
})();
