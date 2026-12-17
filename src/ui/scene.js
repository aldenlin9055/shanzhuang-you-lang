/* 《山庄有狼》3D 场景：雨夜山庄的圆桌大厅。
 *
 * 只负责"画"：接收界面层给的状态（白天/夜晚、谁在发言、谁出局、哪些座位可选……），
 * 自己不保存任何规则状态 —— 规则在 src/core，界面在 src/ui/app.js。
 * 依赖：全局 THREE（vendor/three.min.js，r149）。
 *
 * 灯光与镜头如何区分状态：
 *   白天  —— 暖色吊灯 + 壁炉，镜头坐在真人座位身后俯瞰整桌；
 *   发言  —— 一束追光打在发言人身上，镜头朝发言人转过去并推近；
 *   夜晚  —— 吊灯熄到很暗，冷色月光从窗外照进来，镜头升高并缓慢环绕，雨变大；
 *   出局  —— 座位前的蜡烛熄灭，人物瘫倒、褪色，镜头短暂对准出局者。
 */
(function (root) {
  'use strict';

  var THREE = root.THREE;
  if (!THREE) throw new Error('scene.js 需要先加载 vendor/three.min.js');
  var SZ = root.SZ = root.SZ || {};

  var SEAT_COUNT = 7;
  var TAU = Math.PI * 2;
  var RING_R = 3.75;            // 座位到桌心的距离
  var TABLE_R = 3.05;
  var TABLE_TOP = 1.05;
  var ROOM_HALF = 20;
  var WALL_H = 10;
  var WIN = { w: 4.6, h: 6.4, y: 1.7, off: 7.2 };

  /* 七位住客的外形：袍子颜色 + 帽子/饰物，用来一眼分清是谁。 */
  var LOOKS = [
    { name: '管家', robe: '#2b2f3a', skin: '#e2c3a5', hat: 'slick', accent: '#f2efe6' },
    { name: '画家', robe: '#2f6f8f', skin: '#e8c9a8', hat: 'beret', accent: '#8f2f3a' },
    { name: '医生', robe: '#e6e1d4', skin: '#dcb99a', hat: 'mirror', accent: '#b9c2cc' },
    { name: '诗人', robe: '#2f5d3a', skin: '#e6c7a6', hat: 'feather', accent: '#c9b458' },
    { name: '商人', robe: '#7a2e2e', skin: '#d9b08c', hat: 'tophat', accent: '#c9a24a' },
    { name: '女仆', robe: '#2a3a6b', skin: '#eccfb2', hat: 'band', accent: '#f4f1ea' },
    { name: '园丁', robe: '#b98a2e', skin: '#c99a72', hat: 'straw', accent: '#e3c36b' }
  ];

  function C(hex) { return new THREE.Color(hex).convertSRGBToLinear(); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(cur, target, rate, dt) { return cur + (target - cur) * (1 - Math.exp(-rate * dt)); }
  function angDiff(from, to) {
    var d = (to - from) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return d;
  }
  function seatAngle(seat) { return (seat - 1) * TAU / SEAT_COUNT; }
  function seatPos(seat, r, y) {
    var a = seatAngle(seat);
    return new THREE.Vector3(Math.sin(a) * r, y || 0, -Math.cos(a) * r);
  }

  // ---------------------------------------------------------------- 程序化贴图（不依赖任何外部图片）
  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function floorTexture() {
    var c = makeCanvas(512, 512), g = c.getContext('2d'), i, j;
    g.fillStyle = '#3b2a1e';
    g.fillRect(0, 0, 512, 512);
    var rows = 8, rh = 512 / rows;
    for (i = 0; i < rows; i++) {
      var offset = (i % 2) * 128 + ((i * 53) % 64);
      for (j = -1; j < 4; j++) {
        var shade = 0.8 + ((i * 7 + j * 13 + 40) % 5) * 0.05;
        g.fillStyle = 'rgb(' + Math.round(98 * shade) + ',' + Math.round(68 * shade) + ',' + Math.round(46 * shade) + ')';
        g.fillRect(j * 256 + offset + 1, i * rh + 1, 254, rh - 2);
      }
      g.fillStyle = 'rgba(18,11,7,0.9)';
      g.fillRect(0, i * rh, 512, 2);
    }
    for (i = 0; i < 260; i++) {
      g.fillStyle = 'rgba(28,17,9,' + (0.05 + (i % 7) * 0.012) + ')';
      g.fillRect((i * 97) % 512, (i * 31) % 512, 40 + (i * 17) % 90, 1);
    }
    var t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(9, 9);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    return t;
  }

  function nightTexture() {
    var c = makeCanvas(256, 512), g = c.getContext('2d'), i;
    var grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, '#0a1122');
    grad.addColorStop(0.6, '#16233b');
    grad.addColorStop(1, '#22314d');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 512);
    g.fillStyle = '#070c16';                      // 远山
    g.beginPath();
    g.moveTo(0, 512);
    var pts = [0, 372, 40, 336, 90, 368, 140, 312, 190, 352, 230, 326, 256, 360];
    for (i = 0; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.lineTo(256, 512);
    g.closePath();
    g.fill();
    g.fillStyle = '#04070d';                      // 松林
    for (var x = -10; x < 266; x += 22) {
      var h = 70 + ((x * 37 + 400) % 60);
      g.beginPath();
      g.moveTo(x, 512);
      g.lineTo(x + 11, 512 - h);
      g.lineTo(x + 22, 512);
      g.closePath();
      g.fill();
    }
    var t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function glowTexture() {
    var c = makeCanvas(128, 128), g = c.getContext('2d');
    var grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,240,205,1)');
    grad.addColorStop(0.22, 'rgba(255,190,95,0.55)');
    grad.addColorStop(1, 'rgba(255,120,30,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    var t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  // ---------------------------------------------------------------- 场景搭建
  function box(w, h, d, mat) { return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); }

  function buildRoom(scene, tex) {
    var out = { rainBoxes: [], skyMat: null, glassMat: null };

    var floor = new THREE.Mesh(
      new THREE.PlaneGeometry(ROOM_HALF * 2, ROOM_HALF * 2),
      new THREE.MeshStandardMaterial({ map: tex.floor, roughness: 0.78, metalness: 0.02 })
    );
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);

    var rug = new THREE.Mesh(new THREE.CircleGeometry(6.3, 64), new THREE.MeshStandardMaterial({ color: C('#40222a'), roughness: 0.96 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.y = 0.012;
    scene.add(rug);
    var rugRing = new THREE.Mesh(new THREE.RingGeometry(5.7, 5.95, 64), new THREE.MeshStandardMaterial({ color: C('#a8843c'), roughness: 0.9 }));
    rugRing.rotation.x = -Math.PI / 2;
    rugRing.position.y = 0.02;
    scene.add(rugRing);

    var wallMat = new THREE.MeshStandardMaterial({ color: C('#6b5b4d'), roughness: 0.95 });
    var wainsMat = new THREE.MeshStandardMaterial({ color: C('#33251b'), roughness: 0.8 });
    var frameMat = new THREE.MeshStandardMaterial({ color: C('#2a1d14'), roughness: 0.7 });
    var glassMat = new THREE.MeshStandardMaterial({
      color: C('#9fc0e8'), roughness: 0.1, metalness: 0, transparent: true, opacity: 0.16,
      depthWrite: false, emissive: C('#5f86c0'), emissiveIntensity: 0.05
    });
    var skyMat = new THREE.MeshBasicMaterial({ map: tex.night, fog: false });
    out.glassMat = glassMat;
    out.skyMat = skyMat;

    for (var w = 0; w < 4; w++) {
      var wall = new THREE.Group();
      wall.rotation.y = w * Math.PI / 2;
      var shape = new THREE.Shape();
      shape.moveTo(-ROOM_HALF, 0);
      shape.lineTo(ROOM_HALF, 0);
      shape.lineTo(ROOM_HALF, WALL_H);
      shape.lineTo(-ROOM_HALF, WALL_H);
      shape.closePath();
      [-WIN.off, WIN.off].forEach(function (cx) {
        var hole = new THREE.Path();
        hole.moveTo(cx - WIN.w / 2, WIN.y);
        hole.lineTo(cx - WIN.w / 2, WIN.y + WIN.h);
        hole.lineTo(cx + WIN.w / 2, WIN.y + WIN.h);
        hole.lineTo(cx + WIN.w / 2, WIN.y);
        hole.closePath();
        shape.holes.push(hole);
      });
      var mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), wallMat);
      mesh.position.z = -ROOM_HALF;
      wall.add(mesh);

      var wains = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_HALF * 2, 1.55), wainsMat);
      wains.position.set(0, 0.775, -ROOM_HALF + 0.03);
      wall.add(wains);
      var rail = box(ROOM_HALF * 2, 0.1, 0.12, frameMat);
      rail.position.set(0, 1.6, -ROOM_HALF + 0.06);
      wall.add(rail);

      [-WIN.off, WIN.off].forEach(function (cx) {
        var cy = WIN.y + WIN.h / 2;
        var top = box(WIN.w + 0.5, 0.22, 0.3, frameMat); top.position.set(cx, WIN.y + WIN.h + 0.11, -ROOM_HALF + 0.1); wall.add(top);
        var bot = box(WIN.w + 0.7, 0.2, 0.42, frameMat); bot.position.set(cx, WIN.y - 0.1, -ROOM_HALF + 0.14); wall.add(bot);
        var left = box(0.22, WIN.h, 0.3, frameMat); left.position.set(cx - WIN.w / 2 - 0.11, cy, -ROOM_HALF + 0.1); wall.add(left);
        var right = box(0.22, WIN.h, 0.3, frameMat); right.position.set(cx + WIN.w / 2 + 0.11, cy, -ROOM_HALF + 0.1); wall.add(right);
        var midV = box(0.1, WIN.h, 0.12, frameMat); midV.position.set(cx, cy, -ROOM_HALF + 0.04); wall.add(midV);
        var midH = box(WIN.w, 0.1, 0.12, frameMat); midH.position.set(cx, WIN.y + WIN.h * 0.62, -ROOM_HALF + 0.04); wall.add(midH);

        var glass = new THREE.Mesh(new THREE.PlaneGeometry(WIN.w, WIN.h), glassMat);
        glass.position.set(cx, cy, -ROOM_HALF - 0.05);
        wall.add(glass);

        var sky = new THREE.Mesh(new THREE.PlaneGeometry(WIN.w + 5, WIN.h + 5), skyMat);
        sky.position.set(cx, cy + 0.4, -ROOM_HALF - 3.2);
        wall.add(sky);

        out.rainBoxes.push({ wall: w, cx: cx, yMin: 0, yMax: WIN.y + WIN.h + 1.2 });
      });

      scene.add(wall);
    }

    // 壁炉（北墙正中）
    var stone = new THREE.MeshStandardMaterial({ color: C('#5b544d'), roughness: 0.95 });
    var hearth = box(4.0, 3.0, 0.9, stone); hearth.position.set(0, 1.5, -ROOM_HALF + 0.45); scene.add(hearth);
    var mantel = box(4.6, 0.26, 1.15, frameMat); mantel.position.set(0, 3.1, -ROOM_HALF + 0.55); scene.add(mantel);
    var holeMat = new THREE.MeshBasicMaterial({ color: C('#0a0605') });
    var hole = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.7), holeMat); hole.position.set(0, 0.95, -ROOM_HALF + 0.91); scene.add(hole);
    out.flames = [];
    [[-0.5, 0.55, '#ff7a2a'], [0, 0.75, '#ffb347'], [0.5, 0.5, '#ff8a33']].forEach(function (f) {
      var m = new THREE.Mesh(new THREE.ConeGeometry(0.3, f[1] * 1.5, 8), new THREE.MeshBasicMaterial({ color: C(f[2]), toneMapped: false }));
      m.position.set(f[0], 0.25 + f[1] * 0.6, -ROOM_HALF + 0.98);
      m.userData.baseY = m.position.y;
      m.userData.baseS = 1;
      scene.add(m);
      out.flames.push(m);
    });

    // 四根柱子
    var pillarMat = new THREE.MeshStandardMaterial({ color: C('#57504a'), roughness: 0.9 });
    [[-13, -13], [13, -13], [-13, 13], [13, 13]].forEach(function (p) {
      var col = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, WALL_H, 18), pillarMat);
      col.position.set(p[0], WALL_H / 2, p[1]);
      scene.add(col);
      var base = box(1.7, 0.5, 1.7, pillarMat); base.position.set(p[0], 0.25, p[1]); scene.add(base);
      var cap = box(1.6, 0.4, 1.6, pillarMat); cap.position.set(p[0], WALL_H - 0.2, p[1]); scene.add(cap);
    });

    return out;
  }

  function buildTable(scene) {
    var wood = new THREE.MeshStandardMaterial({ color: C('#4b2f1e'), roughness: 0.42, metalness: 0.05 });
    var brass = new THREE.MeshStandardMaterial({ color: C('#9c7a3a'), roughness: 0.38, metalness: 0.65 });
    var top = new THREE.Mesh(new THREE.CylinderGeometry(TABLE_R, TABLE_R, 0.14, 64), wood);
    top.position.y = TABLE_TOP - 0.07;
    scene.add(top);
    var rim = new THREE.Mesh(new THREE.TorusGeometry(TABLE_R, 0.055, 8, 64), brass);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = TABLE_TOP - 0.03;
    scene.add(rim);
    var ped = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.72, 0.9, 20), wood);
    ped.position.y = 0.47;
    scene.add(ped);
    var base = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.55, 0.12, 32), wood);
    base.position.y = 0.06;
    scene.add(base);
  }

  function buildChandelier(scene) {
    var brass = new THREE.MeshStandardMaterial({ color: C('#8f6f33'), roughness: 0.4, metalness: 0.7 });
    var y = 5.5, bulbs = [];
    var group = new THREE.Group();
    scene.add(group);
    var ring = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.05, 8, 48), brass);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    group.add(ring);
    var bulbMat = new THREE.MeshBasicMaterial({ color: C('#ffd9a0'), toneMapped: false });
    for (var i = 0; i < 8; i++) {
      var a = i * TAU / 8;
      var b = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), bulbMat);
      b.position.set(Math.sin(a) * 1.7, y - 0.12, Math.cos(a) * 1.7);
      group.add(b);
      bulbs.push(b);
    }
    for (var k = 0; k < 3; k++) {
      var ca = k * TAU / 3;
      var chain = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 4.6, 6), brass);
      chain.position.set(Math.sin(ca) * 0.85, y + 2.2, Math.cos(ca) * 0.85);
      chain.rotation.z = Math.sin(ca) * 0.37;
      chain.rotation.x = -Math.cos(ca) * 0.37;
      group.add(chain);
    }
    return { group: group, bulbs: bulbs, bulbMat: bulbMat, y: y };
  }

  function addHat(fig, look, mats) {
    var accent = new THREE.MeshStandardMaterial({ color: C(look.accent), roughness: 0.7 });
    var hair = new THREE.MeshStandardMaterial({ color: C('#1d1612'), roughness: 0.9 });
    var y = 1.9;
    switch (look.hat) {
      case 'slick':
        var h1 = new THREE.Mesh(new THREE.SphereGeometry(0.245, 16, 10, 0, TAU, 0, Math.PI * 0.5), hair);
        h1.position.y = y + 0.01; h1.scale.set(1, 0.9, 1.02); fig.add(h1);
        var shirt = box(0.2, 0.34, 0.04, accent); shirt.position.set(0, 1.36, 0.27); fig.add(shirt);
        var bow = box(0.16, 0.06, 0.05, hair); bow.position.set(0, 1.56, 0.27); fig.add(bow);
        break;
      case 'beret':
        var b = new THREE.Mesh(new THREE.SphereGeometry(0.27, 16, 10), accent);
        b.scale.set(1.1, 0.38, 1.1); b.position.set(0.04, y + 0.2, -0.02); fig.add(b);
        var stem = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.07, 6), accent);
        stem.position.set(0.04, y + 0.31, -0.02); fig.add(stem);
        var scarf = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.05, 8, 20), accent);
        scarf.rotation.x = Math.PI / 2; scarf.position.y = 1.6; fig.add(scarf);
        break;
      case 'mirror':
        var band = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.018, 6, 28), accent);
        band.rotation.x = Math.PI / 2; band.position.y = y + 0.07; fig.add(band);
        var disc = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.02, 16), new THREE.MeshStandardMaterial({ color: C('#d7dde4'), roughness: 0.2, metalness: 0.9 }));
        disc.rotation.x = Math.PI / 2; disc.position.set(0, y + 0.1, 0.225); fig.add(disc);
        var h2 = new THREE.Mesh(new THREE.SphereGeometry(0.243, 16, 10, 0, TAU, 0, Math.PI * 0.46), hair);
        h2.position.y = y + 0.01; fig.add(h2);
        break;
      case 'feather':
        var cap = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.245, 0.16, 16), new THREE.MeshStandardMaterial({ color: C('#1f3a27'), roughness: 0.9 }));
        cap.position.y = y + 0.2; fig.add(cap);
        var brim = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.025, 18), cap.material);
        brim.position.set(0, y + 0.13, 0.06); brim.rotation.x = 0.25; fig.add(brim);
        var feather = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.5, 6), accent);
        feather.position.set(0.2, y + 0.42, -0.05); feather.rotation.z = -0.45; fig.add(feather);
        break;
      case 'tophat':
        var crown = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.2, 0.36, 18), hair);
        crown.position.y = y + 0.34; fig.add(crown);
        var tb = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.03, 22), hair);
        tb.position.y = y + 0.17; fig.add(tb);
        var ribbon = new THREE.Mesh(new THREE.CylinderGeometry(0.203, 0.203, 0.07, 18), accent);
        ribbon.position.y = y + 0.22; fig.add(ribbon);
        break;
      case 'band':
        var h3 = new THREE.Mesh(new THREE.SphereGeometry(0.25, 16, 10, 0, TAU, 0, Math.PI * 0.55), hair);
        h3.position.y = y; h3.scale.set(1, 1.05, 1.05); fig.add(h3);
        var band2 = new THREE.Mesh(new THREE.TorusGeometry(0.245, 0.03, 6, 28, Math.PI), accent);
        band2.position.set(0, y + 0.1, 0); band2.rotation.z = 0; band2.rotation.x = -0.5; fig.add(band2);
        var apron = box(0.36, 0.62, 0.04, accent); apron.position.set(0, 1.14, 0.3); fig.add(apron);
        break;
      case 'straw':
        var straw = new THREE.MeshStandardMaterial({ color: C('#d9b55a'), roughness: 0.9 });
        var sh = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.23, 0.17, 18), straw);
        sh.position.y = y + 0.22; fig.add(sh);
        var sb = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.03, 24), straw);
        sb.position.y = y + 0.14; fig.add(sb);
        break;
      default:
        break;
    }
  }

  function buildSeat(scene, seat, tex) {
    var look = LOOKS[seat - 1];
    var g = new THREE.Group();
    var p = seatPos(seat, RING_R, 0);
    g.position.set(p.x, 0, p.z);
    g.rotation.y = Math.atan2(-p.x, -p.z);          // 面朝桌心
    scene.add(g);

    var wood = new THREE.MeshStandardMaterial({ color: C('#3a2618'), roughness: 0.7 });
    var seatBox = box(0.74, 0.1, 0.66, wood); seatBox.position.set(0, 0.5, 0); g.add(seatBox);
    var back = box(0.74, 1.3, 0.09, wood); back.position.set(0, 1.17, -0.33); g.add(back);
    [[-0.31, -0.28], [0.31, -0.28], [-0.31, 0.28], [0.31, 0.28]].forEach(function (o) {
      var leg = box(0.08, 0.5, 0.08, wood); leg.position.set(o[0], 0.25, o[1]); g.add(leg);
    });

    var fig = new THREE.Group();
    g.add(fig);
    var robeMat = new THREE.MeshStandardMaterial({ color: C(look.robe), roughness: 0.86 });
    var skinMat = new THREE.MeshStandardMaterial({ color: C(look.skin), roughness: 0.7 });
    var torso = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.37, 1.02, 14), robeMat);
    torso.position.y = 1.06; fig.add(torso);
    var shoulders = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10), robeMat);
    shoulders.scale.set(1.15, 0.5, 0.8); shoulders.position.y = 1.55; fig.add(shoulders);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.235, 18, 14), skinMat);
    head.position.y = 1.9; fig.add(head);
    var eyeMat = new THREE.MeshBasicMaterial({ color: C('#15100c') });
    [-0.085, 0.085].forEach(function (x) {
      var e = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), eyeMat);
      e.position.set(x, 1.93, 0.215); fig.add(e);
    });
    [-1, 1].forEach(function (s) {
      var arm = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.7, 8), robeMat);
      arm.position.set(s * 0.33, 1.3, 0.26); arm.rotation.x = -1.0; arm.rotation.z = s * 0.1; fig.add(arm);
      var hand = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), skinMat);
      hand.position.set(s * 0.3, 1.1, 0.6); fig.add(hand);
    });
    addHat(fig, look, { robe: robeMat, skin: skinMat });

    // 桌上的蜡烛、身份牌、标记环
    var cp = seatPos(seat, 2.5, 0);
    var wax = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.26, 10), new THREE.MeshStandardMaterial({ color: C('#e9dfc8'), roughness: 0.6 }));
    wax.position.set(cp.x, TABLE_TOP + 0.13, cp.z);
    scene.add(wax);
    var flame = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), new THREE.MeshBasicMaterial({ color: C('#ffd27a'), toneMapped: false }));
    flame.scale.set(1, 1.7, 1);
    flame.position.set(cp.x, TABLE_TOP + 0.34, cp.z);
    scene.add(flame);
    var glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex.glow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.85 }));
    glow.scale.set(0.75, 0.75, 1);
    glow.position.set(cp.x, TABLE_TOP + 0.36, cp.z);
    scene.add(glow);
    var light = new THREE.PointLight(C('#ffb060'), 0.4, 6, 2);
    light.position.set(cp.x, TABLE_TOP + 0.5, cp.z);
    scene.add(light);

    var cardP = seatPos(seat, 2.05, 0);
    var cardMat = new THREE.MeshStandardMaterial({ color: C('#e9dfc6'), roughness: 0.8 });
    var card = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.012, 0.42), cardMat);
    card.position.set(cardP.x, TABLE_TOP + 0.008, cardP.z);
    card.rotation.y = Math.atan2(-cardP.x, -cardP.z);
    scene.add(card);

    var ringMat = new THREE.MeshBasicMaterial({ color: C('#f0c35a'), transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
    var ring = new THREE.Mesh(new THREE.RingGeometry(0.27, 0.38, 40), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(cp.x, TABLE_TOP + 0.012, cp.z);
    scene.add(ring);

    // 点选用的隐形包围体
    var proxy = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 2.5, 12), new THREE.MeshBasicMaterial({ visible: false }));
    proxy.position.set(p.x, 1.25, p.z);
    proxy.userData.seat = seat;
    scene.add(proxy);

    return {
      seat: seat, look: look, group: g, fig: fig, back: back, robeMat: robeMat, skinMat: skinMat,
      robeBase: robeMat.color.clone(), skinBase: skinMat.color.clone(),
      flame: flame, glow: glow, light: light, cardMat: cardMat, ring: ring, ringMat: ringMat, proxy: proxy,
      flamePos: flame.position.clone(),
      out: 0, alive: true, speaker: false, selectable: false, voted: 0, ally: false, human: false,
      phase: Math.random() * 10
    };
  }

  // ---------------------------------------------------------------- 入口
  function create(canvas, options) {
    options = options || {};
    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      return null;                                  // 没有 WebGL：界面层会改用纯文字模式
    }
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;

    var scene = new THREE.Scene();
    var bgDay = C('#0d0b0a'), bgNight = C('#05070d');
    scene.background = bgDay.clone();
    var fogDay = C('#17120f'), fogNight = C('#070a12');
    scene.fog = new THREE.FogExp2(fogDay.clone(), 0.016);

    var camera = new THREE.PerspectiveCamera(45, 1, 0.1, 120);

    var tex = { floor: floorTexture(), night: nightTexture(), glow: glowTexture() };
    var room = buildRoom(scene, tex);
    buildTable(scene);
    var chand = buildChandelier(scene);

    var hemiDay = C('#ffe2bd'), hemiNight = C('#6f8fd0');
    var hemi = new THREE.HemisphereLight(hemiDay.clone(), C('#2a1c14'), 0.55);
    scene.add(hemi);
    var moon = new THREE.DirectionalLight(C('#8fb0ff'), 0.25);
    moon.position.set(-14, 18, -10);
    scene.add(moon);
    var chandLight = new THREE.PointLight(C('#ffcf8f'), 0.95, 26, 1.6);
    chandLight.position.set(0, chand.y - 0.5, 0);
    scene.add(chandLight);
    var fireLight = new THREE.PointLight(C('#ff8a3c'), 1.3, 16, 1.8);
    fireLight.position.set(0, 1.4, -ROOM_HALF + 2.2);
    scene.add(fireLight);
    var spot = new THREE.SpotLight(C('#fff0d0'), 0, 30, 0.34, 0.55, 1.2);
    spot.position.set(0, 9, 0);
    scene.add(spot);
    scene.add(spot.target);
    var beamGeo = new THREE.ConeGeometry(1.25, 8.6, 28, 1, true);
    beamGeo.translate(0, -4.3, 0);                      // 顶点放在原点
    var beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({
      color: C('#ffe9bd'), transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false, fog: false
    }));
    beam.visible = false;
    scene.add(beam);

    var seats = [];
    for (var i = 1; i <= SEAT_COUNT; i++) seats.push(buildSeat(scene, i, tex));
    var proxies = seats.map(function (s) { return s.proxy; });

    // ---- 雨：所有窗户外的雨丝合成一个 LineSegments
    var rain = { count: 0, pos: null, data: null, mesh: null, geo: null };
    function buildRain(perWindow) {
      if (rain.mesh) { scene.remove(rain.mesh); rain.geo.dispose(); }
      var n = room.rainBoxes.length * perWindow;
      var pos = new Float32Array(n * 6), data = new Float32Array(n * 4);     // x, y, z, speed
      var len = new Float32Array(n);
      var k = 0;
      room.rainBoxes.forEach(function (rb, wi) {
        var rot = rb.wall * Math.PI / 2, cs = Math.cos(rot), sn = Math.sin(rot);
        for (var j = 0; j < perWindow; j++, k++) {
          var lx = rb.cx + (Math.random() - 0.5) * (WIN.w + 1.2);
          var lz = -ROOM_HALF - 0.35 - Math.random() * 1.9;
          var ly = rb.yMin + Math.random() * (rb.yMax - rb.yMin);
          data[k * 4] = lx * cs + lz * sn;
          data[k * 4 + 1] = ly;
          data[k * 4 + 2] = -lx * sn + lz * cs;
          data[k * 4 + 3] = 9 + Math.random() * 6;
          len[k] = 0.45 + Math.random() * 0.5;
        }
      });
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      var mat = new THREE.LineBasicMaterial({ color: C('#a9c4e6'), transparent: true, opacity: 0.4, depthWrite: false });
      var mesh = new THREE.LineSegments(geo, mat);
      mesh.frustumCulled = false;
      scene.add(mesh);
      rain.count = n; rain.pos = pos; rain.data = data; rain.len = len; rain.mesh = mesh; rain.geo = geo;
      rain.boxes = room.rainBoxes;
    }
    buildRain(options.lowSpec ? 45 : 110);

    // ---- 状态
    var st = {
      mode: 'day', mood: 0, speaker: null, focus: null, baseAz: seatAngle(4), orbit: 0, orbiting: false,
      flash: 0, nextFlash: 0, quality: options.lowSpec ? 'low' : 'high', lost: false, running: false,
      w: 1, h: 1, frameMs: 16, slowFrames: 0, humanSeat: null, viewShift: 0
    };
    var camPos = new THREE.Vector3(), camLook = new THREE.Vector3(0, 1.1, 0);
    var tgtPos = new THREE.Vector3(), tgtLook = new THREE.Vector3();
    var center = new THREE.Vector3(0, 1.15, 0);
    var tmpColor = new THREE.Color(), tmpV = new THREE.Vector3(), beamDown = new THREE.Vector3(0, -1, 0);
    var gray = C('#5c5a58');
    var ringColors = { speaker: C('#ffd978'), select: C('#7fd6ff'), voted: C('#ff6b5a'), human: C('#f3e6c4') };

    function rig() {
      var aspect = st.w / st.h;
      var t = clamp((1.3 - aspect) / 0.7, 0, 1);                  // 0 = 横屏，1 = 竖屏
      var vfov = lerp(45, 66, t), elev = lerp(0.32, 0.75, t);
      var hfovHalf = Math.atan(Math.tan(vfov * Math.PI / 360) * aspect);
      var dist = Math.max(10.5, lerp(5.4, 5.7, t) / Math.sin(hfovHalf));
      return { vfov: vfov, elev: elev, dist: dist };
    }

    function resize() {
      var w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
      if (w < 2 || h < 2) return;
      st.w = w; st.h = h;
      var pr = Math.min(window.devicePixelRatio || 1, st.quality === 'low' ? 1 : 2);
      renderer.setPixelRatio(pr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.fov = rig().vfov;
      if (st.viewShift) camera.setViewOffset(w, h, 0, Math.round(h * st.viewShift), w, h);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
    }

    function computeTargets(dt) {
      var r = rig(), az = st.baseAz, dist = r.dist, elev = r.elev;
      tgtLook.copy(center);
      if (st.mode === 'night') { dist *= 1.05; elev += 0.08; st.orbit += dt * 0.03; }
      if (st.orbiting) st.orbit += dt * 0.05;
      az += st.orbit;
      var portrait = clamp((1.3 - st.w / st.h) / 0.7, 0, 1);
      var adj = 1 - 0.6 * portrait;                      // 竖屏下少转、少推近
      if (st.focus != null) {                            // 出局：从桌子对面看过去
        az = st.baseAz + angDiff(st.baseAz + st.orbit, seatAngle(st.focus) + Math.PI) * 0.9 * adj;
        dist *= lerp(1, 0.74, adj);
        elev = lerp(Math.min(elev, 0.45), elev, portrait);
        tgtLook.copy(seatPos(st.focus, RING_R * 0.85, 1.2));
      } else if (st.speaker != null && st.speaker !== st.humanSeat) {   // 发言：绕到对面看正脸
        az = st.baseAz + angDiff(st.baseAz + st.orbit, seatAngle(st.speaker) + Math.PI) * 0.7 * adj;
        dist *= lerp(1, 0.86, adj);
        elev *= lerp(0.92, 1, portrait);
        tgtLook.copy(center).lerp(seatPos(st.speaker, RING_R, 1.5), lerp(0.8, 0.2, portrait));
      } else if (st.speaker != null) {                  // 自己发言：原地推近一点
        dist *= lerp(0.9, 0.97, portrait);
        tgtLook.copy(center).lerp(seatPos(st.speaker, RING_R, 1.4), 0.3);
      }
      chand.group.visible = elev < 0.56;                 // 俯视时吊灯会挡住圆桌
      tgtPos.set(Math.sin(az) * dist * Math.cos(elev), 1.0 + dist * Math.sin(elev), -Math.cos(az) * dist * Math.cos(elev));
    }

    function updateRain(dt) {
      if (!rain.mesh) return;
      var pos = rain.pos, data = rain.data, len = rain.len;
      var speedK = 1 + st.mood * 0.7;
      for (var k = 0; k < rain.count; k++) {
        var y = data[k * 4 + 1] - data[k * 4 + 3] * dt * speedK;
        if (y < 0.2) y += 9.5;
        data[k * 4 + 1] = y;
        var x = data[k * 4], z = data[k * 4 + 2];
        pos[k * 6] = x; pos[k * 6 + 1] = y; pos[k * 6 + 2] = z;
        pos[k * 6 + 3] = x + 0.05; pos[k * 6 + 4] = y - len[k]; pos[k * 6 + 5] = z;
      }
      rain.geo.attributes.position.needsUpdate = true;
      rain.mesh.material.opacity = lerp(0.32, 0.55, st.mood);
    }

    var last = 0, rafId = 0;
    function frame(now) {
      if (!st.running) return;
      rafId = requestAnimationFrame(frame);
      if (st.lost) return;
      var dt = Math.min(0.1, (now - last) / 1000 || 0.016);
      last = now;
      var t = now / 1000;

      st.mood = damp(st.mood, st.mode === 'night' ? 1 : 0, 2.2, dt);
      if (st.nextFlash === 0) st.nextFlash = t + 20 + Math.random() * 20;            // 第一道闪电不急着来
      if (t > st.nextFlash) { st.flash = 1; st.nextFlash = t + 45 + Math.random() * 65; if (api.onThunder) api.onThunder(); }   // 之后每 45–110 秒一次，不密
      st.flash = Math.max(0, st.flash - dt * 3.4);
      var m = st.mood, f = st.flash;

      hemi.intensity = lerp(0.62, 0.3, m) + f * 1.5;
      hemi.color.copy(hemiDay).lerp(hemiNight, m);
      if (f > 0) hemi.color.lerp(tmpColor.setRGB(0.8, 0.88, 1), Math.min(1, f));
      moon.intensity = lerp(0.22, 1.15, m) + f * 2.2;
      chandLight.intensity = lerp(1.0, 0.14, m) * (1 + Math.sin(t * 7.3) * 0.02);
      chand.bulbMat.color.copy(C('#ffd9a0')).multiplyScalar(lerp(1, 0.22, m));
      var ff = 0.82 + Math.sin(t * 9.1) * 0.1 + Math.sin(t * 23.7) * 0.08;
      fireLight.intensity = lerp(1.35, 0.75, m) * ff;
      room.flames.forEach(function (fl, i) {
        fl.scale.y = 1 + Math.sin(t * (8 + i * 2.3) + i) * 0.18;
        fl.position.y = fl.userData.baseY + Math.sin(t * (6 + i * 1.7) + i * 2) * 0.03;
      });
      scene.fog.color.copy(fogDay).lerp(fogNight, m);
      scene.fog.density = lerp(0.015, 0.024, m);
      scene.background.copy(bgDay).lerp(bgNight, m);
      room.skyMat.color.setScalar(1 + f * 2.4);
      room.glassMat.emissiveIntensity = 0.04 + m * 0.16 + f * 0.9;
      room.glassMat.opacity = lerp(0.14, 0.22, m);

      for (var i = 0; i < seats.length; i++) {
        var s = seats[i];
        s.out = damp(s.out, s.alive ? 0 : 1, 3.2, dt);
        s.fig.rotation.x = s.out * 0.5;
        s.fig.position.y = -s.out * 0.16;
        s.fig.position.z = s.out * 0.12;
        s.robeMat.color.copy(s.robeBase).lerp(gray, s.out * 0.8);
        s.skinMat.color.copy(s.skinBase).lerp(gray, s.out * 0.7);
        var on = 1 - s.out;
        var fl = 0.88 + Math.sin(t * 11 + s.phase) * 0.08 + Math.sin(t * 27 + s.phase * 3) * 0.04;
        var boost = s.speaker ? 1.5 : 1;
        s.flame.visible = on > 0.05;
        s.glow.visible = on > 0.05;
        s.flame.scale.set(on, on * 1.7 * fl * boost, on);
        s.glow.scale.set(0.75 * on * boost, 0.75 * on * boost, 1);
        s.glow.material.opacity = 0.85 * on * fl;
        s.light.intensity = on * lerp(0.34, 0.92, m) * fl * boost;
        if (s.ally && on > 0.5) s.flame.material.color.setRGB(1, 0.32, 0.2);
        else s.flame.material.color.setRGB(1, 0.82, 0.48);
        // 标记环
        var op = 0, col = ringColors.speaker;
        if (!s.alive) op = 0;
        else if (s.speaker) { op = 0.95; col = ringColors.speaker; }
        else if (s.selectable) { op = 0.45 + Math.sin(t * 4 + s.phase) * 0.25; col = ringColors.select; }
        else if (s.voted > 0) { op = 0.85; col = ringColors.voted; }
        else if (s.human) { op = 0.35; col = ringColors.human; }
        s.ringMat.opacity = damp(s.ringMat.opacity, op, 8, dt);
        s.ringMat.color.copy(col);
        s.ring.scale.setScalar(s.selectable ? 1 + Math.sin(t * 4 + s.phase) * 0.08 : 1);
      }

      var spotTarget = st.speaker != null ? st.speaker : st.focus;
      spot.intensity = damp(spot.intensity, spotTarget != null ? lerp(3.0, 1.25, m) : 0, 5, dt);
      beam.visible = spot.intensity > 0.05;
      beam.material.opacity = Math.min(0.1, spot.intensity * 0.028);
      if (spotTarget != null) {
        var tp = seatPos(spotTarget, RING_R, 1.5);
        spot.target.position.lerp(tp, 1 - Math.exp(-6 * dt));
        spot.position.set(tp.x * 0.2, 9, tp.z * 0.2);
      }
      if (beam.visible) {
        beam.position.copy(spot.position);
        tmpV.copy(spot.target.position).sub(spot.position).normalize();
        beam.quaternion.setFromUnitVectors(beamDown, tmpV);
      }

      computeTargets(dt);
      var k = 1 - Math.exp(-2.6 * dt);
      camPos.lerp(tgtPos, k);
      camLook.lerp(tgtLook, 1 - Math.exp(-3.2 * dt));
      camera.position.copy(camPos);
      camera.lookAt(camLook);

      updateRain(dt);
      renderer.render(scene, camera);

      // 画质自适应：连续掉帧就降一档
      st.frameMs = lerp(st.frameMs, dt * 1000, 0.05);
      if (st.frameMs > 45 && st.quality === 'high') {
        if (++st.slowFrames > 90) setQuality('low');
      } else st.slowFrames = 0;
    }

    function setQuality(q) {
      st.quality = q;
      seats.forEach(function (s) { s.light.visible = q !== 'low'; });
      buildRain(q === 'low' ? 45 : 110);
      resize();
    }

    function pick(ev) {
      var rect = canvas.getBoundingClientRect();
      var ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
      var ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, camera);
      var hit = ray.intersectObjects(proxies, false)[0];
      return hit ? hit.object.userData.seat : null;
    }

    var down = null;
    canvas.addEventListener('pointerdown', function (e) { down = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointerup', function (e) {
      if (!down) return;
      var moved = Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y);
      down = null;
      if (moved > 10) return;
      var seat = pick(e);
      if (seat != null && api.onPick) api.onPick(seat);
    });
    canvas.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      var seat = pick(e);
      var ok = seat != null && seats[seat - 1].selectable;
      canvas.style.cursor = ok ? 'pointer' : 'default';
    });
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); st.lost = true; if (api.onContext) api.onContext(false); });
    canvas.addEventListener('webglcontextrestored', function () { st.lost = false; last = 0; if (api.onContext) api.onContext(true); });
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);

    var api = {
      onPick: null, onThunder: null, onContext: null,
      start: function () {
        if (st.running) return;
        st.running = true;
        last = 0;
        resize();
        computeTargets(0);
        camPos.copy(tgtPos);
        camLook.copy(tgtLook);
        rafId = requestAnimationFrame(frame);
      },
      stop: function () { st.running = false; cancelAnimationFrame(rafId); },
      resize: resize,
      setMode: function (mode) { st.mode = mode === 'night' ? 'night' : 'day'; },
      setSpeaker: function (seat) { st.speaker = seat == null ? null : seat; },
      setFocus: function (seat) { st.focus = seat == null ? null : seat; },
      setOrbit: function (on) { st.orbiting = !!on; },
      setHumanSeat: function (seat) {
        st.humanSeat = seat || null;
        st.baseAz = seatAngle(seat || 4);
        st.orbit = 0;
        seats.forEach(function (s) {
          s.human = s.seat === seat;
          s.back.visible = !s.human;                     // 自己的椅背会挡住自己的角色
        });
      },
      setViewShift: function (fraction) { st.viewShift = fraction || 0; resize(); },
      setSeat: function (seat, info) {
        var s = seats[seat - 1];
        if (!s) return;
        if (info.alive != null) s.alive = !!info.alive;
        if (info.ally != null) s.ally = !!info.ally;
        if (Object.prototype.hasOwnProperty.call(info, 'role')) {   // role: null 表示"身份未知"，恢复默认牌色
          s.cardMat.color.copy(C(info.role && ROLE_CARD[info.role] ? ROLE_CARD[info.role] : '#e9dfc6'));
        }
      },
      setSelectable: function (list) {
        var set = {};
        (list || []).forEach(function (x) { set[x] = true; });
        seats.forEach(function (s) { s.selectable = !!set[s.seat]; });
      },
      setVoted: function (map) {
        seats.forEach(function (s) { s.voted = map && map[s.seat] ? map[s.seat] : 0; });
      },
      lightning: function () { st.flash = 1; st.nextFlash = performance.now() / 1000 + 45 + Math.random() * 65; },
      setQuality: setQuality,
      project: function (seat, y) {
        var p = seatPos(seat, RING_R, y == null ? 2.62 : y);
        p.project(camera);
        return { x: (p.x * 0.5 + 0.5) * st.w, y: (-p.y * 0.5 + 0.5) * st.h, visible: p.z > -1 && p.z < 1 };
      },
      info: function () {
        return { quality: st.quality, mood: st.mood, mode: st.mode, w: st.w, h: st.h, frameMs: st.frameMs, lost: st.lost, three: THREE.REVISION, speaker: st.speaker, focus: st.focus };
      },
      renderOnce: function () { resize(); computeTargets(0); camPos.copy(tgtPos); camLook.copy(tgtLook); camera.position.copy(camPos); camera.lookAt(camLook); renderer.render(scene, camera); },
      dispose: function () {
        api.stop();
        window.removeEventListener('resize', resize);
        window.removeEventListener('orientationchange', resize);
        renderer.dispose();
      }
    };
    return api;
  }

  var ROLE_CARD = { wolf: '#7c2b2b', seer: '#3f6fb0', witch: '#6a3f8f', hunter: '#3f7d52', villager: '#b89b5a' };

  SZ.scene = { create: create, LOOKS: LOOKS, ROLE_CARD: ROLE_CARD };
}(typeof self !== 'undefined' ? self : this));
