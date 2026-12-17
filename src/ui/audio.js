/* 《山庄有狼》声音：全部用 WebAudio 现场合成，不加载任何音频文件，运行时不联网、不调用任何付费接口。
 *
 * 三路声音，各自可以单独开关和调音量，偏好记在 localStorage 里，新开页面仍然有效：
 *   配乐   music  原创氛围配乐：柔和铺底 + 稀疏的低音键盘。和弦随机进行，不循环短旋律，没有持续的低频嗡鸣
 *   环境声 amb    雨声（白天轻、夜晚稍重，高频压得很低）+ 雷声（起音慢、音量低、间隔长）
 *   提示音 sfx    夜铃 / 白天铃、点击、有人开口、投票、出局、胜负
 * 顶栏的「声音」按钮仍然是一键总静音（记在 shanzhuang.muted）。
 *
 * 浏览器要求先有用户手势才能出声，所以第一次点击/按键时调用 unlock()。
 * 第一次出声有渐入：总音量从 0 慢慢升到 VOL，雨声自己也从 0 升起来，不会在点开页面时突然响一下。
 *
 * 所有发声函数都写成"给定一个 AudioContext 和输出节点"的形式，
 * 这样测试里可以用 OfflineAudioContext 离线渲染一段，量响度、导出样音。
 * 地址栏加 ?noaudio=1 时永远不创建真实的音频上下文（测试和排错用），离线渲染照常可用。 */
