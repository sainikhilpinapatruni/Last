import * as THREE from '../vendor/three.module.min.js';
import * as CANNON from '../vendor/cannon-es.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { GameRenderer } from './graphics/Renderer.js';
import { ModelCache } from './graphics/ModelCache.js';
import { CAR_SPECS, PAINT_COLORS, getCarSpec } from './vehicles/CarSpecs.js';
import { buildCarModel } from './vehicles/CarModels.js';
import { VehiclePhysics } from './physics/VehiclePhysics.js';
import { LEVELS, getLevelConfig } from './levels/Levels.js';
import { TrackBuilder } from './levels/TrackBuilder.js';
import { AIDriver } from './ai/AIDriver.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { HUDController, formatTime } from './ui/HUDController.js';
import { ProgressionManager } from './progression/Progression.js';
import { PokiWrapper } from './sdk/PokiSDKWrapper.js';
import { MultiplayerClient } from './net/MultiplayerClient.js';
import { RemoteRacer } from './net/RemoteRacer.js';

const CAMERA_MODES = ['CHASE', 'FAR CHASE', 'HOOD', 'BUMPER'];
const STORAGE_KEY = 'apex_drive_3d_records_v1';

class ApexDriveApp {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.renderer = new GameRenderer(this.canvas);
    this.sound = new SoundEngine();
    this.hud = new HUDController();

    this.userMuted = false;
    this.sdkMuted = false;
    this.adMuted = false;
    this.records = this._loadRecords();
    this.progression = new ProgressionManager();
    this._sdkInitPromise = this.progression.initSDK();
    this.state = 'menu'; // menu | countdown | driving | paused | finished

    // User selections
    this.isTouchDevice =
      (navigator.maxTouchPoints || 0) > 0 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
    this.touchMode = this._loadTouchMode();
    this.selectedLevelId = LEVELS[0].id;
    this.selectedCarId = CAR_SPECS[0].id;
    this.selectedPaint = PAINT_COLORS[0].hex;
    this.selectedQuality =
      this.isTouchDevice && Math.min(window.innerWidth, window.innerHeight) < 760 ? 'medium' : 'high';
    this.selectedMode = 'race'; // race | multiplayer | time | free
    this.driverName = this._loadDriverName();
    this.mp = new MultiplayerClient();
    this.mpSession = null;
    this.remoteRacers = new Map();
    this._mpWaitTimer = null;

    // Gameplay objects
    this.world = null;
    this.trackData = null;
    this.playerPhysics = null;
    this.playerModel = null;
    this.aiDrivers = [];
    this.headlightsOn = false;
    this.cameraModeIdx = 0;

    this.camCurrentPos = new THREE.Vector3();
    this.camCurrentLook = new THREE.Vector3();
    this.showcaseCar = null;
    this.showcaseAngle = 0;
    this.menuAnimatedProps = [];

    // Interactive OrbitControls for 360° car inspection on home screen
    this.orbitControls = new OrbitControls(this.renderer.camera, this.canvas);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.06;
    this.orbitControls.autoRotate = true;
    this.orbitControls.autoRotateSpeed = 1.2;
    this.orbitControls.enablePan = false;
    this.orbitControls.minDistance = 3.8;
    this.orbitControls.maxDistance = 10.5;
    this.orbitControls.maxPolarAngle = Math.PI * 0.48;
    this._syncMenuCameraFraming();
    window.addEventListener('resize', () => {
      if (this.state === 'menu') this._syncMenuCameraFraming();
    });

    // Input state
    this.keys = new Set();
    this.touchInput = { left: false, right: false, gas: false, brake: false, drift: false };
    this.steerSmoothed = 0;
    this.throttleSmoothed = 0;
    this.brakeSmoothed = 0;

    // Session state
    this.session = {
      level: LEVELS[0],
      mode: 'race',
      lap: 1,
      nextCheckpoint: 1,
      elapsed: 0,
      lapStart: 0,
      bestTime: null,
      topSpeedKmh: 0,
      activeDrift: 0,
      driftMult: 1.0,
      totalDriftScore: 0,
      driftIdleTimer: 0,
      position: 1,
      progressPct: 0,
      nearestIdx: 0,
      countdownTimer: 0,
      lastBeepSec: 4,
      raceCoins: 0,
      prevPos: 4,
      overtakeCooldown: 0,
    };

    this._menuCarOrigin = new THREE.Vector3(0.35, 0.16, -0.35);
    this._tmpFocusVec = new THREE.Vector3();
    this._tmpCamCarPos = new THREE.Vector3();
    this._tmpCamQuat = new THREE.Quaternion();
    this._tmpCamFwd = new THREE.Vector3();
    this._tmpCamUp = new THREE.Vector3();
    this._tmpCamLocal = new THREE.Vector3();
    this._tmpDesiredPos = new THREE.Vector3();
    this._tmpDesiredLook = new THREE.Vector3();
    this._tmpFlatFwd = new THREE.Vector3();

    this._bindMenuUI();
    this._bindMultiplayerUI();
    this._bindControls();
    this._bindTouchControls();
    this._bindAudioUnlockAndMute();
    this._syncMusicUI();
    this._applyTouchModeUI();
    this._updateRotateGuard();
    this._setupGarageShowcase();

    const prioPromise = ModelCache.preloadPriority(this.selectedCarId).then(() => {
      if (this.state === 'menu') this._setupGarageShowcase();
      ModelCache.preloadAll().then(() => {
        if (this.state === 'menu') this._rebuildShowcaseCar();
      });
    });
    Promise.all([this._sdkInitPromise, prioPromise]).then(() => {
      this.progression.notifyLoadingFinished();
    });

    // Auto-open invite room if URL has ?room=CODE
    try {
      const urlRoom = new URLSearchParams(window.location.search).get('room');
      if (urlRoom && urlRoom.trim().length >= 4) {
        this._openMultiplayerModal(urlRoom.trim().toUpperCase());
      }
    } catch {
      // ignore
    }

