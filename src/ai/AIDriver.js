import * as THREE from '../../vendor/three.module.min.js';

export class AIDriver {
  constructor(physics, model, trackData, options = {}) {
    this.physics = physics;
    this.model = model;
    this.track = trackData;
    this.roadWidth = options.roadWidth ?? 14;
    // Constrain lateral lane offset within 64% of inner half road width to stay clear of kerbs/barriers at 350+ km/h
    this.maxInnerOffset = (this.roadWidth * 0.5) * 0.64;
    const rawOffset = options.laneOffset ?? 0;
    this.baseLaneOffset = Math.max(-this.maxInnerOffset, Math.min(this.maxInnerOffset, rawOffset));
    this.laneOffset = this.baseLaneOffset;
    this.avoidTargetOffset = this.baseLaneOffset;
    this.avoidHoldTimer = 0;

    this.paceScale = options.paceScale ?? 1.0;
    this.playerMaxSpeedKmh = options.playerMaxSpeedKmh ?? 260;
    this.launchDelay = options.launchDelay ?? 0.08;
    this.launchTimer = 0;
    this.isCatchingUp = false;

    this.sampleIdx = options.startIdx ?? 0;
    this.totalProgress = this.sampleIdx;
    this.lap = 1;
    this.stuckTimer = 0;

    this._tmpCarPos = new THREE.Vector3();
    this._tmpOtherPos = new THREE.Vector3();
    this._tmpRel = new THREE.Vector3();
    this._tmpTarget = new THREE.Vector3();
  }

