/* 《山庄有狼》规则引擎 —— 纯逻辑状态机，不依赖浏览器。
 *
 * 状态里保存全部底牌与夜间行动（state.players / state.night / state.potions …）。
 * 任何 AI 都拿不到 state，只能拿到 view.js 生成的"该座位可见视图"（见 view.js）。
 *
 * 阶段：
 *   night_wolf → night_seer → night_witch → night_resolve（自动）
 *     → [hunter_shot] → day_announce（自动）→ day_speech → day_vote → day_resolve（自动）
 *     → [pk_speech → pk_vote → pk_resolve（自动）] → [hunter_shot] → day_result（自动）
 *     → 下一夜 或 game_over
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./rng.js'), require('./rules.js'));
  else { root.SZ = root.SZ || {}; root.SZ.engine = factory(root.SZ.rng, root.SZ.rules); }
}(typeof self !== 'undefined' ? self : this, function (rngMod, rulesMod) {
  'use strict';

  var ROLE = rulesMod.ROLE;

  var PHASE = {
    NIGHT_WOLF: 'night_wolf',
    NIGHT_SEER: 'night_seer',
    NIGHT_WITCH: 'night_witch',
    NIGHT_RESOLVE: 'night_resolve',
    HUNTER_SHOT: 'hunter_shot',
    DAY_ANNOUNCE: 'day_announce',
    DAY_SPEECH: 'day_speech',
    DAY_VOTE: 'day_vote',
    DAY_RESOLVE: 'day_resolve',
    PK_SPEECH: 'pk_speech',
    PK_VOTE: 'pk_vote',
    PK_RESOLVE: 'pk_resolve',
    DAY_RESULT: 'day_result',
    GAME_OVER: 'game_over'
  };

  var AUTO_PHASES = [PHASE.NIGHT_RESOLVE, PHASE.DAY_ANNOUNCE, PHASE.DAY_RESOLVE, PHASE.PK_RESOLVE, PHASE.DAY_RESULT];
  var DAY_PHASES = [PHASE.DAY_ANNOUNCE, PHASE.DAY_SPEECH, PHASE.DAY_VOTE, PHASE.DAY_RESULT, PHASE.PK_SPEECH, PHASE.PK_VOTE];

  function illegal(message, code) {
    var e = new Error(message);
    e.name = 'GameError';
    e.code = code || 'illegal';
    return e;
  }

  function normalizeSeed(seed) {
    if (seed == null) return ((Date.now() & 0x7fffffff) ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    if (typeof seed === 'string') return rngMod.hashString(seed);
    if (typeof seed === 'number' && isFinite(seed)) return seed >>> 0;
    throw illegal('种子无效', 'bad_seed');
  }

  // ---------- 基础查询 ----------
  function isAlive(state, seat) { return state.players[seat - 1].alive; }
  function roleOf(state, seat) { return state.players[seat - 1].role; }
  function aliveSeats(state) {
    return state.players.filter(function (p) { return p.alive; }).map(function (p) { return p.seat; });
  }
  function seatsOfRole(state, role, aliveOnly) {
    return state.players.filter(function (p) { return p.role === role && (!aliveOnly || p.alive); })
      .map(function (p) { return p.seat; });
  }
  function isAutoPhase(state) { return AUTO_PHASES.indexOf(state.phase) >= 0; }
  function isDayPhase(state) { return DAY_PHASES.indexOf(state.phase) >= 0; }

  function pushLog(state, ev) {
    ev.seq = state.log.length;
    ev.round = state.round;
    state.log.push(ev);
    return ev;
  }
  function pushPrivate(state, seat, ev) {
    ev.round = state.round;
    state.private[seat - 1].push(ev);
    return ev;
  }
  function cloneVotes(votes) {
    var out = {};
    Object.keys(votes).forEach(function (k) { out[k] = votes[k]; });
    return out;
  }
  function countVotes(votes) {
    var tally = {};
    Object.keys(votes).forEach(function (v) {
      var t = votes[v];
      if (t == null) return;
      tally[t] = (tally[t] || 0) + 1;
    });
    return tally;
  }
  function topOf(tally) {
    var max = 0;
    Object.keys(tally).forEach(function (t) { if (tally[t] > max) max = tally[t]; });
    var top = Object.keys(tally).filter(function (t) { return tally[t] === max; })
      .map(Number).sort(function (a, b) { return a - b; });
    return { max: max, top: top };
  }
  function requireTarget(value, options, label) {
    if (typeof value !== 'number' || options.indexOf(value) < 0) throw illegal(label + '目标无效', 'bad_target');
    return value;
  }
  function requireText(value) {
    if (typeof value !== 'string') throw illegal('发言内容必须是文字', 'bad_text');
    var t = value.replace(/\s+/g, ' ').trim();
    if (!t) throw illegal('发言不能为空', 'bad_text');
    if (t.length > 300) throw illegal('发言太长（最多 300 字）', 'bad_text');
    return t;
  }

  // ---------- 建局 ----------
  function createGame(options) {
    options = options || {};
    var rules = rulesMod.normalizeRules(options.rules);
    var seed = normalizeSeed(options.seed);
    var rng = rngMod.makeRng(seed);
    var roles = rng.shuffle(rules.roles.slice());
    var humanSeat = options.humanSeat == null ? null : options.humanSeat;
    if (humanSeat != null && !(humanSeat >= 1 && humanSeat <= rules.seatCount)) throw illegal('座位号无效', 'bad_seat');
    if (options.forceRole) {           // 仅供测试：指定真人身份
      if (!humanSeat) throw illegal('forceRole 需要 humanSeat', 'bad_option');
      var idx = roles.indexOf(options.forceRole);
      if (idx < 0) throw illegal('该配置没有这个身份', 'bad_option');
      var tmp = roles[humanSeat - 1];
      roles[humanSeat - 1] = roles[idx];
      roles[idx] = tmp;
    }
    var players = [];
    for (var i = 0; i < rules.seatCount; i++) {
      players.push({ seat: i + 1, role: roles[i], alive: true, death: null });
    }
    var state = {
      rules: rules,
      seed: seed,
      humanSeat: humanSeat,
      round: 1,
      phase: null,
      players: players,
      potions: { antidote: true, poison: true },
      hunterSeat: players.filter(function (p) { return p.role === ROLE.HUNTER; })[0].seat,
      hunterShot: false,
      night: null,
      day: null,
      pendingShot: null,
      nights: [],
      days: [],
      shots: [],
      log: [],
      private: [],
      qa: {},
      winner: null,
      winReason: null
    };
    for (i = 0; i < rules.seatCount; i++) state.private.push([]);
    for (i = 0; i < rules.seatCount; i++) {
      if (players[i].role === ROLE.WOLF) {
        pushPrivate(state, i + 1, {
          type: 'wolf_team',
          mates: players.filter(function (x) { return x.role === ROLE.WOLF && x.seat !== i + 1; })
            .map(function (x) { return x.seat; })
        });
      }
    }
    startNight(state);
    return state;
  }

  // ---------- 夜晚 ----------
  function speechOrder(state) {
    var n = state.rules.seatCount;
    var start = ((state.round - 1) % n) + 1;      // 第 n 轮从 n 号位起按座位号顺序发言
    var order = [];
    for (var k = 0; k < n; k++) {
      var s = ((start - 1 + k) % n) + 1;
      if (isAlive(state, s)) order.push(s);
    }
    return order;
  }

  function uncheckedAlive(state, seer) {
    var checked = {};
    state.private[seer - 1].forEach(function (ev) { if (ev.type === 'seer_check') checked[ev.target] = true; });
    return aliveSeats(state).filter(function (s) { return s !== seer && !checked[s]; });
  }

  function startNight(state) {
    state.phase = PHASE.NIGHT_WOLF;
    state.night = { round: state.round, wolfTarget: null, seerCheck: null, witch: null };
    state.day = null;
    state.pendingShot = null;
    pushLog(state, { type: 'night_start' });
  }

  function enterAfterWolf(state) {
    var seer = seatsOfRole(state, ROLE.SEER, true)[0];
    if (seer && uncheckedAlive(state, seer).length) state.phase = PHASE.NIGHT_SEER;
    else enterAfterSeer(state);
  }

  function enterAfterSeer(state) {
    var witch = seatsOfRole(state, ROLE.WITCH, true)[0];
    if (witch && (state.potions.antidote || state.potions.poison)) state.phase = PHASE.NIGHT_WITCH;
    else state.phase = PHASE.NIGHT_RESOLVE;
  }

  function kill(state, seat, cause, context) {
    var p = state.players[seat - 1];
    if (!p.alive) throw illegal('该玩家已经出局', 'already_dead');
    p.alive = false;
    p.death = { round: state.round, cause: cause };
    pushLog(state, {
      type: 'death',
      seat: seat,
      cause: cause,
      context: context,
      role: state.rules.revealRoleOnDeath ? p.role : null
    });
  }

  function resolveNight(state) {
    var n = state.night;
    var rules = state.rules;
    var witch = n.witch || { save: false, poison: null, knife: null };
    var deaths = [];
    // 毒药与刀口落在同一人身上时只死一次，按毒杀算（被毒杀的猎人不能开枪）
    if (n.wolfTarget != null && !witch.save) deaths.push({ seat: n.wolfTarget, cause: witch.poison === n.wolfTarget ? 'poison' : 'wolf' });
    if (witch.poison != null && witch.poison !== n.wolfTarget) deaths.push({ seat: witch.poison, cause: 'poison' });
    var rec = {
      round: state.round,
      wolfTarget: n.wolfTarget,
      saved: !!witch.save,
      seerCheck: n.seerCheck,
      witch: witch,
      deaths: []
    };
    deaths.forEach(function (d) {
      rec.deaths.push({ seat: d.seat, cause: d.cause, role: roleOf(state, d.seat) });
      kill(state, d.seat, d.cause, 'night');
    });
    state.nights.push(rec);
    var hunterDeath = deaths.filter(function (d) { return d.seat === state.hunterSeat; })[0];
    if (hunterDeath && (hunterDeath.cause !== 'poison' || rules.hunterPoisonedCanShoot)) {
      state.pendingShot = { seat: state.hunterSeat, context: 'night' };
      state.phase = PHASE.HUNTER_SHOT;
    } else {
      if (hunterDeath) pushPrivate(state, state.hunterSeat, { type: 'hunter_blocked', reason: 'poison' });
      startDay(state);
    }
  }

  // ---------- 白天 ----------
  function checkWinner(state) {
    var wolves = 0, gods = 0, villagers = 0;
    state.players.forEach(function (p) {
      if (!p.alive) return;
      if (p.role === ROLE.WOLF) wolves++;
      else if (p.role === ROLE.VILLAGER) villagers++;
      else gods++;
    });
    if (state.rules.winMode === 'side') {
      if (villagers === 0) return { winner: 'wolf', reason: '平民全部出局' };
      if (gods === 0) return { winner: 'wolf', reason: '神职全部出局' };
    } else if (gods + villagers === 0) {
      return { winner: 'wolf', reason: '好人全部出局' };
    }
    if (wolves === 0) return { winner: 'good', reason: '所有狼人出局' };
    return null;
  }

  function finish(state, w) {
    if (state.day && state.days.indexOf(state.day) < 0) state.days.push(state.day);
    state.phase = PHASE.GAME_OVER;
    state.winner = w.winner;
    state.winReason = w.reason;
    pushLog(state, { type: 'game_over', winner: w.winner, reason: w.reason });
  }

  function startDay(state) {
    var last = state.nights[state.nights.length - 1];
    var deaths = last ? last.deaths : [];
    var w = checkWinner(state);
    if (w) { finish(state, w); return; }
    state.day = {
      round: state.round,
      order: speechOrder(state),
      idx: 0,
      speeches: [],
      votes: {},
      vote: null,
      pk: null,
      nightDeaths: deaths.map(function (d) { return { seat: d.seat, cause: d.cause, role: d.role }; })
    };
    pushLog(state, {
      type: 'day_start',
      deaths: deaths.map(function (d) { return { seat: d.seat, cause: d.cause, role: d.role }; }),
      peaceful: deaths.length === 0
    });
    state.phase = PHASE.DAY_ANNOUNCE;
  }

  function exile(state, seat) {
    kill(state, seat, 'exile', 'day');
    if (seat === state.hunterSeat && !state.hunterShot) {
      state.pendingShot = { seat: seat, context: 'day' };
      state.phase = PHASE.HUNTER_SHOT;
    } else {
      state.phase = PHASE.DAY_RESULT;
    }
  }

  function resolveVote(state) {
    var d = state.day;
    var tally = countVotes(d.votes);
    var t = topOf(tally);
    var result = 'peace', exiled = null, candidates = [];
    if (t.max > 0 && t.top.length === 1) {
      result = 'exile';
      exiled = t.top[0];
    } else if (t.max > 0 && t.top.length > 1) {
      var voters = aliveSeats(state).filter(function (s) { return t.top.indexOf(s) < 0; });
      if (state.rules.tieRule === 'pk' && voters.length > 0) { result = 'pk'; candidates = t.top; }
      else result = 'peace';
    }
    d.vote = { votes: cloneVotes(d.votes), tally: tally, result: result, exiled: exiled, candidates: candidates.slice() };
    pushLog(state, {
      type: 'vote_result',
      votes: cloneVotes(d.votes),
      tally: tally,
      result: result,
      exiled: exiled,
      candidates: candidates.slice()
    });
    if (result === 'exile') {
      exile(state, exiled);
    } else if (result === 'pk') {
      d.pk = { candidates: candidates.slice(), order: candidates.slice(), idx: 0, speeches: [], votes: {}, result: null, exiled: null };
      state.phase = PHASE.PK_SPEECH;
    } else {
      state.phase = PHASE.DAY_RESULT;
    }
  }

  function resolvePk(state) {
    var pk = state.day.pk;
    var tally = countVotes(pk.votes);
    var t = topOf(tally);
    var result = 'peace', exiled = null;
    if (t.max > 0 && t.top.length === 1) { result = 'exile'; exiled = t.top[0]; }
    pk.result = result;
    pk.exiled = exiled;
    pushLog(state, { type: 'pk_result', votes: cloneVotes(pk.votes), tally: tally, result: result, exiled: exiled });
    if (result === 'exile') exile(state, exiled);
    else state.phase = PHASE.DAY_RESULT;
  }

  function afterDayResult(state) {
    if (state.day && state.days.indexOf(state.day) < 0) state.days.push(state.day);
    var w = checkWinner(state);
    if (w) { finish(state, w); return; }
    state.round += 1;
    startNight(state);
  }

  // ---------- 当前需要的输入 ----------
  /* 返回当前阶段需要的操作：{type, seats:[需要操作的座位], options…}；自动阶段返回 null。 */
  function pendingInput(state) {
    var phase = state.phase;
    switch (phase) {
      case PHASE.NIGHT_WOLF: {
        var wolves = seatsOfRole(state, ROLE.WOLF, true);
        if (!wolves.length) throw illegal('没有存活的狼人，状态异常', 'broken');
        var leader = wolves[0];
        if (state.humanSeat && wolves.indexOf(state.humanSeat) >= 0) leader = state.humanSeat;
        return {
          type: 'wolf_kill',
          seats: [leader],
          team: wolves,
          options: aliveSeats(state).filter(function (s) { return wolves.indexOf(s) < 0; })
        };
      }
      case PHASE.NIGHT_SEER: {
        var seer = seatsOfRole(state, ROLE.SEER, true)[0];
        return { type: 'seer_check', seats: [seer], options: uncheckedAlive(state, seer) };
      }
      case PHASE.NIGHT_WITCH: {
        var witch = seatsOfRole(state, ROLE.WITCH, true)[0];
        var hasA = state.potions.antidote, hasP = state.potions.poison;
        var seesKnife = hasA || state.rules.witchSeesKnife === 'always';
        var knife = seesKnife ? state.night.wolfTarget : null;
        var selfSave = state.rules.witchSelfSave;
        var canSelf = selfSave === 'always' || (selfSave === 'firstNight' && state.round === 1);
        return {
          type: 'witch',
          seats: [witch],
          hasAntidote: hasA,
          hasPoison: hasP,
          knife: knife,
          canSave: hasA && knife != null && (knife !== witch || canSelf),
          canPoison: hasP,
          poisonOptions: aliveSeats(state).filter(function (s) { return s !== witch; }),
          selfIsTarget: knife === witch
        };
      }
      case PHASE.HUNTER_SHOT:
        return {
          type: 'hunter_shot',
          seats: [state.pendingShot.seat],
          options: aliveSeats(state).filter(function (s) { return s !== state.pendingShot.seat; })
        };
      case PHASE.DAY_SPEECH:
        return { type: 'speech', seats: [state.day.order[state.day.idx]], order: state.day.order.slice(), idx: state.day.idx };
      case PHASE.DAY_VOTE:
        return {
          type: 'vote',
          seats: aliveSeats(state).filter(function (s) { return !(s in state.day.votes); }),
          options: aliveSeats(state)
        };
      case PHASE.PK_SPEECH:
        return { type: 'pk_speech', seats: [state.day.pk.order[state.day.pk.idx]], order: state.day.pk.order.slice(), idx: state.day.pk.idx };
      case PHASE.PK_VOTE:
        return {
          type: 'pk_vote',
          seats: aliveSeats(state).filter(function (s) {
            return state.day.pk.candidates.indexOf(s) < 0 && !(s in state.day.pk.votes);
          }),
          options: state.day.pk.candidates.slice()
        };
      default:
        return null;
    }
  }

  // ---------- 玩家提交操作 ----------
  function submit(state, seat, action) {
    var req = pendingInput(state);
    if (!req) throw illegal('当前阶段不需要操作', 'no_input');
    if (req.seats.indexOf(seat) < 0) throw illegal('该座位现在不能操作', 'not_your_turn');
    // 猎人开枪是死亡结算的一部分：猎人此时已经出局，但仍要操作
    if (!isAlive(state, seat) && req.type !== 'hunter_shot') throw illegal('出局玩家不能操作', 'dead');
    if (!action || typeof action !== 'object' || action.type !== req.type) throw illegal('操作类型不匹配', 'bad_action');

    switch (req.type) {
      case 'wolf_kill': {
        var victim = requireTarget(action.target, req.options, '袭击');
        state.night.wolfTarget = victim;
        req.team.forEach(function (w) { pushPrivate(state, w, { type: 'wolf_kill', target: victim }); });
        enterAfterWolf(state);
        break;
      }
      case 'seer_check': {
        var ct = requireTarget(action.target, req.options, '查验');
        var isWolf = roleOf(state, ct) === ROLE.WOLF;
        state.night.seerCheck = { target: ct, isWolf: isWolf };
        pushPrivate(state, seat, { type: 'seer_check', target: ct, isWolf: isWolf });
        enterAfterSeer(state);
        break;
      }
      case 'witch': {
        var save = action.save === true;
        var poison = action.poison == null ? null : action.poison;
        if (save && !req.canSave) throw illegal('现在不能用解药', 'bad_action');
        if (poison != null) {
          if (!req.canPoison) throw illegal('毒药已经用掉了', 'bad_action');
          if (req.poisonOptions.indexOf(poison) < 0) throw illegal('毒药目标无效', 'bad_target');
        }
        if (save && poison != null) throw illegal('同一夜只能用一瓶药', 'bad_action');
        state.night.witch = { save: save, poison: poison, knife: req.knife };
        if (save) state.potions.antidote = false;
        if (poison != null) state.potions.poison = false;
        pushPrivate(state, seat, { type: 'witch_act', knife: req.knife, save: save, poison: poison });
        state.phase = PHASE.NIGHT_RESOLVE;
        break;
      }
      case 'hunter_shot': {
        var ps = state.pendingShot;
        var shot = action.target == null ? null : requireTarget(action.target, req.options, '开枪');
        if (shot != null) {
          state.hunterShot = true;
          kill(state, shot, 'shot', 'shot');
        }
        state.shots.push({ round: state.round, context: ps.context, hunter: seat, target: shot });
        pushLog(state, { type: 'hunter_shot', hunter: seat, target: shot });
        pushPrivate(state, seat, { type: 'hunter_shot', target: shot });
        state.pendingShot = null;
        if (ps.context === 'night') startDay(state);
        else state.phase = PHASE.DAY_RESULT;
        break;
      }
      case 'speech': {
        var text = requireText(action.text);
        var d = state.day;
        d.speeches.push({ seat: seat, text: text });
        pushLog(state, { type: 'speech', seat: seat, text: text });
        d.idx += 1;
        if (d.idx >= d.order.length) state.phase = PHASE.DAY_VOTE;
        break;
      }
      case 'pk_speech': {
        var ptext = requireText(action.text);
        var pk = state.day.pk;
        pk.speeches.push({ seat: seat, text: ptext });
        pushLog(state, { type: 'pk_speech', seat: seat, text: ptext });
        pk.idx += 1;
        if (pk.idx >= pk.order.length) state.phase = PHASE.PK_VOTE;
        break;
      }
      case 'vote': {
        var vt = action.target == null ? null : requireTarget(action.target, req.options.filter(function (s) { return s !== seat; }), '投票');
        state.day.votes[seat] = vt;
        if (req.seats.length === 1) state.phase = PHASE.DAY_RESOLVE;
        break;
      }
      case 'pk_vote': {
        var pt = action.target == null ? null : requireTarget(action.target, req.options, 'PK 投票');
        state.day.pk.votes[seat] = pt;
        if (req.seats.length === 1) state.phase = PHASE.PK_RESOLVE;
        break;
      }
      default:
        throw illegal('未知的操作类型', 'bad_action');
    }
    return state;
  }

  /* 自动阶段推进（夜晚结算、天亮、放逐结算、进入下一夜）。 */
  function advance(state) {
    switch (state.phase) {
      case PHASE.NIGHT_RESOLVE: resolveNight(state); break;
      case PHASE.DAY_ANNOUNCE: state.day.idx = 0; state.phase = PHASE.DAY_SPEECH; break;
      case PHASE.DAY_RESOLVE: resolveVote(state); break;
      case PHASE.PK_RESOLVE: resolvePk(state); break;
      case PHASE.DAY_RESULT: afterDayResult(state); break;
      default: throw illegal('当前阶段不能自动推进', 'no_auto');
    }
    return state;
  }

  /* 白天追问（全场公开）。answer 由调用方（AI 模块）基于被问者的视图生成。 */
  function recordQA(state, asker, target, question, answer) {
    if (!isDayPhase(state)) throw illegal('只有白天可以追问', 'bad_phase');
    if (!isAlive(state, asker)) throw illegal('出局后不能追问', 'dead');
    if (!isAlive(state, target)) throw illegal('不能追问已出局的玩家', 'bad_target');
    if (asker === target) throw illegal('不能追问自己', 'bad_target');
    if (typeof question !== 'string' || !question.trim()) throw illegal('问题不能为空', 'bad_text');
    if (typeof answer !== 'string' || !answer.trim()) throw illegal('回答不能为空', 'bad_text');
    var key = 'r' + state.round;
    var qa = state.qa[key] || (state.qa[key] = { total: 0, byTarget: {} });
    if (qa.total >= state.rules.questionLimitPerRound) throw illegal('本轮追问次数已用完', 'limit');
    if ((qa.byTarget[target] || 0) >= state.rules.questionLimitPerTarget) throw illegal('本轮已经问过这位玩家', 'limit');
    qa.total += 1;
    qa.byTarget[target] = (qa.byTarget[target] || 0) + 1;
    return pushLog(state, {
      type: 'qa',
      asker: asker,
      target: target,
      question: question.trim().slice(0, 80),
      answer: answer.trim().slice(0, 400)
    });
  }

  function qaRemaining(state, asker) {
    var qa = state.qa['r' + state.round] || { total: 0, byTarget: {} };
    return {
      total: Math.max(0, state.rules.questionLimitPerRound - qa.total),
      byTarget: state.players.filter(function (p) { return p.alive && p.seat !== asker; })
        .map(function (p) { return { seat: p.seat, left: Math.max(0, state.rules.questionLimitPerTarget - (qa.byTarget[p.seat] || 0)) }; })
    };
  }

  /* 结算时公开：全员身份 + 每夜行动记录 + 每天投票。 */
  function reveal(state) {
    return {
      winner: state.winner,
      reason: state.winReason,
      round: state.round,
      players: state.players.map(function (p) {
        return { seat: p.seat, role: p.role, alive: p.alive, death: p.death ? { round: p.death.round, cause: p.death.cause } : null };
      }),
      nights: state.nights.map(function (n) {
        return { round: n.round, wolfTarget: n.wolfTarget, saved: n.saved, seerCheck: n.seerCheck, witch: n.witch, deaths: n.deaths.slice() };
      }),
      days: state.days.map(function (d) {
        return {
          round: d.round,
          nightDeaths: d.nightDeaths.slice(),
          vote: d.vote,
          pk: d.pk ? { candidates: d.pk.candidates.slice(), votes: d.pk.votes, result: d.pk.result, exiled: d.pk.exiled } : null
        };
      }),
      shots: state.shots.slice()
    };
  }

  return {
    PHASE: PHASE,
    createGame: createGame,
    pendingInput: pendingInput,
    submit: submit,
    advance: advance,
    recordQA: recordQA,
    qaRemaining: qaRemaining,
    reveal: reveal,
    checkWinner: checkWinner,
    isAlive: isAlive,
    roleOf: roleOf,
    aliveSeats: aliveSeats,
    seatsOfRole: seatsOfRole,
    isAutoPhase: isAutoPhase,
    isDayPhase: isDayPhase
  };
}));
