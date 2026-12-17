/* 《山庄有狼》电脑玩家的推理：对"所有可能的身份分配"做贝叶斯更新。
 *
 * 7 人局一共只有 7!/(3!) = 840 种身份分配（worlds）。每条证据给每个世界一个权重系数：
 *   - 硬约束（自己的身份、狼队友、翻牌身份、自己的查验结果……）直接排除不可能的世界；
 *   - 软证据（跳身份、报查验、投票、踩/保、平安夜、猎人开枪……）按"如果世界成立，这条证据出现的可能性"加权。
 * 最后对世界求和，得到每个座位是狼人/各神职的后验概率。
 *
 * 证据只来自 view（公开记录 + 自己的私有记录）。asPublic=true 时连自己的私有信息也不用，
 * 狼人用它来模拟"如果我是个不明真相的平民，我会怎么看" —— 发言里的栽赃必须像真的一样有依据。
 *
 * evidence(seat) 用"留一法"算每条证据对某座位狼概率的对数似然比，发言引用的就是贡献最大的那条。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./memory.js'), require('../core/rules.js'));
  else { root.SZ = root.SZ || {}; root.SZ.belief = factory(root.SZ.memory, root.SZ.rules); }
}(typeof self !== 'undefined' ? self : this, function (memory, rulesMod) {
  'use strict';

  var ROLE_NAME = rulesMod.ROLE_NAME;
  var ORDER = ['wolf', 'seer', 'witch', 'hunter', 'villager'];
  var WOLF = 0, SEER = 1, WITCH = 2, HUNTER = 3, VILLAGER = 4;
  var LIE_WOLF = { seerFirst: 0.3, seerLater: 0.5, witch: 0.2, hunter: 0.2, villager: 0.5 };   // 狼人冒充各身份的概率（相对）
  var LIE_GOOD = 0.04;                                                       // 好人冒充别的身份的概率（相对）
  var cache = {};

  function getWorlds(roles, n) {
    var key = roles.slice().sort().join(',') + '|' + n;
    if (cache[key]) return cache[key];
    var idx = roles.map(function (r) { return ORDER.indexOf(r); });
    var seen = {}, list = [];
    var arr = idx.slice();
    function permute(k) {
      if (k === n) {
        var sig = arr.join('');
        if (!seen[sig]) { seen[sig] = true; list.push(arr.slice()); }
        return;
      }
      for (var i = k; i < n; i++) {
        var dup = false;
        for (var j = k; j < i; j++) if (arr[j] === arr[i]) { dup = true; break; }
        if (dup) continue;
        var t = arr[k]; arr[k] = arr[i]; arr[i] = t;
        permute(k + 1);
        t = arr[k]; arr[k] = arr[i]; arr[i] = t;
      }
    }
    permute(0);
    var W = list.length;
    var flat = new Int8Array(W * n);
    for (var w = 0; w < W; w++) for (var s = 0; s < n; s++) flat[w * n + s] = list[w][s];
    var out = { count: W, roles: flat, n: n };
    cache[key] = out;
    return out;
  }

  function ref(s) { return s + '号'; }

  /* "而 X 号后来翻牌是……" / "而 X 号在第 N 夜被狼人杀害" */
  function tailOf(mem, t) {
    var tr = memory.truthOf(mem, t);
    if (!tr) return '';
    if (tr.kind === 'wolf') return '，而' + ref(t) + '后来翻牌是狼人';
    if (tr.role) return '，而' + ref(t) + '后来翻牌是' + ROLE_NAME[tr.role];
    return '，而' + ref(t) + '在第' + tr.round + '夜被狼人杀害';
  }

  function saveHappenedBy(mem, round) {
    var r = null;
    mem.order.forEach(function (d) {
      if (d.started && d.round <= round && !d.deaths.some(function (x) { return x.cause === 'wolf'; }) && r == null) r = d.round;
    });
    return r;
  }
  function poisonHappenedBy(mem, round) {
    var r = null;
    mem.order.forEach(function (d) {
      if (d.started && d.round <= round && d.deaths.some(function (x) { return x.cause === 'poison'; }) && r == null) r = d.round;
    });
    return r;
  }

  /* 把一条证据写成可以放进发言里的"依据"（只写真实发生过的公开事实）。 */
  function describe(f, mem, seat) {
    var d = f.data, r = d.round, tr, name, tail;
    switch (f.kind) {
      case 'vote':
        if (seat !== d.voter) return '';
        return '第' + r + '轮' + (d.pk ? 'PK' : '') + (d.target === mem.me ? '他投了我' : '他投了' + ref(d.target)) + tailOf(mem, d.target);
      case 'pair':
        return '第' + r + '轮他和' + ref(seat === d.a ? d.b : d.a) + '都投了' + ref(d.target) + tailOf(mem, d.target);
      case 'claim':
        // 单纯"跳了某个身份"不算可疑依据（对跳双方是对称的），只在推理里起作用
        return '';
      case 'check':
        if (seat === d.by) {
          tail = '';
          tr = memory.truthOf(mem, d.target);
          if (tr) {
            if (tr.kind === 'wolf') tail = d.isWolf ? '，而' + ref(d.target) + '后来翻牌是狼人' : '，可' + ref(d.target) + '后来翻牌是狼人';
            else if (tr.role) tail = d.isWolf ? '，可' + ref(d.target) + '后来翻牌是' + ROLE_NAME[tr.role] : '，而' + ref(d.target) + '后来翻牌是' + ROLE_NAME[tr.role];
            else tail = d.isWolf ? '，可' + ref(d.target) + '在第' + tr.round + '夜被狼人杀害' : '，而' + ref(d.target) + '在第' + tr.round + '夜被狼人杀害';
          }
          return '第' + r + '夜他给' + ref(d.target) + '发了' + (d.isWolf ? '查杀' : '金水') + tail;
        }
        if (seat === d.target) return '第' + r + '夜' + ref(d.by) + '说他' + (d.isWolf ? '是狼人' : '是好人');
        return '';
      case 'accuse':
        if (seat === d.by) return '第' + r + '轮他踩了' + ref(d.target) + tailOf(mem, d.target);
        return '第' + r + '轮' + ref(d.by) + '踩了他';
      case 'trust':
        if (seat === d.by) return '第' + r + '轮他保了' + ref(d.target) + tailOf(mem, d.target);
        return '第' + r + '轮' + ref(d.by) + '保了他';
      case 'shot':
        return '第' + r + '轮' + ref(d.hunter) + '开枪带走了他';
      case 'poisoned':
        return '第' + r + '夜他被毒药毒杀';
      case 'save':
        return seat === d.by ? '第' + r + '夜他说自己用解药救了' + ref(d.target) : '第' + r + '夜' + ref(d.by) + '说用解药救了他';
      case 'poison':
        return seat === d.by ? '第' + r + '夜他说自己用毒药毒了' + ref(d.target) : '第' + r + '夜' + ref(d.by) + '说用毒药毒了他';
      case 'potion': {
        var what, sr, pr;
        if (d.antidoteLeft === true) {
          what = '他说自己还有解药';
          sr = saveHappenedBy(mem, r);
          if (sr != null) what += '，可第' + sr + '夜是平安夜';
        } else if (d.antidoteLeft === false) {
          what = '他说解药已经用掉了';
          if (saveHappenedBy(mem, r) == null) what += '，可至今没有出现过平安夜';
        } else if (d.poisonLeft === true) {
          what = '他说自己还有毒药';
          pr = poisonHappenedBy(mem, r);
          if (pr != null) what += '，可第' + pr + '夜已经有人被毒杀';
        } else {
          what = '他说毒药已经用掉了';
          if (poisonHappenedBy(mem, r) == null) what += '，可至今没有人被毒杀';
        }
        return what;
      }
      case 'gun':
        return '他说自己的枪还在';
      default:
        return '';
    }
  }

  function computeBelief(view, mem, opts) {
    opts = opts || {};
    var asPublic = !!opts.asPublic;
    var n = view.rules.seatCount;
    var me = view.seat;
    var worlds = getWorlds(view.rules.roles, n);
    var W = worlds.count;
    var R = worlds.roles;
    var factors = [];
    var w, s, k;

    function add(seats, cite, kind, data, fn, hard) {
      var mul = new Float64Array(W);
      for (var i = 0; i < W; i++) mul[i] = fn(R, i * n);
      factors.push({ seats: seats, cite: cite, kind: kind, data: data, mul: mul, hard: !!hard });
    }

    // ---------- 硬约束 ----------
    if (!asPublic) {
      (function () {
        var myIdx = ORDER.indexOf(mem.role);
        add([me], [], 'self', null, function (R2, off) { return R2[off + me - 1] === myIdx ? 1 : 0; }, true);
      })();
      if (mem.role === 'wolf') {
        (function () {
          var mateSet = {};
          mem.mates.forEach(function (m) { mateSet[m] = true; });
          add(mem.mates, [], 'mates', null, function (R2, off) {
            for (var x = 1; x <= n; x++) {
              if (x === me) continue;
              var isWolf = R2[off + x - 1] === WOLF;
              if (mateSet[x] ? !isWolf : isWolf) return 0;
            }
            return 1;
          }, true);
        })();
      }
      mem.myChecks.forEach(function (c) {
        add([c.target], [], 'mycheck', null, function (R2, off) { return (R2[off + c.target - 1] === WOLF) === c.isWolf ? 1 : 0; }, true);
      });
      mem.myWitch.forEach(function (a) {
        if (a.knife == null) return;
        add([a.knife], [], 'myknife', null, function (R2, off) { return R2[off + a.knife - 1] === WOLF ? 0.02 : 1; }, true);
      });
    }
    Object.keys(mem.seatInfo).forEach(function (key) {
      var info = mem.seatInfo[key];
      if (info.role) {
        (function (seat, ri) {
          add([seat], [], 'revealed', null, function (R2, off) { return R2[off + seat - 1] === ri ? 1 : 0; }, true);
        })(info.seat, ORDER.indexOf(info.role));
      }
    });
    mem.dead.forEach(function (seat) {
      var info = mem.seatInfo[seat];
      if (!info.death) return;
      if (info.death.cause === 'wolf') {
        add([seat], [], 'victim', null, function (R2, off) { return R2[off + seat - 1] === WOLF ? 0.02 : 1; }, true);
      } else if (info.death.cause === 'poison') {
        add([seat], [seat], 'poisoned', { round: info.death.round, seat: seat }, function (R2, off) {
          return R2[off + seat - 1] === WOLF ? 1 : 0.5;
        });
      }
    });

    // 预言家一定会在第一次发言时跳身份：已经发过言却没跳的人，不可能是预言家
    Object.keys(mem.spoken).forEach(function (key) {
      var seat = +key;
      if (mem.claims[seat] && mem.claims[seat].role === 'seer') return;
      add([seat], [], 'seer_silence', null, function (R2, off) { return R2[off + seat - 1] === SEER ? 0.03 : 1; }, true);
    });

    // ---------- 软证据 ----------
    mem.shots.forEach(function (sh) {
      if (sh.target == null) return;
      add([sh.target], [sh.target], 'shot', sh, function (R2, off) { return R2[off + sh.target - 1] === WOLF ? 1 : 0.08; });
    });

    Object.keys(mem.claims).forEach(function (key) {
      var seat = +key, c = mem.claims[key];
      var ci = ORDER.indexOf(c.role);
      var rivals = Object.keys(mem.claims).map(Number).filter(function (x) { return x !== seat && mem.claims[x].role === c.role; });
      // 预言家对跳：先跳的人更可能是真身（狼人后跳属于"被逼对跳"），后跳的人冒充权重更高
      var laterSeer = c.role === 'seer' && rivals.some(function (x) { return (mem.claims[x].seq || 0) < (c.seq || 0); });
      var lieWolf = c.role === 'seer' ? (laterSeer ? LIE_WOLF.seerLater : LIE_WOLF.seerFirst) : LIE_WOLF[c.role];
      add([seat], [seat], 'claim', { seat: seat, role: c.role, round: c.round, seq: c.seq, rivals: rivals }, function (R2, off) {
        var r = R2[off + seat - 1];
        if (r === ci) return 1;
        if (r === WOLF) return lieWolf;
        return LIE_GOOD;
      });
    });

    mem.checks.forEach(function (c) {
      add([c.by, c.target], [c.by, c.target], 'check', { by: c.by, round: c.round, target: c.target, isWolf: c.isWolf }, function (R2, off) {
        var rb = R2[off + c.by - 1], rt = R2[off + c.target - 1];
        if (rb === SEER) return (rt === WOLF) === c.isWolf ? 1 : 0.03;
        if (rb === WOLF) return (!c.isWolf && rt === WOLF) ? 0.5 : 1;
        return LIE_GOOD;
      });
    });

    mem.saves.forEach(function (sv) {
      var day = memory.dayOf(mem, sv.round);
      var wolfDeath = !!(day && day.started && day.deaths.some(function (d) { return d.cause === 'wolf'; }));
      add([sv.by, sv.target], [sv.by, sv.target], 'save', sv, function (R2, off) {
        var rb = R2[off + sv.by - 1], rt = R2[off + sv.target - 1];
        if (rb === WITCH) return (rt === WOLF || wolfDeath) ? 0.03 : 1;
        if (rb === WOLF) return 1;
        return LIE_GOOD;
      });
    });

    mem.poisons.forEach(function (p) {
      var day = memory.dayOf(mem, p.round);
      var ok = !!(day && day.started && day.deaths.some(function (d) { return d.cause === 'poison' && d.seat === p.target; }));
      add([p.by, p.target], [p.by, p.target], 'poison', p, function (R2, off) {
        var rb = R2[off + p.by - 1];
        if (rb === WITCH) return ok ? 1 : 0.1;
        if (rb === WOLF) return 1;
        return LIE_GOOD;
      });
    });

    mem.potionClaims.forEach(function (pc) {
      var saveHappened = saveHappenedBy(mem, pc.round) != null;
      var poisonHappened = poisonHappenedBy(mem, pc.round) != null;
      add([pc.by], [pc.by], 'potion', pc, function (R2, off) {
        var rb = R2[off + pc.by - 1];
        if (pc.antidoteLeft === true) { if (rb === WITCH) return saveHappened ? 0.05 : 1; return rb === WOLF ? 1 : LIE_GOOD; }
        if (pc.antidoteLeft === false) { if (rb === WITCH) return saveHappened ? 1 : 0.15; return rb === WOLF ? 1 : LIE_GOOD; }
        if (pc.poisonLeft === true) { if (rb === WITCH) return poisonHappened ? 0.03 : 1; return rb === WOLF ? 1 : LIE_GOOD; }
        if (rb === WITCH) return poisonHappened ? 1 : 0.15;
        return rb === WOLF ? 1 : LIE_GOOD;
      });
    });

    mem.gunClaims.forEach(function (g) {
      var shot = mem.shots.some(function (sh) { return sh.hunter === g.by; });
      add([g.by], [g.by], 'gun', g, function (R2, off) {
        var rb = R2[off + g.by - 1];
        if (rb === HUNTER) return shot ? 0.03 : 1;
        return rb === WOLF ? 1 : LIE_GOOD;
      });
    });

    mem.order.forEach(function (day) {
      [[day.vote, false], [day.pk, true]].forEach(function (pair) {
        var res = pair[0], isPk = pair[1];
        if (!res) return;
        var byTarget = {};
        Object.keys(res.votes).forEach(function (v) {
          var voter = +v, t = res.votes[v];
          if (t == null) return;
          var truth = memory.truthOf(mem, t);
          var known = truth ? truth.kind : null;
          if (!asPublic && t === me && mem.role !== 'wolf') known = 'good';   // 我知道自己是好人
          (function (data) {
            add([data.voter], [data.voter], 'vote', data, function (R2, off) {
              var vWolf = R2[off + data.voter - 1] === WOLF, tWolf = R2[off + data.target - 1] === WOLF;
              if (data.known === 'wolf') return vWolf ? 0.7 : 1.15;
              if (data.known === 'good') return vWolf ? 1.25 : 0.8;
              return vWolf ? (tWolf ? 0.95 : 1.05) : 1;
            });
          })({ round: day.round, voter: voter, target: t, pk: isPk, known: known });
          (byTarget[t] = byTarget[t] || []).push(voter);
        });
        if (!isPk) {
          Object.keys(byTarget).forEach(function (t) {
            var list = byTarget[t];
            for (var i = 0; i < list.length; i++) {
              for (var j = i + 1; j < list.length; j++) {
                (function (a, b, tgt) {
                  add([a, b], [a, b], 'pair', { round: day.round, a: a, b: b, target: tgt }, function (R2, off) {
                    return (R2[off + a - 1] === WOLF && R2[off + b - 1] === WOLF) ? 1.08 : 1;
                  });
                })(list[i], list[j], +t);
              }
            }
          });
        }
      });
    });

    mem.accuses.forEach(function (a) {
      add([a.by, a.target], [a.by, a.target], 'accuse', a, function (R2, off) {
        var aWolf = R2[off + a.by - 1] === WOLF, bWolf = R2[off + a.target - 1] === WOLF;
        if (!aWolf && bWolf) return 1.2;
        if (!aWolf && !bWolf) return 0.88;
        if (aWolf && !bWolf) return 1.12;
        return 0.8;
      });
    });

    mem.trusts.forEach(function (t) {
      add([t.by, t.target], [t.by, t.target], 'trust', t, function (R2, off) {
        var aWolf = R2[off + t.by - 1] === WOLF, bWolf = R2[off + t.target - 1] === WOLF;
        if (!aWolf && !bWolf) return 1.12;
        if (!aWolf && bWolf) return 0.8;
        if (aWolf && bWolf) return 1.25;
        return 0.92;
      });
    });

    // ---------- 合并 ----------
    var weight = new Float64Array(W);
    for (w = 0; w < W; w++) weight[w] = 1;
    factors.forEach(function (f) {
      var m = f.mul;
      for (var i = 0; i < W; i++) weight[i] *= m[i];
    });
    var total = 0;
    for (w = 0; w < W; w++) total += weight[w];
    if (!(total > 0)) {
      for (w = 0; w < W; w++) weight[w] = 1;
      total = W;
    }

    var pRole = {}, pWolf = {};
    for (s = 1; s <= n; s++) pRole[s] = { wolf: 0, seer: 0, witch: 0, hunter: 0, villager: 0 };
    for (w = 0; w < W; w++) {
      var wt = weight[w];
      if (wt === 0) continue;
      var off = w * n;
      for (s = 1; s <= n; s++) pRole[s][ORDER[R[off + s - 1]]] += wt;
    }
    for (s = 1; s <= n; s++) {
      for (k in pRole[s]) pRole[s][k] /= total;
      pWolf[s] = pRole[s].wolf;
    }

    /* 对某个座位，每条可引用证据的对数似然比（>0 表示这条证据让他更像狼）。 */
    function evidence(seat) {
      var wolfW = 0, goodW = 0, i;
      for (i = 0; i < W; i++) {
        if (R[i * n + seat - 1] === WOLF) wolfW += weight[i]; else goodW += weight[i];
      }
      var items = [];
      factors.forEach(function (f) {
        if (f.hard || f.cite.indexOf(seat) < 0) return;
        var a = 0, b = 0;
        for (var j = 0; j < W; j++) {
          var base = weight[j] / f.mul[j];
          if (R[j * n + seat - 1] === WOLF) a += base; else b += base;
        }
        if (!(a > 0) || !(b > 0)) return;
        // 留一法：a / b 是"去掉这条证据后"狼人 / 好人世界的权重，wolfW / goodW 是含这条证据的权重。
        // 对数似然比 = log( P(证据|他是狼) / P(证据|他是好人) ) = log(wolfW / a) - log(goodW / b)
        var llr = Math.log(wolfW / a) - Math.log(goodW / b);
        if (!isFinite(llr) || Math.abs(llr) < 1e-9) return;
        items.push({ kind: f.kind, data: f.data, llr: llr, text: describe(f, mem, seat) });
      });
      items.sort(function (x, y) { return y.llr - x.llr; });
      return items;
    }

    return { pWolf: pWolf, pRole: pRole, evidence: evidence, worldCount: W, factorCount: factors.length, asPublic: asPublic };
  }

  return { computeBelief: computeBelief, getWorlds: getWorlds, ORDER: ORDER };
}));
