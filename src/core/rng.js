/* 《山庄有狼》可复现随机数：mulberry32 + FNV-1a 字符串哈希。
 * 同一份内容（字符串）永远得到同一串随机数，AI 用它保证"同样的输入 → 同样的输出"。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.SZ = root.SZ || {}; root.SZ.rng = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function hashString(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function makeRng(seed) {
    var a = (typeof seed === 'string' ? hashString(seed) : (seed >>> 0)) || 0x9e3779b9;
    function next() {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    function int(n) { return Math.floor(next() * n); }
    return {
      next: next,
      int: int,
      pick: function (arr) { return arr[int(arr.length)]; },
      chance: function (p) { return next() < p; },
      shuffle: function (arr) {
        var out = arr.slice();
        for (var i = out.length - 1; i > 0; i--) {
          var j = int(i + 1);
          var t = out[i]; out[i] = out[j]; out[j] = t;
        }
        return out;
      }
    };
  }

  function rngFrom(content, salt) {
    return makeRng(hashString(String(content) + '|' + String(salt == null ? '' : salt)));
  }

  return { makeRng: makeRng, hashString: hashString, rngFrom: rngFrom };
}));
