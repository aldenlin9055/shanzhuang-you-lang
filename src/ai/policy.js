/* 《山庄有狼》电脑玩家的行动决策：夜晚行动、投票、开枪。
 * 全部是 view（+ 可选的合法目标列表）的纯函数，不读引擎状态。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./memory.js'), require('./belief.js'), require('../core/rng.js'));
  else { root.SZ = root.SZ || {}; root.SZ.policy = factory(root.SZ.memory, root.SZ.belief, root.SZ.rng); }
}(typeof self !== 'undefined' ? self : this, function (memory, beliefMod, rngMod) {
  'use strict';

  /* 决策随机数的种子：公开记录 + 轮次 + 阶段 + 请求类型（+ 座位；狼人用 'wolf' 以便队友做出同样的选择）。 */
  function decisionKey(view) {
    return JSON.stringify([
      view.round,
      view.phase,
      view.log,
      view.request ? view.request.type : null,
      view.self.role === 'wolf' ? 'wolf' : view.seat
    ]);
  }

  function makeCtx(view) {
    var mem = memory.buildMemory(view);
    var belief = beliefMod.computeBelief(view, mem);
    var isWolf = mem.role === 'wolf';
    var pub = isWolf ? beliefMod.computeBelief(view, mem, { asPublic: true }) : belief;
    return {
      view: view, mem: mem, belief: belief, pub: pub,
      role: mem.role, me: mem.me, isWolf: isWolf,
      rng: rngMod.rngFrom(JSON.stringify(view), 'ctx')
    };
  }

  function rngFor(ctx, salt) { return rngMod.rngFrom(decisionKey(ctx.view), salt); }

  function isMate(ctx, s) { return ctx.mem.mates.indexOf(s) >= 0; }

  /* 两个预言家对跳时我站哪边：按后验概率；证据完全相同时先跳的更可信。狼人站悍跳的队友那边。 */
  function seerStance(ctx, b) {
    var mem = ctx.mem;
    var claimers = memory.claimersOf(mem, 'seer', true).filter(function (s) { return s !== ctx.me; });
    if (claimers.length < 2) return null;
    claimers.sort(function (x, y) {
      return (b.pRole[y].seer - b.pRole[x].seer) || ((mem.claims[x].seq || 0) - (mem.claims[y].seq || 0)) || (x - y);
    });
    var t = claimers[0], u = claimers[1];
    if (ctx.isWolf) {
      var mate = claimers.filter(function (s) { return isMate(ctx, s); })[0];
      if (mate != null) { u = mate === t ? claimers[1] : claimers[0]; t = mate; }
    }
    return { trusted: t, doubted: u };
  }

  function argmax(list, score) {
    var best = null, bs = -Infinity;
    list.forEach(function (x) { var sc = score(x); if (sc > bs) { bs = sc; best = x; } });
    return best;
  }

  /* 狼人夜晚刀人：优先刀平民（屠边直接获胜）→ 真预言家 → 女巫；尽量不刀猎人；不刀被队友悍跳查杀过的人。 */
  function chooseKill(ctx, request, rng) {
    var cands = request.options.filter(function (s) { return s !== ctx.me && ctx.mem.mates.indexOf(s) < 0; });
    if (!cands.length) return null;
    var framed = {};
    ctx.mem.checks.forEach(function (c) {
      if (ctx.mem.mates.indexOf(c.by) >= 0) framed[c.target] = true;     // 被队友悍跳"查杀"或"发金水"过的人
    });
    var seerFoundWolf = {};
    ctx.mem.checks.forEach(function (c) {
      if (c.isWolf && !seerFoundWolf[c.by]) seerFoundWolf[c.by] = true;
    });
    return argmax(cands, function (s) {
      var pr = ctx.belief.pRole[s];
      var score = 3.0 * pr.villager + 1.6 * pr.seer * (seerFoundWolf[s] ? 1.4 : 1) + 1.1 * pr.witch + 0.2;
      if (pr.hunter >= 0.5) score -= 0.9;
      if (framed[s]) score -= 1.5;
      return score + rng.next() * 0.12;
    });
  }

  /* 预言家查验：查后验狼概率最高的未查座位。 */
  function chooseCheck(ctx, request, rng) {
    var cands = request.options.filter(function (s) { return s !== ctx.me; });
    if (!cands.length) return null;
    return argmax(cands, function (s) { return ctx.belief.pWolf[s] + rng.next() * 0.05; });
  }

  function chooseWitch(ctx, request, rng) {
    var belief = ctx.belief;
    var save = false, poison = null;
    var target = request.knife;
    var dying = request.selfIsTarget && !request.canSave;
    if (request.canSave && target != null) {
      var pr = belief.pRole[target];
      var score;
      if (ctx.view.round === 1) score = 1;                                   // 首夜必救
      else if (pr.seer + pr.witch + pr.hunter >= 0.5) score = 0.8;            // 神职被刀
      else if (pr.villager >= 0.2) score = 0.7;                               // 可能是平民（屠边局平民死了就输）
      else if (ctx.view.alive.length <= 4) score = 0.9;
      else score = 0.25;
      save = score >= 0.6;
    }
    if (!save && request.canPoison && request.poisonOptions.length) {
      var cand = argmax(request.poisonOptions, function (s) { return belief.pWolf[s] + rng.next() * 0.02; });
      var threshold = dying ? 0.55 : 0.8;                                     // 自己将被刀且无法自救时，毒药带走最可疑的人
      if ((ctx.view.round >= 2 || dying) && belief.pWolf[cand] >= threshold) poison = cand;
    }
    return { type: 'witch', save: save, poison: poison };
  }

  function chooseShot(ctx, request, rng) {
    var cands = request.options.filter(function (s) { return s !== ctx.me; });
    if (!cands.length) return null;
    var best = argmax(cands, function (s) { return ctx.belief.pWolf[s] + rng.next() * 0.02; });
    return ctx.belief.pWolf[best] >= 0.4 ? best : null;                       // 太不确定就压枪
  }

  /* 白天投票。options 为合法目标。 */
  function chooseVote(ctx, options, rng) {
    var mem = ctx.mem;
    var cands = options.filter(function (s) { return s !== ctx.me; });
    if (!cands.length) return null;
    // 1) 自己本轮公开说过的投票意向（发言与投票保持一致）
    var mine = mem.pushes.filter(function (p) { return p.by === ctx.me && p.round === ctx.view.round && cands.indexOf(p.target) >= 0; });
    if (mine.length) return mine[mine.length - 1].target;
    if (ctx.isWolf) {
      // 2) 狼：跟队友公开的投票意向；否则推最有价值的好人（平民 > 预言家 > 场上最像狼的好人）
      var mateIntent = mem.pushes.filter(function (p) {
        return p.round === ctx.view.round && mem.mates.indexOf(p.by) >= 0 && cands.indexOf(p.target) >= 0;
      });
      if (mateIntent.length) return mateIntent[mateIntent.length - 1].target;
      // 对跳时：帮悍跳的队友推他的查杀对象；没有查杀对象就直接出真预言家
      var mateSeer = memory.claimersOf(mem, 'seer', true).filter(function (s) { return isMate(ctx, s); })[0];
      var realSeer = memory.claimersOf(mem, 'seer', true).filter(function (s) { return !isMate(ctx, s); });
      if (mateSeer != null && realSeer.length && cands.indexOf(mateSeer) >= 0) {
        var fc = mem.checks.filter(function (c) { return c.by === mateSeer && c.isWolf && cands.indexOf(c.target) >= 0; }).pop();
        if (fc) return fc.target;
        if (cands.indexOf(realSeer[0]) >= 0) return realSeer[0];
      }
      var pool = cands.filter(function (s) { return mem.mates.indexOf(s) < 0; });
      if (!pool.length) return cands[0];
      return argmax(pool, function (s) {
        var pr = ctx.belief.pRole[s];
        return 2.6 * pr.villager + 1.2 * pr.seer + 0.6 * ctx.pub.pWolf[s] + rng.next() * 0.05;
      });
    }
    // 3) 预言家：投自己查到的狼
    if (ctx.role === 'seer') {
      var w = mem.myChecks.filter(function (c) { return c.isWolf && cands.indexOf(c.target) >= 0; }).pop();
      if (w) return w.target;
    }
    // 4) 两个预言家对跳：跟着自己站的预言家走（他查杀了谁就投谁；没查杀就直接出对跳的另一个）
    var stance = seerStance(ctx, ctx.belief);
    if (stance && cands.indexOf(stance.trusted) >= 0 && cands.indexOf(stance.doubted) >= 0) {
      var chk = mem.checks.filter(function (c) { return c.by === stance.trusted && c.isWolf && cands.indexOf(c.target) >= 0; }).pop();
      return chk ? chk.target : stance.doubted;
    }
    // 5) 好人：投后验狼概率最高的人
    return argmax(cands, function (s) { return ctx.belief.pWolf[s] + rng.next() * 0.03; });
  }

  function choosePkVote(ctx, options, rng) {
    var cands = options.filter(function (s) { return s !== ctx.me; });
    if (!cands.length) return null;
    var mine = ctx.mem.pushes.filter(function (p) { return p.by === ctx.me && p.round === ctx.view.round && cands.indexOf(p.target) >= 0; });
    if (mine.length) return mine[mine.length - 1].target;
    if (ctx.isWolf) {
      var pool = cands.filter(function (s) { return ctx.mem.mates.indexOf(s) < 0; });
      if (!pool.length) return null;
      return argmax(pool, function (s) {
        var pr = ctx.belief.pRole[s];
        return 2.6 * pr.villager + 1.2 * pr.seer + 0.6 * ctx.pub.pWolf[s] + rng.next() * 0.05;
      });
    }
    var best = argmax(cands, function (s) { return ctx.belief.pWolf[s] + rng.next() * 0.03; });
    return ctx.belief.pWolf[best] >= 0.2 ? best : null;                       // 都不像狼就弃票，宁可平安日
  }

  function decide(view, request) {
    request = request || view.request;
    if (!request) throw new Error('没有待处理的请求');
    var ctx = makeCtx(view);
    var rng = rngFor(ctx, 'decide:' + request.type);
    switch (request.type) {
      case 'wolf_kill': return { type: 'wolf_kill', target: chooseKill(ctx, request, rng) };
      case 'seer_check': return { type: 'seer_check', target: chooseCheck(ctx, request, rng) };
      case 'witch': return chooseWitch(ctx, request, rng);
      case 'hunter_shot': return { type: 'hunter_shot', target: chooseShot(ctx, request, rng) };
      case 'vote': return { type: 'vote', target: chooseVote(ctx, request.options, rng) };
      case 'pk_vote': return { type: 'pk_vote', target: choosePkVote(ctx, request.options, rng) };
      default: throw new Error('AI 不处理该请求: ' + request.type);
    }
  }

  return {
    decide: decide,
    makeCtx: makeCtx,
    rngFor: rngFor,
    decisionKey: decisionKey,
    chooseVote: chooseVote,
    choosePkVote: choosePkVote,
    seerStance: seerStance
  };
}));
