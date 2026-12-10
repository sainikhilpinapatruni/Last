export function formatTime(sec) {
  if (sec == null || !isFinite(sec)) return '--:--.--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

export class HUDController {
  constructor() {
    this.tachCanvas = document.getElementById('tach-canvas');
    this.tachCtx = this.tachCanvas.getContext('2d');
    this.mapCanvas = document.getElementById('minimap-canvas');
    this.mapCtx = this.mapCanvas.getContext('2d');
    this.topMapCanvas = document.getElementById('top-mini-track');
    this.topMapCtx = this.topMapCanvas ? this.topMapCanvas.getContext('2d') : null;

    this.elSpeed = document.getElementById('hud-speed');
    this.elGear = document.getElementById('hud-gear');
    this.elTouchSpeed = document.getElementById('touch-speed');
    this.elTouchGear = document.getElementById('touch-gear');
    this.elTouchBoostFill = document.getElementById('touch-boost-fill');

    this.elLap = document.getElementById('hud-lap');
    this.elLapLabel = document.getElementById('hud-lap-label');
    this.elTime = document.getElementById('hud-time');
    this.elBest = document.getElementById('hud-best');
    this.elPos = document.getElementById('hud-pos');
    this.elPosBlock = document.getElementById('hud-pos-block');
    this.elPosDiv = document.getElementById('hud-pos-divider');

    this.elSurface = document.getElementById('hud-surface');
    this.elTotalDrift = document.getElementById('hud-total-drift');
    this.elRaceCoins = document.getElementById('hud-race-coins');
    this.elProgMarkers = document.getElementById('race-prog-markers');

    this.elDriftBanner = document.getElementById('hud-drift-banner');
    this.elDriftPts = document.getElementById('hud-drift-pts');
    this.elDriftMult = document.getElementById('hud-drift-mult');

    this.elToast = document.getElementById('hud-toast');
    this.toastTimer = 0;

    this.pillABS = document.getElementById('live-abs');
    this.pillTC = document.getElementById('live-tc');
    this.pillESC = document.getElementById('live-esc');

    this.mapBounds = null;
    this.mapPts = [];

    this._mapBgCanvas = document.createElement('canvas');
    this._mapBgCanvas.width = this.mapCanvas.width;
    this._mapBgCanvas.height = this.mapCanvas.height;
    this._mapBgCtx = this._mapBgCanvas.getContext('2d');

    this._topBgCanvas = this.topMapCanvas ? document.createElement('canvas') : null;
    if (this._topBgCanvas) {
      this._topBgCanvas.width = this.topMapCanvas.width;
      this._topBgCanvas.height = this.topMapCanvas.height;
    }
    this._topBgCtx = this._topBgCanvas ? this._topBgCanvas.getContext('2d') : null;

    this._tachBgCanvas = document.createElement('canvas');
    this._tachBgCanvas.width = this.tachCanvas.width;
    this._tachBgCanvas.height = this.tachCanvas.height;
    this._tachBgCtx = this._tachBgCanvas.getContext('2d');
    this._tachBgRedline = -1;

    this._progPlayerDot = null;
    this._progAiDots = [];
    this._tmpFwd = { x: 0, y: 0, z: 1, set() {} };
  }

  setTrackData(trackData) {
    const pts = trackData.samples.map((s) => ({ x: s.pos.x, z: s.pos.z }));
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    const span = Math.max(maxX - minX, maxZ - minZ, 1);
    const pad = 16;
    const w = this.mapCanvas.width;
    const h = this.mapCanvas.height;
    const size = Math.min(w, h) - pad * 2;
    this.mapBounds = {
      minX, maxX, minZ, maxZ, span, size,
      padX: (w - size) * 0.5,
      padY: (h - size) * 0.5,
      offsetX: (span - (maxX - minX)) * 0.5,
      offsetZ: (span - (maxZ - minZ)) * 0.5,
    };
    this.mapPts = pts;

    this._progPlayerDot = null;
    this._progAiDots = [];
    if (this.elProgMarkers) this.elProgMarkers.innerHTML = '';

    // Pre-render static minimap track spline onto offscreen canvases
    if (this._mapBgCtx) {
      const mctx = this._mapBgCtx;
      mctx.clearRect(0, 0, w, h);
      mctx.save();
      mctx.shadowBlur = 12;
      mctx.shadowColor = 'rgba(24, 224, 255, 0.35)';
      mctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
      mctx.lineWidth = 8;
      mctx.lineCap = 'round';
      mctx.lineJoin = 'round';
      mctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const [px, py] = this._projectMap(pts[i].x, pts[i].z);
        if (i === 0) mctx.moveTo(px, py);
        else mctx.lineTo(px, py);
      }
      mctx.stroke();
      mctx.shadowBlur = 0;
      mctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
      mctx.lineWidth = 2.5;
      mctx.stroke();
      mctx.restore();
    }

    if (this._topBgCtx && this.topMapCanvas) {
      const tctx = this._topBgCtx;
      const tw = this.topMapCanvas.width;
      const th = this.topMapCanvas.height;
      tctx.clearRect(0, 0, tw, th);
      const b = this.mapBounds;
      const tsize = Math.min(tw, th) - 10;
      tctx.strokeStyle = 'rgba(203, 213, 225, 0.72)';
      tctx.lineWidth = 2.2;
      tctx.beginPath();
      for (let i = 0; i < pts.length; i += 3) {
        const px = (tw - tsize) * 0.5 + ((pts[i].x - b.minX + b.offsetX) / b.span) * tsize;
        const py = (th - tsize) * 0.5 + ((pts[i].z - b.minZ + b.offsetZ) / b.span) * tsize;
        if (i === 0) tctx.moveTo(px, py);
        else tctx.lineTo(px, py);
      }
      tctx.stroke();
    }
  }

  showToast(msg, duration = 2.4) {
    this.elToast.textContent = msg;
    this.elToast.classList.remove('hidden');
    this.toastTimer = duration;
  }

  update(dt, state) {
    const { physics, session, aiDrivers } = state;

    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.elToast.classList.add('hidden');
    }

    // Speed & Gear (Desktop Cluster + Compact Touch Pill)
    const speedRounded = Math.round(physics.speedKmh);
    const gearText = physics.gear === -1 ? 'R' : physics.gear === 0 ? 'N' : String(physics.gear);
    this.elSpeed.textContent = speedRounded;
    this.elGear.textContent = gearText;
    if (this.elTouchSpeed) this.elTouchSpeed.textContent = speedRounded;
    if (this.elTouchGear) this.elTouchGear.textContent = gearText;
    if (this.elTouchBoostFill) {
      const bPct = Math.round(Math.max(0, Math.min(1, physics.nitroEnergy ?? 0)) * 100);
      this.elTouchBoostFill.style.height = `${bPct}%`;
    }

    // Timing & Lap
    if (session.mode === 'free') {
      this.elLapLabel.textContent = 'MODE';
      this.elLap.textContent = 'FREE';
    } else if (session.level.type === 'stage') {
      this.elLapLabel.textContent = 'STAGE';
      this.elLap.textContent = `${Math.round(session.progressPct)}%`;
    } else {
      this.elLapLabel.textContent = 'LAP';
      this.elLap.textContent = `${Math.min(session.lap, session.level.laps)}/${session.level.laps}`;
    }

    this.elTime.textContent = formatTime(session.elapsed);
    this.elBest.textContent = formatTime(session.bestTime);

    const showPos = (session.mode === 'race' || session.mode === 'multiplayer') && aiDrivers.length > 0;
    this.elPosBlock.style.display = showPos ? 'flex' : 'none';
    this.elPosDiv.style.display = showPos ? 'inline' : 'none';
    if (showPos) {
      this.elPos.textContent = `${session.position}/${aiDrivers.length + 1}`;
    }
    if (this.elRaceCoins) {
      this.elRaceCoins.textContent = `+${(session.raceCoins || 0).toLocaleString()}`;
    }

    // Surface & Drift
    this.elSurface.textContent = physics.currentSurface.toUpperCase();
    const totalDrift = Math.round(session.totalDriftScore + session.activeDrift);
    this.elTotalDrift.textContent = `DRIFT: ${totalDrift.toLocaleString()} pts`;

    if (session.activeDrift > 15) {
      this.elDriftBanner.classList.remove('hidden');
      this.elDriftPts.textContent = `+${Math.round(session.activeDrift)}`;
      this.elDriftMult.textContent = `x${session.driftMult.toFixed(1)}`;
    } else {
      this.elDriftBanner.classList.add('hidden');
    }

    // Assists live status
    this._updateAssistPill(this.pillABS, physics.assists.abs, physics.absActive);
    this._updateAssistPill(this.pillTC, physics.assists.tc, physics.tcActive);
    this._updateAssistPill(this.pillESC, physics.assists.esc, physics.escActive);

    // Update top-right race progress bar
    this._updateRaceProgressBar(session, aiDrivers);

    // Draw Canvas Holographic Instruments
    this._drawHolographicTachometer(physics);
    this._drawMinimap(physics, aiDrivers);
    this._drawTopMiniTrack(physics, aiDrivers);
  }

  _updateAssistPill(el, enabled, intervening) {
    el.classList.toggle('active', enabled);
    el.classList.toggle('intervening', enabled && intervening);
  }

  _updateRaceProgressBar(session, aiDrivers) {
    if (!this.elProgMarkers) return;
    const totalSteps = Math.max(1, (session.level.type === 'circuit' ? session.level.laps : 1) * Math.max(1, this.mapPts.length));
    const playerSteps = (session.lap - 1) * this.mapPts.length + (session.nearestIdx || 0);
    const pPct = Math.max(3, Math.min(97, (playerSteps / totalSteps) * 100));

    if (!this._progPlayerDot || this._progAiDots.length !== aiDrivers.length) {
      this.elProgMarkers.innerHTML = '';
      this._progAiDots = aiDrivers.map(() => {
        const d = document.createElement('div');
        d.className = 'prog-car-dot ai';
        this.elProgMarkers.appendChild(d);
        return d;
      });
      this._progPlayerDot = document.createElement('div');
      this._progPlayerDot.className = 'prog-car-dot player';
      this.elProgMarkers.appendChild(this._progPlayerDot);
    }

    this._progPlayerDot.style.left = `${pPct.toFixed(1)}%`;
    for (let i = 0; i < aiDrivers.length; i++) {
      const aPct = Math.max(3, Math.min(97, (aiDrivers[i].totalProgress / totalSteps) * 100));
      this._progAiDots[i].style.left = `${aPct.toFixed(1)}%`;
    }
  }

  _ensureTachBg(redline, maxRPM) {
    if (this._tachBgRedline === redline) return;
    this._tachBgRedline = redline;
    const ctx = this._tachBgCtx;
    const w = this._tachBgCanvas.width;
    const h = this._tachBgCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.52;
    const r = 86;
    const startA = Math.PI * 0.72;
    const endA = Math.PI * 2.15;
    const totalSpan = endA - startA;
    const redFrac = redline / maxRPM;

    const bgGrad = ctx.createRadialGradient(cx, cy, 18, cx, cy, r + 18);
    bgGrad.addColorStop(0, 'rgba(8, 14, 24, 0.52)');
    bgGrad.addColorStop(0.75, 'rgba(8, 14, 24, 0.28)');
    bgGrad.addColorStop(1, 'rgba(8, 14, 24, 0.0)');
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 18, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 8, startA, endA);
    ctx.stroke();

    ctx.lineWidth = 10;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, startA, endA);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 58, 78, 0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, startA + totalSpan * redFrac, endA);
    ctx.stroke();

    const maxK = Math.floor(maxRPM / 1000);
    ctx.font = '700 10px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let k = 0; k <= maxK * 2; k++) {
      const f = (k * 500) / maxRPM;
      const a = startA + totalSpan * f;
      const isMajor = k % 2 === 0;
      const rIn = r - (isMajor ? 14 : 10);
      const rOut = r - 1;
      ctx.strokeStyle = f >= redFrac ? 'rgba(255, 80, 96, 0.85)' : 'rgba(255, 255, 255, 0.65)';
      ctx.lineWidth = isMajor ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * rIn, cy + Math.sin(a) * rIn);
      ctx.lineTo(cx + Math.cos(a) * rOut, cy + Math.sin(a) * rOut);
      ctx.stroke();

      if (isMajor) {
        const tx = cx + Math.cos(a) * (r - 23);
        const ty = cy + Math.sin(a) * (r - 23);
        ctx.fillStyle = f >= redFrac ? '#ff6473' : 'rgba(241, 245, 249, 0.85)';
        ctx.fillText(String(k / 2), tx, ty);
      }
    }

    const boostStart = Math.PI * 0.25;
    const boostEnd = -Math.PI * 0.16;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 13, boostEnd, boostStart);
    ctx.stroke();
  }

  _drawHolographicTachometer(physics) {
    const ctx = this.tachCtx;
    const w = this.tachCanvas.width;
    const h = this.tachCanvas.height;
    const redline = physics.spec.engine.redlineRPM;
    const maxRPM = Math.ceil(redline / 1000) * 1000 + 1000;
    this._ensureTachBg(redline, maxRPM);

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this._tachBgCanvas, 0, 0);

    const cx = w * 0.5;
    const cy = h * 0.52;
    const r = 86;
    const startA = Math.PI * 0.72;
    const endA = Math.PI * 2.15;
    const totalSpan = endA - startA;
    const rpmFrac = Math.max(0, Math.min(1, physics.rpm / maxRPM));
    const redFrac = redline / maxRPM;

    // Active glowing RPM arc
    const activeEnd = startA + totalSpan * rpmFrac;
    ctx.save();
    ctx.shadowBlur = 14;
    ctx.shadowColor = rpmFrac >= redFrac ? '#ff3a4e' : '#18e0ff';
    ctx.strokeStyle = rpmFrac >= redFrac ? '#ff3a4e' : '#18e0ff';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, startA, activeEnd);
    ctx.stroke();
    ctx.restore();

    // Glowing needle line at active RPM
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(activeEnd);
    ctx.strokeStyle = '#ff4258';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(r - 22, 0);
    ctx.lineTo(r + 4, 0);
    ctx.stroke();
    ctx.restore();

    // Outer-right curved NITRO BOOST meter arc
    const boostStart = Math.PI * 0.25;
    const boostEnd = -Math.PI * 0.16;
    const boostNorm = Math.max(0, Math.min(1, physics.nitroEnergy ?? 0));
    if (boostNorm > 0.02) {
      ctx.save();
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.shadowBlur = physics.nitroActive ? 16 : 10;
      ctx.shadowColor = physics.nitroActive ? '#18e0ff' : '#ff9d2e';
      ctx.strokeStyle = physics.nitroActive ? '#22eaff' : '#ffb84d';
      ctx.beginPath();
      ctx.arc(cx, cy, r + 13, boostStart - (boostStart - boostEnd) * boostNorm, boostStart);
      ctx.stroke();
      ctx.restore();
    }
  }

  _projectMap(x, z) {
    const b = this.mapBounds;
    const px = b.padX + ((x - b.minX + b.offsetX) / b.span) * b.size;
    const py = b.padY + ((z - b.minZ + b.offsetZ) / b.span) * b.size;
    return [px, py];
  }

  _drawMinimap(physics, aiDrivers) {
    if (!this.mapBounds || this.mapPts.length === 0) return;
    const ctx = this.mapCtx;
    ctx.clearRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    ctx.drawImage(this._mapBgCanvas, 0, 0);

    // AI red dots
    for (const ai of aiDrivers) {
      const ap = ai.physics.chassisBody.position;
      const [ax, ay] = this._projectMap(ap.x, ap.z);
      ctx.fillStyle = '#ff3d5a';
      ctx.beginPath();
      ctx.arc(ax, ay, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player glowing cyan triangle
    const pp = physics.chassisBody.position;
    const [px, py] = this._projectMap(pp.x, pp.z);
    const fwd = physics.chassisBody.vectorToWorldFrame(this._tmpFwd);
    const ang = Math.atan2(fwd.z, fwd.x);

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(ang);
    ctx.shadowBlur = 10;
    ctx.shadowColor = '#18e0ff';
    ctx.fillStyle = '#18e0ff';
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5.5, -5);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-5.5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _drawTopMiniTrack(physics, aiDrivers) {
    if (!this.topMapCtx || !this.mapBounds || this.mapPts.length === 0) return;
    const ctx = this.topMapCtx;
    const w = this.topMapCanvas.width;
    const h = this.topMapCanvas.height;
    ctx.clearRect(0, 0, w, h);
    if (this._topBgCanvas) ctx.drawImage(this._topBgCanvas, 0, 0);

    const b = this.mapBounds;
    const size = Math.min(w, h) - 10;
    const ox = (w - size) * 0.5;
    const oy = (h - size) * 0.5;

    for (const ai of aiDrivers) {
      const ap = ai.physics.chassisBody.position;
      const ax = ox + ((ap.x - b.minX + b.offsetX) / b.span) * size;
      const ay = oy + ((ap.z - b.minZ + b.offsetZ) / b.span) * size;
      ctx.fillStyle = '#ff3d5a';
      ctx.beginPath();
      ctx.arc(ax, ay, 2.1, 0, Math.PI * 2);
      ctx.fill();
    }

    const pp = physics.chassisBody.position;
    const px = ox + ((pp.x - b.minX + b.offsetX) / b.span) * size;
    const py = oy + ((pp.z - b.minZ + b.offsetZ) / b.span) * size;
    ctx.fillStyle = '#18e0ff';
    ctx.beginPath();
    ctx.arc(px, py, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
}
