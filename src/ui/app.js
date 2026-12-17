/* 《山庄有狼》界面控制器：把规则引擎（src/core）、电脑玩家（src/ai）、3D 场景（scene.js）和声音（audio.js）接到页面上。
 *
 * 规则状态只存在引擎里；这里只负责"显示"和"把真人的操作交给引擎"。
 * 真人和电脑的发言都作为文字进入同一条公开记录，电脑只读它自己那份视图（见 src/core/view.js）。
 *
 * 调试参数（都可选）：?seed=  ?role=wolf|seer|witch|hunter|villager  ?seat=1..7
 *   ?speed=fast|normal|slow  ?fast=1  ?auto=1（真人座位由电脑代打）  ?autostart=1  ?mute=1  ?low=1
 * 自动化接口：window.__sz（见文件末尾）。 */
(function () {
  'use strict';

  var SZ = window.SZ;
  var engine = SZ.engine, runnerMod = SZ.runner, ai = SZ.ai, rulesMod = SZ.rules, audio = SZ.audio;
  var PHASE = engine.PHASE;
  var ROLE_NAME = rulesMod.ROLE_NAME, SEAT_NAMES = rulesMod.SEAT_NAMES, CAUSE_NAME = rulesMod.CAUSE_NAME;

  var ROLE_TIP = {
    wolf: '每晚和队友一起袭击一名玩家。白天可以伪装成好人，误导大家的投票。',
    seer: '每晚查验一名玩家是狼人还是好人。白天把结果报出来，帮好人找出狼人。',
    witch: '你有一瓶解药和一瓶毒药，每晚最多用一瓶。解药能救回当晚被袭击的人，毒药能直接毒杀一人。',
    hunter: '你出局时（被放逐或被狼人袭击）可以开枪带走一名玩家；被毒药毒杀时不能开枪。',
    villager: '你没有技能。白天认真听发言、找出矛盾，用投票放逐狼人。'
  };

  // ---------- 小工具 ----------
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;          // 一律用 textContent：玩家输入的文字不会被当成 HTML
    return e;
  }
  function parseQuery(s) {
    var out = {};
    s.replace(/^\?/, '').split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      var k = decodeURIComponent(i < 0 ? kv : kv.slice(0, i));
      out[k] = i < 0 ? '1' : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
    });
    return out;
  }
  function seatLabel(s) { return s + ' 号 ' + SEAT_NAMES[s - 1]; }

  var Q = parseQuery(location.search);

  /* 节奏（毫秒）：pre = 镜头转过去到开口的停顿；read = 一条发言停留多久；act = 电脑行动间隔；auto = 自动结算间隔 */
  var SPEEDS = {
    fast: { pre: 40, read: 90, readMax: 160, perChar: 0, act: 30, auto: 20, banner: 500, focus: 250 },
    normal: { pre: 700, read: 900, readMax: 4200, perChar: 90, act: 800, auto: 650, banner: 2000, focus: 2200 },
    slow: { pre: 1100, read: 1500, readMax: 7000, perChar: 150, act: 1300, auto: 1000, banner: 2600, focus: 3200 }
  };

  // ---------- 页面元素 ----------
  var viewEl = $('view'), canvas = $('stage'), labelsEl = $('labels'), logEl = $('log'), topbar = $('topbar');
  var paneAct = $('pane-act'), paneAsk = $('pane-ask'), tabAct = $('tab-act'), tabAsk = $('tab-ask'), askCount = $('ask-count');
  var phaseEl = $('phase'), myroleEl = $('myrole');
  var bannerEl = $('banner'), toastEl = $('toast'), modalEl = $('modal'), modalBody = $('modal-body'), modalFoot = $('modal-foot');
  var startEl = $('start'), startFatal = $('start-fatal');
  var btnStart = $('btn-start'), btnRules = $('btn-rules'), btnFast = $('btn-fast'), btnSound = $('btn-sound'), btnRestart = $('btn-restart');
  var btnSoundSet = $('btn-sound-set'), soundPanel = $('sound-panel'), spReset = $('sp-reset');

  var finePointer = !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
  /* 窄屏（手机竖屏、矮横屏）用更紧凑的操作区：短标签、输入框和发送按钮同一行 */
  var NARROW_MQ = '(max-width: 820px), (orientation: portrait) and (max-width: 1024px), (max-height: 480px) and (orientation: landscape)';
  function isNarrow() { return !!(window.matchMedia && window.matchMedia(NARROW_MQ).matches); }

  // ---------- 3D 场景（没有 WebGL 也能玩：退化成文字模式） ----------
  var scene = null;
  if (Q.noscene !== '1') {
    try { scene = SZ.scene.create(canvas, { lowSpec: Q.low === '1' }); } catch (e) { scene = null; if (window.console) console.error(e); }
  }
  if (scene) {
    scene.onPick = function (seat) { pick(seat); };
    scene.onThunder = function () { audio.thunder(); };
    scene.onContext = function (restored) { toast(restored ? '画面已恢复。' : '画面暂时丢失，正在恢复…'); };
    scene.start();
  } else {
    labelsEl.className = 'flat';
    startFatal.hidden = false;
    startFatal.textContent = '这台设备无法启用 3D 画面（WebGL 不可用），将以文字模式进行。';
  }

  // ---------- 状态 ----------
  var G = null;              // 当前这一局
  var errs = [];             // 运行期错误（自动化测试会检查它）
  var tags = [];             // 七个座位标签
  var tagSize = [];
  var tagsDirty = true, topSafe = 60;
  var currentTab = 'act';
  var toastTimer = 0, bannerTimer = 0;

  window.addEventListener('error', function (ev) { errs.push(String(ev.message || ev)); });

  function myRole() { return G.state.players[G.humanSeat - 1].role; }
  function isNightPhase(p) {
    return p === PHASE.NIGHT_WOLF || p === PHASE.NIGHT_SEER || p === PHASE.NIGHT_WITCH || p === PHASE.NIGHT_RESOLVE;
  }

  // ---------- 开局 / 重开 ----------
  function start(opts) {
    opts = opts || {};
    var prev = G;
    G = null;
    stopTimer();
    hideBanner(); hideToast(); closeModal();

    var auto = opts.auto != null ? !!opts.auto : (prev ? prev.auto : Q.auto === '1');
    var speedName = opts.speed || (prev ? prev.speedName : Q.speed) || 'normal';
    if (!SPEEDS[speedName]) speedName = 'normal';
    var fast = opts.fast != null ? !!opts.fast : (prev ? prev.fastForward : Q.fast === '1');
    var seat = opts.seat != null ? +opts.seat : (Q.seat ? +Q.seat : 1 + Math.floor(Math.random() * 7));
    if (!(seat >= 1 && seat <= 7)) seat = 1 + Math.floor(Math.random() * 7);
    var seed = opts.seed != null ? opts.seed : (Q.seed != null ? Q.seed : null);
    var role = opts.role || Q.role || null;

    var state;
    try {
      state = engine.createGame({ seed: seed, rules: {}, humanSeat: seat, forceRole: role });
    } catch (e) {
      startEl.hidden = false;
      startFatal.hidden = false;
      startFatal.textContent = '无法开始：' + (e && e.message || e);
      return null;
    }
    var controllers = {};
    for (var i = 1; i <= 7; i++) controllers[i] = (i === seat && !auto) ? 'human' : 'ai';

    G = {
      state: state,
      runner: runnerMod.createRunner({ state: state, ai: ai, controllers: controllers }),
      humanSeat: seat, auto: auto, speedName: speedName, speed: SPEEDS[speedName], fastForward: fast,
      started: false, over: false,
      logIdx: 0, privIdx: 0,            // 已经渲染到第几条记录
      prompt: null, selected: null, witch: null, hints: [], ta: null,
      askTarget: null, askDraft: '', draft: '',
      speaker: null, preRolled: null,
      timer: 0, voteTimer: 0, votes: null,
      focusQueue: [], focusBusy: false
    };

    logEl.textContent = '';
    paneAct.textContent = '';
    paneAsk.textContent = '';
    setTab('act');
    buildTags();
    if (scene) {
      scene.setHumanSeat(seat);
      for (i = 1; i <= 7; i++) scene.setSeat(i, { alive: true, ally: false, role: null });
      scene.setSpeaker(null); scene.setFocus(null); scene.setOrbit(false);
      scene.setSelectable([]); scene.setVoted(null);
    }
    updateFastBtn();
    sync();
    renderWait();
    renderAsk();
    startEl.hidden = true;
    if (auto || opts.noIntro) begin();
    else showRoleCard();
    return G;
  }

  function begin() {
    if (!G || G.started) return;
    G.started = true;
    tick();
  }

  function restart() { start({}); }

  // ---------- 主循环 ----------
  function stopTimer() { if (G && G.timer) { clearTimeout(G.timer); G.timer = 0; } }
  function schedule(ms) {
    stopTimer();
    if (!G) return;
    if (G.fastForward) ms = Math.min(ms, 12);
    G.timer = setTimeout(tick, ms);
  }

  function tick() {
    stopTimer();
    if (!G || G.over || !G.started) return;
    var n;
    try { n = G.runner.next(); } catch (e) { fail(e); return; }
    if (n.kind === 'done') { finish(); return; }
    if (n.kind === 'error') { fail(new Error(n.message)); return; }

    if (n.kind === 'auto') {
      try { engine.advance(G.state); } catch (e) { fail(e); return; }
      sync();
      renderWait();
      schedule(G.speed.auto);
      return;
    }

    if (n.kind === 'agent') {
      var t = n.request.type;
      var isSpeech = t === 'speech' || t === 'pk_speech';
      if (isSpeech && G.preRolled !== n.seat) {          // 先把追光和镜头转过去，再开口
        G.preRolled = n.seat;
        setSpeaker(n.seat);
        renderWait();
        schedule(G.speed.pre);
        return;
      }
      var r;
      try { r = G.runner.step(); } catch (e) { fail(e); return; }
      sync();
      renderWait();
      if (isSpeech) schedule(Math.min(G.speed.readMax, G.speed.read + G.speed.perChar * String(r.action.text || '').length));
      else if (t === 'vote' || t === 'pk_vote') schedule(G.speed.act / 2);
      else schedule(G.speed.act);
      return;
    }

    if (n.kind === 'human') {
      if (!G.prompt) prompt(n);
    }
  }

  function fail(e) {
    errs.push(String(e && e.stack || e));
    if (window.console) console.error(e);
    stopTimer();
    toast('出错了：' + (e && e.message || e), 6000);
  }

  // ---------- 把引擎的变化同步到页面 ----------
  function sync() {
    var st = G.state;
    for (; G.logIdx < st.log.length; G.logIdx++) onLog(st.log[G.logIdx]);
    var priv = st.private[G.humanSeat - 1];
    for (; G.privIdx < priv.length; G.privIdx++) onPrivate(priv[G.privIdx]);
    updateTop();
    updateSeats();
    updateTags();
    scrollLog();
  }

  function entry(cls, text) {
    var d = el('div', 'entry ' + cls, text);
    logEl.appendChild(d);
    return d;
  }
  function who(seat, extra) { return el('span', 'who', seatLabel(seat) + (extra || '') + '：'); }
  function deathText(d) { return d.seat + ' 号' + (d.role ? '（' + ROLE_NAME[d.role] + '）' : '') + CAUSE_NAME[d.cause]; }

  function onLog(ev) {
    var me = G.humanSeat;
    switch (ev.type) {
      case 'night_start':
        clearVotes();
        setSpeaker(null);
        G.preRolled = null;
        if (scene) scene.setMode('night');
        audio.setNight(true); audio.nightBell();
        entry('sys night', '—— 第 ' + ev.round + ' 夜 ——');
        banner('夜幕降临', '第 ' + ev.round + ' 夜', 'night');
        break;
      case 'death':
        audio.death();
        G.focusQueue.push(ev.seat);
        pumpFocus();
        if (ev.context === 'day') {
          banner(ev.cause === 'shot' ? ev.seat + ' 号中枪' : ev.seat + ' 号被放逐', ev.role ? '身份：' + ROLE_NAME[ev.role] : '', 'death');
        }
        break;
      case 'day_start':
        if (scene) scene.setMode('day');
        audio.setNight(false); audio.dayBell();
        if (ev.peaceful) {
          entry('sys day', '—— 第 ' + ev.round + ' 天 · 平安夜，无人出局 ——');
          banner('天亮了', '平安夜', 'day');
        } else {
          entry('sys day', '—— 第 ' + ev.round + ' 天 · ' + ev.deaths.map(deathText).join('，') + ' ——');
          banner('天亮了', ev.deaths.map(function (d) {
            return d.seat + ' 号' + (d.role ? '（' + ROLE_NAME[d.role] + '）' : '');
          }).join('、') + ' 出局', 'day');
        }
        break;
      case 'speech':
      case 'pk_speech': {
        var e = el('div', 'entry' + (ev.seat === me ? ' me' : ''));
        e.appendChild(who(ev.seat, ev.type === 'pk_speech' ? '（PK）' : ''));
        e.appendChild(el('span', 'say', ev.text));
        logEl.appendChild(e);
        if (ev.seat !== me) audio.blip();
        break;
      }
      case 'vote_result':
      case 'pk_result':
        renderVote(ev);
        break;
      case 'hunter_shot':
        entry('result', ev.target != null
          ? '猎人 ' + ev.hunter + ' 号开枪，带走了 ' + ev.target + ' 号。'
          : '猎人 ' + ev.hunter + ' 号压枪，没有开枪。');
        break;
      case 'qa': {
        var q = el('div', 'entry qa');
        q.appendChild(el('span', 'q', '你问 ' + ev.target + ' 号：' + ev.question));
        var a = el('span', 'a');
        a.appendChild(who(ev.target));
        a.appendChild(el('span', 'say', ev.answer));
        q.appendChild(a);
        logEl.appendChild(q);
        break;
      }
      case 'game_over':
        entry('sys ' + (ev.winner === 'good' ? 'day' : 'night'),
          '—— 本局结束：' + (ev.winner === 'good' ? '好人阵营获胜' : '狼人阵营获胜') + '（' + ev.reason + '）——');
        break;
      default:
        break;
    }
  }

  function tallyText(tally) {
    return Object.keys(tally || {}).map(Number)
      .sort(function (a, b) { return tally[b] - tally[a] || a - b; })
      .map(function (s) { return s + ' 号 ' + tally[s] + ' 票'; }).join('，');
  }

  function renderVote(ev) {
    var isPk = ev.type === 'pk_result';
    var abstain = Object.keys(ev.votes).filter(function (k) { return ev.votes[k] == null; }).length;
    var e = el('div', 'entry result');
    e.appendChild(el('span', '', (isPk ? 'PK 投票：' : '投票：') + (tallyText(ev.tally) || '没有人得票') + (abstain ? '；弃票 ' + abstain + ' 人' : '') + '。'));
    var out;
    if (ev.result === 'exile') out = ev.exiled + ' 号被放逐。';
    else if (ev.result === 'pk') out = '平票：' + ev.candidates.join(' 号、') + ' 号进入 PK。';
    else out = isPk ? 'PK 仍平票，平安日，无人出局。' : '平安日，无人出局。';
    e.appendChild(el('span', 'votes', out));
    logEl.appendChild(e);
    audio.vote();
    showVotes(ev.tally);
  }

  function showVotes(tally) {
    G.votes = tally || {};
    if (scene) scene.setVoted(G.votes);
    updateTags();
    clearTimeout(G.voteTimer);
    G.voteTimer = setTimeout(clearVotes, G.fastForward ? 200 : 4000);
  }
  function clearVotes() {
    if (!G) return;
    clearTimeout(G.voteTimer);
    G.votes = null;
    if (scene) scene.setVoted(null);
    updateTags();
  }

  function onPrivate(ev) {
    var text = null;
    switch (ev.type) {
      case 'wolf_team':
        text = ev.mates.length
          ? '你的狼队友：' + ev.mates.map(seatLabel).join('、') + '。'
          : '这局只有你一匹狼。';
        break;
      case 'wolf_kill':
        text = '狼人今晚袭击 ' + seatLabel(ev.target) + '。';
        break;
      case 'seer_check':
        text = '你查验了 ' + seatLabel(ev.target) + '：' + (ev.isWolf ? '狼人' : '好人') + '。';
        toast(ev.target + ' 号是' + (ev.isWolf ? '狼人' : '好人') + '。');
        break;
      case 'witch_act':
        if (ev.save) text = '你用解药救了 ' + ev.knife + ' 号。';
        else if (ev.poison != null) text = '你用毒药毒了 ' + ev.poison + ' 号。';
        else text = '你今晚没有用药。';
        break;
      case 'hunter_blocked':
        text = '你被毒药毒杀，无法开枪。';
        break;
      case 'hunter_shot':
        text = ev.target != null ? '你开枪带走了 ' + ev.target + ' 号。' : '你选择了压枪。';
        break;
      default:
        break;
    }
    if (text) entry('priv', text);
  }

  function scrollLog() {
    var near = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 90;
    if (!near && G.logIdx > 3) return;                 // 玩家在往上翻记录时不要把页面拽回底部
    var top = logEl.scrollHeight;
    if (G.fastForward || !logEl.scrollTo) logEl.scrollTop = top;
    else logEl.scrollTo({ top: top, behavior: 'smooth' });
  }

  // ---------- 顶栏 ----------
  function phaseText() {
    var st = G.state, r = st.round;
    switch (st.phase) {
      case PHASE.NIGHT_WOLF: case PHASE.NIGHT_SEER: case PHASE.NIGHT_WITCH: case PHASE.NIGHT_RESOLVE:
        return '第 ' + r + ' 夜';
      case PHASE.HUNTER_SHOT:
        return '第 ' + r + (st.pendingShot && st.pendingShot.context === 'night' ? ' 夜' : ' 天') + ' · 猎人开枪';
      case PHASE.DAY_ANNOUNCE: case PHASE.DAY_SPEECH: return '第 ' + r + ' 天 · 发言';
      case PHASE.DAY_VOTE: case PHASE.DAY_RESOLVE: return '第 ' + r + ' 天 · 投票';
      case PHASE.PK_SPEECH: return '第 ' + r + ' 天 · PK 发言';
      case PHASE.PK_VOTE: case PHASE.PK_RESOLVE: return '第 ' + r + ' 天 · PK 投票';
      case PHASE.DAY_RESULT: return '第 ' + r + ' 天 · 结算';
      case PHASE.GAME_OVER: return '本局结束';
      default: return '';
    }
  }

  function updateTop() {
    phaseEl.textContent = phaseText();
    myroleEl.textContent = '';
    myroleEl.appendChild(document.createTextNode(G.auto ? '电脑代打 · ' : '你是 '));
    myroleEl.appendChild(el('b', '', seatLabel(G.humanSeat)));
    myroleEl.appendChild(document.createTextNode(' · ' + ROLE_NAME[myRole()] + (engine.isAlive(G.state, G.humanSeat) ? '' : '（已出局）')));
  }

  function updateSeats() {
    if (!scene) return;
    var st = G.state, me = G.humanSeat, wolf = myRole() === 'wolf';
    st.players.forEach(function (p) {
      var known = !p.alive ? p.role : (p.seat === me ? p.role : (wolf && p.role === 'wolf' ? 'wolf' : null));
      scene.setSeat(p.seat, { alive: p.alive, ally: wolf && p.role === 'wolf' && p.seat !== me, role: known });
    });
  }

  // ---------- 座位标签 ----------
  function buildTags() {
    labelsEl.textContent = '';
    tags = [];
    tagSize = [];
    for (var s = 1; s <= 7; s++) {
      var b = el('button', 'tag');
      b.type = 'button';
      b.appendChild(el('span', 'n', String(s)));
      b.appendChild(el('span', 'nm', SEAT_NAMES[s - 1]));
      var st = el('span', 'st', '');
      var me = el('span', 'me', '你');
      var vt = el('span', 'vote', '');
      b.appendChild(st); b.appendChild(me); b.appendChild(vt);
      (function (seat) { b.addEventListener('click', function () { pick(seat); }); }(s));
      labelsEl.appendChild(b);
      tags.push({ root: b, st: st, me: me, vote: vt });
      tagSize.push({ w: 60, h: 24 });
    }
    tagsDirty = true;
  }

  function promptOptions() {
    var r = G.prompt;
    if (!r) return [];
    if (r.type === 'witch') return (G.witch && G.witch.step === 2 && r.canPoison) ? r.poisonOptions : [];
    if (r.type === 'speech' || r.type === 'pk_speech') return G.selected != null ? [G.selected] : [];
    return r.options || [];
  }

  function updateTags() {
    if (!G || !tags.length) return;
    var st = G.state, me = G.humanSeat, wolf = myRole() === 'wolf';
    var opts = promptOptions();
    for (var s = 1; s <= 7; s++) {
      var p = st.players[s - 1], t = tags[s - 1];
      var dead = !p.alive;
      var status = '';
      if (dead) status = p.role ? ROLE_NAME[p.role] : '出局';
      else if (s === me) status = ROLE_NAME[p.role];
      else if (wolf && p.role === 'wolf') status = '狼队友';
      t.st.textContent = status;
      t.me.hidden = s !== me;
      var v = G.votes ? G.votes[s] : 0;
      t.vote.hidden = !(v > 0);
      if (v > 0) t.vote.textContent = v + ' 票';
      var cls = 'tag';
      if (dead) cls += ' dead';
      if (G.speaker === s && !dead) cls += ' speaker';
      if (opts.indexOf(s) >= 0) cls += ' pickable';
      if (G.selected === s || (currentTab === 'ask' && G.askTarget === s)) cls += ' sel';
      t.root.className = cls;
    }
    tagsDirty = true;
  }

  function placeLabels() {
    requestAnimationFrame(placeLabels);
    if (!scene || !G || !tags.length) return;
    var W = viewEl.clientWidth, H = viewEl.clientHeight, i;
    if (tagsDirty) {
      for (i = 0; i < tags.length; i++) tagSize[i] = { w: tags[i].root.offsetWidth, h: tags[i].root.offsetHeight };
      tagsDirty = false;
    }
    for (var s = 1; s <= 7; s++) {
      var p = scene.project(s), t = tags[s - 1], sz = tagSize[s - 1];
      var x = Math.max(sz.w / 2 + 4, Math.min(W - sz.w / 2 - 4, p.x));
      var y = Math.max(topSafe + sz.h, Math.min(H - 4, p.y));
      t.root.style.left = x.toFixed(1) + 'px';
      t.root.style.top = y.toFixed(1) + 'px';
      t.root.classList.toggle('hidden', !p.visible);
    }
  }

  function setSpeaker(seat) {
    G.speaker = seat;
    if (scene) scene.setSpeaker(seat);
    updateTags();
  }

  // ---------- 镜头给出局者一个特写 ----------
  function pumpFocus() {
    if (!scene || !G || G.focusBusy || !G.focusQueue.length) return;
    var seat = G.focusQueue.shift();
    G.focusBusy = true;
    scene.setFocus(seat);
    setTimeout(function () {
      if (scene) scene.setFocus(null);
      if (G) { G.focusBusy = false; pumpFocus(); }
    }, G && G.fastForward ? 120 : (G ? G.speed.focus : 2000));
  }

  // ---------- 横幅 / 提示 / 弹窗 ----------
  function banner(text, sub, cls) {
    var ms = G ? (G.fastForward ? 400 : G.speed.banner) : 2000;
    bannerEl.textContent = '';
    bannerEl.className = 'banner ' + (cls || '');
    bannerEl.appendChild(document.createTextNode(text));
    if (sub) bannerEl.appendChild(el('small', '', sub));
    bannerEl.hidden = false;
    bannerEl.style.animation = 'none';
    void bannerEl.offsetWidth;                         // 强制重排，让同一条横幅能重新播放动画
    bannerEl.style.animation = '';
    bannerEl.style.animationDuration = ms + 'ms';
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(hideBanner, ms);
  }
  function hideBanner() { bannerEl.hidden = true; clearTimeout(bannerTimer); }

  function toast(text, ms) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, ms || 2600);
  }
  function hideToast() { toastEl.hidden = true; clearTimeout(toastTimer); }

  function openModal() { modalEl.hidden = false; }
  function closeModal() {
    modalEl.hidden = true;
    modalBody.textContent = '';
    modalFoot.textContent = '';
    if (G && !G.started && !G.over) showRoleCard();     // 身份卡被别的弹窗顶掉时，关掉后要还回来
  }

  function btn(text, cls, fn) {
    var b = el('button', cls, text);
    b.type = 'button';
    if (fn) b.addEventListener('click', function () { audio.click(); fn(); });
    return b;
  }
  function rowIn(pane) { var r = el('div', 'row acts'); pane.appendChild(r); return r; }
  function row() { return rowIn(paneAct); }
  function title(text) { paneAct.appendChild(el('div', 'prompt-title', text)); }
  function hint(text) { paneAct.appendChild(el('p', 'hint', text)); }

  function showRoleCard() {
    var role = myRole(), me = G.humanSeat;
    modalBody.textContent = '';
    modalFoot.textContent = '';
    modalBody.appendChild(el('h2', '', '你的身份'));
    var line = el('p', 'role-line');
    line.appendChild(el('b', 'role-name', ROLE_NAME[role]));
    line.appendChild(document.createTextNode(me + ' 号 · ' + SEAT_NAMES[me - 1]));
    modalBody.appendChild(line);
    modalBody.appendChild(el('p', '', ROLE_TIP[role]));
    if (role === 'wolf') {
      var team = G.state.private[me - 1].filter(function (e) { return e.type === 'wolf_team'; })[0];
      if (team && team.mates.length) modalBody.appendChild(el('p', 'hint', '狼队友：' + team.mates.map(seatLabel).join('、') + '。'));
    }
    modalBody.appendChild(el('p', 'hint', '七个人里藏着三匹狼。好人放逐或击杀全部狼人即胜；狼人杀光全部神职或全部平民即胜。'));
    modalFoot.appendChild(btn('入夜', 'primary', function () { begin(); closeModal(); }));   // 先开始，closeModal 才不会把身份卡再弹回来
    openModal();
  }

  function showRules() {
    modalBody.textContent = '';
    modalFoot.textContent = '';
    modalBody.appendChild(el('h2', '', '规则'));
    var ul = el('ul');
    rulesMod.describeRules(rulesMod.DEFAULT_RULES).forEach(function (t) { ul.appendChild(el('li', '', t)); });
    modalBody.appendChild(ul);
    modalBody.appendChild(el('h3', '', '你的身份'));
    if (G) {
      var p = el('p', '');
      p.appendChild(el('b', '', ROLE_NAME[myRole()]));
      p.appendChild(document.createTextNode('（' + seatLabel(G.humanSeat) + '）' + ROLE_TIP[myRole()]));
      modalBody.appendChild(p);
    } else {
      modalBody.appendChild(el('p', '', '开始游戏后，这里会显示你的身份。'));
    }
    modalBody.appendChild(el('h3', '', '怎么操作'));
    var ul2 = el('ul');
    ['点操作面板里的座位按钮、头顶的名字或 3D 人物来选人，再点确认。',
      '发言时可以先选一位对象，再点现成的句子；也可以直接打字（最多 300 字）。',
      '白天可以切到"追问"页，向电脑玩家提问（每轮最多 3 次，每位玩家 1 次）。',
      '顶栏的"快进"可以加快电脑玩家的节奏；"重开"随时重新开一局。'
    ].forEach(function (t) { ul2.appendChild(el('li', '', t)); });
    modalBody.appendChild(ul2);
    modalFoot.appendChild(btn('知道了', 'primary', closeModal));
    openModal();
  }

  function askRestart() {
    if (!G || G.over) { restart(); return; }
    modalBody.textContent = '';
    modalFoot.textContent = '';
    modalBody.appendChild(el('h2', '', '重新开始？'));
    modalBody.appendChild(el('p', '', '当前这一局会被放弃，身份重新随机分配。'));
    modalFoot.appendChild(btn('继续这一局', 'secondary', closeModal));
    modalFoot.appendChild(btn('重新开始', 'primary', restart));
    openModal();
  }

  // ---------- 结算 ----------
  function finish() {
    if (!G || G.over) return;
    G.over = true;
    G.prompt = null; G.selected = null;
    stopTimer();
    clearVotes();
    setSpeaker(null);
    sync();
    if (scene) { scene.setFocus(null); scene.setSelectable([]); scene.setOrbit(true); }
    var good = G.state.winner === 'good';
    if ((myRole() === 'wolf') === (G.state.winner === 'wolf')) audio.win(); else audio.lose();
    banner(good ? '好人胜' : '狼人胜', G.state.winReason, good ? 'day' : 'death');
    renderWait();
    renderAsk();
    setTimeout(function () { if (G && G.over) showResult(); }, G.fastForward ? 150 : 1500);
  }

  function voteLine(label, v) {
    var abstain = Object.keys(v.votes || {}).filter(function (k) { return v.votes[k] == null; }).length;
    var out = v.result === 'exile' ? v.exiled + ' 号被放逐'
      : v.result === 'pk' ? '平票，' + v.candidates.join(' 号、') + ' 号进入 PK'
        : '平安日';
    return label + '：' + (tallyText(v.tally) || '没有人得票') + (abstain ? '，弃票 ' + abstain + ' 人' : '') + ' → ' + out + '。';
  }

  function showResult() {
    var st = G.state, rv = engine.reveal(st), me = G.humanSeat;
    var good = rv.winner === 'good';
    modalBody.textContent = '';
    modalFoot.textContent = '';
    modalBody.appendChild(el('h2', good ? 'win-good' : 'win-wolf', good ? '好人阵营获胜' : '狼人阵营获胜'));
    var mine = (myRole() === 'wolf') === (rv.winner === 'wolf');
    modalBody.appendChild(el('p', '', (mine ? '你所在的阵营赢了。' : '你所在的阵营输了。') +
      '结束原因：' + rv.reason + ' · 共 ' + rv.round + ' 轮。'));

    var table = el('table', 'reveal');
    var thead = el('thead'), hr = el('tr');
    ['座位', '身份', '结局'].forEach(function (t) { hr.appendChild(el('th', '', t)); });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = el('tbody');
    rv.players.forEach(function (p) {
      var tr = el('tr', p.alive ? '' : 'dead');
      tr.appendChild(el('td', '', seatLabel(p.seat) + (p.seat === me ? '（你）' : '')));
      tr.appendChild(el('td', 'r', ROLE_NAME[p.role]));
      tr.appendChild(el('td', '', p.alive ? '存活' : '第 ' + p.death.round + ' 轮 · ' + CAUSE_NAME[p.death.cause]));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    modalBody.appendChild(table);

    modalBody.appendChild(el('h3', '', '复盘'));
    var tl = el('div', 'timeline');
    rv.nights.forEach(function (n) {
      var parts = ['狼人刀 ' + (n.wolfTarget != null ? n.wolfTarget + ' 号' : '—')];
      if (n.seerCheck) parts.push('预言家查验 ' + n.seerCheck.target + ' 号（' + (n.seerCheck.isWolf ? '狼人' : '好人') + '）');
      if (n.witch) {
        if (n.witch.save) parts.push('女巫用解药救了 ' + n.witch.knife + ' 号');
        else if (n.witch.poison != null) parts.push('女巫毒了 ' + n.witch.poison + ' 号');
        else parts.push('女巫没有用药');
      }
      parts.push(n.deaths.length
        ? '出局：' + n.deaths.map(function (d) { return d.seat + ' 号（' + ROLE_NAME[d.role] + '）'; }).join('、')
        : '无人出局');
      tl.appendChild(el('div', '', '第 ' + n.round + ' 夜：' + parts.join('；') + '。'));
    });
    rv.days.forEach(function (d) {
      if (d.vote) tl.appendChild(el('div', '', voteLine('第 ' + d.round + ' 天投票', d.vote)));
      if (d.pk) tl.appendChild(el('div', '', voteLine('第 ' + d.round + ' 天 PK 投票', d.pk)));
    });
    rv.shots.forEach(function (s) {
      tl.appendChild(el('div', '', '第 ' + s.round + ' 轮：猎人 ' + s.hunter + ' 号' +
        (s.target != null ? '开枪带走 ' + s.target + ' 号。' : '压枪，没有开枪。')));
    });
    modalBody.appendChild(tl);

    modalFoot.appendChild(btn('查看记录', 'secondary', closeModal));
    modalFoot.appendChild(btn('再来一局', 'primary', restart));
    openModal();
  }

  // ---------- 真人操作 ----------
  function prompt(n) {
    var t = n.request.type;
    G.prompt = n.request;
    G.preRolled = null;
    G.selected = null;
    G.witch = null;
    G.hints = [];
    G.ta = null;
    if (t === 'speech' || t === 'pk_speech') setSpeaker(G.humanSeat); else setSpeaker(null);
    if (t === 'wolf_kill') {
      try { G.hints = G.runner.wolfHints(G.humanSeat); } catch (e) { G.hints = []; }
    }
    if (t === 'witch') G.witch = { step: n.request.canSave ? 1 : 2 };
    setTab('act');
    renderAction();
    renderAsk();
  }

  function renderAction() {
    if (!G) return;
    if (!G.prompt) { renderWait(); return; }
    var r = G.prompt;
    paneAct.textContent = '';
    if (scene) scene.setSelectable(promptOptions());
    updateTags();
    switch (r.type) {
      case 'wolf_kill':
        title('狼人行动 · 今晚袭击谁？');
        if (G.hints.length) {
          hint(G.hints.map(function (h) { return '队友 ' + h.seat + ' 号建议刀 ' + h.target + ' 号'; }).join('；') + '。');
        }
        pickGrid(r.options, function (s) { return G.hints.some(function (h) { return h.target === s; }) ? '队友建议' : null; });
        row().appendChild(confirmBtn('确认袭击', function () { submitAction({ type: 'wolf_kill', target: G.selected }); }));
        break;
      case 'seer_check':
        title('预言家行动 · 今晚查验谁？');
        hint('已经查验过的人不能再查。');
        pickGrid(r.options);
        row().appendChild(confirmBtn('确认查验', function () { submitAction({ type: 'seer_check', target: G.selected }); }));
        break;
      case 'witch':
        renderWitch();
        break;
      case 'hunter_shot':
        title('猎人出局 · 要开枪吗？');
        hint('你可以开枪带走一名存活玩家，也可以压枪。');
        pickGrid(r.options);
        var hr = row();
        hr.appendChild(confirmBtn('开枪带走 TA', function () { submitAction({ type: 'hunter_shot', target: G.selected }); }));
        hr.appendChild(btn('压枪（不开枪）', 'secondary', function () { submitAction({ type: 'hunter_shot', target: null }); }));
        break;
      case 'vote':
      case 'pk_vote':
        title(r.type === 'vote' ? '投票 · 这轮放逐谁？' : 'PK 投票 · 投给哪位候选人？');
        pickGrid(r.options);
        var vr = row();
        vr.appendChild(confirmBtn('投 TA', function () { submitAction({ type: r.type, target: G.selected }); }));
        vr.appendChild(btn('弃票', 'secondary', function () { submitAction({ type: r.type, target: null }); }));
        break;
      case 'speech':
      case 'pk_speech':
        renderSpeech(r);
        break;
      default:
        hint('请稍候…');
        break;
    }
  }

  function pickGrid(seats, extra) {
    var grid = el('div', 'picks');
    seats.forEach(function (s) {
      var b = el('button', 'pick' + (G.selected === s ? ' sel' : ''));
      b.type = 'button';
      b.appendChild(el('span', 'n', s + ' 号'));
      b.appendChild(el('span', 'nm', SEAT_NAMES[s - 1]));
      var ex = extra ? extra(s) : null;
      if (ex) b.appendChild(el('span', 'rl', ex));
      b.addEventListener('click', function () { audio.click(); pick(s); });
      grid.appendChild(b);
    });
    paneAct.appendChild(grid);
    return grid;
  }

  function confirmBtn(text, fn) {
    var b = btn(text, 'primary', fn);
    b.disabled = G.selected == null;
    return b;
  }

  function renderWitch() {
    var r = G.prompt, w = G.witch;
    title('女巫行动');
    if (w.step === 1) {
      hint('今晚 ' + seatLabel(r.knife) + ' 被狼人袭击' + (r.selfIsTarget ? '——是你自己，首夜可以自救。' : '。'));
      var r1 = row();
      r1.appendChild(btn('用解药救 ' + r.knife + ' 号', 'primary', function () {
        submitAction({ type: 'witch', save: true, poison: null });
      }));
      r1.appendChild(btn('不用解药', 'secondary', function () {
        if (r.canPoison) { w.step = 2; renderAction(); }
        else submitAction({ type: 'witch', save: false, poison: null });
      }));
      return;
    }
    if (!r.hasAntidote) hint('解药已经用掉，你看不到今晚的刀口。');
    else if (r.selfIsTarget) hint('你今晚被袭击，但首夜之后不能自救。');
    else if (r.knife != null) hint('今晚 ' + seatLabel(r.knife) + ' 被袭击，你没有用解药。');
    if (r.canPoison) {
      hint('要用毒药吗？毒药能直接毒杀一名玩家，每晚最多用一瓶。');
      pickGrid(r.poisonOptions);
      var r2 = row();
      r2.appendChild(confirmBtn('用毒药毒 TA', function () { submitAction({ type: 'witch', save: false, poison: G.selected }); }));
      r2.appendChild(btn('不用毒药', 'secondary', function () { submitAction({ type: 'witch', save: false, poison: null }); }));
    } else {
      hint('毒药已经用掉。');
      row().appendChild(btn('确认', 'primary', function () { submitAction({ type: 'witch', save: false, poison: null }); }));
    }
  }

  function speechChips(role, T) {
    var st = G.state, me = G.humanSeat, r = st.round, out = [];
    function add(label, short, text, needsTarget) { out.push({ label: label, short: short || label, text: text, disabled: !!needsTarget && T == null }); }
    add('怀疑 TA', '怀疑', '我怀疑' + T + '号。', true);
    add('这轮投 TA', '投 TA', '这轮我投' + T + '号。', true);
    add('保 TA', '保 TA', '我保' + T + '号。', true);
    add('过麦', null, '我先听大家发言。', false);
    var priv = st.private[me - 1];
    if (role === 'seer') {
      add('跳预言家', null, '我是预言家。', false);
      var checks = priv.filter(function (e) { return e.type === 'seer_check'; });
      checks.forEach(function (c) {
        add('报查验：' + c.target + ' 号' + (c.isWolf ? '是狼人' : '是好人'),
          '查验 ' + c.target + (c.isWolf ? ' 狼' : ' 好'),
          '第' + c.round + '夜我查验了' + c.target + '号，是' + (c.isWolf ? '狼人' : '好人') + '。', false);
      });
      if (!checks.length) out.push({ label: '报查验（还没有结果）', short: '报查验', text: '', disabled: true });
    } else if (role === 'witch') {
      add('跳女巫', null, '我是女巫。' + (st.potions.antidote ? '我还有解药。' : '解药已经用掉了。') +
        (st.potions.poison ? '我还有毒药。' : '毒药已经用掉了。'), false);
      priv.filter(function (e) { return e.type === 'witch_act'; }).forEach(function (a) {
        if (a.save) add('报救人：第 ' + a.round + ' 夜救了 ' + a.knife + ' 号', '救了 ' + a.knife + ' 号', '第' + a.round + '夜我用解药救了' + a.knife + '号。', false);
        if (a.poison != null) add('报毒人：第 ' + a.round + ' 夜毒了 ' + a.poison + ' 号', '毒了 ' + a.poison + ' 号', '第' + a.round + '夜我用毒药毒了' + a.poison + '号。', false);
      });
    } else if (role === 'hunter') {
      add('跳猎人', null, '我是猎人，我的枪还在。', false);
    } else if (role === 'villager') {
      add('表身份', null, '我是平民。', false);
    } else if (role === 'wolf') {
      add('装平民', null, '我是平民。', false);
      add('装猎人', null, '我是猎人，我的枪还在。', false);
      add('悍跳：TA 是狼人', '悍跳 TA 狼', '我是预言家。第' + r + '夜我查验了' + T + '号，是狼人。', true);
      add('悍跳：TA 是好人', '悍跳 TA 好', '我是预言家。第' + r + '夜我查验了' + T + '号，是好人。', true);
    }
    return out;
  }

  function renderSpeech(r) {
    var st = G.state, me = G.humanSeat, narrow = isNarrow();
    title(r.type === 'pk_speech' ? 'PK 发言 · 轮到你' : '轮到你发言');
    hint(narrow ? '先选对象，再点句子；也可以直接打字。' : '先选一位要说的对象（也可以点头顶的名字或 3D 人物），再点下面的句子；也可以直接打字。');
    var others = engine.aliveSeats(st).filter(function (s) { return s !== me; });
    var trow = el('div', 'chips');
    others.forEach(function (s) {
      trow.appendChild(btn(narrow ? s + ' 号' : seatLabel(s), 'chip' + (G.selected === s ? ' sel' : ''), function () { pick(s); }));
    });
    paneAct.appendChild(trow);

    var chips = el('div', 'chips');
    speechChips(myRole(), G.selected).forEach(function (c) {
      var b = btn(narrow ? c.short : c.label, 'chip', function () { appendDraft(c.text); });
      b.title = c.label;
      if (c.disabled) b.disabled = true;
      chips.appendChild(b);
    });
    paneAct.appendChild(chips);

    var ta = el('textarea', 'speech');
    ta.maxLength = 300;
    ta.placeholder = narrow ? '说点什么…' : '说点什么…（最多 300 字，Ctrl+Enter 发送）';
    ta.value = G.draft;
    var send = btn('发言', 'primary', function () { submitAction({ type: r.type, text: ta.value }); });
    send.disabled = !G.draft.trim();
    ta.addEventListener('input', function () { G.draft = ta.value; send.disabled = !G.draft.trim(); });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !send.disabled) send.click();
    });
    var sendRow = row();
    if (narrow) { sendRow.className = 'row acts send'; sendRow.appendChild(ta); sendRow.appendChild(send); }
    else { paneAct.appendChild(ta); sendRow.appendChild(send); }
    G.ta = ta;
    if (finePointer) ta.focus();
  }

  function appendDraft(text) {
    if (!text || !G || !G.ta) return;
    var d = G.draft.replace(/\s+$/, '');
    if (d && !/[。！？!?]$/.test(d)) d += '。';
    G.draft = (d + text).slice(0, 300);
    G.ta.value = G.draft;
    G.ta.dispatchEvent(new Event('input'));
    if (finePointer) G.ta.focus();
  }

  /* 真人提交操作：界面按钮和自动化测试都走这里。非法操作由引擎拒绝，这里只负责提示。 */
  function submitAction(action) {
    if (!G || !G.prompt) return { ok: false, error: '现在不需要你操作' };
    var a = {};
    for (var k in action) a[k] = action[k];
    var wasSpeech = a.type === 'speech' || a.type === 'pk_speech';
    try {
      engine.submit(G.state, G.humanSeat, a);
    } catch (e) {
      toast(e && e.message || '操作无效');
      return { ok: false, error: e && e.message, code: e && e.code };
    }
    if (wasSpeech) G.draft = '';
    G.prompt = null; G.selected = null; G.witch = null; G.hints = []; G.ta = null;
    if (scene) scene.setSelectable([]);
    sync();
    renderWait();
    renderAsk();
    if (!G.over) schedule(G.speed.act);
    return { ok: true };
  }

  function pick(seat) {
    if (!G || G.over) return;
    var r = G.prompt;
    if (r && promptOptions().indexOf(seat) >= 0) {
      G.selected = G.selected === seat ? null : seat;
      renderAction();
      return;
    }
    if (r && (r.type === 'speech' || r.type === 'pk_speech')) {
      if (seat !== G.humanSeat && engine.isAlive(G.state, seat)) { G.selected = seat; renderAction(); }
      return;
    }
    if (!r && canAsk() && seat !== G.humanSeat && engine.isAlive(G.state, seat)) {
      G.askTarget = seat;
      setTab('ask');
      renderAsk();
      return;
    }
    if (r && r.type === 'witch') return;
    toast('现在不能选 ' + seat + ' 号。');
  }

  function waitingText() {
    var st = G.state;
    switch (st.phase) {
      case PHASE.NIGHT_WOLF: case PHASE.NIGHT_SEER: case PHASE.NIGHT_WITCH: case PHASE.NIGHT_RESOLVE:
        return '夜深了，电脑玩家正在行动…';
      case PHASE.DAY_SPEECH: return '轮到 ' + st.day.order[st.day.idx] + ' 号发言…';
      case PHASE.DAY_VOTE: return '大家正在投票…';
      case PHASE.PK_SPEECH: return 'PK 发言：' + st.day.pk.order[st.day.pk.idx] + ' 号…';
      case PHASE.PK_VOTE: return 'PK 投票中…';
      case PHASE.HUNTER_SHOT: return '猎人正在决定要不要开枪…';
      default: return '…';
    }
  }

  function renderWait() {
    if (!G || G.prompt) return;
    paneAct.textContent = '';
    if (scene) scene.setSelectable([]);
    if (G.over) {
      var good = G.state.winner === 'good';
      title('本局结束');
      hint((good ? '好人阵营获胜' : '狼人阵营获胜') + '：' + G.state.winReason + '。');
      var r = row();
      r.appendChild(btn('查看结算', 'secondary', showResult));
      r.appendChild(btn('再来一局', 'primary', restart));
      return;
    }
    if (G.auto) hint('电脑代打中…（这一局不需要你操作）');
    else if (!engine.isAlive(G.state, G.humanSeat)) hint('你已经出局，正在观战。');
    else hint(waitingText());
  }

  // ---------- 追问 ----------
  var ASK_PRESETS = [
    { label: '你是什么身份？', short: '身份', q: function () { return '你是什么身份？'; } },
    { label: '昨晚你做了什么？', short: '昨晚', q: function () { return '昨晚你做了什么？'; } },
    { label: '你为什么怀疑 TA？', short: '为何怀疑 TA', q: function (T) { return '你为什么怀疑' + T + '号？'; } },
    { label: '这轮你投谁？', short: '投谁', q: function () { return '这轮你投谁？'; } },
    { label: '谁是狼？', short: '谁是狼', q: function () { return '谁是狼？'; } },
    { label: '你和 TA 什么关系？', short: '和 TA 关系', q: function (T) { return '你和' + T + '号什么关系？'; } },
    { label: '你信 TA 吗？', short: '信 TA 吗', q: function (T) { return '你信' + T + '号吗？'; } }
  ];

  function canAsk() {
    return !!G && !G.over && !G.auto && engine.isDayPhase(G.state) && engine.isAlive(G.state, G.humanSeat);
  }

  function hintAsk(text) { paneAsk.appendChild(el('p', 'hint', text)); }

  function renderAsk() {
    paneAsk.textContent = '';
    if (!G) { askCount.textContent = ''; return; }
    var st = G.state, ok = canAsk();
    var rem = engine.qaRemaining(st, G.humanSeat);
    askCount.textContent = ok ? ' ' + rem.total : '';
    if (G.over) { hintAsk('本局已经结束。'); return; }
    if (G.auto) { hintAsk('电脑代打模式下不能追问。'); return; }
    if (!engine.isAlive(st, G.humanSeat)) { hintAsk('你已经出局，不能追问。'); return; }
    if (!engine.isDayPhase(st)) { hintAsk('天亮以后才能追问。'); return; }
    hintAsk(isNarrow()
      ? '本轮还能问 ' + rem.total + ' 次，每位最多 1 次。问答全场公开。'
      : '本轮还能追问 ' + rem.total + ' 次，每位玩家最多问 1 次。问答全场公开；电脑只按它自己知道的信息回答。');

    var grid = el('div', 'picks');
    rem.byTarget.forEach(function (t) {
      var b = btn(isNarrow() ? t.seat + ' 号' : seatLabel(t.seat), 'pick' + (G.askTarget === t.seat ? ' sel' : '') + (t.left ? '' : ' asked'), function () {
        G.askTarget = t.seat;
        renderAsk();
        updateTags();
      });
      if (!t.left) b.disabled = true;
      grid.appendChild(b);
    });
    paneAsk.appendChild(grid);

    var T = G.askTarget;
    var none = T == null || rem.total === 0;
    var chips = el('div', 'chips');
    ASK_PRESETS.forEach(function (p) {
      var b = btn(isNarrow() ? p.short : p.label, 'chip', function () { doAsk(T, p.q(T)); });
      b.title = p.label;
      if (none) b.disabled = true;
      chips.appendChild(b);
    });
    paneAsk.appendChild(chips);

    var input = el('input', 'ask');
    input.type = 'text';
    input.maxLength = 80;
    input.placeholder = '或者自己写一个问题…';
    input.value = G.askDraft;
    input.addEventListener('input', function () { G.askDraft = input.value; });
    var send = btn('提问', 'primary', function () { doAsk(T, input.value); });
    send.disabled = none;
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !send.disabled) send.click(); });
    var r = rowIn(paneAsk);
    r.appendChild(input);
    r.appendChild(send);
  }

  function doAsk(target, question) {
    if (!G) return { ok: false, error: '还没有开始' };
    if (target == null) { toast('先选一位要问的玩家。'); return { ok: false, error: '没有选择对象' }; }
    try {
      var ev = G.runner.ask(G.humanSeat, target, question);
      G.askDraft = '';
      sync();
      renderAsk();
      return { ok: true, answer: ev.answer };
    } catch (e) {
      toast(e && e.message || '不能这样问');
      return { ok: false, error: e && e.message, code: e && e.code };
    }
  }

  // ---------- 页签 / 按钮 ----------
  function setTab(name) {
    currentTab = name;
    tabAct.classList.toggle('on', name === 'act');
    tabAsk.classList.toggle('on', name === 'ask');
    paneAct.hidden = name !== 'act';
    paneAsk.hidden = name !== 'ask';
    updateTags();
  }

  function updateFastBtn() {
    var on = !!(G && G.fastForward);
    btnFast.classList.toggle('on', on);
    btnFast.textContent = on ? '快进中' : '快进';
  }

  function setFast(on) {
    if (!G) return;
    G.fastForward = !!on;
    updateFastBtn();
    if (G.fastForward && G.started && !G.over && !G.prompt && G.timer) { stopTimer(); tick(); }
  }

  function updateSoundBtn() {
    var on = !audio.isMuted();
    btnSound.classList.toggle('on', on);
    btnSound.setAttribute('aria-pressed', on ? 'true' : 'false');
    btnSound.title = on ? '声音：开' : '声音：关';
  }

  /* ---------- 声音设置面板：配乐 / 环境声 / 提示音，每行一个开关加一个滑块 ---------- */
  var spRows = {};
  ['music', 'amb', 'sfx'].forEach(function (bus) {
    var row = soundPanel.querySelector('.sp-row[data-bus="' + bus + '"]');
    var sw = row.querySelector('.sp-switch'), range = row.querySelector('.sp-range');
    spRows[bus] = { row: row, sw: sw, range: range };
    sw.addEventListener('click', function () { audio.setBus(bus, { on: !audio.getPrefs()[bus].on }); });
    range.addEventListener('input', function () { audio.setBus(bus, { vol: Number(range.value) / 100 }); });
  });
  function syncSoundPanel() {
    var p = audio.getPrefs();
    Object.keys(spRows).forEach(function (bus) {
      var r = spRows[bus];
      r.sw.setAttribute('aria-checked', p[bus].on ? 'true' : 'false');
      r.row.classList.toggle('off', !p[bus].on);
      if (document.activeElement !== r.range) r.range.value = String(Math.round(p[bus].vol * 100));   // 正在拖的那一条不覆盖
    });
  }
  function setSoundPanel(open) {
    soundPanel.hidden = !open;
    btnSoundSet.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) syncSoundPanel();
  }
  btnSoundSet.addEventListener('click', function () { setSoundPanel(soundPanel.hidden); });
  spReset.addEventListener('click', function () { audio.resetPrefs(); });
  document.addEventListener('pointerdown', function (ev) {
    if (soundPanel.hidden) return;
    if (soundPanel.contains(ev.target) || btnSoundSet.contains(ev.target) || btnSound.contains(ev.target)) return;
    setSoundPanel(false);                                   // 点面板和按钮以外的地方就收起
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !soundPanel.hidden) setSoundPanel(false); });
  audio.onChange = function () { updateSoundBtn(); syncSoundPanel(); };

  function onResize() {
    tagsDirty = true;
    topSafe = topbar.getBoundingClientRect().bottom + 4;
  }

  btnStart.addEventListener('click', function () { audio.unlock(); start({}); });
  btnRules.addEventListener('click', showRules);
  btnFast.addEventListener('click', function () { setFast(!(G && G.fastForward)); });
  btnSound.addEventListener('click', function () { audio.unlock(); audio.toggle(); updateSoundBtn(); });
  btnRestart.addEventListener('click', askRestart);
  tabAct.addEventListener('click', function () { setTab('act'); });
  tabAsk.addEventListener('click', function () { setTab('ask'); renderAsk(); });
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  function firstGesture() { audio.unlock(); }
  window.addEventListener('pointerdown', firstGesture, { once: true });
  window.addEventListener('keydown', firstGesture, { once: true });

  if (Q.mute === '1') audio.setMuted(true);
  updateSoundBtn();
  syncSoundPanel();
  onResize();
  phaseEl.textContent = '准备开始';
  requestAnimationFrame(placeLabels);
  if (Q.autostart === '1') start({});

  // ---------- 自动化接口（阶段 D 的实测脚本用它驱动页面） ----------
  function info() {
    if (!G) return { started: false, scene: scene ? scene.info() : null, errors: errs.length };
    var st = G.state;
    return {
      started: G.started, over: G.over, auto: G.auto, speed: G.speedName, fast: G.fastForward,
      seed: st.seed, round: st.round, phase: st.phase, humanSeat: G.humanSeat, role: myRole(),
      alive: engine.aliveSeats(st), winner: st.winner, winReason: st.winReason,
      speaker: G.speaker, prompt: G.prompt ? JSON.parse(JSON.stringify(G.prompt)) : null, selected: G.selected,
      logCount: st.log.length, entries: logEl.childNodes.length, pending: !!G.timer,
      modal: !modalEl.hidden, modalTitle: modalBody.firstChild ? modalBody.firstChild.textContent : '',
      ask: engine.qaRemaining(st, G.humanSeat),
      scene: scene ? scene.info() : null, errors: errs.length
    };
  }

  window.__sz = {
    start: function (o) {
      o = o || {};
      if (o.noIntro == null) o.noIntro = true;            // 自动化调用默认跳过身份卡；要看身份卡就传 noIntro: false
      start(o);
      return info();
    },
    begin: begin,
    info: info,
    prompt: function () { return G && G.prompt ? JSON.parse(JSON.stringify(G.prompt)) : null; },
    submit: submitAction,
    ask: doAsk,
    pick: pick,
    setFast: setFast,
    setSpeed: function (name) { if (G && SPEEDS[name]) { G.speedName = name; G.speed = SPEEDS[name]; } },
    state: function () { return G ? JSON.parse(JSON.stringify(G.state)) : null; },
    reveal: function () { return G && G.over ? engine.reveal(G.state) : null; },
    project: function (seat, y) { return scene ? scene.project(seat, y) : null; },
    G: function () { return G; },
    errors: errs
  };
}());
