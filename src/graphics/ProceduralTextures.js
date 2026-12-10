import * as THREE from '../../vendor/three.module.min.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// Deterministic fast PRNG for clean repeatable textures
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class TextureLibrary {
  constructor() {
    this.cache = new Map();
  }

  getAsphaltTexture(variant = 'dry') {
    const key = `asphalt_${variant}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const w = 512;
    const h = 512;
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const rand = mulberry32(variant === 'wet' ? 202 : 101);

    // Base dark aggregate asphalt
    ctx.fillStyle = variant === 'wet' ? '#1c2028' : '#262930';
    ctx.fillRect(0, 0, w, h);

    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const grain = (rand() - 0.5) * 24;
      const speck = rand() > 0.96 ? 18 : 0;
      d[i] = Math.max(10, Math.min(255, d[i] + grain + speck));
      d[i + 1] = Math.max(10, Math.min(255, d[i + 1] + grain + speck));
      d[i + 2] = Math.max(12, Math.min(255, d[i + 2] + grain + speck + 2));
    }
    ctx.putImageData(img, 0, 0);

    // Tire wear tracks along lane centers (vertical UVs along road length)
    const drawWear = (x) => {
      const grad = ctx.createLinearGradient(x - 45, 0, x + 45, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.5, 'rgba(10,12,16,0.28)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x - 45, 0, 90, h);
    };
    drawWear(w * 0.28);
    drawWear(w * 0.72);

    // Edge white lines
    ctx.fillStyle = 'rgba(235, 240, 245, 0.85)';
    ctx.fillRect(14, 0, 10, h);
    ctx.fillRect(w - 24, 0, 10, h);

    // Center dashed line
    ctx.fillStyle = variant === 'highway' ? '#f5b700' : 'rgba(240, 240, 240, 0.78)';
    for (let y = 16; y < h; y += 128) {
      ctx.fillRect(w * 0.5 - 5, y, 10, 68);
    }

    // Wet puddles specular variation
    if (variant === 'wet') {
      for (let p = 0; p < 10; p++) {
        const px = rand() * w;
        const py = rand() * h;
        const pr = 30 + rand() * 55;
        const pg = ctx.createRadialGradient(px, py, 2, px, py, pr);
        pg.addColorStop(0, 'rgba(12, 16, 24, 0.45)');
        pg.addColorStop(1, 'rgba(12, 16, 24, 0)');
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;

    // Roughness map
    const rc = makeCanvas(256, 256);
    const rctx = rc.getContext('2d');
    rctx.fillStyle = variant === 'wet' ? '#585858' : '#c8c8c8';
    rctx.fillRect(0, 0, 256, 256);
    const rImg = rctx.getImageData(0, 0, 256, 256);
    for (let i = 0; i < rImg.data.length; i += 4) {
      const v = rImg.data[i] + (rand() - 0.5) * 45;
      rImg.data[i] = rImg.data[i + 1] = rImg.data[i + 2] = Math.max(25, Math.min(245, v));
    }
    rctx.putImageData(rImg, 0, 0);
    if (variant === 'wet') {
      for (let p = 0; p < 8; p++) {
        const px = rand() * 256;
        const py = rand() * 256;
        const pr = 16 + rand() * 34;
        const g = rctx.createRadialGradient(px, py, 2, px, py, pr);
        g.addColorStop(0, 'rgba(20,20,20,0.92)');
        g.addColorStop(1, 'rgba(20,20,20,0)');
        rctx.fillStyle = g;
        rctx.beginPath();
        rctx.arc(px, py, pr, 0, Math.PI * 2);
        rctx.fill();
      }
    }
    const roughTex = new THREE.CanvasTexture(rc);
    roughTex.wrapS = THREE.RepeatWrapping;
    roughTex.wrapT = THREE.RepeatWrapping;

    const bundle = { map: tex, roughnessMap: roughTex };
    this.cache.set(key, bundle);
    return bundle;
  }

  getDirtRoadTexture() {
    const key = 'dirt_road';
    if (this.cache.has(key)) return this.cache.get(key);

    const w = 512;
    const h = 512;
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const rand = mulberry32(404);

    ctx.fillStyle = '#9c714b';
    ctx.fillRect(0, 0, w, h);

    // Subtle dusty shoulder gradient on left & right edges
    for (const [x0, x1] of [[0, 68], [w, w - 68]]) {
      const sg = ctx.createLinearGradient(x0, 0, x1, 0);
      sg.addColorStop(0, 'rgba(186, 134, 86, 0.72)');
      sg.addColorStop(1, 'rgba(186, 134, 86, 0)');
      ctx.fillStyle = sg;
      ctx.fillRect(Math.min(x0, x1), 0, 68, h);
    }

    // Distinct dual tire-rut tracks down both lanes
    for (const x of [w * 0.24, w * 0.34, w * 0.66, w * 0.76]) {
      const grad = ctx.createLinearGradient(x - 24, 0, x + 24, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.5, 'rgba(66, 40, 22, 0.56)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x - 24, 0, 48, h);
    }

    // Gravel stones & striations
    for (let i = 0; i < 5500; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const sz = 1 + rand() * 3.5;
      const shade = rand() > 0.5 ? 'rgba(225,185,140,0.34)' : 'rgba(55,35,20,0.34)';
      ctx.fillStyle = shade;
      ctx.fillRect(x, y, sz, sz);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const bundle = { map: tex, roughnessMap: null };
    this.cache.set(key, bundle);
    return bundle;
  }

  getConcreteTexture() {
    const key = 'concrete';
    if (this.cache.has(key)) return this.cache.get(key);

    const w = 512;
    const h = 512;
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const rand = mulberry32(505);

    ctx.fillStyle = '#5a6068';
    ctx.fillRect(0, 0, w, h);

    const img = ctx.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const g = (rand() - 0.5) * 20;
      img.data[i] += g;
      img.data[i + 1] += g;
      img.data[i + 2] += g;
    }
    ctx.putImageData(img, 0, 0);

    // Slab grid lines
    ctx.strokeStyle = 'rgba(30, 34, 40, 0.5)';
    ctx.lineWidth = 3;
    for (let i = 0; i <= 512; i += 128) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }

    // Yellow hazard dashes along edge
    ctx.fillStyle = 'rgba(240, 185, 20, 0.85)';
    for (let y = 0; y < h; y += 64) {
      ctx.fillRect(10, y, 12, 34);
      ctx.fillRect(w - 22, y, 12, 34);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const bundle = { map: tex, roughnessMap: null };
    this.cache.set(key, bundle);
    return bundle;
  }

  getCurbTexture(colorA = '#d92638', colorB = '#f1f5f9') {
    const key = `curb_${colorA}_${colorB}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(128, 256);
    const ctx = c.getContext('2d');
    ctx.fillStyle = colorA;
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = colorB;
    ctx.fillRect(0, 128, 128, 128);

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.set(key, tex);
    return tex;
  }

  getTerrainTexture(theme = 'coastal') {
    const key = `terrain_${theme}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(512, 512);
    const ctx = c.getContext('2d');
    const rand = mulberry32(theme.length * 131);

    const palettes = {
      coastal: ['#3e5c35', '#4c6b3d', '#6d624d'],
      alpine: ['#3f5439', '#646b6e', '#cdd6df'],
      midnight: ['#161c24', '#1f2833', '#2a3542'],
      rally: ['#b67e4c', '#9c673c', '#c9945f'],
      dockyard: ['#393f47', '#4a515b', '#2c3138'],
      autobahn: ['#436b34', '#557d40', '#385c2b'],
    };
    const pal = palettes[theme] || palettes.coastal;
    ctx.fillStyle = pal[0];
    ctx.fillRect(0, 0, 512, 512);

    for (let i = 0; i < 6500; i++) {
      ctx.fillStyle = pal[Math.floor(rand() * pal.length)];
      ctx.globalAlpha = 0.25 + rand() * 0.45;
      const s = 2 + rand() * 10;
      ctx.fillRect(rand() * 512, rand() * 512, s, s);
    }
    ctx.globalAlpha = 1;

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(42, 42);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.set(key, tex);
    return tex;
  }

  getSoftParticleTexture() {
    const key = 'soft_particle';
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(64, 64);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);

    const tex = new THREE.CanvasTexture(c);
    this.cache.set(key, tex);
    return tex;
  }

  getStartFinishTexture() {
    const key = 'checkered';
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(256, 64);
    const ctx = c.getContext('2d');
    const sz = 16;
    for (let y = 0; y < 64; y += sz) {
      for (let x = 0; x < 256; x += sz) {
        ctx.fillStyle = ((x / sz + y / sz) % 2 === 0) ? '#f8fafc' : '#0f172a';
        ctx.fillRect(x, y, sz, sz);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.set(key, tex);
    return tex;
  }

  getCarbonFiberTexture() {
    const key = 'carbon_fiber';
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(64, 64);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#18181b';
    ctx.fillRect(0, 0, 64, 64);
    for (let y = 0; y < 64; y += 8) {
      for (let x = 0; x < 64; x += 8) {
        const alt = ((x + y) / 8) % 2 === 0;
        ctx.fillStyle = alt ? '#26272c' : '#121316';
        ctx.fillRect(x, y, 7, 4);
        ctx.fillStyle = alt ? '#1d1e22' : '#2b2c32';
        ctx.fillRect(x + 1, y + 4, 6, 4);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(8, 8);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.set(key, tex);
    return tex;
  }

  getDustSwirlTexture() {
    const key = 'dust_swirl';
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(128, 128);
    const ctx = c.getContext('2d');
    const cx = 64, cy = 64;
    const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, 60);
    g.addColorStop(0, 'rgba(222, 175, 118, 0.0)');
    g.addColorStop(0.45, 'rgba(222, 175, 118, 0.34)');
    g.addColorStop(0.75, 'rgba(210, 160, 102, 0.22)');
    g.addColorStop(1, 'rgba(210, 160, 102, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);

    // Subtle circular swirl arcs
    ctx.strokeStyle = 'rgba(245, 205, 150, 0.32)';
    ctx.lineWidth = 4;
    for (let a = 0; a < 3; a++) {
      ctx.beginPath();
      ctx.arc(cx, cy, 26 + a * 11, a * 2.1, a * 2.1 + 1.8);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.set(key, tex);
    return tex;
  }

  getCoinTexture(isBonus = false) {
    const key = isBonus ? 'coin_face_bonus_v2' : 'coin_face_gold_v2';
    if (this.cache.has(key)) return this.cache.get(key);

    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d');
    const cx = 128;
    const cy = 128;

    const grad = ctx.createRadialGradient(96, 92, 14, cx, cy, 124);
    if (isBonus) {
      grad.addColorStop(0, '#f0fdff');
      grad.addColorStop(0.28, '#67f5ff');
      grad.addColorStop(0.68, '#0284c7');
      grad.addColorStop(1, '#082f49');
    } else {
      grad.addColorStop(0, '#fffbeb');
      grad.addColorStop(0.28, '#fde047');
      grad.addColorStop(0.68, '#d97706');
      grad.addColorStop(1, '#78350f');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    // Outer embossed rim bezel
    ctx.strokeStyle = isBonus ? 'rgba(255,255,255,0.85)' : 'rgba(254,243,199,0.85)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(cx, cy, 98, 0, Math.PI * 2);
    ctx.stroke();

    // Inner milled tick ring
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = isBonus ? 'rgba(224,242,254,0.62)' : 'rgba(254,249,195,0.62)';
    ctx.lineWidth = 3;
    for (let t = 0; t < 24; t++) {
      ctx.rotate((Math.PI * 2) / 24);
      ctx.beginPath();
      ctx.moveTo(0, -86);
      ctx.lineTo(0, -79);
      ctx.stroke();
    }
    ctx.restore();

    // Embossed 8-point crest star
    ctx.fillStyle = isBonus ? '#ffffff' : '#fef9c3';
    ctx.shadowColor = isBonus ? 'rgba(56,242,255,0.8)' : 'rgba(245,158,11,0.8)';
    ctx.shadowBlur = 12;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4 - Math.PI * 0.5;
      const rad = i % 2 === 0 ? 54 : 21;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;

    // Diagonal metallic specular sheen
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.45);
    const sheen = ctx.createLinearGradient(-120, -24, 120, 24);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.34)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(-130, -22, 260, 44);
    ctx.restore();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.set(key, tex);
    return tex;
  }
}