(function (root) {
  'use strict';
  var SZ = root.SZ = root.SZ || {};

  var KEY_MUTE = 'shanzhuang.muted';                 // 顶栏一键静音（旧键，沿用）
  var KEY_PREFS = 'shanzhuang.audio.v2';             // 三路开关与音量
  var VOL = 0.8;                                     // 总音量
  var FADE_IN = 2.5;                                 // 第一次出声的渐入时长（秒）
  var RAIN_FADE = 3;                                 // 雨声自己的渐入时长（秒）
  var TRIM = { music: 0.78, amb: 0.2, sfx: 1 };      // 各路校准增益：让默认音量落在"偏轻"的位置
  var BUS_NAMES = ['music', 'amb', 'sfx'];
  var DEFAULT_PREFS = { music: { on: true, vol: 0.5 }, amb: { on: true, vol: 0.6 }, sfx: { on: true, vol: 0.7 } };
  var RAIN_DAY = 0.5, RAIN_NIGHT = 0.66;             // 雨声：白天轻一点，夜晚稍重一点（都比配乐低）

  var search = (root.location && root.location.search) || '';
  var NO_AUDIO = /[?&]noaudio=1(&|$)/.test(search);

  var ctx = null, live = null, rain = null, music = null, musicTimer = 0, night = false;
  var rainReadyAt = 0;
  var muted = false, prefs = clonePrefs(DEFAULT_PREFS), onChange = null;

  /* ---------- 偏好 ---------- */
  function clonePrefs(p) { return JSON.parse(JSON.stringify(p)); }
  function clamp01(x) { x = Number(x); return isFinite(x) ? Math.min(1, Math.max(0, x)) : null; }
  function normalizePrefs(o) {
    var p = clonePrefs(DEFAULT_PREFS);
    BUS_NAMES.forEach(function (n) {
      if (!o || !o[n]) return;
      if (typeof o[n].on === 'boolean') p[n].on = o[n].on;
      var v = clamp01(o[n].vol);
      if (v != null) p[n].vol = v;
    });
    return p;
  }
  function loadPrefs() {
    try { prefs = normalizePrefs(JSON.parse(root.localStorage.getItem(KEY_PREFS) || 'null')); } catch (e) { prefs = clonePrefs(DEFAULT_PREFS); }
    try { muted = root.localStorage.getItem(KEY_MUTE) === '1'; } catch (e2) { muted = false; }
  }
  function savePrefs() { try { root.localStorage.setItem(KEY_PREFS, JSON.stringify(prefs)); } catch (e) { /* 无痕模式等：存不了就算了 */ } }
  function saveMute() { try { root.localStorage.setItem(KEY_MUTE, muted ? '1' : '0'); } catch (e) { /* 同上 */ } }
  function busLevel(n, p) { var b = (p || prefs)[n]; return b.on ? b.vol * TRIM[n] : 0; }
  function notify() { if (typeof onChange === 'function') { try { onChange(); } catch (e) { /* 界面更新出错不影响声音 */ } } }
  loadPrefs();

  /* ---------- 小工具 ---------- */
  function rng(seed) {                                // mulberry32：同一个种子得到同一段声音
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function filt(ac, type, f, q) {
    var b = ac.createBiquadFilter();
    b.type = type; b.frequency.value = f; b.Q.value = q;
    return b;
  }
  function panner(ac, pan) {
    if (!ac.createStereoPanner) return ac.createGain();   // 老浏览器：没有声像，就居中
    var p = ac.createStereoPanner();
    p.pan.value = pan;
    return p;
  }

  /* 一段可以无缝循环的噪声。kind: brown（棕噪声，雨声与雷声）| pink（粉噪声，雨声的"沙沙"层）| white（白噪声） */
  function noiseBuffer(ac, seconds, kind, rnd) {
    var sr = ac.sampleRate, n = Math.floor(sr * seconds), m = Math.floor(sr * 0.4);
    var g = new Float32Array(n + m), i, w;
    if (kind === 'brown') {
      var last = 0;
      for (i = 0; i < n + m; i++) { w = rnd() * 2 - 1; last = (last + 0.02 * w) / 1.02; g[i] = last * 3.5; }
    } else if (kind === 'pink') {
      var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (i = 0; i < n + m; i++) {
        w = rnd() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
        g[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      }
    } else {
      for (i = 0; i < n + m; i++) g[i] = rnd() * 2 - 1;
    }
    var buf = ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
    for (i = 0; i < n; i++) {
      if (i < n - m) d[i] = g[i + m];
      else {                                   // 结尾与开头交叉淡化，循环处不会有"咔"的一声
        var t = (i - (n - m)) / m;
        d[i] = g[i + m] * (1 - t) + g[i + m - n] * t;
      }
    }
    return buf;
  }

  /* 一个带起音和衰减的音。o: { f, f2, type, vol, at, dur, attack } */
  function tone(ac, dest, o) {
    var t0 = o.at, attack = o.attack || 0.012;
    var osc = ac.createOscillator(), g = ac.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t0);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t0 + attack + o.dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(o.vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + o.dur);
    osc.connect(g); g.connect(dest);
    osc.start(t0); osc.stop(t0 + attack + o.dur + 0.05);
  }

  function burst(ac, dest, t0, dur, cutoff, vol, rnd) {      // 一小段低通噪声
    var src = ac.createBufferSource();
    src.buffer = noiseBuffer(ac, dur + 0.05, 'white', rnd);
    var lp = filt(ac, 'lowpass', cutoff, 0.5);
    var g = ac.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(lp); lp.connect(g); g.connect(dest);
    src.start(t0); src.stop(t0 + dur + 0.05);
  }

  /* 铃：只有三个接近整数倍的泛音、40 毫秒起音、尾巴短，听起来圆润不刺耳 */
  function bell(ac, dest, t0, f, vol, decay) {
    var lp = filt(ac, 'lowpass', 2400, 0.5);
    lp.connect(dest);
    [[1, 1], [2, 0.28], [3, 0.07]].forEach(function (p) {
      tone(ac, lp, { f: f * p[0], vol: vol * p[1], at: t0, dur: decay / p[0], attack: 0.04 });
    });
  }

  /* ---------- 环境声：雨 ---------- */
  function buildRain(ac, dest, isNight, rnd, fadeIn) {
    var g = ac.createGain(), t0 = ac.currentTime;
    var lvl = isNight ? RAIN_NIGHT : RAIN_DAY;
    if (fadeIn) { g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(lvl, t0 + RAIN_FADE); }
    else g.gain.setValueAtTime(lvl, t0);
    g.connect(dest);
    [-0.6, 0.6].forEach(function (pan, k) {                 // 左右各一路互不相关的噪声，声场宽一点、闷一点
      var body = ac.createBufferSource();                   // 主体：棕噪声，只留 180–1700 Hz
      body.buffer = noiseBuffer(ac, 5.2 + k * 0.9, 'brown', rnd); body.loop = true;
      var hp = filt(ac, 'highpass', 180, 0.5), lp = filt(ac, 'lowpass', 1500, 0.5);
      var bg = ac.createGain(); bg.gain.value = 1;
      var air = ac.createBufferSource();                    // 沙沙：粉噪声，900–2600 Hz，很轻
      air.buffer = noiseBuffer(ac, 3.9 + k * 1.1, 'pink', rnd); air.loop = true;
      var hp2 = filt(ac, 'highpass', 900, 0.5), lp2 = filt(ac, 'lowpass', 2100, 0.5);
      var ag = ac.createGain(); ag.gain.value = 0.12;
      var l1 = ac.createOscillator(), l1g = ac.createGain(); // 雨势缓慢起伏，不是一条直线
      l1.frequency.value = 0.06 + k * 0.027; l1g.gain.value = 0.1;
      l1.connect(l1g); l1g.connect(bg.gain);
      var l2 = ac.createOscillator(), l2g = ac.createGain();
      l2.frequency.value = 0.09 + k * 0.041; l2g.gain.value = 0.035;
      l2.connect(l2g); l2g.connect(ag.gain);
      var p = panner(ac, pan);
      body.connect(hp); hp.connect(lp); lp.connect(bg); bg.connect(p);
      air.connect(hp2); hp2.connect(lp2); lp2.connect(ag); ag.connect(p);
      p.connect(g);
      body.start(t0); air.start(t0); l1.start(t0); l2.start(t0);
    });
    return g;
  }

  /* ---------- 环境声：雷（起音慢、音量低、尾巴长） ---------- */
  function playThunder(ac, dest, t0, rnd) {
    var dur = 5.4;
    var src = ac.createBufferSource();
    src.buffer = noiseBuffer(ac, dur + 0.2, 'brown', rnd);
    var hp = filt(ac, 'highpass', 32, 0.5);
    var lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.6;
    lp.frequency.setValueAtTime(160, t0);
    lp.frequency.linearRampToValueAtTime(520, t0 + 1);
    lp.frequency.exponentialRampToValueAtTime(80, t0 + dur);
    var g = ac.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.9, t0 + 1);            // 一秒才滚到顶，不会"炸"
    g.gain.linearRampToValueAtTime(0.55, t0 + 1.7);
    g.gain.linearRampToValueAtTime(0.7, t0 + 2.3);          // 滚第二下
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(hp); hp.connect(lp); lp.connect(g); g.connect(dest);
    src.start(t0); src.stop(t0 + dur + 0.2);
  }

  /* ---------- 配乐：柔和铺底 + 稀疏的低音键盘 ---------- */
  /* 调性是 F 大调 / D 小调，和夜铃（F3）、白天铃（C5、G5）同调，不会互相打架。 */
  function hz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  var PALETTE = {
    night: [
      { bass: 38, tones: [57, 60, 64, 65] },                 // Dm9
      { bass: 46, tones: [57, 62, 65] },                     // B♭maj7
      { bass: 43, tones: [58, 62, 65, 69] },                 // Gm9
      { bass: 45, tones: [55, 60, 64] },                     // Am7
      { bass: 41, tones: [57, 60, 64] }                      // Fmaj7
    ],
    day: [
      { bass: 41, tones: [57, 60, 64] },                     // Fmaj7
      { bass: 48, tones: [55, 62, 64] },                     // Cadd9
      { bass: 46, tones: [57, 62, 65] },                     // B♭maj7
      { bass: 50, tones: [57, 60, 65] },                     // Dm7
      { bass: 45, tones: [55, 60, 64] }                      // Am7
    ]
  };

  function newMusic(seed, nightAt) {
    return { rnd: rng(seed == null ? ((Math.random() * 1e9) | 0) : seed), cursor: 0, nextChordAt: 0,
      lastBass: -1, last2Bass: -1, active: [], nightAt: nightAt || null, night: false };
  }
  function isNightAt(st, t) { return st.nightAt ? st.nightAt(t) : st.night; }

  function pickChord(st, pal) {
    var c = [], i;
    for (i = 0; i < pal.length; i++) {
      if (pal[i].bass === st.lastBass) continue;                                  // 不连着重复同一个和弦
      if (pal[i].bass === st.last2Bass && st.lastBass !== st.last2Bass) continue;  // 不走 A-B-A-B
      c.push(i);
    }
    if (!c.length) for (i = 0; i < pal.length; i++) if (pal[i].bass !== st.lastBass) c.push(i);
    return c[Math.floor(st.rnd() * c.length) % c.length];
  }

  /* 低音键盘的一下：35 毫秒起音，音头稍亮、随后暗下去，尾巴长但不轰 */
  function keyNote(ac, dest, t0, midi, vol) {
    var f = hz(midi), out = ac.createGain();
    out.gain.value = 0.16 * vol;
    var lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.5;
    lp.frequency.setValueAtTime(1200, t0);
    lp.frequency.exponentialRampToValueAtTime(380, t0 + 2.4);
    lp.connect(out); out.connect(dest);
    [[1, 1], [2, 0.3], [3, 0.09]].forEach(function (p) {
      var o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = f * p[0];
      var g = ac.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(p[1], t0 + 0.035);
      g.gain.exponentialRampToValueAtTime(p[1] * 0.3, t0 + 1.1);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 4.4);
      o.connect(g); g.connect(lp);
      o.start(t0); o.stop(t0 + 4.5);
    });
  }

  /* 这个和弦里低音键盘弹哪几下：稀疏、随机，不成旋律 */
  function bassNotes(st, chord, t0, dur) {
    var out = [], r = st.rnd, roll = r(), t, i;
    if (roll < 0.12) return out;                            // 偶尔整个和弦只留铺底
    t = t0 + 0.5 + r() * 0.9;
    out.push({ t: t, midi: chord.bass, vol: 1 });
    var more = roll < 0.45 ? 1 : (roll < 0.85 ? 2 : 3);
    for (i = 0; i < more; i++) {
      t += 2.6 + r() * 3.4;
      if (t > t0 + dur - 2.5) break;
      var pick = r();
      out.push({ t: t, midi: pick < 0.5 ? chord.bass : (pick < 0.78 ? chord.bass + 7 : chord.bass + 12), vol: 0.72 - i * 0.08 });
    }
    if (r() < 0.3) out.push({ t: t0 + 4 + r() * (dur - 7), midi: chord.tones[Math.floor(r() * chord.tones.length) % chord.tones.length] + 12, vol: 0.34 });
    return out;
  }

  function playChord(ac, dest, st, t0, chord, dur) {
    var grp = ac.createGain(), kill = ac.createGain(), lp = filt(ac, 'lowpass', 880, 0.4);
    grp.gain.setValueAtTime(0, t0);
    grp.gain.linearRampToValueAtTime(1, t0 + 3.2);           // 铺底慢慢升起来
    grp.gain.setValueAtTime(1, t0 + dur);
    grp.gain.linearRampToValueAtTime(0, t0 + dur + 3.6);     // 再慢慢收掉
    lp.connect(grp); grp.connect(kill); kill.connect(dest);
    chord.tones.forEach(function (m, i) {
      [-4, 5].forEach(function (cents, k) {                 // 每个音两支略微失谐的正弦，厚一点、不发死
        var o = ac.createOscillator(); o.type = 'sine';
        o.frequency.value = hz(m) * Math.pow(2, cents / 1200);
        var g = ac.createGain(), v = 0.05 * (1 - i * 0.12);
        g.gain.setValueAtTime(v, t0);
        var lfo = ac.createOscillator(), lg = ac.createGain(); // 各自慢慢起伏一点
        lfo.frequency.value = 0.05 + st.rnd() * 0.08; lg.gain.value = v * 0.22;
        lfo.connect(lg); lg.connect(g.gain);
        var p = panner(ac, (i % 2 ? 0.35 : -0.35) * (k ? 1 : -1));
        o.connect(g); g.connect(p); p.connect(lp);
        var end = t0 + dur + 3.8;
        o.start(t0); o.stop(end); lfo.start(t0); lfo.stop(end);
      });
    });
    bassNotes(st, chord, t0, dur).forEach(function (n) { keyNote(ac, kill, n.t, n.midi, n.vol); });
    st.active.push({ kill: kill, endAt: t0 + dur + 3.8 });
  }

  /* 把 [cursor, horizon) 之间该开始的和弦排进时间线。落后了（标签页被挂起等）就把还在响的收掉、从现在重新排。 */
  function musicSchedule(ac, dest, st, now, horizon) {
    if (st.cursor < now) {
      st.active.forEach(function (a) {
        if (a.endAt > now) { a.kill.gain.setValueAtTime(1, now); a.kill.gain.linearRampToValueAtTime(0, now + 0.9); }
      });
      st.cursor = now + 0.05;
      if (st.nextChordAt < now + 1.2) st.nextChordAt = now + 1.2;
    }
    if (st.nextChordAt < st.cursor) st.nextChordAt = st.cursor;
    while (st.nextChordAt < horizon) {
      var start = st.nextChordAt, pal = PALETTE[isNightAt(st, start) ? 'night' : 'day'];
      var idx = pickChord(st, pal), chord = pal[idx], dur = 11 + st.rnd() * 6;   // 每个和弦持续 11–17 秒
      playChord(ac, dest, st, start, chord, dur);
      st.last2Bass = st.lastBass; st.lastBass = chord.bass;
      st.nextChordAt = start + dur - 1;                     // 下一个提前 1 秒进来，和上一个的收尾交叠
    }
    st.cursor = horizon;
    st.active = st.active.filter(function (a) { return a.endAt > horizon; });
  }

  /* ---------- 提示音 ---------- */
  var SFX = {
    click: function (ac, d, t) {
      tone(ac, d, { f: 1180, type: 'triangle', vol: 0.055, at: t, dur: 0.045, attack: 0.004 });
    },
    blip: function (ac, d, t) {                        // 有人开口
      tone(ac, d, { f: 587.33, vol: 0.055, at: t, dur: 0.11, attack: 0.008 });
      tone(ac, d, { f: 783.99, vol: 0.046, at: t + 0.09, dur: 0.15, attack: 0.008 });
    },
    vote: function (ac, d, t) {
      tone(ac, d, { f: 392, type: 'triangle', vol: 0.075, at: t, dur: 0.13, attack: 0.006 });
      tone(ac, d, { f: 523.25, type: 'triangle', vol: 0.065, at: t + 0.1, dur: 0.17, attack: 0.006 });
    },
    death: function (ac, d, t, rnd) {                  // 有人出局
      tone(ac, d, { f: 130.81, f2: 49, vol: 0.2, at: t, dur: 0.9, attack: 0.02 });
      burst(ac, d, t, 0.22, 380, 0.07, rnd);
    },
    nightBell: function (ac, d, t) { bell(ac, d, t, 174.61, 0.17, 1.3); },
    dayBell: function (ac, d, t) {
      bell(ac, d, t, 523.25, 0.12, 0.8);
      bell(ac, d, t + 0.2, 783.99, 0.085, 0.7);
    },
    win: function (ac, d, t) {
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) {
        tone(ac, d, { f: f, vol: 0.085, at: t + i * 0.14, dur: 0.55, attack: 0.012 });
        tone(ac, d, { f: f * 2, type: 'triangle', vol: 0.02, at: t + i * 0.14, dur: 0.35, attack: 0.012 });
      });
    },
    lose: function (ac, d, t) {
      [440, 349.23, 293.66, 220].forEach(function (f, i) {
        tone(ac, d, { f: f, vol: 0.085, at: t + i * 0.22, dur: 0.7, attack: 0.015 });
      });
    }
  };

  /* ---------- 三路 + 总音量 ---------- */
  function buildGraph(ac, o) {
    var master = ac.createGain(), t0 = ac.currentTime, target = o.muted ? 0 : VOL;
    if (o.fadeIn) { master.gain.setValueAtTime(0, t0); master.gain.linearRampToValueAtTime(target, t0 + FADE_IN); }
    else master.gain.setValueAtTime(target, t0);
    master.connect(ac.destination);
    var bus = {};
    BUS_NAMES.forEach(function (n) {
      var g = ac.createGain();
      g.gain.setValueAtTime(busLevel(n, o.prefs), t0);
      g.connect(master);
      bus[n] = g;
    });
    return { master: master, bus: bus, t0: t0, readyAt: t0 + (o.fadeIn ? FADE_IN : 0), fadeTarget: target };
  }

  /* 把总音量拉到 target。渐入还没走完时先停掉渐入、从当前值接着走 ——
   * 否则一键静音会被排到渐入结束的那一刻，结果是先涨到满音量再静音。 */
  function rampMaster(g, t, target, tc) {
    var p = g.master.gain;
    if (t < g.readyAt) {
      if (target >= g.fadeTarget) return;                  // 渐入本来就会走到这个值，不用动
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);  // 停在当前值，后面的渐入不要了
      else { p.cancelScheduledValues(t); p.setValueAtTime(g.fadeTarget * Math.max(0, Math.min(1, (t - g.t0) / FADE_IN)), t); }
      g.readyAt = 0;                                       // 渐入已经打断，之后按普通音量变化处理
    }
    p.setTargetAtTime(target, t, tc);
  }

  function ensure() {
    if (ctx) return true;
    if (NO_AUDIO || muted) return false;                // 静音时不创建音频上下文：既不出声也省电
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return false;
    try { ctx = new AC(); } catch (e) { ctx = null; return false; }
    live = buildGraph(ctx, { prefs: prefs, muted: false, fadeIn: true });
    return true;
  }

  function pumpMusic() {
    if (!ctx || !music || !prefs.music.on) return;
    try { musicSchedule(ctx, live.bus.music, music, ctx.currentTime, ctx.currentTime + 6); } catch (e) { /* 配乐出错不影响游戏 */ }
  }

  function startBeds() {
    if (!ctx || rain) return;
    try {
      rain = buildRain(ctx, live.bus.amb, night, Math.random, true);
      rainReadyAt = ctx.currentTime + RAIN_FADE;
      music = newMusic(null, null);
      music.night = night;
      pumpMusic();
      musicTimer = setInterval(pumpMusic, 1500);
    } catch (e) { rain = null; }
  }

  function play(name) {
    if (!ctx || muted || !SFX[name]) return;
    try { SFX[name](ctx, live.bus.sfx, ctx.currentTime + 0.01, Math.random); } catch (e) { /* 声音出错不影响游戏 */ }
  }

  /* ---------- 离线渲染（测试与样音用） ---------- */
  function pack(buf) {
    var ch = buf.numberOfChannels, n = buf.length, out = new Int16Array(n * ch), sum = 0, peak = 0, i, j;
    for (i = 0; i < n; i++) {
      for (j = 0; j < ch; j++) {
        var v = buf.getChannelData(j)[i], a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        sum += v * v;
        out[i * ch + j] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      }
    }
    var u8 = new Uint8Array(out.buffer), s = '', CH = 0x8000;
    for (i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return { sampleRate: buf.sampleRate, channels: ch, seconds: n / buf.sampleRate, pcm16: root.btoa(s),
      rms: Math.sqrt(sum / (n * ch)), peak: peak };
  }

  /* spec: { seconds, seed, channels, prefs, mute, fadeIn, amb, music, night: [[秒, 是否夜晚]…], events: [{ t, kind }],
   *         muteAt: [[秒, 是否静音]…]（按时间表开关总音量，和一键静音走同一个 rampMaster） } */
  function renderScene(spec) {
    var OC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!OC) return Promise.resolve(null);
    spec = spec || {};
    var sr = spec.sampleRate || 44100, seconds = spec.seconds || 4;
    var ac = new OC(spec.channels || 2, Math.floor(sr * seconds), sr);
    var p = spec.prefs ? normalizePrefs(spec.prefs) : clonePrefs(DEFAULT_PREFS);
    var g = buildGraph(ac, { prefs: p, muted: !!spec.mute, fadeIn: !!spec.fadeIn });
    var seed = spec.seed == null ? 20260118 : spec.seed, rnd = rng(seed);
    var nightAt = spec.night || [];
    function isNight(t) { var v = false; for (var i = 0; i < nightAt.length; i++) if (nightAt[i][0] <= t) v = !!nightAt[i][1]; return v; }
    if (spec.amb !== false) {
      var r = buildRain(ac, g.bus.amb, isNight(0), rnd, !!spec.fadeIn);
      nightAt.forEach(function (x) { if (x[0] > 0) r.gain.setTargetAtTime(x[1] ? RAIN_NIGHT : RAIN_DAY, x[0], 1.2); });
    }
    if (spec.music !== false) musicSchedule(ac, g.bus.music, newMusic(seed + 1, isNight), 0, seconds);
    (spec.muteAt || []).forEach(function (x) { rampMaster(g, x[0], x[1] ? 0 : VOL, x[1] ? 0.04 : 0.25); });
    (spec.events || []).forEach(function (e) {
      if (e.kind === 'thunder') playThunder(ac, g.bus.amb, e.t, rnd);
      else if (SFX[e.kind]) SFX[e.kind](ac, g.bus.sfx, e.t, rnd);
    });
    return ac.startRendering().then(pack);
  }

  SZ.audio = {
    unlock: function () {
      if (!ensure()) return false;
      if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) { /* 忽略 */ } }
      startBeds();
      return true;
    },
    noLive: NO_AUDIO,
    isMuted: function () { return muted; },
    setMuted: function (m) {
      muted = !!m;
      saveMute();
      if (!muted && !ctx && ensure()) {                 // 之前是静音着打开的：取消静音时补上雨声和配乐
        if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) { /* 忽略 */ } }
        startBeds();
      }
      if (ctx) rampMaster(live, ctx.currentTime, muted ? 0 : VOL, muted ? 0.04 : 0.25);
      notify();
    },
    toggle: function () { this.setMuted(!muted); return muted; },

    getPrefs: function () { return clonePrefs(prefs); },
    setBus: function (name, o) {
      if (BUS_NAMES.indexOf(name) < 0 || !o) return false;
      var b = prefs[name];
      if (typeof o.on === 'boolean') b.on = o.on;
      if (o.vol != null) { var v = clamp01(o.vol); if (v != null) b.vol = v; }
      savePrefs();
      if (ctx) live.bus[name].gain.setTargetAtTime(busLevel(name), ctx.currentTime, 0.06);
      if (name === 'music' && b.on) pumpMusic();
      notify();
      return true;
    },
    resetPrefs: function () {
      prefs = clonePrefs(DEFAULT_PREFS);
      savePrefs();
      if (ctx) BUS_NAMES.forEach(function (n) { live.bus[n].gain.setTargetAtTime(busLevel(n), ctx.currentTime, 0.06); });
      pumpMusic();
      notify();
    },
    set onChange(fn) { onChange = fn; },
    get onChange() { return onChange; },

    setNight: function (on) {
      night = !!on;
      if (music) music.night = night;
      if (ctx && rain) rain.gain.setTargetAtTime(night ? RAIN_NIGHT : RAIN_DAY, Math.max(ctx.currentTime, rainReadyAt), 1.2);
    },
    thunder: function () {
      if (!ctx || muted) return;
      try { playThunder(ctx, live.bus.amb, ctx.currentTime + 0.35, Math.random); } catch (e) { /* 忽略 */ }   // 闪电之后半秒才听到雷
    },
    click: function () { play('click'); },
    blip: function () { play('blip'); },
    vote: function () { play('vote'); },
    death: function () { play('death'); },
    nightBell: function () { play('nightBell'); },
    dayBell: function () { play('dayBell'); },
    win: function () { play('win'); },
    lose: function () { play('lose'); },

    /* 测试用：离线渲染。kind: rain-day | rain-night | thunder | music | 各提示音名 */
    offline: function (kind, seconds) {
      var spec = { seconds: seconds || 3, seed: 4242, amb: false, music: false, events: [] };
      if (kind === 'rain-day') { spec.amb = true; spec.night = [[0, false]]; }
      else if (kind === 'rain-night') { spec.amb = true; spec.night = [[0, true]]; }
      else if (kind === 'music') spec.music = true;
      else if (kind === 'thunder') spec.events = [{ t: 0.05, kind: 'thunder' }];
      else if (SFX[kind]) spec.events = [{ t: 0.05, kind: kind }];
      else return Promise.resolve(null);
      return renderScene(spec).then(function (r) { return r && { kind: kind, seconds: r.seconds, rms: r.rms, peak: r.peak }; });
    },
    renderScene: renderScene,
    _music: { newMusic: newMusic, schedule: musicSchedule }      // 测试用：单独排一段配乐
  };
}(typeof self !== 'undefined' ? self : this));
