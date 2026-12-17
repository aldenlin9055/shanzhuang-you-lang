/* 《山庄有狼》发言解析：把一句中文发言/回答还原成结构化声明。
 * 所有玩家（真人和电脑）都只"听"文字，再用同一套规则解析 —— 电脑不会走任何旁路。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.SZ = root.SZ || {}; root.SZ.parse = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ROLE_WORDS = { '预言家': 'seer', '女巫': 'witch', '猎人': 'hunter', '平民': 'villager' };

  function collect(s, re, out) {
    var m;
    re.lastIndex = 0;
    while ((m = re.exec(s)) !== null) {
      for (var i = 1; i < m.length; i++) {
        if (m[i] != null) { out.push(+m[i]); break; }
      }
    }
  }

  function uniq(list) {
    var seen = {}, out = [];
    list.forEach(function (x) { if (!seen[x]) { seen[x] = true; out.push(x); } });
    return out;
  }

  function parseSpeech(text) {
    var out = {
      role: null,          // 跳身份：seer / witch / hunter / villager
      checks: [],          // 预言家报查验：{round, target, isWolf}
      accuse: [],          // "我怀疑 X 号"
      trust: [],           // "我认 X 号是好人"
      push: [],            // "这轮我投 X 号"
      save: null,          // 女巫报救人：{round, target}
      poison: null,        // 女巫报毒人：{round, target}
      antidoteLeft: null,  // 解药是否还在
      poisonLeft: null,    // 毒药是否还在
      gun: null            // 猎人报枪
    };
    var s = String(text == null ? '' : text);

    s = s.replace(/第(\d+)夜我查验了([1-7])号[，,]?(?:他|她|它)?是(狼人|好人)/g, function (m, r, t, res) {
      out.checks.push({ round: +r, target: +t, isWolf: res === '狼人' });
      return '，';
    });
    s = s.replace(/第(\d+)夜我给([1-7])号发了(金水|查杀)/g, function (m, r, t, res) {
      out.checks.push({ round: +r, target: +t, isWolf: res === '查杀' });
      return '，';
    });
    s = s.replace(/第(\d+)夜我用解药救了([1-7])号/g, function (m, r, t) {
      out.save = { round: +r, target: +t };
      return '，';
    });
    s = s.replace(/第(\d+)夜我用毒药毒了([1-7])号/g, function (m, r, t) {
      out.poison = { round: +r, target: +t };
      return '，';
    });

    if (/我还有解药/.test(s)) out.antidoteLeft = true;
    else if (/解药已经用掉了/.test(s)) out.antidoteLeft = false;
    if (/我还有毒药/.test(s)) out.poisonLeft = true;
    else if (/毒药已经用掉了/.test(s)) out.poisonLeft = false;
    if (/我的枪还在|我还有枪/.test(s)) out.gun = true;

    var m = s.match(/我是(预言家|女巫|猎人|平民)/);
    if (m) out.role = ROLE_WORDS[m[1]];

    collect(s, /(?:我认([1-7])号是好人|我信([1-7])号|我站边([1-7])号|我保([1-7])号)/g, out.trust);
    collect(s, /(?:我建议放逐|我今天出|今天出|这轮我投|我打算投|我要投|我投)([1-7])号/g, out.push);
    collect(s, /(?:我怀疑|我踩)([1-7])号/g, out.accuse);

    out.trust = uniq(out.trust);
    out.push = uniq(out.push);
    out.accuse = uniq(out.accuse);
    return out;
  }

  return { parseSpeech: parseSpeech };
}));
