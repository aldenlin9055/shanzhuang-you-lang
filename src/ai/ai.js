/* 《山庄有狼》电脑玩家入口。
 * 三个函数都只接收"该座位可见的视图"：
 *   decide(view)  → 夜晚行动 / 投票 / 开枪
 *   speech(view)  → 白天发言 / PK 发言
 *   answer(view, question) → 回答真人的追问
 * 本模块（以及它引用的全部 AI 文件）不引用 engine.js —— 拿不到引擎状态，就不可能偷看底牌。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./policy.js'), require('./speech.js'), require('./belief.js'), require('./memory.js'), require('./parse.js'));
  } else {
    root.SZ = root.SZ || {};
    root.SZ.ai = factory(root.SZ.policy, root.SZ.speech, root.SZ.belief, root.SZ.memory, root.SZ.parse);
  }
}(typeof self !== 'undefined' ? self : this, function (policy, speech, belief, memory, parse) {
  'use strict';

  return {
    decide: policy.decide,
    speech: speech.speech,
    answer: speech.answer,
    makeCtx: policy.makeCtx,
    computeBelief: belief.computeBelief,
    buildMemory: memory.buildMemory,
    parseSpeech: parse.parseSpeech,
    getWorlds: belief.getWorlds
  };
}));
