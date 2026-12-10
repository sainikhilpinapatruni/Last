// Dual-Portal SDK Wrapper supporting CrazyGames HTML5 SDK v3 and Poki Web SDK v2
// Automatically uses the active portal SDK (and falls back cleanly in offline/adblock environments).

function withTimeout(promise, ms = 5000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('SDK init timeout')), ms)),
  ]);
}

class PortalSDKWrapperImpl {
  constructor() {
    this.initialized = false;
    this.platform = 'none'; // 'crazygames' | 'poki' | 'none'
    this.sdkAvailable = false;
    this.adBlocked = false;
    this.loadingStartedSent = false;
    this.loadingFinishedSent = false;
    this.gameplayActive = false;
    this.hasPlayedRound = false;
    this.adRunning = false;
    this.platformMuted = false;
    this._muteListeners = new Set();
    this._cgSettingsListenerBound = false;
    this._initPromise = null;
  }

  onPlatformMuteChange(cb) {
    if (typeof cb === 'function') {
      this._muteListeners.add(cb);
      cb(this.platformMuted);
    }
    return () => this._muteListeners.delete(cb);
  }

  _setPlatformMuted(muted) {
    const next = Boolean(muted);
    this.platformMuted = next;
    for (const cb of this._muteListeners) {
      try {
        cb(next);
      } catch {
        // ignore listener error
      }
    }
  }

  async _initCrazyGames() {
    const cg = window.CrazyGames?.SDK;
    if (!cg || typeof cg.init !== 'function') return false;
    try {
      await withTimeout(cg.init(), 5500);
      const env = cg.environment;
      if (env === 'disabled') return false;

      this.platform = 'crazygames';
      this.sdkAvailable = true;
      this.initialized = true;
      this.adBlocked = false;

      // Required: signal loading start & check platform muteAudio setting immediately after init()
      this._safeCall(() => {
        if (!this.loadingStartedSent) {
          this.loadingStartedSent = true;
          cg.game?.loadingStart?.();
        }
      });

      this._syncCrazyGamesSettings();
      if (!this._cgSettingsListenerBound && typeof cg.game?.addSettingsChangeListener === 'function') {
        this._cgSettingsListenerBound = true;
        cg.game.addSettingsChangeListener((newSettings) => {
          if (newSettings && typeof newSettings.muteAudio !== 'undefined') {
            this._setPlatformMuted(Boolean(newSettings.muteAudio));
          } else {
            this._syncCrazyGamesSettings();
          }
        });
      }

      // Non-blocking adblock check
      if (typeof cg.ad?.hasAdblock === 'function') {
        cg.ad
          .hasAdblock()
          .then((blocked) => {
            this.adBlocked = Boolean(blocked);
          })
          .catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  _syncCrazyGamesSettings() {
    const cg = window.CrazyGames?.SDK;
    if (!cg?.game?.settings) return;
    this._setPlatformMuted(Boolean(cg.game.settings.muteAudio));
  }

  async _initPoki() {
    const poki = window.PokiSDK;
    if (!poki || typeof poki.init !== 'function') return false;
    try {
      await withTimeout(poki.init(), 5500);
      this.platform = 'poki';
      this.sdkAvailable = true;
      this.initialized = true;
      this.adBlocked = false;
      return true;
    } catch {
      this.platform = 'poki';
      this.sdkAvailable = true;
      this.initialized = true;
      this.adBlocked = true;
      return false;
    }
  }

  _safeCall(fn) {
    try {
      fn();
    } catch {
      // ignore offline/disabled SDK calls
    }
  }

  init() {
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      // URL flag fallback (useful when previewing locally with ?muteAudio=true)
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('muteAudio') === 'true') {
          this._setPlatformMuted(true);
        }
      } catch {
        // ignore URL parse issues
      }

      const host = (window.location?.hostname || '').toLowerCase();
      const preferPoki = host.includes('poki') && Boolean(window.PokiSDK);

      if (preferPoki) {
        const pokiOk = await this._initPoki();
        if (pokiOk) return true;
        const cgOk = await this._initCrazyGames();
        if (cgOk) return true;
      } else {
        const cgOk = await this._initCrazyGames();
        if (cgOk) return true;
        const pokiOk = await this._initPoki();
        if (pokiOk) return true;
      }

      this.initialized = true;
      this.sdkAvailable = false;
      return false;
    })();

