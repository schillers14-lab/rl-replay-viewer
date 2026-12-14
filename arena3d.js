'use strict';
// The realistic picture of the phone app's replay viewer: a WebGL 2 scene of the pitch (grass, lines, glass walls,
// goals with nets, boost pads, stands), six cars and the ball, seen through a perspective camera. index.html gives it
// the moment to draw and the camera; it knows nothing about replays. Everything here is drawn from plain shapes and
// shader code: no pictures or models from the game are used.
//
// Coordinates are the game's (RLBot's): x across, y towards the orange goal, z up, and the set is LEFT-handed (looking
// at the orange goal, +x is on the left). The camera below is built for that, so the picture is not mirrored.
const Arena3D = (() => {
  const F = { hx: 4096, hy: 5120, corner: 1152, goalW: 893, goalD: 880, goalH: 643, top: 2044, ramp: 256, rampTop: 180 };
  const BLUE = [.035, .39, 1], ORANGE = [1, .36, .025];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };

  // ----- camera -----
  // cam: { eye, F (the way it looks), R (screen right), U (screen up), fovY (radians), near, far }
  function frameOf(Fw, rightHint) {
    const f = norm(Fw);
    let r = rightHint || cross([0, 0, 1], f);
    if (Math.hypot(r[0], r[1], r[2]) < 1e-4) r = [-1, 0, 0];
    r = norm(r);
    return { F: f, R: r, U: cross(f, r) };
  }
  function viewProj(cam, aspect) {
    const { eye, F: f, R: r, U: u } = cam, t = 1 / Math.tan(cam.fovY / 2), n = cam.near, fa = cam.far;
    const v = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1];
    const p = [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, 2 * fa * n / (n - fa), 0];
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let rw = 0; rw < 4; rw++) { let s = 0; for (let k = 0; k < 4; k++) s += p[k * 4 + rw] * v[c * 4 + k]; o[c * 4 + rw] = s; }
    return o;
  }
  // where a point of the pitch lands in a picture of w by h; null when it is behind the camera
  function project(vp, p, w, h) {
    const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12], y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
    const ww = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
    if (ww < 1) return null;
    return [(x / ww * .5 + .5) * w, (.5 - y / ww * .5) * h, ww];
  }

  // ----- shapes -----
  // A builder of triangles with flat faces: 10 numbers a corner (place 3, normal 3, colour 3, kind 1).
  // kind 0: plain, 1: team paint (the colour multiplies the team's), 2: emissive, 3: glass, 4: alloy, 5: tyre tread.
  class Shape {
    constructor() { this.v = []; this.indices = []; }
    face(points, col, kind, centre) {
      const [a,b,c] = points, i = this.v.length/10;
      let n = norm(cross(sub(b,a),sub(c,a)));
      if (centre && dot(n,sub(a,centre))<0) n=mul(n,-1);
      for (const p of points) this.v.push(...p,...n,...col,kind);
      this.indices.push(i,i+1,i+2);
      if (points.length===4) this.indices.push(i,i+2,i+3);
    }
    tri(a,b,c,...style) { this.face([a,b,c],...style); }
    quad(a,b,c,d,...style) { this.face([a,b,c,d],...style); }
    // a six-sided solid from a bottom and a top ring of four corners; cols: [bottom, top, sides]
    hexa(b, t, cols, kinds) {
      const all = [...b, ...t], centre = [0, 1, 2].map(k => all.reduce((s, p) => s + p[k], 0) / 8);
      this.quad(b[0], b[1], b[2], b[3], cols[0], kinds[0], centre); this.quad(t[0], t[1], t[2], t[3], cols[1], kinds[1], centre);
      for (let i = 0; i < 4; i++) this.quad(b[i], b[(i + 1) % 4], t[(i + 1) % 4], t[i], cols[2], kinds[2], centre);
    }
    box(x0, x1, y0, y1, z0, z1, col, kind) {
      this.hexa([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [[x0, y0, z1], [x0, y1, z1], [x1, y1, z1], [x1, y0, z1]], [col, col, col], [kind, kind, kind]);
    }
  }
  const TAU = Math.PI * 2;
  // A short-wheelbase, open-wheel rally car. The body sections share a
  // single centreline. Use the same axles on both levels of detail.
  function carShape(near) {
    const s = new Shape(), paint = [1,1,1], shade = [.58,.66,.8], rim = [.56,.64,.71];
    const rubber = [.054,.064,.08], trim = [.106,.134,.18], glass = [.065,.115,.19], alloy = [.31,.36,.43];
    const core = [9,0,3], both = [-1,1];
    // A contour swept along X. Each station gives body width and deck height.
    const contour = ([x,w,z]) => [[x,-w+4,-8],[x,w-4,-8],[x,w,-4],[x,w,z-5],[x,w-5,z],
      [x,w*.44,z+1.3],[x,-w*.44,z+1.3],[x,5-w,z],[x,-w,z-5],[x,-w,-4]];
    const stations = (near ? [[-50,24,9],[-39,27,15],[-14,31,17],[18,31,15],[36,26,12],[60,25,10],[72,21,5]]
      : [[-49,26,13],[25,30,15],[72,23,6]]).map(contour);
    for (let i=0;i<stations.length;i++) {
      const a=stations[i], b=stations[i+1];
      for (let j=0;j<a.length;j++) {
        const k=(j+1)%a.length, dark=j===0 || j===1 || j===9;
        if (b) s.quad(a[j],a[k],b[k],b[j],dark ? trim : j===2 || j===8 ? shade : paint,dark ? 0 : 1,core);
        if (!i || !b) s.tri(a[j],a[k],[a[j][0],0,0],trim,0,core);
      }
    }
    const canopy = (x,y,w,h,z,t) => [[x,-w,z],[x,w,z],[y,h,t],[y,-h,t]];
    s.hexa(canopy(-34,35,26,25,14,12),canopy(-21,8,21,20,35,34),[trim,paint,glass],[0,1,3]);
    s.hexa(canopy(-56,-38,42,36,29,27),canopy(-56,-38,42,36,32,30),[trim,paint,shade],[0,1,1]);
    s.box(-49,-33,-19,19,9,19,trim,0);
    s.box(70,74,-18,18,-6,2,rubber,0);
    // Tubular bumpers, door bars, window seals and suspension links.
    const pipe = (a,b,r,col,k=0,n=5) => {
      const f=norm(sub(b,a)), right=norm(cross(f, Math.abs(f[2])>.95?[1,0,0]:[0,0,1])), up=cross(f,right);
      const off=i=>add(mul(right,r*Math.cos(TAU*i/n)),mul(up,r*Math.sin(TAU*i/n)));
      const mid=mul(add(a,b),.5);
      for (let j=0;j<n;j++) {
        const p=off(j),q=off(j+1);
        s.quad(add(a,p),add(a,q),add(b,q),add(b,p),col,k,mid);
      }
    };
    if (near) {
      s.box(-55,-52,-40,40,32,33.5,rubber,0);
      // Belly pan and drive shaft are exposed during rolls and aerials.
      s.box(-33,48,-22,22,-9.8,-7,trim,0);
      pipe([-34,0,-10],[49,0,-10],2.2,alloy,4);
      s.box(-22,8,-20,20,34,36,paint,1);
      s.hexa(canopy(-12,8,11,12,36,36),canopy(-10,7,8,11,37,40),[trim,shade,trim],[0,1,0]);
      s.box(7.8,8.4,-8,8,36.5,39,rubber,0);
      pipe([76,-24,-5],[76,24,-5],2.1,alloy,4,7);
      pipe([74,-13,1],[74,13,1],1.2,rim,4);
      for (let j=-1;j<=1;j++) s.box(74,74.6,-12,12,j*1.9-2.2,j*1.9-1.6,alloy,0);
      for (let i=0;i<4;i++) s.box(-50+i*3.2,-48+i*3.2,-13,13,18,20+i*.83,alloy,4);
      for (const x of [-27,33]) s.box(x,x+7,-34,34,-9,-4,alloy,0);
    }
    for (const side of both) {
      const p=(x,y,z)=>[x,y*side,z];
      const box=(a,b,y,z,h,w,col,k=0)=>s.box(a,b,side*y-w,side*y+w,z,z+h,col,k);
      box(-47,-42,20,10,19,1.7,trim);
      box(-50,-45,23,4,6,7,[1,.04,.01],2);
      box(65,72,17,1,5,6,[.9,.97,1],2);
      if (near) {
        for (const x of [-30,16]) {
          pipe(p(x,20,-9.5),p(x+26,3,-10.5),1.5,alloy,4);
          pipe(p(x,3,-10.5),p(x+26,20,-9.5),1.5,shade,1);
        }
        // Compound side sill, badge, rails and inset vents.
        pipe(p(-29,26,14),p(-21,21,35),1.7,shade,1);
        pipe(p(-21,21,35),p(8,20,34),1.6,paint,1);
        pipe(p(8,20,34),p(35,25,12),1.65,paint,1);
        pipe(p(-12,26,15),p(-12,21.5,35),1.6,trim);
        pipe(p(-15,31,-4),p(29,30,-3),2.6,alloy,4);
        pipe(p(-16,30,-7),p(30,29,-7),1.8,paint,1);
        pipe(p(-14,31,9),p(26,30,7),1.2,paint,1);
        for (let j=0;j<3;j++) {
          const x=-14+j*6;
          s.quad(p(x,31.3,0),p(x+3.3,31.4,0),p(x+8,31.4,9),p(x+5,31.3,9),rubber,0,core);
        }
        box(16,22,31,14,3,3,trim);
        box(15,19,33,16,3.5,4,paint,1);
        // Painted arches sit above the moving tyres. Axles remain exposed.
        for (const [x,z] of [[-32,22],[50,18]]) {
          const rail=[[-17,9],[-10,z-3],[1,z],[12,z-4],[17,8]];
          for (let j=1;j<rail.length;j++) {
            const [a,h]=rail[j-1], [b,k]=rail[j];
            s.quad(p(x+a,24,h),p(x+a,37,h-.8),p(x+b,37,k-.8),p(x+b,24,k),paint,1,core);
            s.quad(p(x+a,37,h-.8),p(x+a,37,h-3.5),p(x+b,37,k-3.5),p(x+b,37,k-.8),shade,1,core);
          }
          pipe(p(x,21,-2),p(x,38,0),4,trim);
        }
        pipe(p(76,24,-5),p(68,28,-4),2.1,alloy,4);
        pipe(p(74,13,1),p(76,16,-5),1.25,rim,4);
        box(62,71,17,.5,6.9,6.8,trim);
        box(71,73,17,2,3.8,5.6,[.95,1,1],2);
        for (let j=0;j<3;j++) box(72,74,13+j*4,1,5,.45,alloy,4);
        s.quad(p(33,10,13.8),p(35,15,13.3),p(60,9,11.4),p(62,6,11.2),trim,0,core);
        pipe(p(-55,41,31),p(-41,37,30),2.2,paint,1);
        s.hexa([p(-58,39,25),p(-58,41,25),p(-43,38,25),p(-43,36,25)],
          [p(-56,41,36),p(-56,43,36),p(-36,39,33),p(-36,37,33)],[trim,paint,shade],[0,1,1]);
        pipe(p(-48,18,17),p(-40,19,27),1.7,rim,4);
        pipe(p(-46,15,16),p(-34,15,21),2.2,alloy,4);
        box(-52,-45,23,-7,5,6,trim);
        box(-51,-49,23,2,9,8,rubber);
        for (let i=0;i<3;i++) box(-52,-51,18+5*i,4,4.9,1.75,[1,.08,.02],2);
        box(-52.2,-52,23,6.7,1.2,6.5,[1,.61,.25],2);
        // Tapered boost nozzles with a hot inner lip.
        const jet=(i,x,r)=>p(x,8.6+r*Math.cos(i*TAU/12),1+r*Math.sin(i*TAU/12));
        let last;
        for (const [x,r,col,k] of [[-46,8],[-54,8.3,alloy,4],[-56,7,rim,4],[-56,5.8,trim,0],[-54,5.5,[.93,.28,.03],2],[-52,0,rubber,0]]) {
          if (last) for (let i=0;i<12;i++) {
            const [a,h]=last;
            s.quad(jet(i,a,h),jet(i+1,a,h),jet(i+1,x,r),jet(i,x,r),col,k,jet(0,-49,0));
          }
          last=[x,r];
        }
      }
      for (const x of [50,-32]) {
        const start=s.v.length, n=near?20:7, radius=x<0?17:15.5;
        const at=(i,y,r=1)=>p(x+Math.cos(i*TAU/n)*radius*r,y,radius-17+Math.sin(i*TAU/n)*radius*r);
        const mid=at(0,38,0);
        for (let i=0;i<n;i++) {
          const j=i+1;
          s.tri(at(0,30,0),at(i,30,.9),at(j,30,.9),rubber,0,mid);
          s.quad(at(i,30),at(j,30),at(j,44),at(i,44),trim,near?5:0,mid);
          s.quad(at(i,44),at(j,44),at(j,46,.85),at(i,46,.85),rubber,0,mid);
          s.tri(at(0,46,0),at(i,46,.85),at(j,46,.85),rubber,0,mid);
          if (!near) {s.tri(at(0,47,0),at(i,47,.58),at(j,47,.58),alloy,4,mid);continue;}
          s.quad(at(i,46,.71),at(j,46,.71),at(j,47,.63),at(i,47,.63),paint,1,mid);
          s.quad(at(i,47,.63),at(j,47,.63),at(j,46.7,.56),at(i,46.7,.56),rim,4,mid);
          if (i%2===0) s.quad(at(i,47,.6),at(i+.8,47,.6),at(j+1,48,.16),at(i+.55,48,.16),rim,4,mid);
          s.tri(at(i,48,.22),at(j,48,.22),at(0,49,0),alloy,4,mid);
          if (i%4===0) s.tri(at(i,48.6,.18),at(i+1,48.6,.18),at(i+.5,49,.1),paint,1,mid);
        }
        // Roll each wheel about its own axle before steering the front pair.
        for (let j=start+9;j<s.v.length;j+=10) s.v[j]+=x>0?16:8;
      }
    }
    return s;
  }
  // One continuous, bevelled arch per goal. A bright inner edge makes the
  // opening legible from the opposite end of the field.
  function postsShape() {
    const s = new Shape(), steel = [.16, .20, .26];
    for (const side of [-1, 1]) {
      const col = side < 0 ? BLUE : ORANGE, ice = col.map(v => .63 + .37 * v);
      const arch = (r, y) => {
        const w = F.goalW, h = F.goalH, z = 72;
        const a = [[-w - r, y, 0]];
        for (const k of [-1, 1]) for (let j = 0; j <= 5; j++) {
          const ang = (k < 0 ? j : 5 - j) * Math.PI / 10;
          a.push([k * (w - z + (z + r) * Math.cos(ang)), y, h - z + (z + r) * Math.sin(ang)]);
        }
        a.push([w + r, y, 0]); return a;
      };
      let prev;
      for (const [r, depth, colour] of [[0, 150], [0, -16, col], [9, -27, ice], [33, -29, col], [48, -18, steel], [62, 0, col], [62, 45, steel]]) {
        const p = arch(r, side * (F.hy + depth));
        if (prev) for (let j = 1; j < p.length; j++) s.quad(p[j - 1], p[j], prev[j], prev[j - 1], colour, 2);
        prev = p;
      }
    }
    return s;
  }
  // The walls: the pitch's eight-sided outline, swept up through a curve at the floor, the wall and a curve at the
  // ceiling. 9 numbers a corner: place 3, normal 3 (into the pitch), a ruler along the wall 2, kind 1
  // (0 wall, 1 the curve at the floor, 2 net, 3 ceiling).
  function wallShape() {
    const v = [], cx = F.hx - F.corner, cy = F.hy - F.corner;
    const V = [[cx, F.hy], [F.hx, cy], [F.hx, -cy], [cx, -F.hy], [-cx, -F.hy], [-F.hx, -cy], [-F.hx, cy], [-cx, F.hy]];
    const edges = V.map((a, i) => {
      const b = V[(i + 1) % 8], e = [b[0] - a[0], b[1] - a[1]], len = Math.hypot(e[0], e[1]);
      let n = [-e[1] / len, e[0] / len];
      if (n[0] * (a[0] + b[0]) + n[1] * (a[1] + b[1]) > 0) n = [-n[0], -n[1]];
      return { a, e: [e[0] / len, e[1] / len], n, len };
    });
    let run = 0; edges.forEach(E => { E.s = run; run += E.len; });
    // the outline moved d into the pitch: each corner is where two moved edges cross
    const inset = d => edges.map((E, i) => {
      const P = edges[(i + 7) % 8], p0 = [P.a[0] + P.n[0] * d, P.a[1] + P.n[1] * d], q0 = [E.a[0] + E.n[0] * d, E.a[1] + E.n[1] * d];
      const den = P.e[0] * E.e[1] - P.e[1] * E.e[0], t = ((q0[0] - p0[0]) * E.e[1] - (q0[1] - p0[1]) * E.e[0]) / den;
      return [p0[0] + P.e[0] * t, p0[1] + P.e[1] * t];
    });
    const prof = [];                                                         // in, up, normal in, normal up, kind
    for (let k = 0; k <= 6; k++) { const a = k / 6 * Math.PI / 2; prof.push([F.ramp * (1 - Math.sin(a)), F.ramp * (1 - Math.cos(a)), Math.sin(a), Math.cos(a), 1]); }
    prof.push([0, F.ramp, 1, 0, 0]);
    for (let k = 0; k <= 5; k++) { const a = k / 5 * Math.PI / 2; prof.push([F.rampTop * (1 - Math.cos(a)), F.top - F.rampTop + F.rampTop * Math.sin(a), Math.cos(a), -Math.sin(a), 0]); }
    const rings = prof.map(p => inset(p[0]));
    for (let j = 0; j + 1 < prof.length; j++) {
      if (j === 6) continue;                                                 // the same place twice: where the curve meets the wall
      edges.forEach((E, i) => {
        const k = (i + 1) % 8, c = (jj, ii, s) => { const p = prof[jj], q = rings[jj][ii]; return [q[0], q[1], p[1], E.n[0] * p[2], E.n[1] * p[2], p[3], s, p[1], prof[j][4]]; };
        const a = c(j, i, E.s), b = c(j, k, E.s + E.len), d = c(j + 1, k, E.s + E.len), e = c(j + 1, i, E.s);
        v.push(...a, ...b, ...d, ...a, ...d, ...e);
      });
    }
    const top = inset(F.rampTop);                                            // the ceiling
    for (let i = 0; i < 8; i++) for (const p of [[0, 0], top[i], top[(i + 1) % 8]]) v.push(p[0], p[1], F.top, 0, 0, -1, p[0], p[1], 3);
    for (const side of [-1, 1]) {                                            // the goals' nets
      const y0 = side * F.hy, y1 = side * (F.hy + F.goalD), w = F.goalW, h = F.goalH;
      const q = (a, b, c, d) => v.push(...a, ...b, ...c, ...a, ...c, ...d);
      const c = (x, y, z, s, t) => [x, y, z, 0, -side, 0, s, t, 2];
      q(c(-w, y1, 0, -w, 0), c(w, y1, 0, w, 0), c(w, y1, h, w, h), c(-w, y1, h, -w, h));
      for (const x of [-w, w]) q(c(x, y0, 0, y0, 0), c(x, y1, 0, y1, 0), c(x, y1, h, y1, h), c(x, y0, h, y0, h));
      q(c(-w, y0, h, -w, y0), c(w, y0, h, w, y0), c(w, y1, h, w, y1), c(-w, y1, h, -w, y1));
    }
    return new Float32Array(v);
  }
  // Repeating seating bays are painted once. Mipmaps keep the small lights,
  // crowd and railings stable in motion without drawing individual spectators.
  function standsShape() {
    const v = [], n = 64;
    const levels = [[1, -6, 0], [1, 356, 46], [1.24, 1190, 176], [1.24, 1410, 211],
      [1.55, 2490, 366], [1.55, 2740, 402], [1.32, 3290, 490], [1.32, 3400, 512]];
    const p = (i, j) => {
      const a = i * TAU / n, [r, z, t] = levels[j];
      return [Math.cos(a) * 5970 * r, Math.sin(a) * 7470 * r, z, i * 16 / n + .5, t / 512];
    };
    for (let i = 0; i < n; i++) for (let j = 0; j + 1 < levels.length; j++)
      v.push(...p(i, j), ...p(i + 1, j), ...p(i + 1, j + 1), ...p(i, j), ...p(i + 1, j + 1), ...p(i, j + 1));
    return new Float32Array(v);
  }
  function canvas(w, h) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    return c.getContext('2d');
  }
  let seed;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  function seats() {
    const g = canvas(512, 512);
    const rect = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    const bar = (y, h, col) => rect(0, y, 512, h, col);
    const beam = (x, y, u, v, w, col) => { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(u, v); g.stroke(); };
    const glow = (x, y, r, col) => {
      const b = g.createRadialGradient(x, y, 0, x, y, r); b.addColorStop(0, col); b.addColorStop(1, 'rgba(87,174,255,0)');
      rect(x - r, y - r, 2 * r, 2 * r, b);
    };
    bar(0, 512, '#101b32');
    const crowd = ['#28365b', '#5986b8', '#fdf2ce', '#264487', '#3487fb', '#846c82', '#c59b5e', '#6ec3ff'];
    for (const [lo, hi] of [[46, 176], [211, 366]]) {
      for (let j = lo; j < hi; j += 6) {
        bar(j, 1, '#314870');
        for (let i = 0; i < 512; i += 5) {
          if (Math.abs(i % 128 - 64) < 7 || random() < .1) continue;
          g.globalAlpha = .18 + random() * .8;
          rect(i, j + 1, 3 + random(), 2 + random() * 3, crowd[Math.floor(random() * crowd.length)]);
        }
        g.globalAlpha = 1;
        for (let x = 64; x < 512; x += 128) rect(x - 5, j, 10, 1.8, '#7596bd');
      }
      for (let x = 0; x < 512; x += 128) {
        rect(x, lo, 17, 25, '#0a1528'); rect(x, lo + 24, 19, 2, '#9acdff');
        beam(x + 5, lo + 27, x + 5, hi, 1, '#85a2bd');
      }
      for (let i = 0; i < 27; i++) glow(512 * random(), lo + random() * (hi - lo), 6, '#d8faff');
      bar(hi - 9, 9, '#111929'); bar(hi - 10, 2, '#283956');
    }
    for (const y of [5, 176, 366]) {
      bar(y + 1, 3, '#559fff'); bar(y + 4, 2, '#ccf9ff'); bar(y + 6, 23, '#112e59');
      bar(y + 29, 2, '#8bcaff'); bar(y + 32, 1, '#2288ff');
      for (let x = 8; x < 512; x += 16) {
        const k = x < 256 ? 1 : -1;
        for (const dir of [-1, 1]) beam(x, y + 18 + 9 * dir, x + 7 * k, y + 18, 4, '#248fff');
      }
      rect(171, y + 6, 170, 23, '#162441');
      g.save(); g.translate(256, y + 18); g.scale(1.28, -1);
      g.fillStyle = '#d9f6ff'; g.textAlign = 'center'; g.font = 'italic 900 17px sans-serif'; g.fillText('P U L S E', 0, 6); g.restore();
    }
    for (let i = 0; i < 512; i += 32) {
      rect(i + 1, 405, 29, 80, '#263953');
      beam(i - 16, 405, i + 16, 487, 4, '#101b31'); beam(i - 16, 405, i + 16, 487, 1, '#5780ae');
      beam(i, 488, i + 16, 508, 2, '#7fa3c8'); beam(i + 32, 488, i + 16, 508, 2, '#6898c5');
    }
    bar(486, 3, '#96dfff'); bar(505, 4, '#5ab7fc');
    for (let x = 64; x < 512; x += 128) {
      glow(x, 451, 115, 'rgba(82,170,255,.73)'); glow(x, 451, 56, '#eefbff');
      for (let i = -3; i <= 3; i++) for (let j = -1; j <= 1; j++) rect(x + i * 10 - 4, 447 + j * 10, 8, 8, '#ffffff');
    }
    return g.canvas;
  }
  // One quarter of the pitch, mirrored in the fragment shader. Red and green
  // are team paint and chalk coverage. Blue stores the mowing pattern.
  function paintMap() {
    const g = canvas(512, 640);
    g.scale(.125, .125);
    const team = '#ff0080', chalk = '#00ff80', shade = '#910054', thin = '#550066';
    const path = (pts, colour, width) => {
      g.beginPath(); for (const p of pts) g.lineTo(...p);
      if (width) { g.lineWidth = width; g.strokeStyle = colour; g.stroke(); }
      else { g.fillStyle = colour; g.fill(); }
    };
    const arc = (x, y, r, w, colour) => {
      g.strokeStyle = colour; g.lineWidth = w; g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke();
    };
    g.fillStyle = '#000083'; g.fillRect(0, 0, 4096, 5120);
    for (let i = -6144; i <= 5120; i += 1024) path([[-8, i], [4100, i + 4108]], '#000071', 512);
    const edge = [[3600, 0], [3600, 3760], [2770, 4590], [2120, 4590], [1580, 3990], [0, 3990]];
    path([...edge, [0, 5200], [4200, 5200], [4200, 0]], thin);
    path(edge, shade, 124); path(edge, team, 42); path(edge, chalk, 15);
    path([[3870, 0], [3870, 3888], [2850, 4900], [1550, 4900]], team, 70);
    path([[0, 4360], [1120, 4360], [1770, 5120], [0, 5120]], shade);
    path([[0, 4460], [1100, 4460], [1540, 4920], [1540, 5120]], chalk, 24);
    path([[0, 4970], [1070, 4970], [1610, 5120], [0, 5120]], team);
    for (let i = 0; i < 5; i++) path([[1930 + 104 * i, 4670], [2180 + 104 * i, 4860]], team, 48);
    arc(0, 5120, 1560, 24, chalk); arc(0, 5120, 1610, 40, shade);
    for (const [x, y] of [[3072, 4096], [3584, 0]]) { arc(x, y, 285, 55, shade); arc(x, y, 305, 15, chalk); }
    for (const [x, y] of [[940, 3308], [1788, 2302], [2048, 1036], [0, 2816]]) arc(x, y, 107, 18, thin);
    path([[0, 0], [3950, 0]], chalk, 32);
    for (const y of [64, 130]) path([[900, y], [3750, y]], y === 64 ? team : thin, y === 64 ? 44 : 18);
    for (let i = 1; i <= 3; i++) path([[2900 + 154 * i, 175], [2760 + 154 * i, 298], [2900 + 154 * i, 421]], shade, 63);
    arc(0, 0, 914, 112, shade); arc(0, 0, 945, 38, team); arc(0, 0, 875, 24, chalk);
    arc(0, 0, 366, 44, thin); arc(0, 0, 152, 60, team); arc(0, 0, 193, 18, chalk);
    g.setLineDash([105, 80]); arc(0, 0, 780, 18, chalk);
    return g.canvas;
  }
  function honeycomb() {
    const g=canvas(96,166);
    g.fillStyle='#000'; g.fillRect(0,0,96,166);
    g.beginPath();
    for (const [x,y] of [[48,83],[0,0],[96,0],[0,166],[96,166]]) {
      for (let i=0;i<=6;i++) {
        const a=i*TAU/6;
        g[i?'lineTo':'moveTo'](x+55.43*Math.sin(a),y+55.43*Math.cos(a));
      }
    }
    g.lineWidth=2.4; g.strokeStyle='#fff'; g.stroke();
    return g.canvas;
  }
  function turf() {
    const g = canvas(256, 256), img = g.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 75 + random() * 106;
      img.data.set([v, 255 * random(), 255 * random(), 255], i);
    }
    g.putImageData(img, 0, 0);
    return g.canvas;
  }
  const HEAD = '#version 300 es\nprecision highp float;\n';
  const LIGHT = `
    vec3 lit(vec3 base, vec3 n, vec3 v, float gloss) {
      vec3 r = reflect(-v, n);
      float sky = smoothstep(-.18, .34, r.z), rim = 1. - clamp(dot(n, v), 0., 1.);
      float key = max(0., dot(n, vec3(-.46, -.37, .806)));
      vec3 fill = mix(vec3(.19, .23, .18), vec3(.51, .72, 1.), sky);
      float lamp = max(0., 1. - 14. * abs(r.z - .32));
      lamp *= lamp * (.27 + .43 * smoothstep(.3, .8, sin(18. * (r.x + r.y))));
      return base * (.44 + .16 * n.z + .63 * key) + gloss * (fill * (.06 + rim * rim * .49) + lamp);
    }`;
  const SRC = {
    mesh: [`in vec3 aPos, aNor; in vec4 aCol; uniform mat4 uVP, uM; uniform vec4 uWheel; uniform float uDrop;
      out vec3 vN, vW, vLocal; out vec4 vC;
      void main() {
        vec3 p = aPos, n = aNor; vC = aCol; vLocal = p;
        if (aCol.a > 7.) {
          bool front = aCol.a > 15.;
          vec3 axle = vec3(front ? 50. : -32., sign(p.y) * 38., front ? -1.5 : 0.);
          float spin = front ? uWheel.x : uWheel.y;
          mat2 roll = mat2(cos(spin), -sin(spin), sin(spin), cos(spin));
          p -= axle;
          if (mod(aCol.a,8.)>4.5) n = vec3(normalize(p.xz),p.y*.032).xzy;
          p.xz = roll * p.xz; n.xz = roll * n.xz;
          if (front) {
            mat2 yaw = mat2(uWheel.z, uWheel.w, -uWheel.w, uWheel.z);
            p.xy = yaw * p.xy; n.xy = yaw * n.xy;
          }
          p += axle; p.z -= uDrop; vC.a -= front ? 16. : 8.;
        }
        if (aCol.a < 7. && aCol.a > .5 && aCol.a < 3.5) n += (p-vec3(12.,0.,11.)) * vec3(.002,.004,.005);
        vec4 w = uM * vec4(p, 1.);
        vW = w.xyz; vN = mat3(uM) * n; gl_Position = uVP * w;
      }`,
    `in vec3 vN, vW, vLocal; in vec4 vC; uniform vec3 uTint, uEye; out vec4 o; ${LIGHT}
      void main() {
        vec3 n = normalize(vN), v = normalize(uEye - vW);
        vec3 c = vC.rgb; float k = vC.a;
        if (k > 1.5 && k < 2.5) { o = vec4(c, 1.); return; }
        float x = vLocal.x, y = abs(vLocal.y), z = vLocal.z;
        if (k > 4.5) {
          // The chevron tread follows the moving tyre in local space.
          vec2 axle = x > 0. ? vec2(50.,-1.5) : vec2(-32.,0.);
          vec2 d = vLocal.xz - axle;
          float pitch = atan(d.y,d.x) * 5.73 - .058*abs(y-37.);
          float groove = min(abs(abs(y-37.)-3.5), 3.*abs(fract(pitch)-.5));
          c *= .37 + .38 * smoothstep(.11,.39,groove);
        } else if (k > .5 && k < 1.5) {
          c *= uTint;
          if (x>34. && y<17. && z>6.) {
            float line = abs(y - 4. - .06*(64.-x));
            c = mix(c,vec3(.082,.115,.16),1.-smoothstep(1.3,1.75,line));
            c += .41*(1.-smoothstep(.1,.55,abs(line-1.8)));
          }
        }
        vec3 l = lit(c, n, v, k < .5 || k>4.5 ? .10 : k > 2.5 ? .89 : .76);
        if (k > 2.5 && k < 3.5) {
          vec3 r = reflect(-v,n);
          float edge = smoothstep(12.,31.,z);
          l = l*.54+vec3(.035,.102,.17)*edge + vec3(.08,.16,.23)*smoothstep(.13,.85,r.z);
          l += smoothstep(.18,.24,r.z)*(1.-smoothstep(.25,.39,r.z))*.28;
        }
        o = vec4(l, 1.);
      }`],
    floor: [`in vec2 aPos; uniform mat4 uVP; out vec2 vP;
      void main() { vP = aPos; gl_Position = uVP * vec4(aPos, 0., 1.); }`,
    `in vec2 vP; uniform sampler2D uMap, uGrass; uniform vec3 uBlue, uOrange; out vec4 o;
      void main() {
        vec2 a = abs(vP);
        vec3 team = vP.y > 0. ? uOrange : uBlue;
        float border = min(min(4096. - a.x, 5120. - a.y), (8064. - a.x - a.y) * .7071);
        vec3 map = texture(uMap, a / vec2(4096., 5120.)).rgb;
        vec3 grit = texture(uGrass, vP / vec2(490., 1100.)).rgb;
        float light = 1. - dot(a * vec2(.000115,.000106), a * vec2(.000115,.000106));
        float grain = dot(grit - .5, vec3(.75, .18, .12));
        vec3 grass = mix(vec3(.071,.23,.183), vec3(.267,.603,.251), light) * (.51 + map.b);
        vec3 c = mix(grass, team * .85 + .13 * grass, map.r);
        c = mix(c, vec3(.95,.99,.88), smoothstep(.04, .9, map.g));
        c *= (1. + grain) * (.65 + .35 * smoothstep(80., 430., border));
        if (border < 0.) {
          if (a.x < 893. && a.y < 6000.) {
            float lane = abs(fract(a.x*.004)-.5);
            c = team * (.3 + .14 * lane + .38 * smoothstep(5800., 6000., a.y)) + .065;
          } else c = vec3(.035,.052,.083) + team * .16 * smoothstep(-1200., 0., border);
        }
        o = vec4(c, 1.);
      }`],
    wall: [`in vec3 aPos, aNor; in vec2 aUV; in float aKind; uniform mat4 uVP;
      out vec3 vW, vN; out vec2 vUV; out float vK;
      void main() { vW = aPos; vN = aNor; vUV = aUV; vK = aKind; gl_Position = uVP * vec4(aPos, 1.); }`,
    `in vec3 vW, vN; in vec2 vUV; in float vK; uniform vec3 uEye, uBlue, uOrange; out vec4 o;
      uniform sampler2D uGrid;
      float hex(vec2 p) {
        return texture(uGrid,p*vec2(1.,.57735)).r;
      }
      void main() {
        vec3 n = normalize(vN), toEye = uEye - vW;
        bool net = vK > 1.5 && vK < 2.5;
        if (!net && dot(n, toEye) <= 0.) discard;
        if (vK < 1.5 && abs(vW.x) < 893. && vW.z < 643. && abs(vW.y) > 4850.) discard;
        vec3 t = mix(uBlue, uOrange, smoothstep(-460., 460., vW.y));
        float z = vW.z, s = vUV.x, a; vec3 c;
        if (net) {
          float web = hex(vUV / 79.);
          float bar = 1. - smoothstep(8., 22., abs(fract((abs(vW.y)-5120.)/285.)-.5)*285.);
          float frame = max(bar, smoothstep(5860., 6000., abs(vW.y)));
          c = t * (.66 + .70 * frame) + vec3(.08,.11,.15) + web * .5;
          a = min(.94,.31 + web * .45 + frame * .46);
        } else if (vK > 2.5) {
          float h = hex(vUV / 410.);
          c = vec3(.64,.8,.96); a = .10 * h;
        } else if (vK > .5) {
          float stripe = smoothstep(.46,.5,abs(fract((s + z) / 270.) - .5));
          c = mix(t * .49, vec3(.065,.085,.125), smoothstep(6.,115.,z)) + t * stripe * .23;
          c += t * smoothstep(180.,253.,z) * .86;
          c += (1. - smoothstep(2., 9., abs(z-222.))) * .92;
          a = 1.;
        } else {
          float web = hex(vUV / 225.);
          float rail = abs(z - 315.);
          float edge = 1. - smoothstep(0., 250., rail);
          float fresnel = 1. - max(0., dot(n, normalize(toEye)));
          c = mix(vec3(.49,.67,.9), t, .43) + t * edge + web * .18;
          a = .044 + .28 * web + .31 * edge + .15 * fresnel * fresnel;
          if (rail < 46.) { c = t * .89 + .08 + .78 * (1. - smoothstep(2., 9., rail)); a = .94; }
          if (abs(z - 1875.) < 13.) { c = t + .3; a = .77; }
        }
        o = vec4(c * a, a);
      }`],
    ball: [`in vec3 aPos; uniform mat4 uVP; uniform vec3 uBall; out vec3 vN;
      void main() { vN = aPos; gl_Position = uVP * vec4(uBall + aPos * 93., 1.); }`,
    `in vec3 vN; uniform vec3 uEye, uBall, uTint; uniform mat3 uSpin; out vec4 o; ${LIGHT}
      const vec3 A[6] = vec3[6](vec3(0., .52573, .85065), vec3(0., -.52573, .85065), vec3(.52573, .85065, 0.), vec3(-.52573, .85065, 0.), vec3(.85065, 0., .52573), vec3(.85065, 0., -.52573));
      void main() {
        vec3 n = normalize(vN), q = n * uSpin; float m1 = 0., m2 = 0.;
        for (int i = 0; i < 6; i++) { float d = abs(dot(q, A[i])); if (d > m1) { m2 = m1; m1 = d; } else if (d > m2) m2 = d; }
        float gap = m1 - m2, cap = smoothstep(.947,.953,m1);
        float channel = 1. - smoothstep(.011, .031, gap);
        vec3 leather = vec3(.90,.925,.92) - .21 * smoothstep(.81,.97,m1);
        vec3 c = mix(leather, vec3(.105,.13,.18), max(cap, channel));
        c += .22 * (1. - smoothstep(.002,.013,abs(gap - .033)));
        c += .36 * (1. - smoothstep(.002,.007,abs(m1 - .963)));
        vec3 v = normalize(uEye - uBall - n * 93.);
        c = lit(c, n, v, .35 + .37 * cap);
        c += (uTint + vec3(.32)) * smoothstep(.977,.996,m1);
        c += (uTint + vec3(.4)) * .66 * smoothstep(.992,.995,m1);
        o = vec4(c, 1.);
      }`],
    stands: [`in vec3 aPos; in vec2 aUV; uniform mat4 uVP; out vec2 vUV; out vec3 vW;
      void main() { vUV = aUV; vW = aPos; gl_Position = uVP * vec4(aPos, 1.); }`,
    `in vec2 vUV; in vec3 vW; uniform sampler2D uMap; uniform vec3 uEye; out vec4 o;
      void main() {
        if (dot(uEye.xy - vW.xy, vW.xy) > 0. && uEye.z < 4000.) discard;
        vec3 c = texture(uMap, vUV).rgb;
        c = mix(c, c.bgr * vec3(1.,.86,.77), smoothstep(-1700.,1700.,vW.y));
        c *= .79 + .23 * smoothstep(.5,.85,vUV.y);
        vec2 p = vec2((fract(vUV.x * 4.)-.5)*1.2, (vUV.y-.88)*3.);
        c += vec3(.51,.75,1.) * .42 * max(0.,1. - 4. * dot(p,p));
        o = vec4(c + vec3(.025,.04,.074), 1.);
      }`],
    sky: [`in vec2 aPos; out vec3 vD; uniform vec3 uF, uR, uU; uniform vec2 uTan;
      void main() { vD = uF + uR * aPos.x * uTan.x + uU * aPos.y * uTan.y; gl_Position = vec4(aPos, 1., 1.); }`,
    `in vec3 vD; uniform sampler2D uGrass; out vec4 o;
      void main() {
        vec3 d = normalize(vD);
        vec3 c = mix(vec3(.92,.68,.59), vec3(.19,.41,.76), smoothstep(.17,.61,d.z));
        c = mix(c, vec3(.04,.106,.285), smoothstep(.45,1.,d.z));
        vec2 p = d.xy / (max(.05,d.z) * vec2(32., 17.));
        float cloud = texture(uGrass,p).r + .5 * texture(uGrass,p*2.25).r;
        c += .23 * smoothstep(.77,.99,cloud) * (1. - smoothstep(.28,.9,d.z));
        c += vec3(.86,.59,.34) * pow(max(0.,dot(d, vec3(-.78,.49,.389))), 22.);
        o = vec4(d.z < 0. ? vec3(.024,.047,.09) : c, 1.);
      }`],
    // All translucent and additive sprites share a single indexed draw.
    fx: [`in vec3 aPos; in vec2 aUV; in vec4 aCol; in float aMode; uniform mat4 uVP; out vec2 uv; out vec4 c; flat out float mode;
      void main() { uv = aUV; c = aCol; mode = aMode; gl_Position = uVP * vec4(aPos, 1.); }`,
    `in vec2 uv; in vec4 c; flat in float mode; uniform sampler2D uGrass; out vec4 o;
      void main() {
        float r = length(uv), k = max(0., 1. - r); vec3 rgb = c.rgb; float a = c.a;
        if (mode < .5) a *= 1. - smoothstep(.31, 1., r); // shadow
        else if (mode < 1.5) { // tracking / shock ring
          float w = min(.22, max(fwidth(r), .012));
          a *= 1. - smoothstep(.025, .045 + w, abs(r-.84));
        } else if (mode < 2.5) { // ribbon
          float t = max(0.,1. - uv.x), y = abs(uv.y);
          a *= (1. - smoothstep(.07, 1., y)) * t;
          o = vec4((rgb + vec3(.67,.67,.75) * t * (1. - y)) * a, 0.); return;
        } else if (mode < 3.5) { o = vec4(rgb * (a * k * k), 0.); return; }
        else if (mode < 4.5) { // painted boost pad and inset fins
          vec2 q = abs(uv);
          float edge = max(q.x, dot(q, vec2(.5,.866025)));
          float aa = min(.19, fwidth(edge));
          float outside = 1. - smoothstep(.84 - aa, .88 + aa, edge);
          float circle = 1. - smoothstep(.04,.064+aa,abs(edge-.57));
          float blade = smoothstep(.17,.26,abs(uv.x)) * smoothstep(.1,.24,abs(q.y-1.732*q.x));
          vec3 base = vec3(.055,.066,.085) + .27 * smoothstep(.61,.89,edge);
          rgb = mix(base, rgb, .68 * blade + circle * .95 + (1. - smoothstep(.22,.44,edge)));
          a *= outside;
        } else if (mode < 5.5) { // floating fuel
          rgb = mix(rgb, vec3(1.,1.,.91), 1. - smoothstep(.25,1.,r));
          a *= 1. - smoothstep(.85,1.,r);
        } else if (mode < 6.5) { // sparks and lens streaks
          o = vec4(rgb * a * k, 0.); return;
        } else { // smoke
          float mist = texture(uGrass, uv * .017).y;
          a *= 1. - smoothstep(.04,1.,r + .41*(mist-.5));
          rgb *= .55 + .6*mist + .34*uv.y;
        }
        o = vec4(rgb * a, a);
      }`],
  };
  // ----- the renderer -----
  function create(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, powerPreference: 'default' });
    if (!gl) return null;
    const program = (name, attribs) => {
      const p = gl.createProgram();
      SRC[name].forEach((code, i) => {
        const s = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
        gl.shaderSource(s, HEAD + code); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s));
        gl.attachShader(p, s); gl.deleteShader(s);
      });
      attribs.forEach((a, i) => gl.bindAttribLocation(p, i, a));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(name + ': ' + gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
      return { p, u };
    };
    // a buffer and how its numbers are laid out: sizes like [3, 3, 4]
    const mesh = (data, sizes, dynamic) => {
      const vao = gl.createVertexArray(), buf = gl.createBuffer(), stride = sizes.reduce((a, b) => a + b, 0);
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      let off = 0;
      sizes.forEach((s, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, s, gl.FLOAT, false, stride * 4, off * 4); off += s; });
      gl.bindVertexArray(null);
      return { vao, buf, n: data.length / stride, stride };
    };
    const indexed = (m, indices) => {
      gl.bindVertexArray(m.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
      gl.bindVertexArray(null); m.n = indices.length; return m;
    };
    function sphere(n) {
      const pos = [], idx = [], m = 2 * n;
      for (let j = 0; j <= n; j++) for (let i = 0; i < m; i++) {
        const a = j * Math.PI / n, b = i * TAU / m;
        pos.push(Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a));
        if (j === n) continue;
        const x = j * m + i, y = j * m + (i + 1) % m;
        if (j) idx.push(x, x + m, y);
        if (j + 1 < n) idx.push(y, x + m, y + m);
      }
      return indexed(mesh(new Float32Array(pos), [3]), idx);
    }
    function texture(unit, c, tileX, tileY) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, tileX ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, tileY ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    const MAX = 384, fxData = new Float32Array(40 * MAX);
    let P, M;
    try {
      P = { mesh: program('mesh', ['aPos', 'aNor', 'aCol']), floor: program('floor', ['aPos']), wall: program('wall', ['aPos', 'aNor', 'aUV', 'aKind']),
        ball: program('ball', ['aPos']), stands: program('stands', ['aPos', 'aUV']), sky: program('sky', ['aPos']), fx: program('fx', ['aPos', 'aUV', 'aCol', 'aMode']) };
      const shape = s => indexed(mesh(new Float32Array(s.v), [3, 3, 4]),s.indices);
      const idx = [];
      for (let i = 0; i < 4 * MAX; i += 4) idx.push(i,i+1,i+2,i,i+2,i+3);
      M = { car: shape(carShape(true)), far: shape(carShape(false)), posts: shape(postsShape()),
        ball: sphere(16), small: sphere(8), wall: mesh(wallShape(), [3, 3, 2, 1]), stands: mesh(standsShape(), [3, 2]),
        floor: mesh(new Float32Array([-15000,-15000,15000,-15000,15000,15000,-15000,-15000,15000,15000,-15000,15000]), [2]),
        sky: mesh(new Float32Array([-1, -1, 3, -1, -1, 3]), [2]), fx: indexed(mesh(fxData, [3, 2, 4, 1], true), idx) };
      seed = 37;
      texture(0, paintMap(), false, false); texture(1, turf(), true, true); texture(2, seats(), true, false); texture(3, honeycomb(), true, true);
      for (const p of Object.values(P)) {
        gl.useProgram(p.p);
        if (p.u.uMap) gl.uniform1i(p.u.uMap, p === P.stands ? 2 : 0);
        if (p.u.uGrass) gl.uniform1i(p.u.uGrass, 1);
        if (p.u.uGrid) gl.uniform1i(p.u.uGrid, 3);
        if (p.u.uBlue) { gl.uniform3fv(p.u.uBlue, BLUE); gl.uniform3fv(p.u.uOrange, ORANGE); }
      }
    } catch (e) { console.error(e); return null; }
    const ident = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]), model = new Float32Array(16);
    const zero = [0, 0, 0], up = [0, 0, 1], right = [1, 0, 0], forward = [0, 1, 0];
    const white = [1, 1, 1], gold = [1, .53, .045], fire = [1, .25, .025], ice = [.27, .76, 1];
    const team = k => k ? ORANGE : BLUE;
    const point = (c, x, y, z) => [
      c.p[0] + x*c.f[0] + y*c.r[0] + z*c.u[0],
      c.p[1] + x*c.f[1] + y*c.r[1] + z*c.u[1],
      c.p[2] + x*c.f[2] + y*c.r[2] + z*c.u[2]];
    let fxN = 0;
    function vertex(p, u, v, col, a, mode) {
      let i = fxN * 10;
      fxData[i++] = p[0]; fxData[i++] = p[1]; fxData[i++] = p[2];
      fxData[i++] = u; fxData[i++] = v;
      fxData[i++] = col[0]; fxData[i++] = col[1]; fxData[i++] = col[2];
      fxData[i++] = a; fxData[i] = mode; fxN++;
    }
    function quad(a, b, c, d, col, alpha, mode, u0 = -1, u1 = 1) {
      if (fxN >= 4 * MAX) return;
      vertex(a,u0,-1,col,alpha,mode); vertex(b,u0,1,col,alpha,mode);
      vertex(c,u1,1,col,alpha,mode); vertex(d,u1,-1,col,alpha,mode);
    }
    function mark(p, x, y, w, h, col, alpha, mode) {
      if (alpha < .008) return;
      const a = mul(x, w), b = mul(y, h), left = sub(p, a), right = add(p, a);
      quad(sub(left,b),add(left,b),add(right,b),sub(right,b),col,alpha,mode);
    }
    const flat = (p, r, col, a, mode) => mark(p, right, forward, r, r, col, a, mode);
    const draw = m => { gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.n); };
    const solid = m => { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES,m.n,gl.UNSIGNED_SHORT,0); };
    const use = (prog, vp, eye) => {
      gl.useProgram(prog.p);
      if (prog.u.uVP) gl.uniformMatrix4fv(prog.u.uVP, false, vp);
      if (prog.u.uEye) gl.uniform3fv(prog.u.uEye, eye);
      return prog.u;
    };
    function render(w, h, scene, cam) {
      if (gl.isContextLost()) return false;
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const vp = viewProj(cam, w / h), eye = cam.eye, ty = Math.tan(cam.fovY / 2);
      const b = scene.ball, time = scene.time || 0, tint = scene.tint == null ? [1, .72, .25] : team(scene.tint);
      const visible = (p, size) => {
        const x = p[0]-eye[0], y = p[1]-eye[1], z = p[2]-eye[2];
        const d = x*cam.F[0] + y*cam.F[1] + z*cam.F[2], r = size * 1.6;
        if (d < cam.near - size || Math.abs(x*cam.U[0]+y*cam.U[1]+z*cam.U[2]) > d*ty + r ||
            Math.abs(x*cam.R[0]+y*cam.R[1]+z*cam.R[2]) > d*ty*w/h + r) return 0;
        return h / (2 * ty * Math.max(1,d));
      };
      gl.viewport(0, 0, w, h); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      const meshU = use(P.mesh, vp, eye);
      for (const c of scene.cars) {
        if (c.gone) continue;
        const px = visible(c.p, 94);
        if (!px) continue;
        model.set(c.f, 0); model.set(c.r, 4); model.set(c.u, 8); model.set(c.p, 12); model[15] = 1;
        gl.uniformMatrix4fv(meshU.uM, false, model); gl.uniform3fv(meshU.uTint, team(c.team));
        const steer = c.steer || 0, roll = c.roll || 0;
        gl.uniform1f(meshU.uDrop,c.ground?0:2.1);
        gl.uniform4f(meshU.uWheel, roll / 15.5, roll / 17, Math.cos(steer), Math.sin(steer));
        solid(px * 115 > 86 ? M.car : M.far);
      }
      gl.uniformMatrix4fv(meshU.uM, false, ident); solid(M.posts);
      if (!scene.hold) {
        const ballU = use(P.ball, vp, eye);
        gl.uniform3fv(ballU.uBall, b); gl.uniform3fv(ballU.uTint, tint); gl.uniformMatrix3fv(ballU.uSpin, false, scene.spin);
        solid(visible(b, 94) * 186 > 47 ? M.ball : M.small);
      }
      use(P.stands, vp, eye); draw(M.stands);
      use(P.floor, vp, eye); draw(M.floor);
      // Fill only sky pixels left visible by the opaque geometry.
      const sky = use(P.sky, vp, eye);
      gl.uniform3fv(sky.uF, cam.F); gl.uniform3fv(sky.uR, cam.R); gl.uniform3fv(sky.uU, cam.U);
      gl.uniform2f(sky.uTan, ty * w / h, ty); draw(M.sky);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      use(P.wall, vp, eye); draw(M.wall);
      fxN = 0;
      const glow = (p, size, col, a) => mark(p,cam.R,cam.U,size,size,col,a,3);
      const streak = (p, q, width, col, a, u = 0, v = 1, end = width) => {
        const axis = norm(cross(sub(q,p),sub(eye,p))), l = mul(axis,width), r = mul(axis,end);
        quad(sub(p,l),add(p,l),add(q,r),sub(q,r),col,a,2,u,v);
      };
      // The dark contact patch stays under the chassis. The offset shadow
      // softens with altitude, while the white tracker stays directly below the ball.
      for (const c of scene.cars) if (!c.gone) {
        const [x,y,z] = c.p, a = Math.max(.09,1-z/1500);
        if (z < 200) mark([x,y,2], [c.f[0],c.f[1],0], [c.r[0],c.r[1],0], 87, 62, zero, .7*(1-z/200), 0);
        flat([x+.2*z,y+.16*z,2], 95+z*.055, zero, .38*a, 0);
      }
      if (!scene.hold) {
        flat([b[0]+.2*b[2],b[1]+.16*b[2],3], 117+b[2]*.052, zero, .67*Math.max(.2,1-b[2]/2400), 0);
        flat([b[0],b[1],3.5], 140+b[2]*.085, white, .74, 1);
      }
      for (const [x,y,big,on] of scene.pads) {
        const p = [x,y,2.2], size = big ? 154 : 78;
        if (!visible(p, size*1.8)) continue;
        flat(p, size, on ? gold : [.23,.25,.28], .94, 4);
        if (!on) continue;
        flat(p, size*1.75, gold, .63, 3);
        if (!big) continue;
        const q = [x,y,90+7*Math.sin(time*4+x)];
        glow(q,128,gold,.84); mark(q,cam.R,cam.U,44,44,gold,1,5);
        mark(q,cam.R,cam.U,99,9,gold,.7,6);
      }
      for (const c of scene.cars) {
        if (c.gone || !visible(c.p, 880)) continue;
        const close = visible(c.p, 96) > .48;
        if (close && c.ground) for (const side of [-1,1]) for (const x of [-32,50])
          mark(point(c,x,38*side,-14.5),c.f,c.r,25,16,zero,.71,0);
        if (close && c.ground && c.speed>350 && (c.brake || c.slide>450)) {
          const amount=Math.min(1,(c.slide+(c.brake?360:0))/960);
          for (const side of [-1,1]) {
            mark(point(c,-76,38*side,-14),c.f,c.r,61,11,zero,.34*amount,0);
            for (let i=0;i<4;i++) {
              const t=(time*4+1+i*.25+.17*side)%1;
              const q=point(c,-45-t*111,side*(38+15*t),-3+18*t);
              mark(q,cam.R,cam.U,17+23*t,12+19*t,[.78,.8,.74],amount*(1-t)*.46,7);
            }
          }
        }
        if (c.boosting) {
          const flicker = Math.sin(time*57+c.slot*3), length = 186 + 32*flicker;
          for (const side of [-1,1]) {
            const p = point(c,-55,10*side,2);
            streak(p,point(c,-length,side*18,1),14,gold,1.33,0,1,4);
            glow(point(c,-66,side*10,2),34,fire,.68);
          }
          if (c.ground) mark(point(c,-99,0,-13),c.f,c.r,90,49,fire,.4,3);
          if (close) for (let k = 0; k < 8; k++) {
            const u = (time*3.4 + k*.347) % 1;
            const p = point(c,-78-u*210,Math.sin(k*7)*u*42,4+u*(11+Math.cos(k*4)*13));
            streak(p, sub(p,mul(c.f,24)), 2.1, gold, 1-u);
          }
          const pts = c.trail;
          if (pts) for (let j = 1; j < pts.length; j++)
            streak(pts[j-1], pts[j], 25, fire, .81, j/12, (j+1)/12);
        }
        if (c.speed > 2180) for (const side of [-1,1]) {
          const p = point(c,-34,42*side,1);
          streak(p,point(c,-362,side*61,6),5,[.56,.24,1],.82);
        }
        if (close) {
          const back = dot(sub(eye,c.p), c.f) < 0;
          for (const side of [-1,1]) {
            const lamp = point(c,back ? -53 : 75,side*24,back ? 8 : 4);
            glow(lamp,back && c.brake?30:18,back ? [1,.06,.005] : ice,back && c.brake?1:.47);
          }
        }
      }
      if (scene.path) {
        const n = scene.path.length;
        for (let j = 1; j < n; j++) streak(scene.path[j-1],scene.path[j],55,tint,.68,(j-1)/n,j/n,50);
      }
      // Impulses are pure functions of recorded time. A seek, reverse scrub
      // or offline export gives the same particles at the same frame.
      for (const e of scene.effects || []) {
        const { p, age, kind, gain } = e, t = age / e.life, fade = 1-t;
        const explosion = kind === 'goal' || kind === 'demo';
        if (!visible(p, explosion ? 1500 : 380)) continue;
        const goal = kind === 'goal', jump = kind === 'jump' || kind === 'jump2' || kind === 'flip';
        const hit = kind === 'hit' || kind === 'post', land = kind === 'land';
        const col = goal || kind === 'hit' ? team(e.team) : explosion ? fire : jump ? ice : gold;
        let size = goal ? 1080 : explosion ? 403 : jump ? 141 : hit ? 166 : 98;
        size *= .65 + .35 * gain;
        const r = size * (.2 + 1.1 * (1 - fade*fade));
        if (jump || land) {
          // A shock wave in the contact plane also works on walls and ceilings.
          const center = add(p, mul(e.u,-12)), { forward:f, r:side } = e;
          mark(center,f,side,r,r,land?[.92,.83,.6]:white,fade*.71,1);
          mark(center,f,side,size*1.45,size*1.45,col,fade*fade*1.21,3);
          if (kind==='jump2') {
            mark(add(center,mul(e.u,-22-47*t)),f,side,.74*r,.74*r,ice,fade,1);
            glow(center,82,ice,fade*1.1);
          }
        } else if (explosion || hit) {
          const flash = fade*fade;
          glow(p,size*1.4,col,flash*1.38);
          mark(p,cam.R,cam.U,r,r,col,flash*.68,1);
          mark(p,cam.R,cam.U,size*1.6,size*.085,white,flash*.9,6);
          glow(p,r*.94,white,flash*(explosion?1.6:.82));
        } else {
          flat([p[0],p[1],4],size*1.32,col,fade,3);
          glow(p,54,col,fade);
        }
        const count = goal ? 53 : explosion ? 28 : jump ? 16 : hit ? 12 : 7;
        for (let i = 0; i < count; i++) {
          const a = i*2.39996+e.f, z = Math.sin(i*13.7);
          const dir = jump || land ? add(add(mul(e.forward,Math.cos(a)),mul(e.r,Math.sin(a))),mul(e.u,.22+.29*z)) :
            [Math.cos(a), Math.sin(a), z + (explosion ? .45 : .31)];
          const q = add(p, mul(dir, r*(.43+.7*Math.abs(Math.sin(i*37.6+3)))));
          q[2] = Math.max(5, q[2] - 228*age*age);
          if (explosion && i%4===0) {
            const rad = size * (.11 + t*.27);
            mark(q,cam.R,cam.U,rad,rad,goal ? col : [.16,.15,.18],fade*(goal ? .53 : .9),7);
          } else if (land || jump && i%3) {
            const rad = (20 + 25*t) * (land ? 1.18 : 1);
            mark(q,cam.R,cam.U,rad,rad,land?[.87,.84,.76]:[.83,.95,1],fade*.73,7);
          } else {
            const rad = Math.max(2.6,size*(explosion ? .011 : .021));
            streak(q,sub(q,mul(dir,size*(.13+.24*fade))),rad,i%3 ? col : white,fade*1.3,0,1,rad*.26);
            if (explosion) glow(q,rad*5,i%3?col:gold,fade);
          }
        }
      }
      use(P.fx, vp, eye); gl.bindVertexArray(M.fx.vao); gl.bindBuffer(gl.ARRAY_BUFFER,M.fx.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER,0,fxData,0,fxN*10);
      gl.drawElements(gl.TRIANGLES, fxN/4*6, gl.UNSIGNED_SHORT, 0);
      gl.disable(gl.BLEND); gl.depthMask(true); gl.bindVertexArray(null);
      return true;
    }
    return { render, gl };
  }
  return { create, viewProj, project, frameOf, F, cross, norm };
})();