  update(dt, playerProgress = null, otherCars = []) {
    // Tiny human-like reaction variation (0.05s-0.15s) right as GO drops, then instant full-throttle launch
    if (this.launchTimer < this.launchDelay) {
      this.launchTimer += dt;
      this.physics.update(dt, { throttle: 1, brake: 0, steer: 0, handbrake: true, holdGrid: true });
      return;
    }

    const samples = this.track.samples;
    const n = samples.length;
    const metersPerSample = this.track.totalLength / Math.max(1, n - 1);
    const pos = this.physics.chassisBody.position;
    const carPos = this._tmpCarPos.set(pos.x, pos.y, pos.z);

    // Advance closest sample index locally (with full scan fallback if knocked far off)
    let bestIdx = this.sampleIdx;
    let bestD2 = Infinity;
    for (let offset = -12; offset <= 28; offset++) {
      let idx = this.sampleIdx + offset;
      if (this.track.isClosed) idx = ((idx % n) + n) % n;
      else idx = Math.max(0, Math.min(n - 1, idx));
      const d2 = carPos.distanceToSquared(samples[idx].pos);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = idx;
      }
    }
    if (bestD2 > 1600) {
      for (let i = 0; i < n; i++) {
        const d2 = carPos.distanceToSquared(samples[i].pos);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }

    // Detect lap wrap
    if (this.track.isClosed && this.sampleIdx > n * 0.78 && bestIdx < n * 0.22) {
      this.lap++;
    }
    this.sampleIdx = bestIdx;

    // Continuous sub-sample progress for smooth meter-accurate rubber-banding
    const sBest = samples[bestIdx];
    this._tmpRel.subVectors(carPos, sBest.pos);
    const subIdx = Math.max(-0.5, Math.min(0.5, this._tmpRel.dot(sBest.tan) / metersPerSample));
    this.totalProgress = (this.lap - 1) * n + bestIdx + subIdx;

    // Lateral avoidance & overtaking: shift lanes left/right around any car directly ahead
    if (this.avoidHoldTimer > 0) this.avoidHoldTimer = Math.max(0, this.avoidHoldTimer - dt);

    let blockerAheadDist = Infinity;
    let blockerLat = 0;
    let blockerLane = 0;
    const currentCarLane = this._tmpRel.dot(sBest.right);

    for (let i = 0; i < otherCars.length; i++) {
      const oc = otherCars[i];
      if (!oc || oc.physics === this.physics) continue;
      const op = oc.pos;
      this._tmpOtherPos.set(op.x, op.y, op.z);
      const rel = this._tmpRel.subVectors(this._tmpOtherPos, carPos);
      const ahead = rel.dot(sBest.tan);
      if (ahead > 1.8 && ahead < 26) {
        const lat = rel.dot(sBest.right);
        if (Math.abs(lat) < 3.6 && ahead < blockerAheadDist) {
          blockerAheadDist = ahead;
          blockerLat = lat;
          blockerLane = currentCarLane + lat;
        }
      }
    }

    if (blockerAheadDist < 26) {
      // Choose the side with clean road space away from the blocker
      let passDir = blockerLat >= 0 ? -1 : 1;
      let candidate = blockerLane + passDir * 3.8;
      if (candidate > this.maxInnerOffset || candidate < -this.maxInnerOffset) {
        passDir = -passDir;
        candidate = blockerLane + passDir * 3.8;
      }
      this.avoidTargetOffset = Math.max(-this.maxInnerOffset, Math.min(this.maxInnerOffset, candidate));
      this.avoidHoldTimer = 0.65;
    } else if (this.avoidHoldTimer <= 0) {
      this.avoidTargetOffset = this.baseLaneOffset;
    }

    const laneRate = blockerAheadDist < 26 ? 5.2 : 2.2;
    this.laneOffset += (this.avoidTargetOffset - this.laneOffset) * (1 - Math.exp(-laneRate * dt));

    // Responsive racing-line lookahead (steering vs near-corner apex lookahead)
    const lookSteps = Math.max(4, Math.round(3 + this.physics.speedMs * 0.19));
    const brakeLook1 = Math.max(4, Math.round(3 + this.physics.speedMs * 0.14));
    const brakeLook2 = Math.max(7, Math.round(6 + this.physics.speedMs * 0.24));
    let targetIdx = bestIdx + lookSteps;
    let farIdx1 = bestIdx + brakeLook1;
    let farIdx2 = bestIdx + brakeLook2;
    if (this.track.isClosed) {
      targetIdx %= n;
      farIdx1 %= n;
      farIdx2 %= n;
    } else {
      targetIdx = Math.min(n - 1, targetIdx);
      farIdx1 = Math.min(n - 1, farIdx1);
      farIdx2 = Math.min(n - 1, farIdx2);
    }

    // Constrain target lane within 70% of inner road half-width
    const clampedLane = Math.max(-this.maxInnerOffset, Math.min(this.maxInnerOffset, this.laneOffset));
    const sTarget = samples[targetIdx];
    const targetWorld = this._tmpTarget.copy(sTarget.pos).addScaledVector(sTarget.right, clampedLane);

    // Local direction to target
    const toTarget = targetWorld.sub(carPos);
    const localTarget = this.physics.chassisBody.vectorToLocalFrame({
      x: toTarget.x,
      y: toTarget.y,
      z: toTarget.z,
      set() {},
    });

    // Steer (+1 left = +X)
    const angleToTarget = Math.atan2(localTarget.x, Math.max(0.5, localTarget.z));
    const steer = Math.max(-1, Math.min(1, angleToTarget * 2.55));

    // Fast racing cornering: carry full speed through sweepers, only trim 8%-16% on tight hairpins
    const dot1 = sBest.tan.dot(samples[farIdx1].tan);
    const dot2 = sBest.tan.dot(samples[farIdx2].tan);
    const rawSeverity = Math.max(0, 1 - Math.min(dot1, dot2));
    const cornerNorm = Math.min(1, Math.max(0, (rawSeverity - 0.14) / 0.95));
    let cornerFactor = cornerNorm < 0.06 ? 1.0 : 1.0 - (0.04 + cornerNorm * 0.14);

    // Aggressive catch-up & tight pack racing rubber-banding (distance gap in meters along track spline)
    let effectivePace = this.paceScale;
    let accelBoost = 1.08;

    if (playerProgress !== null) {
      const gapMeters = (playerProgress - this.totalProgress) * metersPerSample;

      if (gapMeters > 10) {
        this.isCatchingUp = true;
      } else if (gapMeters < 3) {
        this.isCatchingUp = false;
      }

      if (this.isCatchingUp && gapMeters > 3) {
        const catchT = Math.min(1, Math.max(0.25, (gapMeters - 3) / 30));
        accelBoost = 1.25 + catchT * 0.60; // up to +85% acceleration + forward slipstream surge
        effectivePace = Math.max(this.paceScale, this.paceScale + (1.34 - this.paceScale) * catchT);
        if (gapMeters > 28) cornerFactor = Math.max(cornerFactor, 0.92);
      } else if (gapMeters < -55) {
        // More than 55m ahead of player -> keep slight edge at 95% so pack stays competitive
        const easeT = Math.min(1, (-gapMeters - 55) / 22);
        effectivePace = this.paceScale + (0.95 - this.paceScale) * easeT;
        accelBoost = 0.95;
      }
    }

    const targetSpeedKmh = Math.max(105, this.playerMaxSpeedKmh * effectivePace * cornerFactor);

    let throttle = 0;
    let brake = 0;
    if (this.physics.speedKmh < targetSpeedKmh - 2) {
      throttle = 1.0;
    } else if (this.physics.speedKmh > targetSpeedKmh + 6) {
      brake = Math.min(0.75, (this.physics.speedKmh - targetSpeedKmh - 6) / 38);
    } else {
      throttle = Math.max(0.62, Math.min(1.0, 0.80 + (targetSpeedKmh - this.physics.speedKmh) * 0.14));
    }

    // Stuck & flip recovery: never reload onto or directly in front of the player's driving path
    const carUp = this.physics.chassisBody.vectorToWorldFrame({ x: 0, y: 1, z: 0, set() {} });
    const isFlipped = carUp.y < 0.45;
    if (this.physics.speedMs < 1.8 || isFlipped) {
      this.stuckTimer += isFlipped ? dt * 2.5 : dt;
      if (this.stuckTimer >= 1.6) {
        const playerCar = otherCars.find((oc) => oc && oc.physics && !oc.physics.isAI);
        let playerLane = 0;
        if (playerCar) {
          this._tmpOtherPos.set(playerCar.pos.x, playerCar.pos.y, playerCar.pos.z);
          playerLane = this._tmpRel.subVectors(this._tmpOtherPos, sBest.pos).dot(sBest.right);
        }

        const safeSide = playerLane >= 0 ? -this.maxInnerOffset * 0.78 : this.maxInnerOffset * 0.78;
        const laneChoices = [safeSide, -safeSide * 0.8, 0];
        const idxOffsets = [1, 0, -3, -6];

        let chosenPos = null;
        let chosenSample = null;

        for (const off of idxOffsets) {
          let rIdx = bestIdx + off;
          if (this.track.isClosed) rIdx = ((rIdx % n) + n) % n;
          else rIdx = Math.max(0, Math.min(n - 1, rIdx));
          const sCand = samples[rIdx];

          for (const lane of laneChoices) {
            const cx = sCand.pos.x + sCand.right.x * lane;
            const cy = sCand.pos.y + 0.95;
            const cz = sCand.pos.z + sCand.right.z * lane;

            let safe = true;
            if (playerCar) {
              const pdx = cx - playerCar.pos.x;
              const pdz = cz - playerCar.pos.z;
              const pDistSq = pdx * pdx + pdz * pdz;
              // Never spawn within 28m of the player or inside the player's forward driving corridor (up to 50m ahead)
              if (pDistSq < 28 * 28) {
                safe = false;
              } else {
                const fwdAlongTrack = pdx * sCand.tan.x + pdz * sCand.tan.z;
                const latFromPlayer = Math.abs(pdx * sCand.right.x + pdz * sCand.right.z);
                if (fwdAlongTrack > 0 && fwdAlongTrack < 50 && latFromPlayer < 4.5) {
                  safe = false;
                }
              }
            }

            if (safe) {
              for (let i = 0; i < otherCars.length; i++) {
                const oc = otherCars[i];
                if (!oc || oc.physics === this.physics || !oc.physics.isAI) continue;
                const adx = cx - oc.pos.x;
                const adz = cz - oc.pos.z;
                if (adx * adx + adz * adz < 11 * 11) {
                  safe = false;
                  break;
                }
              }
            }

            if (safe) {
              chosenPos = { x: cx, y: cy, z: cz };
              chosenSample = sCand;
              break;
            }
          }
          if (chosenPos) break;
        }

        if (chosenPos && chosenSample) {
          const yaw = Math.atan2(chosenSample.tan.x, chosenSample.tan.z);
          this.physics.setTransform(chosenPos, yaw);
          const rejoinSpeedMs = Math.min(targetSpeedKmh * 0.55, 110) / 3.6;
          this.physics.chassisBody.velocity.set(
            chosenSample.tan.x * rejoinSpeedMs,
            0,
            chosenSample.tan.z * rejoinSpeedMs
          );
          this.stuckTimer = 0;
        } else {
          // Defer reset until player clears the 28m safety bubble / forward lane
          this.stuckTimer = 1.35;
        }
      }
    } else {
      this.stuckTimer = 0;
    }

    this.physics.update(dt, { throttle, brake, steer, handbrake: false, accelBoost });
  }
}