    return this._initPromise;
  }

  isAvailable() {
    if (this.platform === 'crazygames') {
      return Boolean(window.CrazyGames?.SDK && window.CrazyGames.SDK.environment !== 'disabled');
    }
    if (this.platform === 'poki') {
      return Boolean(window.PokiSDK && this.sdkAvailable && !this.adBlocked);
    }
    return false;
  }

  hasRewardedAds() {
    if (this.platform === 'crazygames') {
      return Boolean(window.CrazyGames?.SDK && window.CrazyGames.SDK.environment !== 'disabled');
    }
    return this.isAvailable();
  }

  gameLoadingFinished() {
    if (this.loadingFinishedSent) return;
    this.loadingFinishedSent = true;
    this._safeCall(() => {
      if (this.platform === 'crazygames') {
        window.CrazyGames?.SDK?.game?.loadingStop?.();
      } else if (this.platform === 'poki') {
        window.PokiSDK?.gameLoadingFinished?.();
      }
    });
  }

  gameplayStart() {
    if (this.gameplayActive || this.adRunning) return;
    this.gameplayActive = true;
    this.hasPlayedRound = true;
    this._safeCall(() => {
      if (this.platform === 'crazygames') {
        window.CrazyGames?.SDK?.game?.gameplayStart?.();
      } else if (this.platform === 'poki') {
        window.PokiSDK?.gameplayStart?.();
      }
    });
  }

  gameplayStop() {
    if (!this.gameplayActive) return;
    this.gameplayActive = false;
    this._safeCall(() => {
      if (this.platform === 'crazygames') {
        window.CrazyGames?.SDK?.game?.gameplayStop?.();
      } else if (this.platform === 'poki') {
        window.PokiSDK?.gameplayStop?.();
      }
    });
  }

  happyTime() {
    this._safeCall(() => {
      if (this.platform === 'crazygames') {
        window.CrazyGames?.SDK?.game?.happytime?.();
      } else if (this.platform === 'poki') {
        window.PokiSDK?.happyTime?.();
      }
    });
  }

  async _requestCrazyGamesAd(type, onStart, onEnd) {
    const cgAd = window.CrazyGames?.SDK?.ad;
    if (!cgAd || typeof cgAd.requestAd !== 'function') return false;

    this.gameplayStop();
    this.adRunning = true;
    let paused = false;
    const ensurePaused = () => {
      if (paused) return;
      paused = true;
      this._safeCall(() => onStart?.());
    };

    try {
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (rewarded) => {
          if (settled) return;
          settled = true;
          resolve(rewarded);
        };
        try {
          cgAd.requestAd(type, {
            adStarted: () => {
              ensurePaused();
            },
            adFinished: () => {
              finish(true);
            },
            adError: () => {
              finish(false);
            },
          });
        } catch {
          finish(false);
        }
      });
    } finally {
      this.adRunning = false;
      this._syncCrazyGamesSettings();
      if (paused) {
        this._safeCall(() => onEnd?.());
      }
    }
  }

  async commercialBreak(onStart, onEnd) {
    if (this.adRunning) return;

    if (this.platform === 'crazygames') {
      await this._requestCrazyGamesAd('midgame', onStart, onEnd);
      return;
    }

    const sdk = window.PokiSDK;
    if (this.platform !== 'poki' || !sdk || typeof sdk.commercialBreak !== 'function') return;

    this.gameplayStop();
    this.adRunning = true;
    let paused = false;
    const ensurePaused = () => {
      if (paused) return;
      paused = true;
      this._safeCall(() => onStart?.());
    };

    try {
      await sdk.commercialBreak(ensurePaused);
    } catch {
      // proceed gracefully if ad blocked or offline
    } finally {
      this.adRunning = false;
      if (paused) {
        this._safeCall(() => onEnd?.());
      }
    }
  }

  async rewardedBreak(onStart, onEnd) {
    if (this.adRunning) return false;

    if (this.platform === 'crazygames') {
      return this._requestCrazyGamesAd('rewarded', onStart, onEnd);
    }

    const sdk = window.PokiSDK;
    if (this.platform !== 'poki' || !sdk || typeof sdk.rewardedBreak !== 'function') return false;

    this.gameplayStop();
    this.adRunning = true;
    let paused = false;
    const ensurePaused = () => {
      if (paused) return;
      paused = true;
      this._safeCall(() => onStart?.());
    };

    let rewarded = false;
    try {
      rewarded = Boolean(await sdk.rewardedBreak(ensurePaused));
    } catch {
      rewarded = false;
    } finally {
      this.adRunning = false;
      if (paused) {
        this._safeCall(() => onEnd?.());
      }
    }
    return rewarded;
  }
}

export const PokiWrapper = new PortalSDKWrapperImpl();
export const PortalSDK = PokiWrapper;
