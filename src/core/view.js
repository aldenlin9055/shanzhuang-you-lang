/* 《山庄有狼》信息隔离边界：buildView(state, seat) 只返回"该座位允许知道"的信息。
 *
 * 视图里只有：自己的身份、全场公开记录（state.log）、自己的私有记录（state.private[seat]）、
 * 公开的出局信息（出局且翻牌者的身份）、以及引擎此刻给该座位的合法操作。
 * 视图是深拷贝 + 深冻结：AI 读不到 state，也改不了视图（改不动就带不走别人的记忆）。
 * 正在进行的投票、别人的夜间行动、别人的身份一律不在视图里。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else { root.SZ = root.SZ || {}; root.SZ.view = factory(root.SZ.engine); }
}(typeof self !== 'undefined' ? self : this, function (engine) {
  'use strict';

  var PHASE = engine.PHASE;

  function publicPhase(state) {
    switch (state.phase) {
      case PHASE.NIGHT_WOLF:
      case PHASE.NIGHT_SEER:
      case PHASE.NIGHT_WITCH:
      case PHASE.NIGHT_RESOLVE:
        return 'night';
      case PHASE.HUNTER_SHOT: return 'hunter_shot';
      case PHASE.DAY_ANNOUNCE: return 'day_announce';
      case PHASE.DAY_SPEECH: return 'speech';
      case PHASE.DAY_VOTE: return 'vote';
      case PHASE.DAY_RESOLVE: return 'vote';
      case PHASE.PK_SPEECH: return 'pk_speech';
      case PHASE.PK_VOTE: return 'pk_vote';
      case PHASE.PK_RESOLVE: return 'pk_vote';
      case PHASE.DAY_RESULT: return 'day_result';
      case PHASE.GAME_OVER: return 'game_over';
      default: return 'unknown';
    }
  }

  function currentInfo(state) {
    if (state.phase === PHASE.DAY_SPEECH) return { speaker: state.day.order[state.day.idx] };
    if (state.phase === PHASE.PK_SPEECH) return { speaker: state.day.pk.order[state.day.pk.idx] };
    return {};
  }

  /* 该座位此刻被要求做什么（只含合法目标）。不在名单里则返回 null。 */
  function requestFor(state, seat) {
    var req = engine.pendingInput(state);
    if (!req || req.seats.indexOf(seat) < 0) return null;
    switch (req.type) {
      case 'wolf_kill':
        return { type: 'wolf_kill', options: req.options.slice(), team: req.team.slice() };
      case 'seer_check':
        return { type: 'seer_check', options: req.options.slice() };
      case 'witch':
        return {
          type: 'witch',
          hasAntidote: req.hasAntidote,
          hasPoison: req.hasPoison,
          knife: req.knife,
          canSave: req.canSave,
          canPoison: req.canPoison,
          poisonOptions: req.poisonOptions.slice(),
          selfIsTarget: req.selfIsTarget
        };
      case 'hunter_shot':
        return { type: 'hunter_shot', options: req.options.slice() };
      case 'speech':
        return { type: 'speech', kind: 'day' };
      case 'pk_speech':
        return { type: 'pk_speech', kind: 'pk', candidates: state.day.pk.candidates.slice() };
      case 'vote':
        return { type: 'vote', options: req.options.filter(function (s) { return s !== seat; }) };
      case 'pk_vote':
        return { type: 'pk_vote', options: req.options.slice() };
      default:
        return null;
    }
  }

  function deepCopy(v) { return JSON.parse(JSON.stringify(v)); }

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }

  function buildView(state, seat) {
    if (!(seat >= 1 && seat <= state.rules.seatCount)) throw new Error('座位号无效');
    var rules = state.rules;
    var me = state.players[seat - 1];
    var view = {
      seat: seat,
      self: { role: me.role, alive: me.alive },
      round: state.round,
      phase: publicPhase(state),
      alive: engine.aliveSeats(state),
      seats: state.players.map(function (p) {
        return {
          seat: p.seat,
          alive: p.alive,
          death: p.death ? { round: p.death.round, cause: p.death.cause } : null,
          role: (!p.alive && rules.revealRoleOnDeath) ? p.role : null
        };
      }),
      log: state.log.slice(),
      private: state.private[seat - 1].slice(),
      rules: {
        seatCount: rules.seatCount,
        roles: rules.roles.slice(),
        winMode: rules.winMode,
        tieRule: rules.tieRule,
        witchSelfSave: rules.witchSelfSave,
        witchSeesKnife: rules.witchSeesKnife,
        hunterPoisonedCanShoot: rules.hunterPoisonedCanShoot,
        revealRoleOnDeath: rules.revealRoleOnDeath
      },
      current: currentInfo(state),
      request: requestFor(state, seat),
      over: state.phase === PHASE.GAME_OVER ? { winner: state.winner, reason: state.winReason } : null
    };
    return deepFreeze(deepCopy(view));
  }

  /* 视图的顶层字段白名单（单元测试据此检查 AI 只拿到这些）。 */
  var VIEW_KEYS = ['seat', 'self', 'round', 'phase', 'alive', 'seats', 'log', 'private', 'rules', 'current', 'request', 'over'];

  return {
    buildView: buildView,
    requestFor: requestFor,
    publicPhase: publicPhase,
    deepCopy: deepCopy,
    deepFreeze: deepFreeze,
    VIEW_KEYS: VIEW_KEYS
  };
}));
