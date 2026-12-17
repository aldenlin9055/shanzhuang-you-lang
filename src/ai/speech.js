/* 《山庄有狼》电脑玩家的发言与追问回答。
 *
 * 每一句都由"真实发生过的记录"拼出来：第几轮谁投了谁、谁在哪一夜出局、谁和谁对跳……，
 * 依据来自 belief.evidence()（对推理贡献最大的那条证据）。
 *
 * 好人只说真话（身份、查验、用药）；狼人只使用"公开信息"（ctx.pub）来栽赃，
 * 依据本身是真的，错的只是结论 —— 发言模块拿不到狼人的私有信息，结构上不可能说漏嘴。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./memory.js'), require('./policy.js'), require('../core/rules.js'));
  else { root.SZ = root.SZ || {}; root.SZ.speech = factory(root.SZ.memory, root.SZ.policy, root.SZ.rules); }
}(typeof self !== 'undefined' ? self : this, function (memory, policy, rulesMod) {
  'use strict';

  var ROLE_NAME = rulesMod.ROLE_NAME;
  function ref(s) { return s + '号'; }
  function isMate(ctx, s) { return ctx.isWolf && ctx.mem.mates.indexOf(s) >= 0; }

  /* 屠边且只有一名平民时，平民、猎人、女巫都要藏好身份：一旦暴露，狼人就能锁定唯一的平民。 */
  function hideRoles(ctx) {
    var n = 0;
    ctx.view.rules.roles.forEach(function (r) { if (r === 'villager') n++; });
    return ctx.view.rules.winMode === 'side' && n === 1;
  }

  /* 最近（本轮或上一轮）谁在踩我 / 给我发查杀。 */
  function pressedBy(ctx) {
    var r = ctx.view.round, mem = ctx.mem;
    var checks = mem.checks.filter(function (c) { return c.target === ctx.me && c.isWolf && (c.round === r || c.round === r - 1); });
    if (checks.length) return checks[checks.length - 1].by;
    var list = mem.accuses.concat(mem.pushes).filter(function (a) { return a.target === ctx.me && (a.round === r || a.round === r - 1); });
    if (!list.length) return null;
    return list[list.length - 1].by;
  }

  /* 被踩时的反驳依据（全部是公开事实）。 */
  function counterFact(ctx, a) {
    var mem = ctx.mem, facts = [], sp = null;
    mem.order.forEach(function (day) {
      var v = day.vote;
      if (!v) return;
      var mine = v.votes[ctx.me];
      if (mine != null) {
        var tr = memory.truthOf(mem, mine);
        if (tr && tr.kind === 'wolf') facts.push('第' + day.round + '轮我投的是' + ref(mine) + '，' + ref(mine) + '后来翻牌是狼人');
      }
      var his = v.votes[a];
      if (his != null) {
        var th = memory.truthOf(mem, his);
        if (th && th.kind === 'good') {
          facts.push('他自己第' + day.round + '轮投了' + ref(his) + '，' + ref(his) +
            (th.role ? '后来翻牌是' + ROLE_NAME[th.role] : '在第' + th.round + '夜被狼人杀害'));
        }
      }
    });
    var chk = mem.checks.filter(function (c) { return c.by === a && c.target === ctx.me; });
    if (chk.length) {
      var c = chk[chk.length - 1];
      facts.push('第' + c.round + '夜他给我发了' + (c.isWolf ? '查杀' : '金水'));
    }
    mem.order.forEach(function (day) {
      day.speeches.concat(day.pkSpeeches).forEach(function (x) {
        if (x.seat === a && x.text.indexOf(ref(ctx.me)) >= 0) sp = x;
      });
    });
    if (sp && sp.text.indexOf('因为') < 0 && sp.text.indexOf('理由') < 0 && sp.text.indexOf('依据') < 0) {
      facts.push('他踩我时没有给出任何依据');
    }
    // 他最近的票（投了别人，现在又来踩我）
    var r, day;
    for (r = ctx.view.round; r >= 1; r--) {
      day = memory.dayOf(mem, r);
      if (!day || !day.vote) continue;
      var hv = day.vote.votes[a];
      if (hv != null && hv !== ctx.me) { facts.push('他第' + r + '轮投的是' + ref(hv) + '，现在又来踩我'); break; }
    }
    if (!mem.claims[a]) facts.push('他自己到现在还没有跳过身份');
    for (r = ctx.view.round; r >= 1; r--) {
      day = memory.dayOf(mem, r);
      if (!day || !day.vote) continue;
      var mv = day.vote.votes[ctx.me];
      if (mv != null) { facts.push('我第' + r + '轮投的是' + ref(mv)); break; }
    }
    return facts[0] || '我不会因为被踩就改票';
  }

  function defense(ctx, a) {
    var last = ctx.mem.accuses.some(function (x) { return x.by === a && x.target === ctx.me && x.round === ctx.view.round - 1; });
    return (last ? '上一轮' : '') + ref(a) + '踩了我，但' + counterFact(ctx, a) + '。';
  }

  // ---------- 各身份的夜间信息 ----------
  function seerReport(ctx) {
    var mem = ctx.mem, parts = ['我是预言家。'];
    var reported = {};
    mem.checks.forEach(function (c) { if (c.by === ctx.me) reported[c.round + ':' + c.target] = true; });
    var latest = mem.myChecks[mem.myChecks.length - 1];
    if (latest && !reported[latest.round + ':' + latest.target]) {
      parts.push('第' + latest.round + '夜我查验了' + latest.target + '号，是' + (latest.isWolf ? '狼人' : '好人') + '。');
    }
    var rival = memory.claimersOf(mem, 'seer', true).filter(function (s) { return s !== ctx.me; });
    if (rival.length) parts.push('我才是真预言家，' + ref(rival[0]) + '是悍跳。');
    return parts.join('');
  }

  function witchReport(ctx, pressed) {
    var mem = ctx.mem;
    var disclosed = {};
    mem.saves.forEach(function (s) { if (s.by === ctx.me) disclosed[s.round + ':' + s.target] = true; });
    var fresh = mem.myWitch.filter(function (a) { return a.save && !disclosed[a.round + ':' + a.knife]; });
    var claimed = !!(mem.claims[ctx.me] && mem.claims[ctx.me].role === 'witch');
    if (hideRoles(ctx)) {
      fresh = fresh.filter(function (a) {
        return mem.claims[a.knife] && mem.claims[a.knife].role === 'seer';   // 只为被刀的"预言家"出面作证
      });
    }
    if (!(claimed || fresh.length || pressed)) return '';
    var parts = ['我是女巫。'];
    if (fresh.length) {
      var a = fresh[fresh.length - 1];
      parts.push('第' + a.round + '夜我用解药救了' + a.knife + '号。');
      if (mem.seatInfo[a.knife].alive) parts.push('我认' + a.knife + '号是好人。');
    }
    parts.push(mem.antidote ? '我还有解药。' : '解药已经用掉了。');
    parts.push(mem.poison ? '我还有毒药。' : '毒药已经用掉了。');
    return parts.join('');
  }

  function hunterReport(ctx, pressed) {
    var mem = ctx.mem;
    var claimed = !!(mem.claims[ctx.me] && mem.claims[ctx.me].role === 'hunter');
    var rivals = memory.claimersOf(mem, 'hunter', true).filter(function (s) { return s !== ctx.me; });
    if (!(claimed || rivals.length || (pressed && !hideRoles(ctx)))) return '';
    var parts = ['我是猎人，我的枪还在。'];
    if (rivals.length) parts.push('我怀疑' + rivals[0] + '号，因为他说自己是猎人，可我才是猎人。');
    return parts.join('');
  }

  // ---------- 狼人的掩护 ----------
  /* 狼人的伪装计划：是否悍跳预言家、没跳时准备报什么身份、今夜"查验"了谁。
   * 一旦在公开记录里跳了身份，之后就按已跳的身份来（保持前后一致）。 */
  function wolfPlan(ctx) {
    var mem = ctx.mem, me = ctx.me, r = ctx.view.round;
    var myClaim = mem.claims[me] ? mem.claims[me].role : null;
    var mateSeer = mem.mates.filter(function (m) { return mem.claims[m] && mem.claims[m].role === 'seer'; });
    var rivalSeer = memory.claimersOf(mem, 'seer', true).filter(function (s) { return s !== me && mem.mates.indexOf(s) < 0; });
    var fake = myClaim === 'seer';
    if (!myClaim && mateSeer.length === 0) fake = ctx.rng.chance(rivalSeer.length ? 0.5 : 0.3);
    var claimRole = myClaim || (fake ? 'seer' : (ctx.rng.chance(0.2) ? 'hunter' : 'villager'));
    var plan = { fakeSeer: fake, claimRole: claimRole, report: null };
    if (fake && !mem.checks.some(function (c) { return c.by === me && c.round === r; })) {
      var done = {};
      mem.checks.forEach(function (c) { if (c.by === me) done[c.target] = true; });
      var cands = mem.others.filter(function (s) { return mem.mates.indexOf(s) < 0 && !done[s]; });
      if (cands.length) {
        var target = null;
        if (rivalSeer.length && ctx.rng.chance(0.5)) target = rivalSeer[ctx.rng.int(rivalSeer.length)];
        else target = cands[ctx.rng.int(cands.length)];
        plan.report = { round: r, target: target, isWolf: ctx.rng.chance(0.5) };
      }
    }
    return plan;
  }

  function wolfCover(ctx, pressed, plan) {
    if (plan.fakeSeer) {
      var parts = ['我是预言家。'];
      if (plan.report) {
        parts.push('第' + plan.report.round + '夜我查验了' + plan.report.target + '号，是' + (plan.report.isWolf ? '狼人' : '好人') + '。');
      }
      return parts.join('');
    }
    var claimed = ctx.mem.claims[ctx.me] ? ctx.mem.claims[ctx.me].role : null;
    if (claimed) return pressed ? (claimed === 'hunter' ? '我是猎人，我的枪还在。' : '我是平民。') : '';
    if (pressed) return plan.claimRole === 'hunter' ? '我是猎人，我的枪还在。' : '我是平民。';
    return '';
  }

  function roleReport(ctx, pressed, plan) {
    if (ctx.isWolf) return wolfCover(ctx, pressed, plan);
    if (ctx.role === 'seer') return seerReport(ctx);
    if (ctx.role === 'witch') return witchReport(ctx, pressed);
    if (ctx.role === 'hunter') return hunterReport(ctx, pressed);
    if (!pressed) return '';
    return hideRoles(ctx) ? '我不是狼。' : '我是平民。';
  }

  // ---------- 局势判断 ----------
  function seerConflict(ctx, b) {
    var st = policy.seerStance(ctx, b);
    if (!st) return '';
    var t = st.trusted, u = st.doubted;
    var why = '';
    var bad = b.evidence(u).filter(function (i) { return i.llr > 0.08 && i.text; });
    var good = b.evidence(t).filter(function (i) { return i.llr < -0.08 && i.text; });
    if (bad.length) why = bad[0].text;
    else if (good.length) why = good[0].text;
    else if ((ctx.mem.claims[t].seq || 0) < (ctx.mem.claims[u].seq || 0)) why = '他先跳了预言家，' + ref(u) + '是后跳的';
    else why = '目前两边都只有一面之词';
    return ref(t) + '和' + ref(u) + '对跳预言家。我站边' + t + '号，因为' + why + '。';
  }

  function myCheckedWolf(ctx, s) {
    return ctx.mem.myChecks.some(function (c) { return c.target === s && c.isWolf; });
  }

  function suspects(ctx, b, k) {
    var list = ctx.mem.others.filter(function (s) { return !isMate(ctx, s) && b.pWolf[s] >= 0.3; });
    list.sort(function (x, y) { return (b.pWolf[y] - b.pWolf[x]) || (x - y); });
    return list.slice(0, k);
  }

  function topSuspect(ctx, b) {
    if (ctx.role === 'seer') {
      var w = ctx.mem.myChecks.filter(function (c) { return c.isWolf && ctx.mem.seatInfo[c.target].alive; }).pop();
      if (w) return w.target;
    }
    var list = suspects(ctx, b, 1);
    return list.length ? list[0] : null;
  }

  /* 强依据：对推理贡献最大的那条证据。 */
  function evidenceFor(ctx, b, s) {
    if (ctx.role === 'seer') {
      var mine = ctx.mem.myChecks.filter(function (c) { return c.target === s && c.isWolf; }).pop();
      if (mine) return '第' + mine.round + '夜我查验了他，是狼人';
    }
    var items = b.evidence(s).filter(function (i) { return i.text && i.llr > 0.05; });
    return items.length ? items[0].text : '';
  }

  /* 弱依据：没有强证据时的真实事实（票型、身份没人能证明……），只给狼人栽赃用，或好人高置信时补一句。
   * 没有像样的事实可举时返回空字符串（宁可不给理由，也不说"投了已翻牌的狼人看不出道理"这种昏话）。 */
  function weakFact(ctx, s) {
    var mem = ctx.mem, r, day, t;
    for (r = ctx.view.round; r >= 1; r--) {
      day = memory.dayOf(mem, r);
      if (!day || !day.vote) continue;
      t = day.vote.votes[s];
      // 投的人已经翻牌（是狼是好人已经知道）时，这一票说明不了什么
      if (t != null && !memory.truthOf(mem, t)) return '第' + r + '轮他投了' + ref(t) + '，这一票我看不出道理';
    }
    var claim = mem.claims[s];
    if (!claim) {
      if (Object.keys(mem.claims).length < 2) return '';          // 还没人跳身份时，"没跳身份"不算理由
      var unclaimed = mem.others.filter(function (x) { return !mem.claims[x]; });
      if (unclaimed.length === 1) return '现在只剩他一个人还没跳身份';
      if (unclaimed.length === 2) return '还没跳身份的只剩他和' + ref(unclaimed[0] === s ? unclaimed[1] : unclaimed[0]);
      if (unclaimed.length > 2) {
        var rest = unclaimed.filter(function (x) { return x !== s; }).slice(0, 2);
        return '还没跳身份的有他和' + rest.map(ref).join('、');
      }
      return '他到现在还没有跳过身份';
    }
    if (claim.role === 'villager') {
      var other = memory.claimersOf(mem, 'villager', true).filter(function (x) { return x !== s; })[0];
      if (other != null) return '他说自己是平民，可' + ref(other) + '也说自己是平民';
      return '他说自己是平民，可没人能替他作证';
    }
    var name = ROLE_NAME[claim.role];
    var rival = memory.claimersOf(mem, claim.role, true).filter(function (x) { return x !== s; })[0];
    if (rival != null) return '他声称自己是' + name + '，可' + ref(rival) + '也跳了' + name;
    return '他声称自己是' + name + '，可没人能替他作证';
  }

  function reasonFor(ctx, b, s) { return evidenceFor(ctx, b, s) || weakFact(ctx, s); }

  function suspectLine(ctx, b, s) {
    var why = reasonFor(ctx, b, s);
    return '我怀疑' + ref(s) + (why ? '，因为' + why : '') + '。';
  }

  function opening(ctx) {
    var night = ctx.mem.nights[ctx.view.round];
    var seerClaimed = memory.claimersOf(ctx.mem, 'seer', false).length > 0;
    if (night && night.started && night.peaceful) {
      return '昨夜平安夜，说明女巫用了解药。' + (seerClaimed ? '我先听大家分析。' : '我先听预言家报查验。');
    }
    if (night && night.started && night.deaths.length) {
      var d = night.deaths[0];
      return '昨夜' + ref(d.seat) + '出局，翻牌是' + ROLE_NAME[d.role] + '。我先听身份。';
    }
    return '我先听大家发言。';
  }

  // ---------- 白天发言 ----------
  function daySpeech(ctx) {
    var parts = [];
    var pressed = pressedBy(ctx);
    if (pressed) parts.push(defense(ctx, pressed));
    var plan = ctx.isWolf ? wolfPlan(ctx) : null;
    parts.push(roleReport(ctx, pressed, plan));
    if (plan && plan.fakeSeer && plan.report && plan.report.isWolf) {
      parts.push('我今天出' + plan.report.target + '号。');
      return parts;
    }
    var b = ctx.isWolf ? ctx.pub : ctx.belief;
    var conflict = seerConflict(ctx, b);
    if (conflict && ctx.role !== 'seer') parts.push(conflict);

    var target = topSuspect(ctx, b);
    var accused = false;
    if (target != null) {
      if (ctx.role === 'seer' && myCheckedWolf(ctx, target)) {
        parts.push('我查杀的' + target + '号还在场上，今天出' + target + '号。');
        accused = true;
      } else {
        var strong = evidenceFor(ctx, b, target);
        var why = strong || (ctx.isWolf || b.pWolf[target] >= 0.55 ? weakFact(ctx, target) : '');
        if (why) { parts.push('我怀疑' + target + '号，因为' + why + '。'); accused = true; }
      }
    }
    if (ctx.isWolf) {
      var mate = null, mp = 0.5;
      ctx.mem.mates.forEach(function (m) {
        if (!ctx.mem.seatInfo[m].alive) return;
        var p = ctx.pub.pWolf[m];
        if (p >= mp && p < 0.8) { mp = p; mate = m; }
      });
      if (mate != null) {
        var ex = ctx.pub.evidence(mate).filter(function (i) { return i.text && i.llr < -0.05; });
        if (ex.length) parts.push('我认' + mate + '号是好人，因为' + ex[0].text + '。');
      }
    }
    var vote = policy.chooseVote(ctx, ctx.mem.others, policy.rngFor(ctx, 'decide:vote'));
    if (vote != null) {
      var vwhy = '';
      if (!accused || vote !== target) {
        vwhy = evidenceFor(ctx, b, vote) || ((ctx.isWolf || b.pWolf[vote] >= 0.55) ? weakFact(ctx, vote) : '');
      }
      if (vwhy) parts.push('这轮我投' + vote + '号，因为' + vwhy + '。');
      else if (accused || b.pWolf[vote] >= 0.55) parts.push('这轮我投' + vote + '号。');
      else parts.push('这轮我先投' + vote + '号，票型出来再看。');
    }
    // 没有任何依据可引时，先说昨夜的结果（平安夜 / 谁出局）
    if (!ctx.isWolf && ctx.role !== 'seer' && parts.join('').indexOf('因为') < 0) parts.unshift(opening(ctx));
    return parts;
  }

  function pkSpeech(ctx) {
    var parts = [];
    var pressed = pressedBy(ctx);
    if (pressed) parts.push(defense(ctx, pressed));
    var plan = ctx.isWolf ? wolfPlan(ctx) : null;
    parts.push(roleReport(ctx, pressed, plan));
    var b = ctx.isWolf ? ctx.pub : ctx.belief;
    var cands = (ctx.view.request && ctx.view.request.candidates) || [];
    var target = null, bp = 0.2;
    cands.forEach(function (s) {
      if (s === ctx.me || isMate(ctx, s) || !ctx.mem.seatInfo[s].alive) return;
      if (b.pWolf[s] > bp) { bp = b.pWolf[s]; target = s; }
    });
    if (target != null) {
      var why = reasonFor(ctx, b, target);
      parts.push('我怀疑' + target + '号' + (why ? '，因为' + why : '') + '。');
    }
    if (!parts.length) parts.push('我不是狼，请大家看票型。');
    return parts;
  }

  function speech(view) {
    var ctx = policy.makeCtx(view);
    var isPk = !!(view.request && view.request.type === 'pk_speech');
    var parts = (isPk ? pkSpeech(ctx) : daySpeech(ctx)).filter(Boolean);
    if (!parts.length) parts.push(opening(ctx));
    return { type: view.request ? view.request.type : 'speech', text: parts.join('') };
  }

  // ---------- 追问 ----------
  function classifyQuestion(q) {
    var s = String(q == null ? '' : q);
    var m = s.match(/([1-7])\s*号/);
    var seat = m ? +m[1] : null;
    var intent = 'summary';
    if (/身份|是什么|几号|跳|底牌|什么牌/.test(s)) intent = 'identity';
    else if (/昨晚|昨夜|夜里|晚上|做了什么|查验|查了|用药|毒药|解药|救了/.test(s)) intent = 'night';
    else if (/为什么|怀疑|可疑|踩|理由|依据|证据|凭什么/.test(s)) intent = 'why';
    else if (/投|放逐|出谁|票|出局/.test(s)) intent = 'vote';
    else if (/关系|认识|一伙|队友|熟人/.test(s)) intent = 'relation';
    else if (/谁是狼|狼人是谁|找狼|谁是坏人|狼在哪|哪几个是狼/.test(s)) intent = 'wolves';
    else if (/信|相信|好人吗|金水|可信|站边|保/.test(s)) intent = 'trust';
    return { intent: intent, seat: seat };
  }

  function identityLine(ctx) {
    var mem = ctx.mem, parts;
    if (ctx.role === 'seer') {
      parts = ['我是预言家。'];
      mem.myChecks.forEach(function (c) {
        parts.push('第' + c.round + '夜我查验了' + c.target + '号，是' + (c.isWolf ? '狼人' : '好人') + '。');
      });
      return parts.join('');
    }
    if (ctx.role === 'witch') {
      parts = ['我是女巫。'];
      mem.myWitch.forEach(function (a) {
        if (a.save) parts.push('第' + a.round + '夜我用解药救了' + a.knife + '号。');
        if (a.poison != null) parts.push('第' + a.round + '夜我用毒药毒了' + a.poison + '号。');
      });
      parts.push(mem.antidote ? '我还有解药。' : '解药已经用掉了。');
      parts.push(mem.poison ? '我还有毒药。' : '毒药已经用掉了。');
      return parts.join('');
    }
    if (ctx.role === 'hunter') return '我是猎人，我的枪还在。';
    return '我是平民。';
  }

  function nightLine(ctx) {
    var r = ctx.view.round, mem = ctx.mem;
    if (ctx.role === 'seer') {
      var c = mem.myChecks.filter(function (x) { return x.round === r; })[0];
      if (c) return '第' + r + '夜我查验了' + c.target + '号，是' + (c.isWolf ? '狼人' : '好人') + '。';
      return '第' + r + '夜我没能查验。';
    }
    if (ctx.role === 'witch') {
      var a = mem.myWitch.filter(function (x) { return x.round === r; })[0];
      if (a && a.save) return '第' + r + '夜我用解药救了' + a.knife + '号。';
      if (a && a.poison != null) return '第' + r + '夜我用毒药毒了' + a.poison + '号。';
      return '第' + r + '夜我没有用药。';
    }
    return '第' + r + '夜我闭眼睡觉，没有任何行动。';
  }

  function checkSentence(c) {
    return '第' + c.round + '夜我查验了' + c.target + '号，是' + (c.isWolf ? '狼人' : '好人') + '。';
  }

  function wolfIdentity(ctx, plan) {
    if (plan.fakeSeer) {
      var parts = ['我是预言家。'];
      ctx.mem.checks.forEach(function (c) { if (c.by === ctx.me) parts.push(checkSentence(c)); });
      if (plan.report) parts.push(checkSentence(plan.report));
      return parts.join('');
    }
    return plan.claimRole === 'hunter' ? '我是猎人，我的枪还在。' : '我是平民。';
  }

  function wolfNight(ctx, plan) {
    if (plan.fakeSeer) {
      var c = ctx.mem.checks.filter(function (x) { return x.by === ctx.me && x.round === ctx.view.round; })[0];
      if (c) return checkSentence(c);
      if (plan.report) return checkSentence(plan.report);
    }
    return '第' + ctx.view.round + '夜我闭眼睡觉，没有任何行动。';
  }

  /* 我和某人的公开互动（票型、互发查验）。 */
  function relationFact(ctx, s) {
    var mem = ctx.mem, r, day, v;
    for (r = ctx.view.round; r >= 1; r--) {
      day = memory.dayOf(mem, r);
      if (!day) continue;
      v = day.vote;
      if (v) {
        if (v.votes[ctx.me] === s) return '第' + r + '轮我投过他';
        if (v.votes[s] === ctx.me) return '第' + r + '轮他投了我';
        if (v.votes[ctx.me] != null && v.votes[ctx.me] === v.votes[s]) return '第' + r + '轮我们投了同一个人';
      }
    }
    var chk = mem.checks.filter(function (c) {
      return (c.by === ctx.me && c.target === s) || (c.by === s && c.target === ctx.me);
    }).pop();
    if (chk) {
      return chk.by === ctx.me
        ? '第' + chk.round + '夜我给他发过' + (chk.isWolf ? '查杀' : '金水')
        : '第' + chk.round + '夜他给我发过' + (chk.isWolf ? '查杀' : '金水');
    }
    return '到现在为止我和他没有直接互动';
  }

  function stanceAnswer(ctx, b, q) {
    var mem = ctx.mem, s = q.seat;
    var valid = s != null && s !== ctx.me && mem.seatInfo[s] && mem.seatInfo[s].alive;
    switch (q.intent) {
      case 'why': {
        if (s === ctx.me) return '我不怀疑自己。';
        var t = valid ? s : topSuspect(ctx, b);
        if (t == null) return '我目前还没有明确的怀疑对象。';
        if (valid && t === s && (b.pWolf[s] < 0.35 || isMate(ctx, s))) {
          var alt = topSuspect(ctx, b);
          return '我并不怀疑' + ref(s) + '。' + (alt != null && alt !== s ? suspectLine(ctx, b, alt) : '');
        }
        return suspectLine(ctx, b, t);
      }
      case 'vote': {
        var v = policy.chooseVote(ctx, mem.others, policy.rngFor(ctx, 'decide:vote'));
        if (v == null) return '我还没决定投谁。';
        var why = reasonFor(ctx, b, v);
        return '这轮我打算投' + v + '号' + (why ? '，因为' + why : '') + '。';
      }
      case 'relation':
        if (!valid) return '我和他没有夜间关系。';
        return '我和' + ref(s) + '没有夜间关系。' + relationFact(ctx, s) + '。';
      case 'wolves': {
        var list = suspects(ctx, b, 2);
        if (!list.length) return '我目前还没有明确的怀疑对象。';
        return list.map(function (x, i) {
          var why = reasonFor(ctx, b, x);
          return (i === 0 ? '我目前最怀疑' : '其次是') + ref(x) + (why ? '，因为' + why : '');
        }).join('；') + '。';
      }
      case 'trust': {
        if (s === ctx.me) return '我当然信我自己。';
        if (!valid) return '我暂时拿不准' + ref(s) + '。';
        if (isMate(ctx, s)) return '我信' + ref(s) + '，目前没有指向他的证据。';
        if (b.pWolf[s] >= 0.6) {
          var bad = reasonFor(ctx, b, s);
          return '我不信' + ref(s) + (bad ? '，因为' + bad : '') + '。';
        }
        if (b.pWolf[s] <= 0.3) {
          var good = b.evidence(s).filter(function (i) { return i.text && i.llr < -0.05; });
          return '我信' + ref(s) + '，' + (good.length ? '因为' + good[0].text : '目前没有指向他的证据') + '。';
        }
        return '我暂时拿不准' + ref(s) + '。';
      }
      default: {
        var parts = [];
        var top = topSuspect(ctx, b);
        if (top != null) parts.push(suspectLine(ctx, b, top));
        var conflict = seerConflict(ctx, b);
        if (conflict && ctx.role !== 'seer') parts.push(conflict);
        if (!parts.length) parts.push(opening(ctx));
        return parts.join('');
      }
    }
  }

  function answer(view, question) {
    var ctx = policy.makeCtx(view);
    var q = classifyQuestion(question);
    var plan = ctx.isWolf ? wolfPlan(ctx) : null;
    var b = ctx.isWolf ? ctx.pub : ctx.belief;
    var text;
    if (q.intent === 'identity') text = ctx.isWolf ? wolfIdentity(ctx, plan) : identityLine(ctx);
    else if (q.intent === 'night') text = ctx.isWolf ? wolfNight(ctx, plan) : nightLine(ctx);
    else text = stanceAnswer(ctx, b, q);
    return { text: text, intent: q.intent, subject: q.seat };
  }

  return { speech: speech, answer: answer, classifyQuestion: classifyQuestion };
}));