    this.lastTime = performance.now();
    this.physicsAccum = 0;
    requestAnimationFrame((t) => this._loop(t));
  }

  _loadDriverName() {
    try {
      const n = localStorage.getItem('apex_drive_3d_driver_name_v1');
      return n && n.trim() ? n.trim().slice(0, 14) : 'Racer';
    } catch {
      return 'Racer';
    }
  }

  _saveDriverName(name) {
    try {
      localStorage.setItem('apex_drive_3d_driver_name_v1', name);
    } catch {
      // ignore
    }
  }

  _bindMultiplayerUI() {
    const modal = document.getElementById('mp-modal');
    if (!modal) return;
    const nameInput = document.getElementById('mp-name-input');
    const codeInput = document.getElementById('mp-code-input');
    const statusPill = document.getElementById('mp-status-pill');
    const errBox = document.getElementById('mp-error');
    const actionsView = document.getElementById('mp-actions-view');
    const roomView = document.getElementById('mp-room-view');
    const waitStatus = document.getElementById('mp-wait-status');
    const rosterEl = document.getElementById('mp-roster');
    const roomCodeEl = document.getElementById('mp-room-code');
    const roomKindEl = document.getElementById('mp-room-kind');
    const btnStartNow = document.getElementById('btn-mp-start-now');
    const btnCopy = document.getElementById('btn-mp-copy');

    const showErr = (msg) => {
      if (!errBox) return;
      if (!msg) {
        errBox.classList.add('hidden');
        errBox.textContent = '';
      } else {
        errBox.textContent = msg;
        errBox.classList.remove('hidden');
      }
    };

    const stopWaitTimer = () => {
      if (this._mpWaitTimer) {
        clearInterval(this._mpWaitTimer);
        this._mpWaitTimer = null;
      }
    };

    const renderRoster = (room) => {
      if (!rosterEl) return;
      const players = room?.players || [];
      const slotsHtml = [];
      for (let i = 0; i < 4; i++) {
        const p = players[i];
        if (p) {
          const spec = getCarSpec(p.carId);
          slotsHtml.push(`
            <div class="mp-slot human">
              <div class="mp-slot-info">
                <span class="mp-slot-dot" style="background:${p.paint || '#18e0ff'}"></span>
                <div class="mp-slot-text">
                  <strong>${p.name}${p.id === this.mp.playerId ? ' (You)' : ''}</strong>
                  <small>${spec.name}</small>
                </div>
              </div>
              <span class="mp-badge-human">${p.isHost ? 'HOST' : 'PLAYER'}</span>
            </div>
          `);
        } else {
          slotsHtml.push(`
            <div class="mp-slot open-slot">
              <div class="mp-slot-info">
                <span class="mp-slot-dot" style="background:rgba(148,163,184,0.45)"></span>
                <div class="mp-slot-text">
                  <strong>Open Slot #${i + 1}</strong>
                  <small>Share code to invite friend</small>
                </div>
              </div>
              <span class="mp-badge-open">OPEN</span>
            </div>
          `);
        }
      }
      rosterEl.innerHTML = slotsHtml.join('');
    };

    if (nameInput) {
      nameInput.value = this.driverName;
      nameInput.addEventListener('input', () => {
        this.driverName = (nameInput.value || 'Racer').trim().slice(0, 14) || 'Racer';
        this._saveDriverName(this.driverName);
      });
    }

    document.getElementById('btn-mp-close')?.addEventListener('click', () => {
      stopWaitTimer();
      this.mp.leaveRoom();
      modal.classList.add('hidden');
    });

    document.getElementById('btn-mp-leave')?.addEventListener('click', () => {
      stopWaitTimer();
      this.mp.leaveRoom();
      roomView?.classList.add('hidden');
      actionsView?.classList.remove('hidden');
      showErr('');
    });

    document.getElementById('btn-mp-create')?.addEventListener('click', async () => {
      showErr('');
      this.sound.init();
      await this.mp.createRoom({
        stageId: this.selectedLevelId,
        carId: this.selectedCarId,
        paint: this.selectedPaint,
        name: this.driverName,
      });
    });

    document.getElementById('btn-mp-join')?.addEventListener('click', async () => {
      showErr('');
      this.sound.init();
      await this.mp.joinRoom(codeInput?.value || '', {
        carId: this.selectedCarId,
        paint: this.selectedPaint,
        name: this.driverName,
      });
    });

    document.getElementById('btn-mp-start-now')?.addEventListener('click', () => {
      this.mp.startMatch();
    });

    btnCopy?.addEventListener('click', async () => {
      const code = roomCodeEl?.textContent || '';
      const base = `${window.location.origin}${window.location.pathname}`;
      const invite = `${base}?room=${encodeURIComponent(code)}`;
      try {
        await navigator.clipboard?.writeText?.(invite);
      } catch {
        // ignore clipboard fallback
      }
      if (btnCopy) {
        btnCopy.textContent = '✓ LINK COPIED!';
        setTimeout(() => {
          btnCopy.textContent = '📋 COPY INVITE';
        }, 1600);
      }
    });

    this.mp.on('status', (st) => {
      if (!statusPill) return;
      statusPill.textContent = st.text;
      statusPill.classList.toggle('online', Boolean(st.online));
    });

    this.mp.on('error', (msg) => showErr(msg));

    this.mp.on('room', (room) => {
      showErr('');
      actionsView?.classList.add('hidden');
      roomView?.classList.remove('hidden');
      if (roomCodeEl) roomCodeEl.textContent = room.code;
      if (roomKindEl) roomKindEl.textContent = 'ONLINE ROOM CODE';
      const stageCfg = getLevelConfig(room.stageId);
      const stTag = document.getElementById('mp-stage-tag');
      if (stTag) stTag.textContent = stageCfg.name.toUpperCase();

      const amHost = room.hostId === this.mp.playerId;
      btnStartNow?.classList.toggle('hidden', !amHost);
      renderRoster(room);

      stopWaitTimer();
      if (waitStatus) {
        const count = room.players?.length || 1;
        waitStatus.textContent = amHost
          ? count < 2
            ? 'Share the room code with friends (1/4 joined), or start now.'
            : `${count}/4 Racers Ready — Click START RACE when ready!`
          : `Connected (${count}/4 joined) — Waiting for Host to start race...`;
      }
    });

    this.mp.on('match_start', (matchData) => {
      stopWaitTimer();
      this._launchMultiplayerRace(matchData);
    });

    this.mp.on('peer_state', (snap) => {
      const rr = this.remoteRacers.get(snap.from);
      if (rr) rr.applySnapshot(snap);
    });

    this.mp.on('bots_state', (msg) => {
      if (!msg?.bots || !this.mpSession || this.mpSession.isHost) return;
      for (const b of msg.bots) {
        const rr = this.remoteRacers.get(`bot_${b.i}`);
        if (rr) rr.applySnapshot(b);
      }
    });

    this.mp.on('peer_left', (id) => {
      const rr = this.remoteRacers.get(id);
      if (rr && this.renderer?.scene) {
        this.renderer.scene.remove(rr.model.root);
        rr.model.wheelMeshes.forEach((w) => this.renderer.scene.remove(w));
        this.remoteRacers.delete(id);
      }
    });
  }

  _openMultiplayerModal(prefillCode = '') {
    const modal = document.getElementById('mp-modal');
    if (!modal) return;
    document.getElementById('mp-error')?.classList.add('hidden');
    document.getElementById('mp-actions-view')?.classList.remove('hidden');
    document.getElementById('mp-room-view')?.classList.add('hidden');
    const stTag = document.getElementById('mp-stage-tag');
    if (stTag) stTag.textContent = getLevelConfig(this.selectedLevelId).name.toUpperCase();
    const codeInput = document.getElementById('mp-code-input');
    if (codeInput) codeInput.value = prefillCode || '';
    modal.classList.remove('hidden');

    this.mp.connect().then((ok) => {
      if (ok && prefillCode && prefillCode.length >= 4) {
        this.mp.joinRoom(prefillCode, {
          carId: this.selectedCarId,
          paint: this.selectedPaint,
          name: this.driverName,
        });
      }
    });
  }

  _launchMultiplayerRace(matchData) {
    document.getElementById('mp-modal')?.classList.add('hidden');
    this.mpSession = {
      active: true,
      code: matchData.code || null,
      stageId: matchData.stageId || this.selectedLevelId,
      isOfflineBackfill: Boolean(matchData.isOfflineBackfill),
      isHost: Boolean(matchData.isOfflineBackfill || matchData.hostId === this.mp.playerId),
      humans: matchData.humans || [],
    };
    this.startSession(this.mpSession.stageId);
  }

  _loadTouchMode() {
    try {
      const v = localStorage.getItem('apex_drive_3d_touch_mode_v1');
      return v === 'on' || v === 'off' || v === 'auto' ? v : 'auto';
    } catch {
      return 'auto';
    }
  }

  _saveTouchMode(mode) {
    try {
      localStorage.setItem('apex_drive_3d_touch_mode_v1', mode);
    } catch {
      // ignore
    }
  }

  isTouchControlsEnabled() {
    if (this.touchMode === 'on') return true;
    if (this.touchMode === 'off') return false;
    return Boolean(this.isTouchDevice);
  }

  _applyTouchModeUI() {
    const enabled = this.isTouchControlsEnabled();
    document.body.classList.toggle('touch-hud-active', enabled);
    const tcEl = document.getElementById('touch-controls');
    if (tcEl) tcEl.classList.toggle('hidden', !enabled);

    document.querySelectorAll('[data-touch-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.touchMode === this.touchMode);
    });
    if (!enabled) this._clearAllTouchInputs();
  }

  _updateRotateGuard() {
    const el = document.getElementById('rotate-overlay');
    if (!el) return;
    const isPhonePortrait =
      (this.isTouchDevice || this.touchMode === 'on') &&
      window.innerHeight > window.innerWidth &&
      window.innerWidth < 760;
    el.classList.toggle('hidden', !isPhonePortrait);
  }

  _loadRecords() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  }

  _saveRecord(levelId, timeSec) {
    const prev = this.records[levelId];
    if (!prev || timeSec < prev.bestTime) {
      const lvl = getLevelConfig(levelId);
      let medal = 'NONE';
      if (timeSec <= lvl.medals.gold) medal = 'GOLD';
      else if (timeSec <= lvl.medals.silver) medal = 'SILVER';
      else if (timeSec <= lvl.medals.bronze) medal = 'BRONZE';
      this.records[levelId] = { bestTime: timeSec, medal };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.records));
      } catch {
        // ignore quota errors
      }
      return true;
    }
    return false;
  }

  _bindMenuUI() {
    this._renderLevelsGrid();
    this._renderCarsTabs();
    this._renderColorSwatches();
    this._updateCarDetailsUI();
    this._updateWalletAndCtaUI();

    // Header pill groups
    document.querySelectorAll('[data-gfx]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gfx === this.selectedQuality);
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-gfx]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.selectedQuality = btn.dataset.gfx;
        this.renderer.setQuality(this.selectedQuality);
      });
    });
    this.renderer.setQuality(this.selectedQuality);

    document.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.selectedMode = btn.dataset.mode;
        this._updateWalletAndCtaUI();
      });
    });

    document.getElementById('btn-open-multiplayer')?.addEventListener('click', () => {
      this.sound.init();
      this.mpSession = null;
      this._openMultiplayerModal();
    });

    document.getElementById('btn-start-drive').addEventListener('click', () => {
      this.sound.init();
      const stageLocked = !this.progression.isStageUnlocked(this.selectedLevelId);
      const carLocked = !this.progression.isCarUnlocked(this.selectedCarId);

      if (stageLocked) {
        if (this.progression.unlockStage(this.selectedLevelId)) {
          this.sound.playUnlock();
          this._renderLevelsGrid();
          this._renderCarsTabs();
          this._updateWalletAndCtaUI();
        }
        return;
      }
      if (carLocked) {
        if (this.progression.unlockCar(this.selectedCarId)) {
          this.sound.playUnlock();
          this._renderLevelsGrid();
          this._renderCarsTabs();
          this._updateWalletAndCtaUI();
        }
        return;
      }
      if (this.selectedMode === 'multiplayer') {
        this.mpSession = null;
        this._openMultiplayerModal();
        return;
      }
      this.mpSession = null;
      if (PokiWrapper.hasPlayedRound) {
        this._runWithCommercialBreak(() => this.startSession());
      } else {
        this.startSession();
      }
    });

    // Assists gear popover toggle
    const assistsBtn = document.getElementById('btn-assists-popover');
    const assistsPop = document.getElementById('assists-popover');
    if (assistsBtn && assistsPop) {
      assistsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        assistsPop.classList.toggle('hidden');
      });
      document.addEventListener('click', (e) => {
        if (!assistsPop.contains(e.target) && e.target !== assistsBtn) {
          assistsPop.classList.add('hidden');
        }
      });
    }

    // HUD buttons (Desktop & Touch Compact Top Bar)
    document.getElementById('btn-cam').addEventListener('click', () => this.cycleCamera());
    document.getElementById('btn-lights').addEventListener('click', () => this.toggleLights());
    document.getElementById('btn-mute').addEventListener('click', () => this.toggleMute());
    document.getElementById('btn-music')?.addEventListener('click', () => this.toggleMusic());
    document.getElementById('btn-menu-music')?.addEventListener('click', () => this.toggleMusic());
    document.getElementById('btn-settings-music')?.addEventListener('click', () => this.toggleMusic());
    document.getElementById('btn-reset').addEventListener('click', () => this.recoverCar());
    document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());

    document.getElementById('finish-banner')?.addEventListener('click', () => {
      if (this.state === 'finishing' && (this.session.finishTimer || 0) > 0.6) {
        this._showFinishModal();
      }
    });

    document.getElementById('btn-touch-cam')?.addEventListener('click', () => this.cycleCamera());
    document.getElementById('btn-touch-mute')?.addEventListener('click', () => this.toggleMute());
    document.getElementById('btn-touch-reset')?.addEventListener('click', () => this.recoverCar());
    document.getElementById('btn-touch-pause')?.addEventListener('click', () => this.togglePause());

    document.querySelectorAll('[data-touch-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.touchMode = btn.dataset.touchMode;
        this._saveTouchMode(this.touchMode);
        this._applyTouchModeUI();
        this._updateRotateGuard();
      });
    });

    document.getElementById('live-abs').addEventListener('click', () => {
      if (this.playerPhysics) this.playerPhysics.assists.abs = !this.playerPhysics.assists.abs;
    });
    document.getElementById('live-tc').addEventListener('click', () => {
      if (this.playerPhysics) this.playerPhysics.assists.tc = !this.playerPhysics.assists.tc;
    });
    document.getElementById('live-esc').addEventListener('click', () => {
      if (this.playerPhysics) this.playerPhysics.assists.esc = !this.playerPhysics.assists.esc;
    });

    // Modal buttons
    document.getElementById('btn-resume').addEventListener('click', () => this.togglePause());
    document.getElementById('btn-restart').addEventListener('click', () => {
      if (this.mpSession?.active) {
        this.mp.leaveRoom();
        this.mpSession = null;
      }
      this._runWithCommercialBreak(() => this.startSession());
    });
    document.getElementById('btn-garage').addEventListener('click', () => this.returnToGarage());
  }

  async _runWithCommercialBreak(afterBreak) {
    if (PokiWrapper.adRunning) return;
    this.keys.clear();
    this._clearAllTouchInputs();
    await this.progression.runCommercialBreak(
      () => {
        this.sound.stopAll();
        this.adMuted = true;
        this._syncEffectiveMute();
      },
      () => {
        this.adMuted = false;
        this._syncEffectiveMute();
        this.keys.clear();
        this._clearAllTouchInputs();
      }
    );
    afterBreak?.();
  }

  _updateWalletAndCtaUI() {
    const coins = this.progression.coins;
    const coinEl = document.getElementById('menu-coins');
    if (coinEl) coinEl.textContent = coins.toLocaleString();

    const btn = document.getElementById('btn-start-drive');
    const eyebrowEl = btn?.querySelector('.cta-eyebrow');
    const mainEl = btn?.querySelector('.cta-main');
    if (!btn) return;

    btn.classList.remove('unlock-ready', 'locked-need-coins');

    const stageUnlocked = this.progression.isStageUnlocked(this.selectedLevelId);
    const carUnlocked = this.progression.isCarUnlocked(this.selectedCarId);

    if (!stageUnlocked) {
      const price = this.progression.getStagePrice(this.selectedLevelId);
      if (coins >= price) {
        btn.classList.add('unlock-ready');
        if (eyebrowEl) {
          eyebrowEl.textContent = `UNLOCK STAGE · ${price.toLocaleString()} COINS`;
          eyebrowEl.classList.remove('hidden');
        }
        if (mainEl) mainEl.textContent = 'UNLOCK NOW';
      } else {
        btn.classList.add('locked-need-coins');
        if (eyebrowEl) {
          eyebrowEl.textContent = `LOCKED STAGE · ${price.toLocaleString()} COINS`;
          eyebrowEl.classList.remove('hidden');
        }
        if (mainEl) mainEl.textContent = `NEED ${(price - coins).toLocaleString()}`;
      }
      return;
    }

    if (!carUnlocked) {
      const price = this.progression.getCarPrice(this.selectedCarId);
      if (coins >= price) {
        btn.classList.add('unlock-ready');
        if (eyebrowEl) {
          eyebrowEl.textContent = `UNLOCK VEHICLE · ${price.toLocaleString()} COINS`;
          eyebrowEl.classList.remove('hidden');
        }
        if (mainEl) mainEl.textContent = 'UNLOCK CAR';
      } else {
        btn.classList.add('locked-need-coins');
        if (eyebrowEl) {
          eyebrowEl.textContent = `LOCKED CAR · ${price.toLocaleString()} COINS`;
          eyebrowEl.classList.remove('hidden');
        }
        if (mainEl) mainEl.textContent = `NEED ${(price - coins).toLocaleString()}`;
      }
      return;
    }

    if (eyebrowEl) eyebrowEl.classList.add('hidden');
    if (mainEl) mainEl.textContent = 'RACE NOW';
  }

  _renderLevelsGrid() {
    const container = document.getElementById('levels-list');
    container.innerHTML = '';
    for (const lvl of LEVELS) {
      const rec = this.records[lvl.id];
      const unlocked = this.progression.isStageUnlocked(lvl.id);
      const price = this.progression.getStagePrice(lvl.id);
      const canBuy = this.progression.coins >= price;
      let medalClass = rec && rec.medal !== 'NONE' ? rec.medal.toLowerCase() : 'new';
      let medalLabel = rec && rec.medal !== 'NONE' ? rec.medal : rec ? 'RECORD' : 'NEW';
      if (!unlocked) {
        medalClass = `locked${canBuy ? ' can-buy' : ''}`;
        medalLabel = canBuy ? `🔓 ${price}` : `🔒 ${price}`;
      }
      const card = document.createElement('div');
      card.className = `level-card${lvl.id === this.selectedLevelId ? ' active' : ''}${!unlocked ? ' is-locked' : ''}`;
      card.dataset.theme = lvl.id;
      card.innerHTML = `
        <div class="level-card-top">
          <span class="level-medal ${medalClass}">${medalLabel}</span>
        </div>
        <div class="level-card-bottom">
          <span class="level-num">STAGE ${lvl.num}:</span>
          <h3>${lvl.name}</h3>
          <div class="level-best-row">
            <span class="level-best">${rec ? `BEST: ${formatTime(rec.bestTime)}` : `GOLD: ${formatTime(lvl.medals.gold)}`}</span>
            <span class="level-surface-chip">${lvl.surface.toUpperCase()}</span>
          </div>
        </div>
      `;
      card.addEventListener('click', () => {
        this.selectedLevelId = lvl.id;
        this._renderLevelsGrid();
        this._updateWalletAndCtaUI();
        this._setupGarageShowcase(lvl.id);
      });
      container.appendChild(card);
    }
  }

  _getCarSvg(id) {
    // Realistic side-profile car emblems matching each 3D .glb vehicle
    if (id === 'hyper') {
      // Lamborghini Aventador: sharp angular wedge supercar, scissor-door intake & low wing
      return `<svg viewBox="0 0 96 36" fill="none">
        <path d="M7 25L12 20L30 16L43 10.5H57L73 15.5L84 19L87 24.5H77C77 21 73.5 18.5 70 18.5C66.5 18.5 63 21 63 24.5H31C31 21 27.5 18.5 24 18.5C20.5 18.5 17 21 17 24.5H7Z" fill="#00a8b5" stroke="#c8f7ff" stroke-width="1.2"/>
        <path d="M34 15.5L44 11.5H56L64 15.2L49 15.8Z" fill="#0b1524" stroke="#64748b" stroke-width="0.7"/>
        <path d="M53 18.2L62 17L60 21.5H51Z" fill="#0f172a"/>
        <path d="M77 14L85 13.5L83 16.2" stroke="#e2e8f0" stroke-width="1.3" stroke-linecap="round"/>
        <path d="M10 21L16 19.5" stroke="#e0f7ff" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M83 20.5L86 20.5" stroke="#ff2a3c" stroke-width="1.8" stroke-linecap="round"/>
        <circle cx="24" cy="24.5" r="5.3" fill="#11151d" stroke="#cbd5e1" stroke-width="1.3"/>
        <circle cx="24" cy="24.5" r="2.2" fill="#334155" stroke="#18e0ff" stroke-width="0.9"/>
        <circle cx="70" cy="24.5" r="5.5" fill="#11151d" stroke="#cbd5e1" stroke-width="1.3"/>
        <circle cx="70" cy="24.5" r="2.3" fill="#334155" stroke="#18e0ff" stroke-width="0.9"/>
      </svg>`;
    }
    if (id === 'offroad') {
      // 2015 Dodge Challenger SRT: long flat muscle hood, tall beltline, haunch & ducktail
      return `<svg viewBox="0 0 96 36" fill="none">
        <path d="M8 24.5L9 17.5L13 15.8L35 15L45 10H64L78 15.2L85 15.5L86 24.5H77C77 20.8 73.5 18.2 70 18.2C66.5 18.2 63 20.8 63 24.5H32C32 20.8 28.5 18.2 25 18.2C21.5 18.2 18 20.8 18 24.5H8Z" fill="#00a8b5" stroke="#d8f4ff" stroke-width="1.2"/>
        <path d="M38 15.2L46 11.2H62L69 15.2Z" fill="#0b1524" stroke="#64748b" stroke-width="0.7"/>
        <path d="M18 17.2H79" stroke="rgba(255,255,255,0.28)" stroke-width="0.8"/>
        <path d="M81 14.2L86.5 14" stroke="#1e293b" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M9.5 18.8H13.5" stroke="#e0f7ff" stroke-width="1.7" stroke-linecap="round"/>
        <path d="M83.5 19H86" stroke="#ff2438" stroke-width="2" stroke-linecap="round"/>
        <circle cx="25" cy="24.5" r="5.6" fill="#11151d" stroke="#cbd5e1" stroke-width="1.4"/>
        <circle cx="25" cy="24.5" r="2.5" fill="#1e293b" stroke="#94a3b8" stroke-width="0.9"/>
        <circle cx="70" cy="24.5" r="5.6" fill="#11151d" stroke="#cbd5e1" stroke-width="1.4"/>
        <circle cx="70" cy="24.5" r="2.5" fill="#1e293b" stroke="#94a3b8" stroke-width="0.9"/>
      </svg>`;
    }
    // 1994 Nissan 180SX: sleek JDM fastback coupe, sloped nose & rear wing
    return `<svg viewBox="0 0 96 36" fill="none">
      <path d="M8 24.5L10 19.5L32 15.5L43 10.5H58L74 15.8L83 16.5L85 24.5H76C76 21 72.5 18.5 69 18.5C65.5 18.5 62 21 62 24.5H31C31 21 27.5 18.5 24 18.5C20.5 18.5 17 21 17 24.5H8Z" fill="#00a8b5" stroke="#9ff6ff" stroke-width="1.2"/>
      <path d="M35 15.3L44 11.5H57L67 15.3Z" fill="#0b1524" stroke="#64748b" stroke-width="0.7"/>
      <path d="M76 15.5L84 13.5L84 15.8" stroke="#e2e8f0" stroke-width="1.3" stroke-linecap="round"/>
      <path d="M10.5 20.5L15 19.5" stroke="#e0f7ff" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M82 19.5L85 19.5" stroke="#ff2a3c" stroke-width="1.8" stroke-linecap="round"/>
      <circle cx="24" cy="24.5" r="5.2" fill="#11151d" stroke="#cbd5e1" stroke-width="1.3"/>
      <circle cx="24" cy="24.5" r="2.1" fill="#334155" stroke="#18e0ff" stroke-width="0.9"/>
      <circle cx="69" cy="24.5" r="5.2" fill="#11151d" stroke="#cbd5e1" stroke-width="1.3"/>
      <circle cx="69" cy="24.5" r="2.1" fill="#334155" stroke="#18e0ff" stroke-width="0.9"/>
    </svg>`;
  }

  _renderCarsTabs() {
    const container = document.getElementById('cars-list');
    container.innerHTML = '';
    const shortNames = {
      gtr: '1994 180SX',
      hyper: 'AVENTADOR',
      offroad: 'CHALLENGER',
    };
    for (const car of CAR_SPECS) {
      const unlocked = this.progression.isCarUnlocked(car.id);
      const price = this.progression.getCarPrice(car.id);
      const canBuy = this.progression.coins >= price;
      const lockBadge = !unlocked
        ? `<span class="car-lock-tag${canBuy ? ' can-buy' : ''}">${canBuy ? `🔓 ${price}` : `🔒 ${price}`}</span>`
        : '';
      const btn = document.createElement('button');
      btn.className = `car-tab${car.id === this.selectedCarId ? ' active' : ''}`;
      btn.innerHTML = `${lockBadge}${this._getCarSvg(car.id)}<span class="car-tab-name">${shortNames[car.id] || car.name}</span>`;
      btn.addEventListener('click', () => {
        this.selectedCarId = car.id;
        this._renderCarsTabs();
        this._updateCarDetailsUI();
        this._updateWalletAndCtaUI();
        this._rebuildShowcaseCar();
      });
      container.appendChild(btn);
    }
  }

  _renderColorSwatches() {
    const container = document.getElementById('color-swatches');
    container.innerHTML = '';
    for (const col of PAINT_COLORS) {
      const sw = document.createElement('button');
      sw.className = `swatch${col.hex === this.selectedPaint ? ' active' : ''}`;
      sw.style.background = col.hex;
      sw.title = col.name;
      sw.addEventListener('click', () => {
        this.selectedPaint = col.hex;
        this._renderColorSwatches();
        if (this.showcaseCar) this.showcaseCar.setPaint(col.hex);
      });
      container.appendChild(sw);
    }
  }

  _updateCarDetailsUI() {
    const car = getCarSpec(this.selectedCarId);
    document.getElementById('selected-car-name').textContent = car.name.toUpperCase();
    document.getElementById('selected-car-desc').textContent = `${car.drivetrain} · ${car.uiStats.power} · ${car.uiStats.topSpeed}`;
    document.getElementById('car-drivetrain-tag').textContent = `${car.className} · ${car.drivetrain}`;

    const bars = [
      { label: 'SPEED', pct: car.uiStats.speedPct },
      { label: 'HANDLING', pct: car.uiStats.handlingPct },
      { label: 'POWER', pct: car.uiStats.powerPct },
      { label: 'OFF-ROAD', pct: car.uiStats.offroadPct },
    ];

    document.getElementById('car-specs-bars').innerHTML = bars
      .map(
        (b) => `
      <div class="spec-mini">
        <span class="spec-mini-label">${b.label}</span>
        <div class="spec-track"><div class="spec-fill" style="width:${Math.max(12, Math.min(100, b.pct))}%"></div></div>
      </div>`
      )
      .join('');
  }

  _bindControls() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      if (this.keys.has(e.code)) return;
      this.keys.add(e.code);

      if (this.state === 'driving' || this.state === 'countdown') {
        if (e.code === 'KeyC') this.cycleCamera();
        if (e.code === 'KeyL') this.toggleLights();
        if (e.code === 'KeyM') this.toggleMute();
        if (e.code === 'KeyN') this.toggleMusic();
        if (e.code === 'KeyR' && this.state === 'driving') this.recoverCar();
        if (e.code === 'Digit1' && this.playerPhysics) this.playerPhysics.assists.abs = !this.playerPhysics.assists.abs;
        if (e.code === 'Digit2' && this.playerPhysics) this.playerPhysics.assists.tc = !this.playerPhysics.assists.tc;
        if (e.code === 'Digit3' && this.playerPhysics) this.playerPhysics.assists.esc = !this.playerPhysics.assists.esc;
      }
      if (this.state === 'finishing' && (e.code === 'Space' || e.code === 'Enter') && (this.session.finishTimer || 0) > 0.6) {
        this._showFinishModal();
      }
      if (e.code === 'F9' && this.state === 'driving' && this.trackData && this.playerPhysics && new URLSearchParams(window.location.search).has('qa')) {
        // QA-only helper (?qa=1) to position right before the final finish arch so normal crossing triggers _finishSession()
        const cps = this.trackData.checkpoints;
        const targetIdx = this.trackData.isClosed ? 0 : cps.length - 1;
        this.session.lap = this.session.level.laps;
        this.session.nextCheckpoint = targetIdx;
        this.session.lapStart = Math.min(this.session.lapStart, this.session.elapsed - 12);
        const targetPos = cps[targetIdx].pos;
        const n = this.trackData.samples.length;
        let near = 0;
        let bestD = Infinity;
        for (let i = 0; i < n; i++) {
          const d = this.trackData.samples[i].pos.distanceToSquared(targetPos);
          if (d < bestD) { bestD = d; near = i; }
        }
        const preIdx = this.trackData.isClosed ? ((near - 3 + n) % n) : Math.max(0, near - 3);
        const s = this.trackData.samples[preIdx];
        const yaw = Math.atan2(s.tan.x, s.tan.z);
        this.playerPhysics.setTransform({ x: s.pos.x, y: s.pos.y + 0.85, z: s.pos.z }, yaw);
        this.playerPhysics.chassisBody.velocity.set(s.tan.x * 36, 0, s.tan.z * 36);
      }
      if (e.code === 'Escape' && (this.state === 'driving' || this.state === 'paused')) {
        this.togglePause();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('resize', () => this._updateRotateGuard());
    window.addEventListener('orientationchange', () => setTimeout(() => this._updateRotateGuard(), 80));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this._clearAllTouchInputs();
    });
  }

  _bindTouchControls() {
    this._touchControlClearFns = [];
    const bindings = [
      { id: 'tc-left', key: 'left' },
      { id: 'tc-right', key: 'right' },
      { id: 'tc-gas', key: 'gas' },
      { id: 'tc-brake', key: 'brake' },
      { id: 'tc-drift', key: 'drift' },
    ];

    for (const { id, key } of bindings) {
      const el = document.getElementById(id);
      if (!el) continue;
      const activePointers = new Set();

      const syncState = () => {
        const down = activePointers.size > 0;
        this.touchInput[key] = down;
        el.classList.toggle('pressed', down);
      };

      const clearAll = () => {
        if (activePointers.size === 0) return;
        activePointers.clear();
        syncState();
      };
      this._touchControlClearFns.push(clearAll);

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.sound.init();
        if (activePointers.size === 0 && navigator.vibrate) {
          try {
            navigator.vibrate(12);
          } catch {
            // ignore unsupported vibration
          }
        }
        activePointers.add(e.pointerId);
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture is unavailable
        }
        syncState();
      });

      const release = (e) => {
        if (e.type === 'pointerleave' && el.hasPointerCapture?.(e.pointerId)) return;
        activePointers.delete(e.pointerId);
        syncState();
      };

      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
      el.addEventListener('pointerleave', release);
    }
  }

  _clearAllTouchInputs() {
    if (this._touchControlClearFns) {
      for (const fn of this._touchControlClearFns) fn();
    }
    if (this.touchInput) {
      this.touchInput.left = false;
      this.touchInput.right = false;
      this.touchInput.gas = false;
      this.touchInput.brake = false;
      this.touchInput.drift = false;
    }
  }

  _syncMenuCameraFraming() {
    if (!this.orbitControls || !this.renderer?.camera) return;
    const compact = window.innerHeight <= 540 || (this.isTouchDevice && window.innerWidth <= 960);
    if (compact) {
      // Shift target down & slightly left so car renders clearly above compact bottom garage dock
      this.orbitControls.target.set(-0.2, 0.08, -0.35);
      this.renderer.camera.position.set(-3.1, 1.55, 5.75);
    } else {
      this.orbitControls.target.set(0.35, 0.65, -0.35);
      this.renderer.camera.position.set(-2.9, 1.55, 5.2);
    }
    this.orbitControls.update();
  }

  _syncEffectiveMute() {
    const effectiveMuted = Boolean(this.userMuted || this.sdkMuted || this.adMuted || document.hidden);
    this.sound.setMuted(effectiveMuted);
    this.sound.setMusicPaused(Boolean(this.sdkMuted || this.adMuted || document.hidden || this.state === 'paused'));
    const lbl = document.getElementById('hud-audio-lbl');
    if (lbl) lbl.textContent = this.sound.muted ? 'MUTED' : 'AUDIO';
    const btn = document.getElementById('btn-mute');
    if (btn) btn.classList.toggle('active', !this.sound.muted);
    const touchMuteBtn = document.getElementById('btn-touch-mute');
    if (touchMuteBtn) touchMuteBtn.classList.toggle('muted-btn', this.sound.muted);
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.dataset.sdkPlatform = this.progression?.getPlatformName?.() || 'none';
      appEl.dataset.sdkMuted = this.sdkMuted ? '1' : '0';
      appEl.dataset.effectiveMuted = this.sound.muted ? '1' : '0';
    }
  }

  _bindAudioUnlockAndMute() {
    const unlock = () => {
      this.sound.init();
      const targetMusic =
        this.state === 'menu'
          ? 'menu'
          : this.state === 'finishing' || this.state === 'finished'
          ? 'victory'
          : 'race';
      this.sound.setMusicMode(targetMusic);
      this._syncEffectiveMute();
      this._syncMusicUI();
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('pointerdown', unlock);
    };
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('pointerdown', unlock, { passive: true });

    this.progression.onPlatformMuteChange((platformMuted) => {
      this.sdkMuted = Boolean(platformMuted);
      this._syncEffectiveMute();
      this._syncMusicUI();
    });

    window.setGameMuted = (muted) => {
      this.userMuted = Boolean(muted);
      this._syncEffectiveMute();
    };

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.keys.clear();
        this._clearAllTouchInputs();
      }
      this._syncEffectiveMute();
    });

    this._syncEffectiveMute();
  }

  _setupGarageShowcase(stageId = this.selectedLevelId) {
    const levelCfg = getLevelConfig(stageId);
    this.menuAnimatedProps = [];
    this.renderer.clearScene();
    this.renderer.setupAtmosphere({
      ...levelCfg.atmosphere,
      weather: stageId === 'alpine' ? 'snow' : levelCfg.atmosphere.weather,
      exposure: 1.04,
      showcaseMode: true,
    });
    this.renderer.camera.fov = 52;
    this.renderer.camera.updateProjectionMatrix();

    const id = levelCfg.id;

    // Surrounding 360° Biome Terrain (flat-topped mesas / snowy alpine peaks / coastal cliffs / rolling green)
    const groundGeo = new THREE.PlaneGeometry(460, 460, 64, 64);
    groundGeo.rotateX(-Math.PI / 2);
    const gPos = groundGeo.attributes.position;
    const gColors = new Float32Array(gPos.count * 3);
    for (let i = 0; i < gPos.count; i++) {
      const x = gPos.getX(i);
      const z = gPos.getZ(i);
      const dist = Math.hypot(x, z);
      const blend = Math.max(0, Math.min(1, (Math.abs(x) - 14) / 28));
      const radialBlend = Math.max(0, Math.min(1, (dist - 18) / 32));
      let y = -0.08;
      if (id === 'alpine') {
        const peaks = Math.abs(Math.sin(x * 0.017) * Math.cos(z * 0.017)) * 38 + Math.sin(x * 0.04) * 5;
        y += peaks * blend;
      } else if (id === 'rally') {
        const dunes = Math.sin(x * 0.025) * Math.cos(z * 0.022) * 5.8 + Math.sin((x + z) * 0.015) * 4.5;
        const mesaMask = Math.max(0, Math.min(1, (dist - 58) / 32));
        const mesa = Math.min(22, Math.max(0, Math.sin(x * 0.018 + 1) * Math.cos(z * 0.018)) * 30 * mesaMask);
        y += (dunes + mesa) * blend;
      } else if (id === 'coastal') {
        const cliff = x > 14 ? Math.max(-5.5, -(x - 14) * 0.22) : Math.max(0, (-x - 14) * 0.25);
        const hills = Math.sin(x * 0.02) * Math.cos(z * 0.02) * 6;
        y += (cliff + hills) * blend;
      } else if (id === 'dockyard') {
        const pierDrop = dist > 46 ? Math.max(-6.5, -(dist - 46) * 0.28) : 0;
        y += pierDrop;
      } else if (id === 'autobahn') {
        y += (Math.sin(x * 0.018) * Math.cos(z * 0.018) * 6.5) * blend;
      } else if (id === 'midnight') {
        y += Math.sin(x * 0.02) * Math.cos(z * 0.02) * 1.2 * radialBlend;
      }
      gPos.setY(i, y);

      let r = 1, g = 1, b = 1;
      if (id === 'alpine' && y > 12) {
        const snow = Math.min(1, (y - 12) / 10);
        r = 1 + snow * 0.58;
        g = 1 + snow * 0.58;
        b = 1 + snow * 0.62;
      } else if (id === 'rally' && y > 10) {
        r = 0.92; g = 0.72; b = 0.60;
      } else if (id === 'coastal' && x > 10 && y < -0.5) {
        r = 1.18; g = 1.06; b = 0.85; // warm shoreline sand
      }
      gColors[i * 3] = r;
      gColors[i * 3 + 1] = g;
      gColors[i * 3 + 2] = b;
    }
    groundGeo.setAttribute('color', new THREE.BufferAttribute(gColors, 3));
    groundGeo.computeVertexNormals();

    const groundMesh = new THREE.Mesh(
      groundGeo,
      new THREE.MeshStandardMaterial({
        map: this.renderer.textures.getTerrainTexture(levelCfg.terrainTheme),
        roughness: 0.94,
        metalness: 0.02,
        vertexColors: true,
      })
    );
    groundMesh.receiveShadow = false;
    groundMesh.userData.disposable = true;
    this.renderer.scene.add(groundMesh);

    // Full-vista 360m Track Road + Outer Racing Curbs + Subtle Showroom Turntable Marking
    let padTex;
    if (levelCfg.surface === 'gravel') padTex = this.renderer.textures.getDirtRoadTexture().map;
    else if (levelCfg.surface === 'concrete') padTex = this.renderer.textures.getConcreteTexture().map;
    else if (levelCfg.surface === 'wet') padTex = this.renderer.textures.getAsphaltTexture('wet').map;
    else if (levelCfg.surface === 'highway') padTex = this.renderer.textures.getAsphaltTexture('highway').map;
    else padTex = this.renderer.textures.getAsphaltTexture('dry').map;

    const roadW = id === 'autobahn' ? 21 : 16;
    const roadMat = new THREE.MeshStandardMaterial({
      map: padTex,
      roughness: levelCfg.surface === 'wet' ? 0.25 : 0.78,
      metalness: levelCfg.surface === 'wet' ? 0.35 : 0.06,
    });
    const roadStrip = new THREE.Mesh(new THREE.BoxGeometry(roadW, 0.14, 380), roadMat);
    roadStrip.position.set(0, -0.05, 0);
    roadStrip.receiveShadow = false;
    roadStrip.userData.disposable = true;
    this.renderer.scene.add(roadStrip);

    // Roadside Red-and-White Curbs on both edges (all circuit/rally stages)
    if (levelCfg.curbs) {
      const curbMat = new THREE.MeshStandardMaterial({
        map: this.renderer.textures.getCurbTexture('#d92638', '#f1f5f9'),
        roughness: 0.7,
      });
      const curbGeo = new THREE.BoxGeometry(0.95, 0.06, 360);
      for (const side of [-1, 1]) {
        const curb = new THREE.Mesh(curbGeo, curbMat);
        curb.position.set(side * (roadW * 0.5 + 0.45), 0.01, 0);
        curb.userData.disposable = true;
        this.renderer.scene.add(curb);
      }
    }

    // Subtle glowing ground ring beneath parked showcase car
    const padRing = new THREE.Mesh(
      new THREE.RingGeometry(2.85, 3.02, 48),
      new THREE.MeshBasicMaterial({
        color: id === 'midnight' ? 0x00e5ff : id === 'rally' ? 0xffa94d : 0x38bdf8,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
      })
    );
    padRing.rotation.x = -Math.PI / 2;
    padRing.position.set(0.35, 0.03, -0.35);
    padRing.userData.disposable = true;
    this.renderer.scene.add(padRing);

    // Ocean / Harbor Water Plane for Coastal & Dockyard (with subtle wave bob)
    if (levelCfg.hasOcean) {
      const waterBaseY = id === 'dockyard' ? -1.8 : -2.6;
      const water = new THREE.Mesh(
        new THREE.PlaneGeometry(540, 540),
        new THREE.MeshStandardMaterial({
          color: id === 'dockyard' ? 0x16384a : 0x0d456b,
          roughness: 0.14,
          metalness: 0.68,
        })
      );
      water.rotation.x = -Math.PI / 2;
      water.position.set(id === 'coastal' ? 95 : 0, waterBaseY, 0);
      water.userData.disposable = true;
      this.renderer.scene.add(water);
      this.menuAnimatedProps.push({ type: 'wave', obj: water, baseY: waterBaseY });
    }

    // 360° Stage-Specific Rich & Dynamic Scenery
    if (id === 'midnight') {
      // Full-length cyan & magenta neon track strips + floodlights + 360° city skyline with animated pulsing windows
      const cyanStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.14, 340),
        new THREE.MeshStandardMaterial({ color: 0x00e5ff, emissive: 0x00e5ff, emissiveIntensity: 1.7 })
      );
      cyanStrip.position.set(roadW * 0.5 + 0.3, 0.12, 0);
      const magStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.14, 340),
        new THREE.MeshStandardMaterial({ color: 0xff2a6d, emissive: 0xff2a6d, emissiveIntensity: 1.7 })
      );
      magStrip.position.set(-(roadW * 0.5 + 0.3), 0.12, 0);
      cyanStrip.userData.disposable = magStrip.userData.disposable = true;
      this.renderer.scene.add(cyanStrip, magStrip);

      // Trackside streetlights along both sides in +Z and -Z
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 });
      const bulbMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, emissive: 0xdbeafe, emissiveIntensity: 1.8 });
      for (let z = -96; z <= 96; z += 24) {
        if (Math.abs(z) < 8) continue;
        for (const side of [-1, 1]) {
          const pole = new THREE.Mesh(new THREE.BoxGeometry(0.24, 7.2, 0.24), poleMat);
          pole.position.set(side * (roadW * 0.5 + 1.6), 3.6, z);
          const bulb = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.3, 0.55), bulbMat);
          bulb.position.set(side * (roadW * 0.5 + 0.9), 7.1, z);
          pole.userData.disposable = bulb.userData.disposable = true;
          this.renderer.scene.add(pole, bulb);
        }
      }

      // 360° City Skyline Ring
      const bldgMat = new THREE.MeshStandardMaterial({ color: 0x101829, roughness: 0.6 });
      const winCyanMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 1.2 });
      const winMagMat = new THREE.MeshStandardMaterial({ color: 0xf43f5e, emissive: 0xf43f5e, emissiveIntensity: 1.1 });
      for (let k = 0; k < 28; k++) {
        const ang = (k / 28) * Math.PI * 2;
        const rad = 52 + (k % 3) * 24;
        const bx = Math.cos(ang) * rad;
        const bz = Math.sin(ang) * rad;
        if (Math.abs(bx) < 16) continue; // keep road corridor open
        const bh = 18 + ((k * 11) % 34);
        const bw = 8 + (k % 3) * 3;
        const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bw), bldgMat);
        b.position.set(bx, bh * 0.5 - 0.5, bz);
        const wMat = k % 2 === 0 ? winCyanMat : winMagMat;
        const wStrip = new THREE.Mesh(new THREE.BoxGeometry(bw + 0.3, 0.9, bw + 0.3), wMat);
        wStrip.position.set(bx, bh * 0.72, bz);
        b.userData.disposable = wStrip.userData.disposable = true;
        this.renderer.scene.add(b, wStrip);
      }
      this.menuAnimatedProps.push({ type: 'pulse', mat: winCyanMat, base: 1.1, amp: 0.45, speed: 2.2 });
      this.menuAnimatedProps.push({ type: 'pulse', mat: winMagMat, base: 1.0, amp: 0.4, speed: 1.7 });
    } else if (id === 'dockyard') {
      // 360° Shipping containers + 4 Giant Orange Cranes with blinking red beacons
      const pal = [0xc0392b, 0x2980b9, 0xd35400, 0x27ae60];
      const containers = [
        [-16, -20, 0, 1.5], [-16, -29, 1, 1.5], [-16, -20, 2, 4.5],
        [17, -22, 2, 1.5], [17, -31, 3, 1.5], [17, -22, 0, 4.5],
        [-18, 22, 1, 1.5], [-18, 31, 3, 1.5], [18, 24, 0, 1.5], [18, 33, 2, 1.5],
        [-28, -8, 3, 1.5], [28, 6, 1, 1.5],
      ];
      containers.forEach(([cx, cz, ci, cy]) => {
        const c = new THREE.Mesh(
          new THREE.BoxGeometry(3.4, 3.0, 7.6),
          new THREE.MeshStandardMaterial({ color: pal[ci], roughness: 0.65, metalness: 0.2 })
        );
        c.position.set(cx, cy, cz);
        c.userData.disposable = true;
        this.renderer.scene.add(c);
      });
      const craneMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.5, metalness: 0.45 });
      const beaconMat = new THREE.MeshStandardMaterial({ color: 0xff2a3c, emissive: 0xff2a3c, emissiveIntensity: 1.6 });
      for (const [kx, kz, yaw] of [[-28, -50, 0.2], [30, -48, -0.2], [-30, 52, 2.9], [30, 50, -2.9]]) {
        const crane = new THREE.Group();
        crane.position.set(kx, 0, kz);
        crane.rotation.y = yaw;
        const leg = new THREE.Mesh(new THREE.BoxGeometry(2.1, 22, 2.1), craneMat);
        leg.position.y = 11;
        const boom = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.6, 28), craneMat);
        boom.position.set(0, 21.5, 8);
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 10), beaconMat);
        beacon.position.set(0, 23, 0);
        crane.add(leg, boom, beacon);
        crane.userData.disposable = true;
        this.renderer.scene.add(crane);
      }
      this.menuAnimatedProps.push({ type: 'beacon', mat: beaconMat });
    } else if (id === 'coastal' || id === 'alpine' || id === 'autobahn') {
      // 360° Multi-tiered pine / cypress trees surrounding all quadrants (shared geometries + disposable)
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x46321f, roughness: 0.92 });
      const leafCol = id === 'alpine' ? 0x1f4229 : 0x2b5d33;
      const leafMat = new THREE.MeshStandardMaterial({ color: leafCol, roughness: 0.88 });
      const tipMat = new THREE.MeshStandardMaterial({
        color: id === 'alpine' ? 0xdbe7f2 : 0x366d3e,
        roughness: 0.85,
      });
      const trunkGeo = new THREE.CylinderGeometry(0.18, 0.42, 4.0, 7);
      const b1Geo = new THREE.ConeGeometry(2.4, 3.3, 8);
      const b2Geo = new THREE.ConeGeometry(1.85, 3.0, 8);
      const b3Geo = new THREE.ConeGeometry(1.2, 2.5, 8);
      for (let i = 0; i < 36; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        if (id === 'coastal' && side > 0) continue; // keep ocean open on +X
        const tx = side * (16 + ((i * 7) % 26));
        const tz = -110 + i * 6.4;
        if (Math.abs(tz) < 7 && Math.abs(tx) < 18) continue;
        const sc = 0.88 + (i % 4) * 0.2;
        const tree = new THREE.Group();
        tree.position.set(tx, -0.1, tz);
        tree.scale.setScalar(sc);
        const tr = new THREE.Mesh(trunkGeo, trunkMat);
        tr.position.y = 2.0;
        const b1 = new THREE.Mesh(b1Geo, leafMat);
        b1.position.y = 3.2;
        const b2 = new THREE.Mesh(b2Geo, leafMat);
        b2.position.y = 5.0;
        const b3 = new THREE.Mesh(b3Geo, tipMat);
        b3.position.y = 6.7;
        tr.userData.disposable = b1.userData.disposable = b2.userData.disposable = b3.userData.disposable = true;
        tree.add(tr, b1, b2, b3);
        this.renderer.scene.add(tree);
      }

      if ((id === 'alpine' || id === 'coastal') && ModelCache.has('rock_1') && ModelCache.has('rock_2')) {
        [
          [-18, -22, 1.3], [-24, 18, 1.6], [-20, 44, 1.4],
          [id === 'coastal' ? 18 : 22, -26, 1.5], [id === 'coastal' ? 20 : 25, 26, 1.7],
        ].forEach(([rx, rz, sc], idx) => {
          const rk = ModelCache.clone(idx % 2 === 0 ? 'rock_1' : 'rock_2');
          if (!rk) return;
          rk.position.set(rx, -0.45, rz);
          rk.scale.setScalar(sc);
          rk.rotation.y = idx * 1.4;
          this.renderer.scene.add(rk);
        });
      }

      if (id === 'autobahn') {
        // 6 Actively Rotating Wind Turbines across 360° horizon
        const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4 });
        const towerGeo = new THREE.CylinderGeometry(0.6, 1.1, 28, 10);
        const bladeGeo = new THREE.BoxGeometry(0.6, 11, 0.22);
        for (const [wx, wz, yaw] of [
          [-30, -45, 0.2], [32, -58, -0.25], [-38, 42, 2.9],
          [34, 50, -2.8], [-55, -5, 1.4], [58, 12, -1.5],
        ]) {
          const turbine = new THREE.Group();
          turbine.position.set(wx, 0, wz);
          turbine.rotation.y = yaw;
          const tower = new THREE.Mesh(towerGeo, whiteMat);
          tower.position.y = 14;
          tower.userData.disposable = true;
          const rotor = new THREE.Group();
          rotor.position.set(0, 28, 0.9);
          for (let b = 0; b < 3; b++) {
            const blade = new THREE.Mesh(bladeGeo, whiteMat);
            const piv = new THREE.Group();
            blade.position.y = 5.5;
            blade.userData.disposable = true;
            piv.add(blade);
            piv.rotation.z = (b * Math.PI * 2) / 3;
            rotor.add(piv);
          }
          turbine.add(tower, rotor);
          this.renderer.scene.add(turbine);
          this.menuAnimatedProps.push({ type: 'rotor', obj: rotor, speed: 1.35 });
        }
      }
    }

    // Trackside .glb Barriers along LEFT & RIGHT road shoulders (360°, never across the road!)
    if (ModelCache.has('barrier_red') && id !== 'autobahn') {
      for (let z = -64; z <= 64; z += 16) {
        if (Math.abs(z) < 8) continue;
        for (const side of [-1, 1]) {
          const b = ModelCache.clone((Math.abs(z) / 16) % 2 === 0 ? 'barrier_red' : 'barrier_white');
          if (!b) continue;
          b.scale.setScalar(8.5);
          b.rotation.y = Math.PI * 0.5;
          b.position.set(side * (roadW * 0.5 + 1.45), 0.02, z);
          this.renderer.scene.add(b);
        }
      }
    }

    // Start/Finish Arch ahead & opposite gantry behind so 360° orbit always sees circuit framing
    if (ModelCache.has('start_arch')) {
      for (const [az, ry] of [[-34, 0], [56, Math.PI]]) {
        const arch = ModelCache.clone('start_arch');
        if (!arch) continue;
        arch.scale.setScalar(11.2);
        arch.position.set(0, 0, az);
        arch.rotation.y = ry;
        this.renderer.scene.add(arch);
      }
    }

    // Mojave Rally Stage: 360° Boulders, Joshua Trees & Tire Stacks
    if (id === 'rally') {
      if (ModelCache.has('rock_1') && ModelCache.has('rock_2')) {
        [
          [-18, -24, 1.5], [22, -18, 1.8], [-28, -42, 2.2], [34, -36, 1.7],
          [-20, 22, 1.6], [24, 28, 1.9], [-32, 46, 2.1], [30, 50, 1.6],
          [-44, -6, 2.0], [42, 8, 2.3],
        ].forEach(([rx, rz, sc], idx) => {
          const rk = ModelCache.clone(idx % 2 === 0 ? 'rock_1' : 'rock_2');
          if (!rk) return;
          rk.position.set(rx, -0.45, rz);
          rk.scale.setScalar(sc);
          rk.rotation.y = idx * 1.3;
          this.renderer.scene.add(rk);
        });
      }
      if (ModelCache.has('desert_tree')) {
        [
          [-22, -32, 0.65], [28, -26, 0.72], [-16, -56, 0.8],
          [-24, 34, 0.7], [26, 38, 0.68], [36, -54, 0.75],
          [-38, 12, 0.65], [38, -8, 0.7],
        ].forEach(([tx, tz, sc], idx) => {
          const dt = ModelCache.clone('desert_tree');
          if (!dt) return;
          dt.position.set(tx, -0.2, tz);
          dt.scale.setScalar(sc);
          dt.rotation.y = idx * 1.9;
          this.renderer.scene.add(dt);
        });
      }
    }

    // Animated Multi-Part Showcase Coins glinting ahead & behind on the track
    const coinRimGeo = new THREE.TorusGeometry(0.58, 0.08, 10, 22);
    const coinFaceGeo = new THREE.CylinderGeometry(0.54, 0.54, 0.11, 20);
    coinFaceGeo.rotateX(Math.PI * 0.5);
    const coinHaloGeo = new THREE.RingGeometry(0.72, 0.82, 22);
    const coinRimMat = new THREE.MeshStandardMaterial({
      color: 0xffd54a,
      emissive: 0xff9500,
      emissiveIntensity: 0.7,
      metalness: 0.85,
      roughness: 0.18,
    });
    const coinFaceMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.renderer.textures.getCoinTexture(false),
      emissive: 0xd97706,
      emissiveIntensity: 0.38,
      metalness: 0.7,
      roughness: 0.22,
    });
    const coinHaloMat = new THREE.MeshBasicMaterial({
      color: 0xffd24c,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    for (const [cx, cz, ph] of [[-2.5, -18, 0], [0, -24, 0.8], [2.5, -30, 1.6], [-2, 22, 0.5], [1.5, 30, 1.3]]) {
      const coin = new THREE.Group();
      const rim = new THREE.Mesh(coinRimGeo, coinRimMat);
      const face = new THREE.Mesh(coinFaceGeo, coinFaceMat);
      const halo = new THREE.Mesh(coinHaloGeo, coinHaloMat);
      rim.userData.disposable = face.userData.disposable = halo.userData.disposable = true;
      coin.add(rim, face, halo);
      coin.position.set(cx, 0.98, cz);
      this.renderer.scene.add(coin);
      this.menuAnimatedProps.push({ type: 'coin', obj: coin, halo, baseY: 0.98, phase: ph });
    }

    this._rebuildShowcaseCar(levelCfg.atmosphere.isNight);
  }

  _rebuildShowcaseCar(isNightStage = getLevelConfig(this.selectedLevelId).atmosphere.isNight) {
    if (this.showcaseCar) {
      this.renderer.scene.remove(this.showcaseCar.root);
      this.showcaseCar.wheelMeshes.forEach((w) => this.renderer.scene.remove(w));
    }
    const spec = getCarSpec(this.selectedCarId);
    const car = buildCarModel(spec, this.selectedPaint, false);
    // Keep SpotLights off on homepage showcase (studio fill lights illuminate 360° cleanly without glare/shadows)
    car.setHeadlights(false);
    if (isNightStage) car.materials.headLightMat.emissiveIntensity = 0.95;
    const arch = car.wheelArchInfo;
    const groundY = arch ? -arch.groundLocalY : 0.16;
    car.root.position.set(0.35, groundY, -0.35);
    car.root.rotation.y = 0.55;
    this.renderer.scene.add(car.root);

    // Position wheels grounded cleanly on y = 0 & centered inside sculpted wheel arches
    const hw = spec.trackWidth * 0.48;
    const hl = spec.wheelbase * 0.5;
    const wy = arch ? arch.eqWheelCenterLocalY : spec.wheelRadius - groundY;
    const wPos = arch
      ? arch.positions.map((p) => [p.x, wy, p.z])
      : [
          [hw, wy, hl],
          [-hw, wy, hl],
          [hw, wy, -hl],
          [-hw, wy, -hl],
        ];
    car.wheelMeshes.forEach((wm, i) => {
      wm.position.set(...wPos[i]);
      if (i < 2) wm.rotation.y = 0.24;
      car.root.add(wm);
    });

    car.root.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });

    this.showcaseCar = car;
  }

  startSession(levelIdOverride = null) {
    if (levelIdOverride) this.selectedLevelId = levelIdOverride;
    this.sound.stopAll();
    if (this._finishAnimRaf) {
      cancelAnimationFrame(this._finishAnimRaf);
      this._finishAnimRaf = null;
    }
    if (this.orbitControls) this.orbitControls.enabled = false;
    document.getElementById('menu-overlay').classList.add('hidden');
    document.getElementById('modal-overlay').classList.add('hidden');
    document.querySelector('.modal-card')?.classList.remove('modal-finish');
    document.getElementById('finish-banner')?.classList.add('hidden');
    const hudEl = document.getElementById('hud');
    hudEl.classList.remove('hud-finishing');
    hudEl.classList.add('hidden');
    document.getElementById('loading-overlay').classList.remove('hidden');
    document.getElementById('loading-progress').style.width = '25%';

    this.sound.setMusicMode('race');
    this._syncEffectiveMute();
    this._syncMusicUI();

    const levelCfg = getLevelConfig(this.selectedLevelId);
    const carSpec = getCarSpec(this.selectedCarId);
    document.getElementById('loading-title').textContent = `LOADING ${levelCfg.name.toUpperCase()}...`;

    // Defer heavy scene/physics build slightly so loading screen paints cleanly
    setTimeout(async () => {
      await ModelCache.preloadAll();
      this._buildLevelAndSpawn(levelCfg, carSpec);
    }, 40);
  }

  _buildLevelAndSpawn(levelCfg, carSpec) {
    this.renderer.clearScene();
    this.renderer.setupAtmosphere(levelCfg.atmosphere);

    // Physics World with SAPBroadphase
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.81, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.defaultContactMaterial.friction = 0.2;
    this.world.defaultContactMaterial.restitution = 0.08;

    document.getElementById('loading-progress').style.width = '60%';

    // Build Track & Terrain
    const builder = new TrackBuilder(this.renderer.scene, this.world, this.renderer.textures);
    this.trackData = builder.build(levelCfg);
    this.hud.setTrackData(this.trackData);

    // Spawn Player Vehicle on assigned grid slot (multiplayer human slot or Quick Race slot 0)
    const mpHumans = this.mpSession?.active ? this.mpSession.humans : null;
    const myMpIdx = mpHumans
      ? Math.max(0, mpHumans.findIndex((h) => h.id === this.mp.playerId || h.id === 'local'))
      : 0;
    const isGridRace = this.selectedMode === 'race' || Boolean(this.mpSession?.active);
    const pSlotIdx = isGridRace ? 2 + myMpIdx * 2 : 2;
    const pLaneOffset = isGridRace ? (myMpIdx % 2 === 0 ? 2.8 : -2.8) : 0;
    const startSample = this.trackData.samples[Math.min(pSlotIdx, this.trackData.samples.length - 2)];
    const startYaw = Math.atan2(startSample.tan.x, startSample.tan.z);
    const playerStartPos = isGridRace
      ? startSample.pos.clone().addScaledVector(startSample.right, pLaneOffset)
      : startSample.pos.clone();

    this.playerModel = buildCarModel(carSpec, this.selectedPaint, true);
    this.playerPhysics = new VehiclePhysics(this.world, carSpec, {
      abs: document.getElementById('assist-abs').checked,
      tc: document.getElementById('assist-tc').checked,
      esc: document.getElementById('assist-esc').checked,
      manual: false,
      wheelArchInfo: this.playerModel.wheelArchInfo,
    });
    this.playerPhysics.setTransform(
      { x: playerStartPos.x, y: playerStartPos.y + 0.85, z: playerStartPos.z },
      startYaw
    );

    this.headlightsOn = levelCfg.atmosphere.isNight;
    this.playerModel.setHeadlights(this.headlightsOn);
    document.getElementById('btn-lights').classList.toggle('active', this.headlightsOn);
    this.renderer.scene.add(this.playerModel.root);
    this.playerModel.wheelMeshes.forEach((w) => this.renderer.scene.add(w));
    this.sound.setProfile(carSpec.soundProfile);

    // Spawn Remote Humans + AI Bot Backfill (4-car grid)
    this.aiDrivers = [];
    this.remoteRacers.clear();
    const playerTopKmh = parseFloat(carSpec.uiStats?.topSpeed) || 260;

    if (mpHumans) {
      mpHumans.forEach((h, slot) => {
        if (slot === myMpIdx) return;
        const sIdx = Math.min(2 + slot * 2, this.trackData.samples.length - 2);
        const s = this.trackData.samples[sIdx];
        const yaw = Math.atan2(s.tan.x, s.tan.z);
        const offset = slot % 2 === 0 ? 2.8 : -2.8;
        const sp = s.pos.clone().addScaledVector(s.right, offset);
        const rr = new RemoteRacer(h.id, getCarSpec(h.carId), h.paint, {
          isHuman: true,
          name: h.name,
          startIdx: sIdx,
        });
        rr.setInitialTransform({ x: sp.x, y: sp.y + 0.45, z: sp.z }, yaw);
        rr.model.setHeadlights(levelCfg.atmosphere.isNight);
        this.renderer.scene.add(rr.model.root);
        rr.model.wheelMeshes.forEach((w) => this.renderer.scene.add(w));
        this.remoteRacers.set(h.id, rr);
      });
    }

    const totalAiBots = this.mpSession?.active ? 0 : this.selectedMode === 'race' ? 3 : 0;

    if (totalAiBots > 0) {
      const rivalSpecs = CAR_SPECS.filter((c) => c.id !== carSpec.id);
      const pCol = new THREE.Color(this.selectedPaint || '#00a8b5');
      const rivalPalette = ['#e01b38', '#ff9e00', '#22e560', '#8b5cf6', '#eef3f8', '#00a8b5'].filter((hex) => {
        const c = new THREE.Color(hex);
        return Math.hypot(c.r - pCol.r, c.g - pCol.g, c.b - pCol.b) > 0.35;
      });
      const baseGridSlot = mpHumans ? mpHumans.length : 1;
      const aiConfigs = Array.from({ length: totalAiBots }, (_, i) => {
        const rc = rivalSpecs[i % rivalSpecs.length] || carSpec;
        const slot = baseGridSlot + i;
        return {
          botIndex: i,
          car: rc,
          color: rivalPalette[i % rivalPalette.length] || '#ff2442',
          offset: slot % 2 === 0 ? 2.8 : -2.8,
          idx: 2 + slot * 2,
          pace: [1.03, 1.07, 1.11][i] ?? 1.06,
        };
      });

      const hostControlsBots = !this.mpSession?.active || this.mpSession.isHost || this.mpSession.isOfflineBackfill;
      for (const cfg of aiConfigs) {
        const s = this.trackData.samples[Math.min(cfg.idx, this.trackData.samples.length - 2)];
        const yaw = Math.atan2(s.tan.x, s.tan.z);
        const sp = s.pos.clone().addScaledVector(s.right, cfg.offset);
        if (hostControlsBots) {
          const aiMod = buildCarModel(cfg.car, cfg.color, false);
          const aiSpec = this._buildAISpec(cfg.car, carSpec, cfg.pace, playerTopKmh);
          const aiPhys = new VehiclePhysics(this.world, aiSpec, {
            abs: true,
            tc: true,
            esc: true,
            isAI: true,
            wheelArchInfo: aiMod.wheelArchInfo,
          });
          aiPhys.setTransform({ x: sp.x, y: sp.y + 0.85, z: sp.z }, yaw);
          aiMod.setHeadlights(levelCfg.atmosphere.isNight);
          this.renderer.scene.add(aiMod.root);
          aiMod.wheelMeshes.forEach((w) => this.renderer.scene.add(w));
          const launchDelay = 0.05 + Math.random() * 0.10;
          this.aiDrivers.push(
            new AIDriver(aiPhys, aiMod, this.trackData, {
              laneOffset: cfg.offset,
              paceScale: cfg.pace,
              playerMaxSpeedKmh: playerTopKmh,
              launchDelay,
              startIdx: cfg.idx,
              roadWidth: levelCfg.roadWidth,
            })
          );
        } else {
          // Non-host peer renders host-synced AI bots cleanly via RemoteRacer
          const rrBot = new RemoteRacer(`bot_${cfg.botIndex}`, cfg.car, cfg.color, {
            isHuman: false,
            name: `AI Bot #${cfg.botIndex + 1}`,
            startIdx: cfg.idx,
          });
          rrBot.setInitialTransform({ x: sp.x, y: sp.y + 0.45, z: sp.z }, yaw);
          rrBot.model.setHeadlights(levelCfg.atmosphere.isNight);
          this.renderer.scene.add(rrBot.model.root);
          rrBot.model.wheelMeshes.forEach((w) => this.renderer.scene.add(w));
          this.remoteRacers.set(`bot_${cfg.botIndex}`, rrBot);
        }
      }
    }

    // Initialize session state
    const prevRec = this.records[levelCfg.id];
    this.session = {
      level: levelCfg,
      mode: this.mpSession?.active ? 'multiplayer' : this.selectedMode,
      lap: 1,
      nextCheckpoint: 1,
      elapsed: 0,
      lapStart: 0,
      bestTime: prevRec ? prevRec.bestTime : null,
      topSpeedKmh: 0,
      activeDrift: 0,
      driftMult: 1.0,
      totalDriftScore: 0,
      driftIdleTimer: 0,
      position: 1,
      progressPct: 0,
      nearestIdx: 2,
      countdownTimer: this.mpSession?.active || this.selectedMode !== 'free' ? 3.2 : 0,
      lastBeepSec: 4,
      raceCoins: 0,
      prevPos: this.mpSession?.active ? mpHumans?.length || 1 : this.selectedMode === 'race' ? 4 : 1,
      overtakeCooldown: 0,
      finishTimer: 0,
      finishBurst2Done: false,
      finishSummary: null,
    };

    document.getElementById('hud-level-badge').textContent = levelCfg.name.toUpperCase();
    const touchStagePill = document.getElementById('touch-stage-pill');
    if (touchStagePill) touchStagePill.textContent = levelCfg.name.toUpperCase();
    document.getElementById('hud-cam-name').textContent = CAMERA_MODES[this.cameraModeIdx];
    this._clearAllTouchInputs();
    this._applyTouchModeUI();
    document.getElementById('wrong-way').classList.add('hidden');

    // Snap camera behind player
    const back = startSample.tan.clone().multiplyScalar(-7.5);
    this.camCurrentPos.copy(startSample.pos).add(back).add(new THREE.Vector3(0, 3.0, 0));
    this.camCurrentLook.copy(startSample.pos).addScaledVector(startSample.tan, 12);

    document.getElementById('loading-progress').style.width = '100%';
    document.getElementById('loading-overlay').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');

    if (this.session.countdownTimer > 0) {
      this.state = 'countdown';
      document.getElementById('countdown-banner').classList.remove('hidden');
    } else {
      this.state = 'driving';
      this.progression.notifyGameplayStart();
      document.getElementById('countdown-banner').classList.add('hidden');
      this.hud.showToast('FREE ROAM — DRIVE ANYWHERE');
    }
  }

  _buildAISpec(baseSpec, playerSpec, paceMultiplier, playerTopKmh) {
    const gearRatios = [...baseSpec.engine.gearRatios];
    const wheelCircum = 2 * Math.PI * baseSpec.wheelRadius;
    const headroomKmh = playerTopKmh * 1.46;
    const lastIdx = gearRatios.length - 1;
    const maxSafeTopRatio =
      (baseSpec.engine.redlineRPM * wheelCircum * 3.6) /
      (60 * baseSpec.engine.finalDrive * headroomKmh);

    if (gearRatios[lastIdx] > maxSafeTopRatio) {
      gearRatios[lastIdx] = maxSafeTopRatio;
      if (lastIdx > 0 && gearRatios[lastIdx - 1] > maxSafeTopRatio * 1.24) {
        gearRatios[lastIdx - 1] = Math.min(gearRatios[lastIdx - 1], maxSafeTopRatio * 1.24);
      }
    }

    const playerAccelRatio =
      (playerSpec.engine.peakTorqueNm * playerSpec.engine.gearRatios[0] * playerSpec.engine.finalDrive) /
      (playerSpec.mass * playerSpec.wheelRadius);
    const aiAccelRatio =
      (baseSpec.engine.peakTorqueNm * gearRatios[0] * baseSpec.engine.finalDrive) /
      (baseSpec.mass * baseSpec.wheelRadius);
    const torqueScale = Math.max(1.16, (playerAccelRatio / Math.max(1, aiAccelRatio)) * paceMultiplier * 1.15);

    return {
      ...baseSpec,
      suspension: {
        ...baseSpec.suspension,
        frictionSlip: Math.max(baseSpec.suspension.frictionSlip, playerSpec.suspension.frictionSlip, 4.4) * 1.18,
      },
      engine: {
        ...baseSpec.engine,
        peakTorqueNm: Math.round(baseSpec.engine.peakTorqueNm * torqueScale),
        gearRatios,
        shiftTime: Math.min(baseSpec.engine.shiftTime, 0.09),
      },
      aero: {
        ...baseSpec.aero,
        dragCoeff: Math.min(baseSpec.aero.dragCoeff, playerSpec.aero.dragCoeff * 0.72),
        frontalArea: Math.min(baseSpec.aero.frontalArea, playerSpec.aero.frontalArea * 0.90),
      },
      offroadGrip: Math.max(baseSpec.offroadGrip, playerSpec.offroadGrip, 0.92),
      uiStats: {
        ...baseSpec.uiStats,
        topSpeed: `${Math.round(playerTopKmh * Math.max(1.15, paceMultiplier * 1.12))} km/h`,
      },
    };
  }

  cycleCamera() {
    this.cameraModeIdx = (this.cameraModeIdx + 1) % CAMERA_MODES.length;
    const mode = CAMERA_MODES[this.cameraModeIdx];
    document.getElementById('hud-cam-name').textContent = mode;
    this.hud.showToast(`CAMERA: ${mode}`, 1.4);
  }

  toggleLights() {
    this.headlightsOn = !this.headlightsOn;
    if (this.playerModel) this.playerModel.setHeadlights(this.headlightsOn);
    document.getElementById('btn-lights').classList.toggle('active', this.headlightsOn);
  }

  toggleMute() {
    if (this.sdkMuted) {
      this.hud?.showToast?.('MUTED BY PLATFORM SETTINGS', 1.6);
      this._syncEffectiveMute();
      return;
    }
    window.setGameMuted(!this.userMuted);
  }

  toggleMusic() {
    this.sound.init();
    this.sound.setMusicEnabled(!this.sound.isMusicEnabled());
    const targetMusic =
      this.state === 'menu'
        ? 'menu'
        : this.state === 'finishing' || this.state === 'finished'
        ? 'victory'
        : 'race';
    this.sound.setMusicMode(targetMusic);
    this._syncMusicUI();
  }

  _syncMusicUI() {
    const on = this.sound.isMusicEnabled();
    const menuBtn = document.getElementById('btn-menu-music');
    if (menuBtn) {
      menuBtn.classList.toggle('active', on);
      menuBtn.classList.toggle('music-muted', !on);
    }
    const hudBtn = document.getElementById('btn-music');
    if (hudBtn) hudBtn.classList.toggle('active', on);
    const hudLbl = document.getElementById('hud-music-lbl');
    if (hudLbl) hudLbl.textContent = on ? 'MUSIC' : 'NO BGM';
    const settingsBtn = document.getElementById('btn-settings-music');
    if (settingsBtn) {
      settingsBtn.classList.toggle('active', on);
      settingsBtn.textContent = on ? 'MUSIC: ON' : 'MUSIC: OFF';
    }
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.dataset.musicEnabled = on ? '1' : '0';
      appEl.dataset.musicMode = this.sound.music.mode;
      appEl.dataset.musicPaused = this.sound.music.paused ? '1' : '0';
      appEl.dataset.audioState = this.sound.ctx ? this.sound.ctx.state : 'uninitialized';
      appEl.dataset.engineGain = this.sound.engineGain ? String(Number(this.sound.engineGain.gain.value.toFixed(3))) : '0';
    }
  }

  recoverCar() {
    if (!this.playerPhysics || !this.trackData) return;
    const s = this.trackData.samples[this.session.nearestIdx];
    const yaw = Math.atan2(s.tan.x, s.tan.z);
    let rx = s.pos.x;
    let rz = s.pos.z;
    // Shift laterally clear if an AI car is right on the track centerline
    for (const lane of [0, -3.2, 3.2]) {
      const tx = s.pos.x + s.right.x * lane;
      const tz = s.pos.z + s.right.z * lane;
      const blocked = this.aiDrivers.some((ai) => {
        const ap = ai.physics.chassisBody.position;
        const dx = tx - ap.x;
        const dz = tz - ap.z;
        return dx * dx + dz * dz < 81;
      });
      if (!blocked) {
        rx = tx;
        rz = tz;
        break;
      }
    }
    this.playerPhysics.setTransform({ x: rx, y: s.pos.y + 1.2, z: rz }, yaw);
    this.hud.showToast('VEHICLE RECOVERED TO TRACK', 1.6);
  }

  togglePause() {
    const modal = document.getElementById('modal-overlay');
    if (this.state === 'driving') {
      this.state = 'paused';
      this.sound.stopAll();
      this.sound.setMusicPaused(true);
      this._clearAllTouchInputs();
      this.progression.notifyGameplayStop();
      document.querySelector('.modal-card')?.classList.remove('modal-finish');
      document.getElementById('modal-badge').textContent = 'PAUSED';
      document.getElementById('modal-title').textContent = this.session.level.name.toUpperCase();
      document.getElementById('modal-subtitle').textContent = 'Simulation paused. Adjust assists or resume driving.';
      document.getElementById('modal-stats').classList.add('hidden');
      document.getElementById('modal-unlock-box')?.classList.add('hidden');
      document.getElementById('btn-modal-unlock')?.classList.add('hidden');
      document.getElementById('btn-reward-coins')?.classList.add('hidden');
      document.getElementById('btn-next-stage')?.classList.add('hidden');
      document.getElementById('btn-resume').classList.remove('hidden');
      modal.classList.remove('hidden');
    } else if (this.state === 'paused') {
      this.state = 'driving';
      this._syncEffectiveMute();
      this.progression.notifyGameplayStart();
      modal.classList.add('hidden');
    }
    this._syncMusicUI();
  }

  returnToGarage() {
    this.sound.stopAll();
    this.sound.setMusicMode('menu');
    this._syncEffectiveMute();
    this._syncMusicUI();
    if (this._finishAnimRaf) {
      cancelAnimationFrame(this._finishAnimRaf);
      this._finishAnimRaf = null;
    }
    this._clearAllTouchInputs();
    this.progression.notifyGameplayStop();
    // Bank any collected track coins if quitting mid-session or from Free Roam
    if ((this.state === 'driving' || this.state === 'paused') && (this.session.raceCoins || 0) > 0) {
      this.progression.addCoins(this.session.raceCoins);
      this.session.raceCoins = 0;
    }
    this.world = null;
    this.trackData = null;
    this.playerPhysics = null;
    this.playerModel = null;
    this.aiDrivers = [];
    this.remoteRacers.clear();
    if (this.mpSession) {
      this.mp.leaveRoom();
      this.mpSession = null;
    }
    document.getElementById('finish-banner')?.classList.add('hidden');
    document.getElementById('modal-overlay').classList.add('hidden');
    document.querySelector('.modal-card')?.classList.remove('modal-finish');
    const hudEl = document.getElementById('hud');
    hudEl.classList.remove('hud-finishing');
    hudEl.classList.add('hidden');
    document.getElementById('menu-overlay').classList.remove('hidden');
    this.state = 'menu';
    if (this.orbitControls) {
      this.orbitControls.enabled = true;
      this._syncMenuCameraFraming();
    }
    this._renderLevelsGrid();
    this._renderCarsTabs();
    this._updateWalletAndCtaUI();
    this._setupGarageShowcase(this.selectedLevelId);
  }

  _finishSession() {
    if (this.state !== 'driving') return;
    this.state = 'finishing';
    this.session.finishTimer = 0;
    this.session.finishBurst2Done = false;
    this._clearAllTouchInputs();
    this.keys.clear();
    this.progression.notifyGameplayStop();

    const totalTime = this.session.elapsed;
    const isNewBest = this._saveRecord(this.session.level.id, totalTime);
    const medals = this.session.level.medals;
    let medalText = 'FINISHED';
    let medalCoins = 0;
    if (totalTime <= medals.gold) {
      medalText = 'GOLD MEDAL 🏆';
      medalCoins = 180;
      this.progression.notifyHappyTime();
    } else if (totalTime <= medals.silver) {
      medalText = 'SILVER MEDAL 🥈';
      medalCoins = 100;
    } else if (totalTime <= medals.bronze) {
      medalText = 'BRONZE MEDAL 🥉';
      medalCoins = 50;
    }

    const podiumMap = { 1: 400, 2: 280, 3: 200, 4: 140 };
    const podiumCoins =
      this.session.mode === 'race' || this.session.mode === 'multiplayer'
        ? podiumMap[this.session.position] ?? 140
        : this.session.mode === 'time'
        ? 220
        : 0;
    const driftCoins = Math.min(250, Math.round(this.session.totalDriftScore * 0.08));
    const trackCoins = this.session.raceCoins || 0;
    const totalEarned = trackCoins + podiumCoins + medalCoins + driftCoins;
    const newBalance = this.progression.addCoins(totalEarned);

    const isPvpOrRace = this.session.mode === 'race' || this.session.mode === 'multiplayer';
    const isVictoryHero = isPvpOrRace ? this.session.position <= 2 : medalCoins >= 100;
    if (isPvpOrRace && this.session.position === 1 && medalCoins < 180) {
      this.progression.notifyHappyTime();
    }

    this.session.finishSummary = {
      totalTime,
      isNewBest,
      medalText,
      medalCoins,
      podiumCoins,
      driftCoins,
      trackCoins,
      totalEarned,
      newBalance,
      isVictoryHero,
    };

    // Fade engine/tire noise cleanly to zero and trigger celebratory victory fanfare + music
    this.sound.fadeDriveAudio(0.28);
    this.sound.playVictory(isVictoryHero);
    this._syncMusicUI();

    if (this.mpSession?.active && !this.mpSession.isOfflineBackfill) {
      this.mp.sendFinished(totalTime, this.session.position);
    }

    // Spawn 3D celebratory confetti / sparks burst on the finish line
    if (this.playerPhysics) {
      const bp = this.playerPhysics.chassisBody.position;
      const q = this.playerPhysics.chassisBody.quaternion;
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
      this.renderer.spawnFinishCelebration(new THREE.Vector3(bp.x, bp.y, bp.z), fwd, isVictoryHero);
      this.finishOrbitAngle = Math.atan2(-fwd.x, -fwd.z);
    } else {
      this.finishOrbitAngle = Math.PI;
    }

    // Smoothly fade HUD out and present animated hero Finish Banner
    document.getElementById('hud')?.classList.add('hud-finishing');
    document.getElementById('wrong-way')?.classList.add('hidden');
    document.getElementById('hud-drift-banner')?.classList.add('hidden');

    const banner = document.getElementById('finish-banner');
    if (banner) {
      const kicker = document.getElementById('finish-kicker');
      const headline = document.getElementById('finish-headline');
      const sub = document.getElementById('finish-sub');
      const rankOrd = { 1: '1ST PLACE', 2: '2ND PLACE', 3: '3RD PLACE', 4: '4TH PLACE' };
      if (kicker) kicker.textContent = this.session.level.name.toUpperCase();
      if (headline) {
        headline.textContent =
          this.session.mode === 'race' || this.session.mode === 'multiplayer'
            ? this.session.position === 1
              ? '1ST PLACE VICTORY!'
              : `FINISHED ${rankOrd[this.session.position] || `P${this.session.position}`}`
            : 'STAGE COMPLETE!';
      }
      if (sub) sub.textContent = isNewBest ? `${medalText} · NEW RECORD!` : medalText;
      banner.classList.remove('hidden');
    }
  }

  _showFinishModal() {
    if (this.state === 'finished') return;
    this.state = 'finished';
    this.sound.stopAll();
    this._syncMusicUI();
    document.getElementById('finish-banner')?.classList.add('hidden');

    const summary = this.session.finishSummary;
    if (!summary) return;
    const {
      totalTime,
      isNewBest,
      medalText,
      medalCoins,
      podiumCoins,
      driftCoins,
      trackCoins,
      totalEarned,
      newBalance,
    } = summary;

    const modalCard = document.querySelector('.modal-card');
    modalCard?.classList.add('modal-finish');

    document.getElementById('modal-badge').textContent = isNewBest ? `NEW RECORD · ${medalText}` : medalText;
    document.getElementById('modal-title').textContent =
      this.session.mode === 'race' || this.session.mode === 'multiplayer'
        ? `FINISHED P${this.session.position}`
        : 'STAGE COMPLETE';
    document.getElementById('modal-subtitle').textContent =
      `${this.session.level.name} — ${getCarSpec(this.selectedCarId).name}`;

    const bonusTotal = podiumCoins + medalCoins + driftCoins;
    const statsEl = document.getElementById('modal-stats');
    statsEl.classList.remove('hidden');
    statsEl.innerHTML = `
      <div class="modal-stat"><span>TOTAL TIME</span><strong>${formatTime(totalTime)}</strong></div>
      <div class="modal-stat"><span>TRACK COINS</span><strong class="gold" id="stat-track-coins">+${trackCoins} 🪙</strong></div>
      <div class="modal-stat"><span>RACE &amp; DRIFT BONUS</span><strong class="gold" id="stat-bonus-coins">+${bonusTotal} 🪙</strong></div>
      <div class="modal-stat"><span>TOTAL EARNED (BAL: <em id="stat-new-bal" style="font-style:normal">${(newBalance - totalEarned).toLocaleString()}</em>)</span><strong class="gold" id="stat-total-coins">+0 🪙</strong></div>
    `;

    // Smoothly animate earned coin roll-up
    const elTotal = document.getElementById('stat-total-coins');
    const elBal = document.getElementById('stat-new-bal');
    const startBal = Math.max(0, newBalance - totalEarned);
    const animStart = performance.now();
    const animDur = 850;
    const tickCountUp = (tNow) => {
      if (this.state !== 'finished') return;
      const p = Math.min(1, (tNow - animStart) / animDur);
      const ease = 1 - Math.pow(1 - p, 3);
      if (elTotal) elTotal.textContent = `+${Math.round(totalEarned * ease).toLocaleString()} 🪙`;
      if (elBal) elBal.textContent = Math.round(startBal + totalEarned * ease).toLocaleString();
      if (p < 1) {
        this._finishAnimRaf = requestAnimationFrame(tickCountUp);
      } else {
        this._finishAnimRaf = null;
      }
    };
    this._finishAnimRaf = requestAnimationFrame(tickCountUp);

    // Next Stage shortcut CTA
    const nextBtn = document.getElementById('btn-next-stage');
    const currLevelIdx = LEVELS.findIndex((l) => l.id === this.session.level.id);
    const nextLevel = currLevelIdx >= 0 && currLevelIdx + 1 < LEVELS.length ? LEVELS[currLevelIdx + 1] : null;
    if (nextBtn) {
      if (nextLevel) {
        const nextUnlocked = this.progression.isStageUnlocked(nextLevel.id);
        const nextPrice = this.progression.getStagePrice(nextLevel.id);
        if (nextUnlocked) {
          nextBtn.classList.remove('hidden');
          nextBtn.textContent = `NEXT STAGE: ${nextLevel.name.toUpperCase()} →`;
          nextBtn.onclick = () => this._runWithCommercialBreak(() => this.startSession(nextLevel.id));
        } else if (newBalance >= nextPrice) {
          nextBtn.classList.remove('hidden');
          nextBtn.textContent = `🔓 UNLOCK & RACE ${nextLevel.name.toUpperCase()} (${nextPrice} 🪙)`;
          nextBtn.onclick = () => {
            if (this.progression.unlockStage(nextLevel.id)) {
              this.sound.playUnlock();
              this._runWithCommercialBreak(() => this.startSession(nextLevel.id));
            }
          };
        } else {
          nextBtn.classList.add('hidden');
        }
      } else {
        nextBtn.classList.add('hidden');
      }
    }

    const unlockBox = document.getElementById('modal-unlock-box');
    const unlockBtn = document.getElementById('btn-modal-unlock');
    const nextTarget = this.progression.getNextUnlockTarget(CAR_SPECS, LEVELS);
    if (nextTarget && unlockBox && unlockBtn) {
      const pct = Math.min(100, Math.round((newBalance / nextTarget.price) * 100));
      const canBuy = newBalance >= nextTarget.price;
      unlockBox.classList.remove('hidden');
      unlockBox.innerHTML = `
        <div class="modal-unlock-row">
          <span>NEXT UNLOCK: ${nextTarget.name.toUpperCase()}</span>
          <span>${newBalance.toLocaleString()} / ${nextTarget.price.toLocaleString()} 🪙</span>
        </div>
        <div class="modal-unlock-bar"><div class="modal-unlock-fill" style="width:${pct}%"></div></div>
      `;
      if (canBuy && (!nextLevel || nextTarget.id !== nextLevel.id)) {
        unlockBtn.classList.remove('hidden');
        unlockBtn.textContent = `🔓 UNLOCK ${nextTarget.name.toUpperCase()} (${nextTarget.price} 🪙)`;
        unlockBtn.onclick = () => {
          const ok =
            nextTarget.type === 'car'
              ? this.progression.unlockCar(nextTarget.id)
              : this.progression.unlockStage(nextTarget.id);
          if (ok) {
            this.sound.playUnlock();
            if (nextTarget.type === 'car') this.selectedCarId = nextTarget.id;
            else this.selectedLevelId = nextTarget.id;
            this.returnToGarage();
          }
        };
      } else {
        unlockBtn.classList.add('hidden');
      }
    } else {
      unlockBox?.classList.add('hidden');
      unlockBtn?.classList.add('hidden');
    }

    const rewardBtn = document.getElementById('btn-reward-coins');
    if (rewardBtn) {
      if (this.progression.isRewardedAdAvailable() && !this.session._rewardClaimedThisRun) {
        rewardBtn.classList.remove('hidden');
        rewardBtn.disabled = false;
        rewardBtn.textContent = '🎬 +250 BONUS COINS';
        rewardBtn.onclick = async () => {
          if (this.session._rewardClaimedThisRun || PokiWrapper.adRunning) return;
          rewardBtn.disabled = true;
          const ok = await this.progression.runRewardedBreak(
            () => {
              this.sound.stopAll();
              this.adMuted = true;
              this._syncEffectiveMute();
            },
            () => {
              this.adMuted = false;
              this._syncEffectiveMute();
            }
          );
          if (ok) {
            this.session._rewardClaimedThisRun = true;
            const updatedBal = this.progression.addCoins(250);
            this.sound.playCoin(true);
            this.progression.notifyHappyTime();
            const elBalNow = document.getElementById('stat-new-bal');
            if (elBalNow) elBalNow.textContent = updatedBal.toLocaleString();
            rewardBtn.textContent = '✓ +250 COINS ADDED!';
          } else {
            rewardBtn.disabled = false;
          }
        };
      } else {
        rewardBtn.classList.add('hidden');
      }
    }

    document.getElementById('btn-resume').classList.add('hidden');
    document.getElementById('modal-overlay').classList.remove('hidden');
  }

  _getPlayerInput(dt) {
    const rawThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touchInput.gas ? 1 : 0;
    const rawBrake = this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touchInput.brake ? 1 : 0;
    const rawLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touchInput.left ? 1 : 0;
    const rawRight = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touchInput.right ? 1 : 0;
    const handbrake = this.keys.has('Space') || this.touchInput.drift;
    const nitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('KeyB');

    const targetSteer = rawLeft - rawRight; // +1 = left (+X)
    // Frame-rate-independent exponential smoothing with faster self-centering on release
    const steerRate = targetSteer === 0 ? 14.0 : 6.8;
    this.steerSmoothed += (targetSteer - this.steerSmoothed) * (1 - Math.exp(-steerRate * dt));
    this.throttleSmoothed += (rawThrottle - this.throttleSmoothed) * (1 - Math.exp(-12.0 * dt));
    this.brakeSmoothed += (rawBrake - this.brakeSmoothed) * (1 - Math.exp(-14.0 * dt));

    return {
      throttle: this.throttleSmoothed,
      brake: this.brakeSmoothed,
      steer: this.steerSmoothed,
      handbrake,
      nitro,
    };
  }

  _syncCarVisuals(physics, model, dt) {
    const bp = physics.chassisBody.position;
    const bq = physics.chassisBody.quaternion;
    model.root.position.set(bp.x, bp.y, bp.z);
    model.root.quaternion.set(bq.x, bq.y, bq.z, bq.w);

    // Smooth visual suspension squat/dive (pitch) and cornering body roll
    const targetPitch = Math.max(-0.055, Math.min(0.055, -physics.gForceLon * 0.032));
    const targetRoll = Math.max(-0.075, Math.min(0.075, physics.gForceLat * 0.042));
    const tiltLerp = 1 - Math.exp(-10 * (dt || 0.016));
    model.bodyGroup.rotation.x += (targetPitch - model.bodyGroup.rotation.x) * tiltLerp;
    model.bodyGroup.rotation.z += (targetRoll - model.bodyGroup.rotation.z) * tiltLerp;

    for (let i = 0; i < 4; i++) {
      physics.vehicle.updateWheelTransform(i);
      const wt = physics.vehicle.wheelInfos[i].worldTransform;
      const wm = model.wheelMeshes[i];
      wm.position.set(wt.position.x, wt.position.y, wt.position.z);
      wm.quaternion.set(wt.quaternion.x, wt.quaternion.y, wt.quaternion.z, wt.quaternion.w);
    }

    model.updateLights(physics.brake > 0.1 || physics.handbrake);
  }

  _updateEffectsAndDrift(dt) {
    const p = this.playerPhysics;
    if (p.lastImpactForce > 3.5) {
      this.sound.playImpact(p.lastImpactForce);
    }

    if (p.speedKmh > this.session.topSpeedKmh) {
      this.session.topSpeedKmh = p.speedKmh;
    }

    // Tire smoke / desert sand dust / skid marks (Object-Pooled Emitter)
    const fwdWorld = p.chassisBody.vectorToWorldFrame({ x: 0, y: 0, z: 1, set() {} });
    const carYaw = Math.atan2(fwdWorld.x, fwdWorld.z);
    const slipAngle = p.speedMs > 4 ? Math.abs(Math.atan2(p.lateralSpeedMs, Math.abs(p.forwardSpeedMs) + 1)) : 0;
    const isDriftingNow = p.speedKmh > 22 && (slipAngle > 0.15 || Math.max(p.wheelSlip[2], p.wheelSlip[3]) > 0.26);

    for (let i = 0; i < 4; i++) {
      const w = p.vehicle.wheelInfos[i];
      if (!w.isInContact) continue;
      const slip = p.wheelSlip[i];
      const surf = p.wheelSurface[i];
      const wp = w.worldTransform.position;
      const groundPos = new THREE.Vector3(wp.x, wp.y - p.spec.wheelRadius + 0.05, wp.z);
      const isRear = i >= 2;
      const isSandDunes = surf === 'sand' || surf === 'grass';
      const isLooseTrack = surf === 'dirt' || surf === 'gravel';

      // Heavier volumetric sand dust on outer sand dunes; warm dust trails behind rear tires when drifting/driving
      if ((isSandDunes || isLooseTrack) && (p.speedKmh > 12 || (isRear && isDriftingNow) || p.throttle > 0.25)) {
        const prob = isSandDunes ? (isRear ? 0.98 : 0.68) : isRear && isDriftingNow ? 0.96 : isRear ? 0.65 : 0.22;
        if (Math.random() < prob) {
          const dustSize = isSandDunes ? (isRear ? 1.65 : 1.15) : isRear && isDriftingNow ? 1.45 : 0.95;
          const dustGrow = isSandDunes ? 3.8 : 3.0;
          const backVel = new THREE.Vector3(
            -fwdWorld.x * 2.8 + (Math.random() - 0.5) * 2.8,
            1.4 + Math.random() * 1.7,
            -fwdWorld.z * 2.8 + (Math.random() - 0.5) * 2.8
          );
          this.renderer.spawnParticle(groundPos, backVel, isSandDunes ? 0xdba970 : 0xd4a36a, dustSize, 0.95, dustGrow);
        }
        if (isRear && (isDriftingNow || isSandDunes)) {
          this.renderer.addSkidMark(groundPos, carYaw, 0, isSandDunes ? 0.24 : 0.34);
        }
      } else if (surf === 'wet' && p.speedKmh > 45 && Math.random() < 0.35) {
        this.renderer.spawnParticle(
          groundPos,
          new THREE.Vector3((Math.random() - 0.5) * 1.2, 1.1, (Math.random() - 0.5) * 1.2),
          0x94a3b8,
          0.6,
          0.35,
          1.4
        );
      } else if ((slip > 0.35 || (isRear && isDriftingNow)) && p.speedMs > 4) {
        if (Math.random() < (isRear ? 0.85 : 0.45)) {
          this.renderer.spawnParticle(
            groundPos,
            new THREE.Vector3(-fwdWorld.x * 1.2 + (Math.random() - 0.5) * 1.1, 0.9 + Math.random() * 0.8, -fwdWorld.z * 1.2 + (Math.random() - 0.5) * 1.1),
            isRear && this.session.level.surface === 'gravel' ? 0xd4a36a : 0xe2e8f0,
            isRear ? 1.05 : 0.75,
            0.8,
            2.4
          );
        }
        this.renderer.addSkidMark(groundPos, carYaw, 0, Math.min(0.65, Math.max(0.35, slip * 0.6)));
      }
    }

    // Drift scoring & Nitro recharge
    if (p.speedKmh > 35 && slipAngle > 0.22 && p.wheelGrounded.some(Boolean)) {
      this.session.driftIdleTimer = 0;
      const pts = p.speedKmh * slipAngle * 1.6 * dt;
      this.session.activeDrift += pts * this.session.driftMult;
      this.session.driftMult = Math.min(4.0, this.session.driftMult + dt * 0.32);
      if (!p.nitroActive) p.nitroEnergy = Math.min(1, p.nitroEnergy + dt * 0.14);
    } else if (this.session.activeDrift > 0) {
      this.session.driftIdleTimer += dt;
      if (this.session.driftIdleTimer > 1.35) {
        if (this.session.activeDrift > 30) {
          this.session.totalDriftScore += Math.round(this.session.activeDrift);
        }
        this.session.activeDrift = 0;
        this.session.driftMult = 1.0;
      }
    }

    // Nitro Boost exhaust flames/sparks & Track Coin collection
    if (p.nitroActive) {
      const bp = p.chassisBody.position;
      const exhaustPos = new THREE.Vector3(bp.x - fwdWorld.x * 2.1, bp.y + 0.18, bp.z - fwdWorld.z * 2.1);
      const flameVel = new THREE.Vector3(-fwdWorld.x * 11, 0.3 + Math.random() * 0.4, -fwdWorld.z * 11);
      this.renderer.spawnParticle(exhaustPos, flameVel, Math.random() > 0.4 ? 0x22eaff : 0xffaa2b, 0.9, 0.28, 1.4);
    }

    if (this.trackData?.coins) {
      const bp = p.chassisBody.position;
      for (const coin of this.trackData.coins) {
        if (coin.collecting) {
          coin.collectTimer -= dt;
          const prog = Math.max(0, Math.min(1, 1 - coin.collectTimer / 0.28));
          coin.mesh.position.y += dt * 7.8;
          if (coin.body) coin.body.rotation.y += dt * 24.0;
          if (coin.orbitPivot) coin.orbitPivot.rotation.y += dt * 16.0;
          const popScale = prog < 0.35 ? 1 + prog * 1.45 : Math.max(0.01, (1 - prog) * 1.9);
          coin.mesh.scale.setScalar(popScale);
          if (coin.halo) coin.halo.scale.setScalar(1.0 + prog * 1.35);
          if (coin.collectTimer <= 0) {
            coin.collecting = false;
            coin.collected = true;
            coin.pulling = false;
            coin.respawnTimer = 14.0;
            coin.mesh.visible = false;
            coin.mesh.scale.setScalar(1);
          }
          continue;
        }
        if (coin.collected) {
          if (this.session.level.type === 'circuit') {
            coin.respawnTimer -= dt;
            if (coin.respawnTimer <= 0) {
              coin.collected = false;
              coin.collecting = false;
              coin.pulling = false;
              coin.mesh.position.set(coin.pos.x, coin.baseY, coin.pos.z);
              coin.mesh.scale.setScalar(1);
              coin.mesh.visible = true;
            }
          }
          continue;
        }
        const mx = coin.mesh.position.x;
        const my = coin.mesh.position.y;
        const mz = coin.mesh.position.z;
        const dx = bp.x - mx;
        const dy = bp.y + 0.55 - my;
        const dz = bp.z - mz;
        const distSq = dx * dx + dy * dy + dz * dz;

        // Close-range tactile snap (~2.9m) only when actively driving, avoiding cross-lane pickup
        if (p.speedKmh > 6 && distSq < 8.4 && distSq > 4.2) {
          coin.pulling = true;
          const pull = Math.min(1, 13.0 * dt);
          coin.mesh.position.x += dx * pull;
          coin.mesh.position.y += dy * pull;
          coin.mesh.position.z += dz * pull;
        } else if (coin.pulling && distSq >= 8.4) {
          coin.pulling = false;
          coin.mesh.position.set(coin.pos.x, coin.baseY, coin.pos.z);
        }

        if (distSq < 4.2) {
          coin.collecting = true;
          coin.collectTimer = 0.28;
          coin.pulling = false;
          this.session.raceCoins += coin.value;
          p.nitroEnergy = Math.min(1, p.nitroEnergy + (coin.value >= 40 ? 0.16 : 0.09));
          this.sound.playCoin(coin.value >= 40);
          this.hud.showToast(`+${coin.value} COINS`, 1.0);

          const sparkCol = coin.isBonus ? 0x22eaff : 0xfbbf24;
          const burstOrigin = this._tmpDesiredPos.set(mx, my, mz);
          for (let k = 0; k < 12; k++) {
            const ang = (k / 12) * Math.PI * 2;
            const sparkVel = this._tmpDesiredLook.set(
              Math.cos(ang) * (2.8 + Math.random() * 2.8),
              4.6 + Math.random() * 4.0,
              Math.sin(ang) * (2.8 + Math.random() * 2.8)
            );
            this.renderer.spawnParticle(
              burstOrigin,
              sparkVel,
              k % 2 === 0 ? sparkCol : 0xffffff,
              0.26 + Math.random() * 0.14,
              0.52 + Math.random() * 0.26,
              0.1,
              { gravity: -6.0, opacity: 0.96, drag: 0.96, curlAmp: 2.6, map: this.renderer.confettiTexture }
            );
          }
        }
      }
    }
  }

  _updateRaceProgress() {
    const samples = this.trackData.samples;
    const n = samples.length;
    const cp = this.playerPhysics.chassisBody.position;
    const carPos = new THREE.Vector3(cp.x, cp.y, cp.z);

    // Nearest track sample (local search first, fallback global)
    let bestIdx = this.session.nearestIdx;
    let bestD2 = Infinity;
    for (let offset = -18; offset <= 24; offset++) {
      let idx = this.session.nearestIdx + offset;
      if (this.trackData.isClosed) idx = ((idx % n) + n) % n;
      else idx = Math.max(0, Math.min(n - 1, idx));
      const d2 = carPos.distanceToSquared(samples[idx].pos);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = idx;
      }
    }
    if (bestD2 > 1800) {
      for (let i = 0; i < n; i++) {
        const d2 = carPos.distanceToSquared(samples[i].pos);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }
    this.session.nearestIdx = bestIdx;
    this.session.progressPct = (bestIdx / (n - 1)) * 100;

    // Wrong way check
    const fwd = this.playerPhysics.chassisBody.vectorToWorldFrame({ x: 0, y: 0, z: 1, set() {} });
    const dot = fwd.x * samples[bestIdx].tan.x + fwd.z * samples[bestIdx].tan.z;
    document.getElementById('wrong-way').classList.toggle('hidden', dot > -0.35 || this.playerPhysics.speedKmh < 12);

    // Checkpoint progression
    if (this.session.mode !== 'free') {
      const cps = this.trackData.checkpoints;
      const targetCp = cps[this.session.nextCheckpoint];
      if (targetCp && carPos.distanceTo(targetCp.pos) < targetCp.radius) {
        if (this.session.nextCheckpoint === cps.length - 1 && !this.trackData.isClosed) {
          // Point-to-point stage finished!
          this._finishSession();
          return;
        }
        this.session.nextCheckpoint = (this.session.nextCheckpoint + 1) % cps.length;
        if (this.session.nextCheckpoint === 1 && this.trackData.isClosed) {
          // Crossed Finish Line after full lap!
          const lapTime = this.session.elapsed - this.session.lapStart;
          if (lapTime > 8) {
            this.session.lapStart = this.session.elapsed;
            this.hud.showToast(`LAP ${this.session.lap} COMPLETE: ${formatTime(lapTime)}`, 2.8);
            if (this.session.lap >= this.session.level.laps) {
              this._finishSession();
              return;
            }
            this.session.lap++;
          }
        }
      }
    }

    // Position vs All Rivals (AI Bots + Remote Humans) & Clean Overtake Reward
    if (this.session.overtakeCooldown > 0) this.session.overtakeCooldown -= 0.016;
    const allRivals = [...this.aiDrivers, ...this.remoteRacers.values()];
    if (allRivals.length > 0) {
      const playerProg = (this.session.lap - 1) * n + bestIdx;
      let pos = 1;
      for (const rv of allRivals) {
        if (rv.totalProgress > playerProg) pos++;
      }
      if (this.session.elapsed > 2.2 && pos < this.session.prevPos && this.session.overtakeCooldown <= 0) {
        this.session.raceCoins += 25;
        this.session.overtakeCooldown = 1.6;
        if (this.playerPhysics) {
          this.playerPhysics.nitroEnergy = Math.min(1, this.playerPhysics.nitroEnergy + 0.18);
        }
        this.sound.playCoin(false);
        this.hud.showToast(`OVERTAKE P${pos}! +25 COINS`, 1.4);
      }
      this.session.prevPos = pos;
      this.session.position = pos;
    }
  }

  _updateCamera(dt) {
    const cam = this.renderer.camera;
    const p = this.playerPhysics;
    if (!p) return;
    const mode = CAMERA_MODES[this.cameraModeIdx];
    const bp = p.chassisBody.position;
    const carPos = this._tmpCamCarPos.set(bp.x, bp.y, bp.z);
    const quat = this._tmpCamQuat.set(
      p.chassisBody.quaternion.x,
      p.chassisBody.quaternion.y,
      p.chassisBody.quaternion.z,
      p.chassisBody.quaternion.w
    );

    const fwd = this._tmpCamFwd.set(0, 0, 1).applyQuaternion(quat);
    const up = this._tmpCamUp.set(0, 1, 0).applyQuaternion(quat);

    // Sweeping low-angle hero celebration orbit when finishing / viewing finish results
    if (this.state === 'finishing' || this.state === 'finished') {
      const targetFov = 56;
      if (Math.abs(cam.fov - targetFov) > 0.1) {
        cam.fov += (targetFov - cam.fov) * Math.min(1, 3.8 * dt);
        cam.updateProjectionMatrix();
      }
      const orbitSpeed = this.state === 'finishing' ? 0.85 : 0.24;
      this.finishOrbitAngle = (this.finishOrbitAngle || 0) + orbitSpeed * dt;
      const radius = this.state === 'finishing' ? 6.6 : 6.1;
      this._tmpDesiredPos.set(
        carPos.x + Math.sin(this.finishOrbitAngle) * radius,
        carPos.y + 1.85,
        carPos.z + Math.cos(this.finishOrbitAngle) * radius
      );
      this._tmpDesiredLook.set(carPos.x, carPos.y + 0.65, carPos.z);
      const smooth = 1 - Math.exp(-4.8 * dt);
      this.camCurrentPos.lerp(this._tmpDesiredPos, smooth);
      this.camCurrentLook.lerp(this._tmpDesiredLook, smooth);
      cam.position.copy(this.camCurrentPos);
      cam.lookAt(this.camCurrentLook);
      return;
    }

    // Dynamic FOV sense of speed (60° -> 80°, +6° Nitro surge)
    const speedFov = 60 + Math.min(20, (p.speedKmh / 290) * 20) + (p.nitroActive ? 6 : 0);
    if (Math.abs(cam.fov - speedFov) > 0.1) {
      cam.fov += (speedFov - cam.fov) * Math.min(1, 5 * dt);
      cam.updateProjectionMatrix();
    }

    // Subtle off-road / high-speed gravel camera shake
    const offroadFactor = p.isOffroad ? 1.0 : (p.currentSurface === 'gravel' || p.currentSurface === 'dirt') ? 0.42 : 0.0;
    const shakeAmp = offroadFactor * Math.min(1, p.speedKmh / 95) * 0.085;
    const tNow = performance.now() * 0.025;
    const shakeX = shakeAmp > 0 ? Math.sin(tNow * 1.7) * shakeAmp : 0;
    const shakeY = shakeAmp > 0 ? Math.cos(tNow * 2.3) * shakeAmp * 0.8 : 0;

    if (mode === 'HOOD') {
      this._tmpCamLocal.set(0, p.spec.chassisYOffset + 0.72, p.spec.dimensions.length * 0.22).applyQuaternion(quat);
      cam.position.copy(carPos).add(this._tmpCamLocal);
      cam.position.x += shakeX * 0.5;
      cam.position.y += shakeY * 0.5;
      this._tmpDesiredLook.copy(cam.position).addScaledVector(fwd, 25).addScaledVector(up, -0.5);
      cam.lookAt(this._tmpDesiredLook);
      return;
    }

    if (mode === 'BUMPER') {
      this._tmpCamLocal.set(0, p.spec.chassisYOffset + 0.12, p.spec.dimensions.length * 0.49).applyQuaternion(quat);
      cam.position.copy(carPos).add(this._tmpCamLocal);
      cam.position.x += shakeX * 0.6;
      cam.position.y += shakeY * 0.6;
      this._tmpDesiredLook.copy(cam.position).addScaledVector(fwd, 25);
      cam.lookAt(this._tmpDesiredLook);
      return;
    }

    // CHASE / FAR CHASE
    const dist = mode === 'FAR CHASE' ? 9.2 : 6.4;
    const height = mode === 'FAR CHASE' ? 3.2 : 2.35;
    const flatFwd = this._tmpFlatFwd.set(fwd.x, fwd.y * 0.25, fwd.z).normalize();
    this._tmpDesiredPos
      .copy(carPos)
      .addScaledVector(flatFwd, -dist);
    this._tmpDesiredPos.y += height;
    this._tmpDesiredPos.y = Math.max(carPos.y + 0.85, this._tmpDesiredPos.y);

    this._tmpDesiredLook.copy(carPos).addScaledVector(flatFwd, 9);
    this._tmpDesiredLook.y += 0.9;
    const smooth = 1 - Math.exp(-9.5 * dt);
    this.camCurrentPos.lerp(this._tmpDesiredPos, smooth);
    this.camCurrentLook.lerp(this._tmpDesiredLook, smooth);

    cam.position.copy(this.camCurrentPos);
    cam.position.x += shakeX;
    cam.position.y += shakeY;
    cam.lookAt(this.camCurrentLook.x + shakeX * 0.5, this.camCurrentLook.y + shakeY * 0.5, this.camCurrentLook.z);
  }

  _loop(now) {
    requestAnimationFrame((t) => this._loop(t));
    const rawDt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.state === 'menu') {
      const carOrigin = this._menuCarOrigin;
      const tSec = now * 0.001;
      for (const mp of this.menuAnimatedProps) {
        if (mp.type === 'rotor') mp.obj.rotation.z += mp.speed * rawDt;
        else if (mp.type === 'coin') {
          mp.obj.rotation.y += rawDt * 2.9;
          mp.obj.rotation.z = Math.sin(tSec * 2.2 + mp.phase) * 0.12;
          mp.obj.position.y = mp.baseY + Math.sin(tSec * 2.7 + mp.phase) * 0.16;
          if (mp.halo) {
            mp.halo.rotation.z -= rawDt * 2.2;
            mp.halo.scale.setScalar(0.94 + Math.sin(tSec * 3.4 + mp.phase) * 0.08);
          }
        } else if (mp.type === 'wave') {
          mp.obj.position.y = mp.baseY + Math.sin(tSec * 1.2) * 0.18;
        } else if (mp.type === 'pulse') {
          mp.mat.emissiveIntensity = mp.base + Math.sin(tSec * mp.speed) * mp.amp;
        } else if (mp.type === 'beacon') {
          mp.mat.emissiveIntensity = 0.35 + (Math.sin(tSec * 4.5) > 0.2 ? 1.55 : 0);
        }
      }
      if (this.orbitControls && this.orbitControls.enabled) {
        this.orbitControls.update();
      }
      this.renderer.updateSunTarget(carOrigin);
      this.renderer.updateEffects(rawDt, carOrigin);
      this.renderer.render();
      return;
    }

    if (this.state === 'paused') {
      this.renderer.render();
      return;
    }

    if (this.state === 'finished') {
      if (this.playerPhysics) {
        const bp = this.playerPhysics.chassisBody.position;
        this._tmpFocusVec.set(bp.x, bp.y, bp.z);
        this.renderer.updateEffects(rawDt, this._tmpFocusVec);
      }
      this._updateCamera(rawDt);
      this.renderer.render();
      return;
    }

    // Countdown handling
    if (this.state === 'countdown') {
      this.session.countdownTimer -= rawDt;
      const ceil = Math.ceil(this.session.countdownTimer);
      const banner = document.getElementById('countdown-banner');
      if (ceil >= 1) {
        banner.textContent = String(ceil);
        if (ceil < this.session.lastBeepSec) {
          this.session.lastBeepSec = ceil;
          this.sound.playBeep(false);
        }
      } else {
        banner.textContent = 'GO!';
        this.sound.playBeep(true);
        this.state = 'driving';
        this.progression.notifyGameplayStart();
        setTimeout(() => banner.classList.add('hidden'), 650);
      }
    }

    // Fixed-timestep physics simulation (90 Hz mobile / 120 Hz desktop for stable suspension without audio stutter)
    const fixedDt = this.isTouchDevice ? 1 / 90 : 1 / 120;
    const maxSubSteps = this.isTouchDevice ? 3 : 6;
    const isFinishing = this.state === 'finishing';
    const ft = isFinishing ? this.session.finishTimer || 0 : 0;
    const simScale = isFinishing
      ? ft < 0.9
        ? 0.56
        : 0.56 + 0.30 * Math.min(1, (ft - 0.9) / 1.4)
      : 1.0;
    this.physicsAccum += rawDt * simScale;
    let steps = 0;
    const otherCarsForAI =
      this.aiDrivers.length > 0 && this.playerPhysics
        ? [
            { physics: this.playerPhysics, pos: this.playerPhysics.chassisBody.position },
            ...this.aiDrivers.map((ai) => ({ physics: ai.physics, pos: ai.physics.chassisBody.position })),
          ]
        : null;

    while (this.physicsAccum >= fixedDt && steps < maxSubSteps) {
      if (this.state === 'driving') {
        const input = this._getPlayerInput(fixedDt);
        this.playerPhysics.update(fixedDt, input);
        const n = this.trackData ? this.trackData.samples.length : 100;
        let progLap = this.session.lap;
        if (this.trackData?.isClosed) {
          if (this.session.nextCheckpoint === 1 && this.session.nearestIdx > n * 0.78) progLap -= 1;
          else if (this.session.nextCheckpoint === 0 && this.session.nearestIdx < n * 0.22) progLap += 1;
        }
        let subIdx = 0;
        if (this.trackData) {
          const sP = this.trackData.samples[this.session.nearestIdx];
          const cp = this.playerPhysics.chassisBody.position;
          const mps = this.trackData.totalLength / Math.max(1, n - 1);
          subIdx = Math.max(-0.5, Math.min(0.5, ((cp.x - sP.pos.x) * sP.tan.x + (cp.z - sP.pos.z) * sP.tan.z) / mps));
        }
        const playerProgress = (progLap - 1) * n + this.session.nearestIdx + subIdx;

        for (const ai of this.aiDrivers) ai.update(fixedDt, playerProgress, otherCarsForAI);
      } else if (isFinishing) {
        // Gentle coast & smooth slowdown through the finish arch while AI finishes cleanly
        this.playerPhysics.update(fixedDt, {
          throttle: 0,
          brake: ft > 0.75 ? 0.36 : 0.08,
          steer: 0,
          handbrake: false,
        });
        for (const ai of this.aiDrivers) {
          ai.update(fixedDt, null, [{ physics: this.playerPhysics, pos: this.playerPhysics.chassisBody.position }]);
        }
      } else {
        // Countdown revving in 1st gear on grid without moving or reversing
        const revThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touchInput.gas ? 1 : 0;
        this.playerPhysics.update(fixedDt, { throttle: revThrottle, brake: 0, steer: 0, handbrake: true, holdGrid: true });
        for (const ai of this.aiDrivers) {
          ai.physics.update(fixedDt, { throttle: 0.92, brake: 0, steer: 0, handbrake: true, holdGrid: true });
        }
      }
      this.world.step(fixedDt);
      this.physicsAccum -= fixedDt;
      steps++;
    }

    if (this.state === 'driving') {
      this.session.elapsed += rawDt;
      this._updateEffectsAndDrift(rawDt);
      this._updateRaceProgress();
    } else if (isFinishing) {
      this.session.finishTimer += rawDt;
      if (!this.session.finishBurst2Done && this.session.finishTimer >= 0.65 && this.playerPhysics) {
        this.session.finishBurst2Done = true;
        const bp = this.playerPhysics.chassisBody.position;
        const q = this.playerPhysics.chassisBody.quaternion;
        const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
        this.renderer.spawnFinishCelebration(
          new THREE.Vector3(bp.x, bp.y, bp.z),
          fwd,
          Boolean(this.session.finishSummary?.isVictoryHero)
        );
      }
      if (this.session.finishTimer >= 2.65) {
        this._showFinishModal();
      }
    }

    // Sync Visual Meshes (with smooth suspension pitch & body roll)
    this._syncCarVisuals(this.playerPhysics, this.playerModel, rawDt);
    for (const ai of this.aiDrivers) {
      this._syncCarVisuals(ai.physics, ai.model, rawDt);
    }
    for (const rr of this.remoteRacers.values()) {
      rr.update(rawDt);
    }

    // Broadcast live state in Online Multiplayer (~22Hz player, ~16Hz host bots)
    if (this.mpSession?.active && !this.mpSession.isOfflineBackfill && this.playerPhysics) {
      const bp = this.playerPhysics.chassisBody.position;
      const bq = this.playerPhysics.chassisBody.quaternion;
      const bv = this.playerPhysics.chassisBody.velocity;
      const nSamples = this.trackData ? this.trackData.samples.length : 100;
      const progNow = (this.session.lap - 1) * nSamples + this.session.nearestIdx;
      this.mp.sendState({
        x: Number(bp.x.toFixed(2)),
        y: Number(bp.y.toFixed(2)),
        z: Number(bp.z.toFixed(2)),
        qx: Number(bq.x.toFixed(3)),
        qy: Number(bq.y.toFixed(3)),
        qz: Number(bq.z.toFixed(3)),
        qw: Number(bq.w.toFixed(3)),
        vx: Number(bv.x.toFixed(1)),
        vy: Number(bv.y.toFixed(1)),
        vz: Number(bv.z.toFixed(1)),
        steer: Number(this.playerPhysics.steeringAngle.toFixed(2)),
        brake: this.playerPhysics.brake > 0.1 || this.playerPhysics.handbrake,
        nitro: Boolean(this.playerPhysics.nitroActive),
        prog: Number(progNow.toFixed(2)),
        finished: this.state === 'finishing' || this.state === 'finished',
      });

      if (this.mpSession.isHost && this.aiDrivers.length > 0) {
        this.mp.sendBotsState(
          this.aiDrivers.map((ai, i) => {
            const ap = ai.physics.chassisBody.position;
            const aq = ai.physics.chassisBody.quaternion;
            const av = ai.physics.chassisBody.velocity;
            return {
              i,
              x: Number(ap.x.toFixed(2)),
              y: Number(ap.y.toFixed(2)),
              z: Number(ap.z.toFixed(2)),
              qx: Number(aq.x.toFixed(3)),
              qy: Number(aq.y.toFixed(3)),
              qz: Number(aq.z.toFixed(3)),
              qw: Number(aq.w.toFixed(3)),
              vx: Number(av.x.toFixed(1)),
              vy: Number(av.y.toFixed(1)),
              vz: Number(av.z.toFixed(1)),
              steer: Number(ai.physics.steeringAngle.toFixed(2)),
              prog: Number(ai.totalProgress.toFixed(2)),
            };
          })
        );
      }
    }

    // Animate Track Props (e.g. wind turbines) & Spinning Track Coins
    if (this.trackData && this.trackData.animatedProps) {
      for (const ap of this.trackData.animatedProps) {
        if (ap.type === 'rotor') ap.obj.rotation.x += ap.speed * rawDt;
      }
    }
    if (this.trackData && this.trackData.coins) {
      const tBob = now * 0.0036;
      for (const c of this.trackData.coins) {
        if (c.collected || c.collecting) continue;
        if (c.body) {
          c.body.rotation.y += rawDt * 3.8;
          c.body.rotation.z = Math.sin(tBob + c.phase) * 0.16;
        } else {
          c.mesh.rotation.y += rawDt * 3.8;
          c.mesh.rotation.z = Math.sin(tBob + c.phase) * 0.16;
        }
        if (c.orbitPivot) {
          c.orbitPivot.rotation.y += rawDt * 2.7;
          c.orbitPivot.rotation.z = 0.25 + Math.sin(tBob * 0.8 + c.phase) * 0.22;
        }
        if (!c.pulling) c.mesh.position.y = c.baseY + Math.sin(tBob + c.phase) * 0.24;
        if (c.halo) {
          c.halo.rotation.z -= rawDt * 2.8;
          c.halo.scale.setScalar(0.92 + Math.sin(tBob * 1.8 + c.phase) * 0.12);
        }
      }
    }

    const pPos = this.playerPhysics.chassisBody.position;
    this._tmpFocusVec.set(pPos.x, pPos.y, pPos.z);
    this.renderer.updateSunTarget(this._tmpFocusVec);
    this.renderer.updateEffects(rawDt, this._tmpFocusVec);

    this._updateCamera(rawDt);
    if (!isFinishing) {
      this.sound.update(this.playerPhysics);
      this.hud.update(rawDt, {
        physics: this.playerPhysics,
        session: this.session,
        aiDrivers: [...this.aiDrivers, ...this.remoteRacers.values()],
      });
    }

    this.renderer.render();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new ApexDriveApp();
});
