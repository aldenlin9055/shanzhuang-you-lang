/* 《山庄有狼》对局驱动：把引擎和 AI 接起来。
 * next() 告诉调用方下一步是什么：自动推进 / 某个座位由电脑行动 / 等真人操作。
 * 浏览器界面和 Node 自动对局共用这一份逻辑。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'), require('./view.js'));
  else { root.SZ = root.SZ || {}; root.SZ.runner = factory(root.SZ.engine, root.SZ.view); }
}(typeof self !== 'undefined' ? self : this, function (engine, view) {
  'use strict';

  function createRunner(options) {
    var state = options.state;
    var ai = options.ai;
    var controllers = options.controllers || {};      // seat -> 'human' | 'ai' | 'bot'
    var bot = options.bot || null;                     // controllers[s] === 'bot' 时使用的"替身玩家"

    function controllerOf(seat) { return controllers[seat] || 'ai'; }

    function next() {
      if (state.phase === engine.PHASE.GAME_OVER) return { kind: 'done' };
      var req = engine.pendingInput(state);
      if (!req) return { kind: 'auto', phase: state.phase };
      var agentSeat = null, humanSeats = [];
      for (var i = 0; i < req.seats.length; i++) {
        var s = req.seats[i];
        var c = controllerOf(s);
        if (c === 'ai' || (c === 'bot' && bot)) { if (agentSeat == null) agentSeat = s; }
        else humanSeats.push(s);
      }
      if (agentSeat != null) {
        return { kind: 'agent', seat: agentSeat, controller: controllerOf(agentSeat), request: view.requestFor(state, agentSeat) };
      }
      if (humanSeats.length) {
        return { kind: 'human', seat: humanSeats[0], request: view.requestFor(state, humanSeats[0]) };
      }
      return { kind: 'error', message: '没有可以执行的控制器' };
    }

    /* 执行一步（自动推进或电脑行动）；轮到真人时原样返回，不做任何事。 */
    function step() {
      var n = next();
      if (n.kind === 'auto') { engine.advance(state); return n; }
      if (n.kind === 'agent') {
        var v = view.buildView(state, n.seat);
        var action;
        var isSpeech = n.request.type === 'speech' || n.request.type === 'pk_speech';
        if (n.controller === 'bot') action = isSpeech ? bot.speech(v) : bot.decide(v);
        else if (isSpeech) action = ai.speech(v);
        else action = ai.decide(v);
        engine.submit(state, n.seat, action);
        n.action = action;
        return n;
      }
      return n;
    }

    /* 真人狼人夜晚行动时，电脑队友给出的建议（各自基于自己的视图独立计算）。 */
    function wolfHints(humanSeat) {
      var req = engine.pendingInput(state);
      if (!req || req.type !== 'wolf_kill') return [];
      return req.team.filter(function (s) { return s !== humanSeat && controllerOf(s) === 'ai'; })
        .map(function (s) {
          var v = view.buildView(state, s);
          var action = ai.decide(v, { type: 'wolf_kill', options: req.options.slice() });
          return { seat: s, target: action.target };
        });
    }

    /* 真人追问某个电脑玩家：被问者只能用自己的视图回答。 */
    function ask(asker, target, question) {
      var v = view.buildView(state, target);
      var ans = ai.answer(v, question);
      return engine.recordQA(state, asker, target, question, ans.text);
    }

    return { state: state, next: next, step: step, wolfHints: wolfHints, ask: ask, controllerOf: controllerOf };
  }

  return { createRunner: createRunner };
}));
