import { PokiWrapper } from '../sdk/PokiSDKWrapper.js';

const PROGRESS_KEY = 'apex_drive_3d_progress_v1';

export const CAR_UNLOCK_PRICES = {
  gtr: 0,
  offroad: 950,
  hyper: 2400,
};

export const STAGE_UNLOCK_PRICES = {
  coastal: 0,
  alpine: 350,
  midnight: 700,
  rally: 1100,
  dockyard: 1500,
  autobahn: 2000,
};

export class ProgressionManager {
  constructor() {
    this.data = this._load();
  }

  _load() {
    const defaults = {
      coins: 0,
      unlockedCars: ['gtr'],
      unlockedStages: ['coastal'],
    };
    try {
      const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return defaults;
      const validCars = new Set(Object.keys(CAR_UNLOCK_PRICES));
      const unlockedCars = Array.isArray(raw.unlockedCars)
        ? Array.from(new Set(['gtr', ...raw.unlockedCars.filter((id) => validCars.has(id))]))
        : ['gtr'];
      const unlockedStages = Array.isArray(raw.unlockedStages) ? Array.from(new Set(['coastal', ...raw.unlockedStages])) : ['coastal'];
      const coins = Number.isFinite(raw.coins) && raw.coins >= 0 ? Math.floor(raw.coins) : 0;
      return { coins, unlockedCars, unlockedStages };
    } catch {
      return defaults;
    }
  }

  _save() {
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(this.data));
    } catch {
      // ignore storage quota restrictions
    }
  }

  get coins() {
    return this.data.coins;
  }

  isCarUnlocked(id) {
    return (CAR_UNLOCK_PRICES[id] ?? 0) === 0 || this.data.unlockedCars.includes(id);
  }

  isStageUnlocked(id) {
    return (STAGE_UNLOCK_PRICES[id] ?? 0) === 0 || this.data.unlockedStages.includes(id);
  }

  getCarPrice(id) {
    return CAR_UNLOCK_PRICES[id] ?? 0;
  }

  getStagePrice(id) {
    return STAGE_UNLOCK_PRICES[id] ?? 0;
  }

  addCoins(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return this.data.coins;
    this.data.coins += Math.floor(amount);
    this._save();
    return this.data.coins;
  }

  unlockCar(id) {
    if (this.isCarUnlocked(id)) return true;
    const price = this.getCarPrice(id);
    if (this.data.coins < price) return false;
    this.data.coins -= price;
    this.data.unlockedCars.push(id);
    this._save();
    this.notifyHappyTime();
    return true;
  }

  unlockStage(id) {
    if (this.isStageUnlocked(id)) return true;
    const price = this.getStagePrice(id);
    if (this.data.coins < price) return false;
    this.data.coins -= price;
    this.data.unlockedStages.push(id);
    this._save();
    this.notifyHappyTime();
    return true;
  }

  getNextUnlockTarget(carSpecs, levels) {
    const locked = [];
    for (const c of carSpecs) {
      if (!this.isCarUnlocked(c.id)) {
        locked.push({ type: 'car', id: c.id, name: c.name, price: this.getCarPrice(c.id) });
      }
    }
    for (const l of levels) {
      if (!this.isStageUnlocked(l.id)) {
        locked.push({ type: 'stage', id: l.id, name: l.name, price: this.getStagePrice(l.id) });
      }
    }
    if (locked.length === 0) return null;
    locked.sort((a, b) => a.price - b.price);
    return locked[0];
  }

  initSDK() {
    return PokiWrapper.init();
  }

  getPlatformName() {
    return PokiWrapper.platform;
  }

  onPlatformMuteChange(cb) {
    return PokiWrapper.onPlatformMuteChange(cb);
  }

  isPokiAvailable() {
    return PokiWrapper.isAvailable();
  }

  isRewardedAdAvailable() {
    return PokiWrapper.hasRewardedAds();
  }

  notifyLoadingFinished() {
    PokiWrapper.gameLoadingFinished();
  }

  notifyGameplayStart() {
    PokiWrapper.gameplayStart();
  }

  notifyGameplayStop() {
    PokiWrapper.gameplayStop();
  }

  notifyHappyTime() {
    PokiWrapper.happyTime();
  }

  runCommercialBreak(onPauseAudio, onResumeAudio) {
    return PokiWrapper.commercialBreak(onPauseAudio, onResumeAudio);
  }

  runRewardedBreak(onPauseAudio, onResumeAudio) {
    return PokiWrapper.rewardedBreak(onPauseAudio, onResumeAudio);
  }
}
