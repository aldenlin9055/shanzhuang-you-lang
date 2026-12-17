/* 《山庄有狼》规则配置：身份、默认规则、规则说明文字。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.SZ = root.SZ || {}; root.SZ.rules = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ROLE = { WOLF: 'wolf', SEER: 'seer', WITCH: 'witch', HUNTER: 'hunter', VILLAGER: 'villager' };
  var ROLE_NAME = { wolf: '狼人', seer: '预言家', witch: '女巫', hunter: '猎人', villager: '平民' };
  var GODS = ['seer', 'witch', 'hunter'];
  var SEAT_NAMES = ['管家', '画家', '医生', '诗人', '商人', '女仆', '园丁'];
  var CAUSE_NAME = { wolf: '被狼人袭击', poison: '被毒药毒杀', exile: '被投票放逐', shot: '被猎人开枪带走' };

  /* 默认规则 = 7 人标准局：3 狼人 + 预言家 + 女巫 + 猎人 + 1 平民，屠边。 */
  var DEFAULT_RULES = {
    seatCount: 7,
    roles: ['wolf', 'wolf', 'wolf', 'seer', 'witch', 'hunter', 'villager'],
    winMode: 'side',                 // side = 屠边；city = 屠城
    tieRule: 'pk',                   // pk = 平票进入 PK 再投一次（仍平票则平安日）；peace = 平票直接平安日
    witchSelfSave: 'firstNight',     // firstNight = 首夜可自救；always = 始终可自救；never = 不能自救
    witchSeesKnife: 'withAntidote',  // withAntidote = 还有解药时才能看到刀口；always = 每夜都能看到
    hunterPoisonedCanShoot: false,   // 猎人被毒杀时不能开枪
    revealRoleOnDeath: true,         // 出局即翻牌
    questionLimitPerRound: 3,
    questionLimitPerTarget: 1
  };

  function count(list, value) {
    var n = 0;
    for (var i = 0; i < list.length; i++) if (list[i] === value) n++;
    return n;
  }

  function normalizeRules(input) {
    var r = {};
    var k;
    for (k in DEFAULT_RULES) r[k] = DEFAULT_RULES[k];
    if (input) {
      for (k in input) {
        if (Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined) r[k] = input[k];
      }
    }
    if (r.seatCount !== 7) throw new Error('本引擎只支持 7 人局');
    if (!Array.isArray(r.roles) || r.roles.length !== 7) throw new Error('身份列表必须是 7 项');
    var valid = ['wolf', 'seer', 'witch', 'hunter', 'villager'];
    r.roles.forEach(function (x) { if (valid.indexOf(x) < 0) throw new Error('未知身份: ' + x); });
    if (count(r.roles, 'wolf') < 1 || count(r.roles, 'villager') < 1 ||
        count(r.roles, 'seer') !== 1 || count(r.roles, 'witch') !== 1 || count(r.roles, 'hunter') !== 1) {
      throw new Error('身份配置必须包含预言家、女巫、猎人各一名，且至少一名狼人和一名平民');
    }
    if (['side', 'city'].indexOf(r.winMode) < 0) throw new Error('winMode 只能是 side 或 city');
    if (['pk', 'peace'].indexOf(r.tieRule) < 0) throw new Error('tieRule 只能是 pk 或 peace');
    if (['firstNight', 'always', 'never'].indexOf(r.witchSelfSave) < 0) throw new Error('witchSelfSave 取值无效');
    if (['withAntidote', 'always'].indexOf(r.witchSeesKnife) < 0) throw new Error('witchSeesKnife 取值无效');
    return Object.freeze(r);
  }

  function describeRules(r) {
    var wolves = count(r.roles, 'wolf');
    var villagers = count(r.roles, 'villager');
    var lines = [];
    lines.push('配置：7 人局 —— ' + wolves + ' 名狼人、预言家、女巫、猎人、' + villagers + ' 名平民；身份每局随机分配。');
    lines.push(r.winMode === 'side'
      ? '胜负（屠边）：狼人杀光全部神职（预言家／女巫／猎人）或杀光全部平民即胜；好人放逐或击杀全部狼人即胜。'
      : '胜负（屠城）：狼人杀光全部好人即胜；好人杀光全部狼人即胜。');
    lines.push(r.tieRule === 'pk'
      ? '平票：最高票并列者进入 PK —— 各自再发言一次，其余存活玩家重新投票（PK 候选人不能投票）；仍平票或全部弃票则平安日，无人出局。'
      : '平票：最高票并列时平安日，无人出局。');
    lines.push('夜晚顺序：狼人选择袭击对象 → 预言家查验一名玩家 → 女巫用药（解药／毒药，每夜最多用一瓶）→ 结算死亡。');
    lines.push('女巫：' + (r.witchSelfSave === 'firstNight' ? '首夜可以自救，之后不能自救。'
      : r.witchSelfSave === 'always' ? '可以自救。' : '不能自救。') +
      (r.witchSeesKnife === 'withAntidote' ? '只有手里还有解药时才能看到当晚的刀口。' : '每夜都能看到刀口。'));
    lines.push('猎人：出局时（被放逐或被狼人袭击）可以开枪带走一名存活玩家；被毒药毒杀时' + (r.hunterPoisonedCanShoot ? '仍可' : '不能') + '开枪。');
    lines.push(r.revealRoleOnDeath ? '出局即翻牌：玩家出局后公开身份。' : '出局不翻牌。');
    lines.push('同时达成双方胜利条件时，判狼人胜。');
    lines.push('追问：白天可以追问电脑玩家，每轮最多 ' + r.questionLimitPerRound + ' 次，同一位玩家每轮最多 ' + r.questionLimitPerTarget + ' 次；问答全场公开。');
    return lines;
  }

  return {
    ROLE: ROLE,
    ROLE_NAME: ROLE_NAME,
    GODS: GODS,
    SEAT_NAMES: SEAT_NAMES,
    CAUSE_NAME: CAUSE_NAME,
    DEFAULT_RULES: DEFAULT_RULES,
    normalizeRules: normalizeRules,
    describeRules: describeRules
  };
}));
