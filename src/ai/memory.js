/* 《山庄有狼》电脑玩家的记忆：把"该座位可见的视图"整理成结构化的事件与声明。
 * 只读 view，不碰引擎状态。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parse.js'), require('../core/rules.js'));
  else { root.SZ = root.SZ || {}; root.SZ.memory = factory(root.SZ.parse, root.SZ.rules); }
}(typeof self !== 'undefined' ? self : this, function (parseMod, rulesMod) {
  'use strict';

  var ROLE_NAME = rulesMod.ROLE_NAME;

  function buildMemory(view) {
    var mem = {
      me: view.seat,
      role: view.self.role,
      alive: view.self.alive,
      round: view.round,
      phase: view.phase,
      seatInfo: {},
      order: [],            // 按时间顺序的每一轮（夜 + 白天）
      nights: {},
      claims: {},           // seat -> {role, round}（最近一次跳身份）
      spoken: {},           // seat -> 第一次发言的轮次
      checks: [],           // 公开的查验声明
      accuses: [],          // 公开的"我怀疑 X"
      trusts: [],           // 公开的"我认 X 是好人"
      pushes: [],           // 公开的投票意向
      saves: [],            // 公开的"我救了 X"
      poisons: [],          // 公开的"我毒了 X"
      potionClaims: [],
      gunClaims: [],
      shots: [],            // 猎人开枪（公开）
      mates: [],            // 狼队友（仅狼人自己知道）
      myChecks: [],         // 我的查验结果（仅预言家）
      myWitch: [],          // 我的用药记录（仅女巫）
      myShots: [],
      blocked: null,
      antidote: null,
      poison: null
    };
    view.seats.forEach(function (s) {
      mem.seatInfo[s.seat] = { seat: s.seat, alive: s.alive, death: s.death, role: s.role };
    });

    function ingest(round, seat, text, seq) {
      var p = parseMod.parseSpeech(text);
      if (p.role) {
        var prev = mem.claims[seat];
        mem.claims[seat] = {
          role: p.role,
          round: round,
          seq: prev && prev.role === p.role ? prev.seq : seq      // 同一身份只记第一次跳的时间
        };
      }
      p.checks.forEach(function (c) { mem.checks.push({ by: seat, round: c.round || round, target: c.target, isWolf: c.isWolf }); });
      p.accuse.forEach(function (t) { if (t !== seat) mem.accuses.push({ by: seat, target: t, round: round }); });
      p.push.forEach(function (t) { if (t !== seat) mem.pushes.push({ by: seat, target: t, round: round }); });
      p.trust.forEach(function (t) { if (t !== seat) mem.trusts.push({ by: seat, target: t, round: round }); });
      if (p.save) mem.saves.push({ by: seat, round: p.save.round, target: p.save.target });
      if (p.poison) mem.poisons.push({ by: seat, round: p.poison.round, target: p.poison.target });
      if (p.antidoteLeft !== null) mem.potionClaims.push({ by: seat, round: round, antidoteLeft: p.antidoteLeft });
      if (p.poisonLeft !== null) mem.potionClaims.push({ by: seat, round: round, poisonLeft: p.poisonLeft });
      if (p.gun !== null) mem.gunClaims.push({ by: seat, round: round });
      return p;
    }

    var cur = null;
    view.log.forEach(function (ev, idx) {
      switch (ev.type) {
        case 'night_start':
          cur = { round: ev.round, started: false, deaths: [], peaceful: null, speeches: [], vote: null, pkSpeeches: [], pk: null, shots: [], qa: [] };
          mem.order.push(cur);
          mem.nights[ev.round] = cur;
          break;
        case 'day_start':
          cur.started = true;
          cur.deaths = ev.deaths.slice();
          cur.peaceful = ev.peaceful;
          break;
        case 'speech':
          cur.speeches.push({ seat: ev.seat, text: ev.text, parsed: ingest(ev.round, ev.seat, ev.text, idx) });
          if (!mem.spoken[ev.seat]) mem.spoken[ev.seat] = ev.round;
          break;
        case 'vote_result':
          cur.vote = ev;
          break;
        case 'pk_speech':
          cur.pkSpeeches.push({ seat: ev.seat, text: ev.text, parsed: ingest(ev.round, ev.seat, ev.text, idx) });
          if (!mem.spoken[ev.seat]) mem.spoken[ev.seat] = ev.round;
          break;
        case 'pk_result':
          cur.pk = ev;
          break;
        case 'hunter_shot':
          cur.shots.push({ hunter: ev.hunter, target: ev.target });
          mem.shots.push({ round: ev.round, hunter: ev.hunter, target: ev.target });
          break;
        case 'qa':
          cur.qa.push(ev);
          ingest(ev.round, ev.target, ev.answer, idx);
          break;
        default:
          break;
      }
    });

    view.private.forEach(function (ev) {
      switch (ev.type) {
        case 'wolf_team': mem.mates = ev.mates.slice(); break;
        case 'seer_check': mem.myChecks.push({ round: ev.round, target: ev.target, isWolf: ev.isWolf }); break;
        case 'witch_act': mem.myWitch.push({ round: ev.round, knife: ev.knife, save: ev.save, poison: ev.poison }); break;
        case 'hunter_shot': mem.myShots.push({ round: ev.round, target: ev.target }); break;
        case 'hunter_blocked': mem.blocked = ev.reason; break;
        default: break;
      }
    });

    if (mem.role === 'witch') {
      mem.antidote = !mem.myWitch.some(function (a) { return a.save; });
      mem.poison = !mem.myWitch.some(function (a) { return a.poison != null; });
    }
    mem.alive = view.alive.slice();
    mem.others = view.alive.filter(function (s) { return s !== view.seat; });
    mem.dead = view.seats.filter(function (s) { return !s.alive; }).map(function (s) { return s.seat; });
    return mem;
  }

  /* 某个座位已经确定的事实：翻牌身份，或"被狼人杀害（必是好人）"。 */
  function truthOf(mem, seat) {
    var info = mem.seatInfo[seat];
    if (!info) return null;
    if (info.role) {
      return { kind: info.role === 'wolf' ? 'wolf' : 'good', role: info.role, round: info.death ? info.death.round : null };
    }
    if (info.death && info.death.cause === 'wolf') {
      return { kind: 'good', role: null, round: info.death.round };
    }
    return null;
  }

  function findRevealed(mem, role) {
    var found = null;
    Object.keys(mem.seatInfo).forEach(function (k) {
      var info = mem.seatInfo[k];
      if (info.role === role && found == null) found = info.seat;
    });
    return found;
  }

  function claimersOf(mem, role, aliveOnly) {
    return Object.keys(mem.claims).map(Number).filter(function (s) {
      return mem.claims[s].role === role && (!aliveOnly || mem.seatInfo[s].alive);
    });
  }

  function dayOf(mem, round) {
    var found = null;
    mem.order.forEach(function (d) { if (d.round === round) found = d; });
    return found;
  }

  function seatLabel(seat) { return seat + '号'; }

  return {
    buildMemory: buildMemory,
    truthOf: truthOf,
    findRevealed: findRevealed,
    claimersOf: claimersOf,
    dayOf: dayOf,
    seatLabel: seatLabel,
    ROLE_NAME: ROLE_NAME
  };
}));
