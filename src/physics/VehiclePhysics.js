import * as CANNON from '../../vendor/cannon-es.js';

const SURFACE_FRICTION = {
  tarmac: 1.06,
  highway: 1.08,
  concrete: 0.96,
  wet: 0.74,
  curb: 0.92,
  gravel: 0.72,
  dirt: 0.66,
  sand: 0.56,
  grass: 0.52,
};

function sampleCurve(curve, x) {
  if (x <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    if (x <= curve[i][0]) {
      const [x0, y0] = curve[i - 1];
      const [x1, y1] = curve[i];
      const t = (x - x0) / Math.max(0.0001, x1 - x0);
      return y0 + (y1 - y0) * t;
    }
  }
  return curve[curve.length - 1][1];
}

export class VehiclePhysics {
  constructor(world, spec, options = {}) {
    this.world = world;
    this.wheelArchInfo = options.wheelArchInfo || null;
    this.spec = this.wheelArchInfo?.wheelRadius
      ? { ...spec, wheelRadius: this.wheelArchInfo.wheelRadius }
      : spec;
    this.isAI = Boolean(options.isAI);

    this.assists = {
      abs: options.abs ?? true,
      tc: options.tc ?? true,
      esc: options.esc ?? true,
    };

    // Drivetrain runtime state
    this.rpm = spec.engine.idleRPM;
    this.gear = 1; // -1 = R, 0 = N, 1..N = forward gears
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.targetGear = 1;
    this.boostBar = 0;
    this.nitroEnergy = 0.40;
    this.nitroActive = false;
    this.speedKmh = 0;
    this.speedMs = 0;
    this.forwardSpeedMs = 0;
    this.lateralSpeedMs = 0;
    this.steeringAngle = 0;
    this.throttle = 0;
    this.brake = 0;
    this.handbrake = false;

    // Telemetry & electronic interventions
    this.absActive = false;
    this.tcActive = false;
    this.escActive = false;
    this.reverseHoldTimer = 0;
    this.gForceLat = 0;
    this.gForceLon = 0;
    this.prevVel = new CANNON.Vec3();
    this.integrity = 100;
    this.lastImpactForce = 0;
    this.currentSurface = 'tarmac';
    this.isOffroad = false;

    this.wheelSlip = [0, 0, 0, 0]; // 0..1+ per wheel
    this.wheelTemp = [0.42, 0.42, 0.42, 0.42];
    this.wheelGrounded = [false, false, false, false];
    this.wheelSurface = ['tarmac', 'tarmac', 'tarmac', 'tarmac'];

    this._createBody();
  }

  _createBody() {
    const { dimensions, mass, wheelbase, trackWidth, wheelRadius, suspension, chassisYOffset } = this.spec;

    // Raised chassis box + smooth skid corners so car never snags on road segment seams
    const chassisShape = new CANNON.Box(
      new CANNON.Vec3(dimensions.width * 0.46, dimensions.height * 0.46, dimensions.length * 0.46)
    );

    this.chassisBody = new CANNON.Body({
      mass,
      linearDamping: 0.02,
      angularDamping: 0.14,
      allowSleep: false,
    });
    // Offset box slightly upward so bottom clears suspension travel cleanly
    this.chassisBody.addShape(chassisShape, new CANNON.Vec3(0, chassisYOffset + 0.16, 0));

    // Add upper cabin shape for realistic rollover & roof collisions
    const cabinShape = new CANNON.Box(
      new CANNON.Vec3(dimensions.width * 0.37, 0.24, dimensions.length * 0.24)
    );
    this.chassisBody.addShape(cabinShape, new CANNON.Vec3(0, chassisYOffset + dimensions.height * 0.62, -0.15));

    // Collision listener for chassis integrity & impact FX
    this.chassisBody.addEventListener('collide', (e) => {
      const relVel = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (relVel > 4.5) {
        this.lastImpactForce = relVel;
        const dmg = Math.min(18, (relVel - 4.0) * 0.55);
        this.integrity = Math.max(15, this.integrity - dmg);
      }
    });

    this.vehicle = new CANNON.RaycastVehicle({
      chassisBody: this.chassisBody,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });

    const halfW = trackWidth * 0.5;
    const halfL = wheelbase * 0.5;
    const attachY = chassisYOffset - 0.02;

    const wheelBaseOpts = {
      radius: wheelRadius,
      directionLocal: new CANNON.Vec3(0, -1, 0),
      suspensionStiffness: suspension.stiffness,
      suspensionRestLength: suspension.restLength,
      frictionSlip: suspension.frictionSlip,
      dampingRelaxation: suspension.damping,
      dampingCompression: suspension.compression,
      maxSuspensionForce: mass * 42,
      rollInfluence: suspension.rollInfluence,
      axleLocal: new CANNON.Vec3(-1, 0, 0),
      chassisConnectionPointLocal: new CANNON.Vec3(),
      maxSuspensionTravel: suspension.maxTravel,
      customSlidingRotationalSpeed: 30,
      useCustomSlidingRotationalSpeed: true,
    };

    // Wheel order: 0=FL, 1=FR, 2=RL, 3=RR (+X is Left when facing +Z)
    const customPos = this.wheelArchInfo?.positions;
    const positions =
      customPos && customPos.length === 4
        ? customPos.map((p) => new CANNON.Vec3(p.x, attachY, p.z))
        : [
            new CANNON.Vec3(halfW, attachY, halfL),
            new CANNON.Vec3(-halfW, attachY, halfL),
            new CANNON.Vec3(halfW, attachY, -halfL),
            new CANNON.Vec3(-halfW, attachY, -halfL),
          ];

    for (let i = 0; i < 4; i++) {
      const opts = { ...wheelBaseOpts, chassisConnectionPointLocal: positions[i] };
      this.vehicle.addWheel(opts);
    }

    this.vehicle.addToWorld(this.world);
  }

  setTransform(pos, yawRad) {
    this.chassisBody.position.set(pos.x, pos.y, pos.z);
    this.chassisBody.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), yawRad);
    this.chassisBody.velocity.set(0, 0, 0);
    this.chassisBody.angularVelocity.set(0, 0, 0);
    this.prevVel.set(0, 0, 0);
    this.gear = 1;
    this.rpm = this.spec.engine.idleRPM;
    this.boostBar = 0;
  }

  destroy() {
    this.vehicle.removeFromWorld(this.world);
  }

  update(dt, input) {
    // Input: { throttle: 0..1, brake: 0..1, steer: -1..1 (+1=left), handbrake: bool }
    const { spec } = this;
    const { engine, aero, suspension, torqueSplit, maxSteerRad, maxBrakeForce } = spec;

    this.throttle = input.throttle;
    this.brake = input.brake;
    this.handbrake = input.handbrake;
    this.lastImpactForce = 0;

    // Velocity in chassis local frame
    const localVel = this.chassisBody.vectorToLocalFrame(this.chassisBody.velocity);
    this.forwardSpeedMs = localVel.z;
    this.lateralSpeedMs = localVel.x;
    this.speedMs = this.chassisBody.velocity.length();
    this.speedKmh = this.speedMs * 3.6;

    // Compute G-forces
    if (dt > 0.0001) {
      const dvWorld = this.chassisBody.velocity.vsub(this.prevVel);
      const dvLocal = this.chassisBody.vectorToLocalFrame(dvWorld);
      const gLon = dvLocal.z / (dt * 9.81);
      const gLat = dvLocal.x / (dt * 9.81);
      this.gForceLon = this.gForceLon * 0.75 + gLon * 0.25;
      this.gForceLat = this.gForceLat * 0.75 + gLat * 0.25;
      this.prevVel.copy(this.chassisBody.velocity);
    }

    // Automatic reverse / forward logic when in Auto mode
    let effectiveThrottle = input.throttle;
    let effectiveBrake = input.brake;

    if (input.holdGrid) {
      // Holding on starting grid: allow revving in Neutral/1st without moving or shifting to R
      this.gear = 1;
      effectiveThrottle = 0;
      effectiveBrake = 1;
      this.reverseHoldTimer = 0;
    } else {
      if (this.gear === -1) {
        // In reverse: holding brake (S) accelerates backward, holding throttle (W) brakes to forward
        if (input.brake > 0.05 && this.forwardSpeedMs <= 2.0) {
          effectiveThrottle = input.brake;
          effectiveBrake = 0;
        } else if (input.throttle > 0.05) {
          if (this.forwardSpeedMs > -1.5) {
            this.gear = 1;
            this.reverseHoldTimer = 0;
          } else {
            effectiveThrottle = 0;
            effectiveBrake = input.throttle;
          }
        }
      } else {
        if (input.brake > 0.12 && this.forwardSpeedMs < 0.8 && input.throttle < 0.05 && !input.handbrake) {
          this.reverseHoldTimer += dt;
          if (this.reverseHoldTimer > 0.28) {
            this.gear = -1;
            effectiveThrottle = input.brake;
            effectiveBrake = 0;
          }
        } else {
          this.reverseHoldTimer = 0;
        }
      }
    }

    // Handle active gear shift pause & cooldown
    if (this.shiftCooldown > 0) this.shiftCooldown -= dt;
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      if (this.shiftTimer <= 0) {
        this.gear = this.targetGear;
        this.shiftCooldown = 0.32;
      }
    }

    // Determine wheel surface friction & grounding
    let groundedCount = 0;
    let avgFriction = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheelInfos[i];
      const hit = w.isInContact;
      this.wheelGrounded[i] = hit;
      if (hit) {
        groundedCount++;
        const hitBody = w.raycastResult.body;
        const surf = (hitBody && hitBody.userData && hitBody.userData.surface) || 'tarmac';
        this.wheelSurface[i] = surf;
        let baseFric = SURFACE_FRICTION[surf] ?? 1.0;

        // Off-road vehicles lose far less grip on dirt/gravel/sand/grass
        if (surf === 'dirt' || surf === 'gravel' || surf === 'sand' || surf === 'grass') {
          baseFric = baseFric + (1 - baseFric) * (spec.offroadGrip * 0.52);
        }

        // Handbrake breaks rear lateral grip for drifting
        let latScale = 1.0;
        if (this.handbrake && i >= 2) latScale = 0.28;
        else if (w.skidInfo < 0.75) latScale = 0.88;

        // Slight temp grip bonus in optimal window (0.55 - 0.85)
        const tempBonus = 0.94 + Math.min(0.1, this.wheelTemp[i] * 0.12);
        w.frictionSlip = suspension.frictionSlip * baseFric * latScale * tempBonus;
        avgFriction += baseFric;
      }
    }
    if (groundedCount > 0) {
      this.currentSurface = this.wheelSurface[2] || this.wheelSurface[0];
      this.isOffroad = this.currentSurface === 'sand' || this.currentSurface === 'grass';
      avgFriction /= groundedCount;
    } else {
      this.isOffroad = false;
      avgFriction = 0;
    }

    // Calculate Engine RPM from wheel speed + gear ratio
    const activeRatio =
      this.gear === -1
        ? engine.reverseRatio
        : this.gear >= 1
        ? engine.gearRatios[this.gear - 1]
        : 0;
    const totalRatio = activeRatio * engine.finalDrive;
    const wheelCircum = 2 * Math.PI * spec.wheelRadius;
    const wheelRPS = Math.abs(this.forwardSpeedMs) / wheelCircum;
    const coupledRPM = wheelRPS * 60 * totalRatio;

    const revInput = input.holdGrid ? input.throttle : effectiveThrottle;
    const targetRPM =
      input.holdGrid || this.gear === 0 || groundedCount === 0
        ? engine.idleRPM + revInput * (engine.redlineRPM - engine.idleRPM) * 0.92
        : Math.max(engine.idleRPM + effectiveThrottle * 700, coupledRPM);

    // Smooth flywheel inertia + rev limiter bounce
    const rpmLerp = effectiveThrottle > 0.1 ? 10 * dt : 6 * dt;
    this.rpm = this.rpm + (targetRPM - this.rpm) * Math.min(1, rpmLerp);
    if (this.rpm > engine.redlineRPM) {
      this.rpm = engine.redlineRPM - 140 + Math.sin(performance.now() * 0.05) * 90;
    }

    // Automatic gearbox shifting (only when grounded so jumps/crests don't cause phantom upshifts)
    if (this.gear >= 1 && this.shiftTimer <= 0 && this.shiftCooldown <= 0 && groundedCount >= 2) {
      const maxGear = engine.gearRatios.length;
      if (this.rpm > engine.redlineRPM * 0.91 && this.gear < maxGear && effectiveThrottle > 0.2) {
        this.targetGear = this.gear + 1;
        this.shiftTimer = engine.shiftTime;
      } else if (this.rpm < engine.redlineRPM * 0.42 && this.gear > 1) {
        this.targetGear = this.gear - 1;
        this.shiftTimer = engine.shiftTime * 0.8;
      }
    }

    // Turbo boost spooling
    if (engine.maxBoostBar > 0) {
      const loadFactor = effectiveThrottle * Math.min(1, this.rpm / (engine.redlineRPM * 0.55));
      const targetBoost = loadFactor * engine.maxBoostBar;
      this.boostBar += (targetBoost - this.boostBar) * Math.min(1, 5.5 * dt);
    }

    // Engine Torque & Wheel Force
    const rpmNorm = Math.max(0, Math.min(1, (this.rpm - engine.idleRPM) / (engine.redlineRPM - engine.idleRPM)));
    let torqueNm = engine.peakTorqueNm * sampleCurve(engine.torqueCurve, rpmNorm);

    // Integrity slight power loss if heavily damaged (<50%)
    if (this.integrity < 50) {
      torqueNm *= 0.82 + 0.18 * (this.integrity / 50);
    }

    // Cut drive during shift or at redline rev-limit
    const shiftingCut = this.shiftTimer > 0 ? 0.15 : 1.0;
    const revLimiterCut = this.rpm >= engine.redlineRPM - 60 ? 0.2 : 1.0;

    // Direction sign (+1 forward, -1 reverse) + Nitro Boost thrust
    const dirSign = this.gear === -1 ? -1 : this.gear === 0 ? 0 : 1;
    const accelBoost = input.accelBoost ?? 1.0;
    this.nitroActive = Boolean(!input.holdGrid && !this.isAI && input.nitro && this.nitroEnergy > 0.03 && this.gear >= 1 && effectiveThrottle > 0.1);
    if (this.nitroActive) {
      this.nitroEnergy = Math.max(0, this.nitroEnergy - 0.25 * dt);
      if (groundedCount > 0) {
        const nitroPush = this.chassisBody.vectorToWorldFrame(new CANNON.Vec3(0, 0, spec.mass * 3.8));
        this.chassisBody.force.vadd(nitroPush, this.chassisBody.force);
      }
    } else if (this.isAI && accelBoost > 1.08 && effectiveThrottle > 0.2 && groundedCount > 0 && this.gear >= 1) {
      const surge = Math.min(4.6, (accelBoost - 1.0) * 5.2);
      const aiPush = this.chassisBody.vectorToWorldFrame(new CANNON.Vec3(0, 0, spec.mass * surge));
      this.chassisBody.force.vadd(aiPush, this.chassisBody.force);
    }
    const nitroMult = this.nitroActive ? 1.42 : 1.0;
    let totalWheelForce =
      ((torqueNm * totalRatio * 0.88) / spec.wheelRadius) *
      effectiveThrottle *
      dirSign *
      shiftingCut *
      revLimiterCut *
      accelBoost *
      nitroMult;

    // Speed-sensitive steering: reduce max steering angle by ~45% toward top speed + exponential smoothing
    const topSpeedKmh = parseFloat(spec.uiStats?.topSpeed) || 260;
    const speedRatio = Math.min(1, this.speedKmh / topSpeedKmh);
    const speedSteerScale = 1.0 - 0.45 * Math.pow(speedRatio, 1.25);
    const targetSteer = input.steer * maxSteerRad * speedSteerScale;
    const isCentering = Math.abs(targetSteer) < Math.abs(this.steeringAngle) - 0.01;
    const steerRate = this.isAI ? (isCentering ? 18.5 : 13.5) : isCentering ? 14.5 : 7.5;
    this.steeringAngle += (targetSteer - this.steeringAngle) * (1 - Math.exp(-steerRate * dt));

    // Ackermann slight inner/outer angle difference
    this.vehicle.setSteeringValue(this.steeringAngle * (this.steeringAngle > 0 ? 1.04 : 0.96), 0);
    this.vehicle.setSteeringValue(this.steeringAngle * (this.steeringAngle < 0 ? 1.04 : 0.96), 1);

    // Electronic Driver Assists (TC, ABS, ESC) & Tire Slip Telemetry
    this.tcActive = false;
    this.absActive = false;
    this.escActive = false;

    const absLateral = Math.abs(this.lateralSpeedMs);
    const slipAngleApprox = this.speedMs > 2 ? Math.atan2(absLateral, Math.abs(this.forwardSpeedMs) + 0.5) : 0;

    // Traction Control: reduce torque if driven wheels slide heavily
    if (this.assists.tc && effectiveThrottle > 0.2 && this.speedMs > 1.5) {
      let drivenSlip = 0;
      for (let i = 0; i < 4; i++) {
        const w = this.vehicle.wheelInfos[i];
        if (w.isInContact && w.skidInfo < 0.78) {
          drivenSlip = Math.max(drivenSlip, 1 - w.skidInfo);
        }
      }
      if (drivenSlip > 0.16 || slipAngleApprox > 0.36) {
        this.tcActive = true;
        totalWheelForce *= this.isAI ? 0.96 : 0.42;
      }
    }

    // Off-road sand/grass rolling resistance & ~20% lower top speed cap
    if (this.isOffroad && groundedCount > 0 && this.speedMs > 0.4) {
      const resistMag = spec.mass * 2.4 + this.speedMs * spec.mass * 0.18;
      const velDir = this.chassisBody.velocity.unit();
      this.chassisBody.force.vadd(velDir.scale(-resistMag), this.chassisBody.force);

      // Softly taper engine force near 80% of road top speed
      const roadMaxKmh = parseFloat(spec.uiStats.topSpeed) || 260;
      const offroadCapKmh = roadMaxKmh * 0.78;
      if (this.speedKmh > offroadCapKmh * 0.85) {
        const taper = Math.max(0.1, 1 - (this.speedKmh - offroadCapKmh * 0.85) / (offroadCapKmh * 0.25));
        totalWheelForce *= taper;
      }
    }

    // Apply torque split across front & rear axles
    // Note: in cannon-es RaycastVehicle with indexRightAxis=0 (+X) and indexUpAxis=1 (+Y),
    // forwardWS = up x right = (0,0,-1), so negative engineForce propels the car along +Z (forward).
    const frontForce = -totalWheelForce * torqueSplit[0] * 0.5;
    const rearForce = -totalWheelForce * torqueSplit[1] * 0.5;
    this.vehicle.applyEngineForce(frontForce, 0);
    this.vehicle.applyEngineForce(frontForce, 1);
    this.vehicle.applyEngineForce(rearForce, 2);
    this.vehicle.applyEngineForce(rearForce, 3);

    // Braking & ABS
    let frontBrake = effectiveBrake * maxBrakeForce * 0.62;
    let rearBrake = effectiveBrake * maxBrakeForce * 0.38;

    if (this.assists.abs && effectiveBrake > 0.35 && this.speedMs > 4) {
      const locking = this.vehicle.wheelInfos.some((w) => w.isInContact && w.skidInfo < 0.55);
      if (locking) {
        this.absActive = true;
        const pulse = 0.55 + 0.45 * Math.sin(performance.now() * 0.065);
        frontBrake *= pulse;
        rearBrake *= pulse;
      }
    }

    if (this.handbrake) {
      rearBrake = Math.max(rearBrake, maxBrakeForce * 1.35);
    }

    this.vehicle.setBrake(frontBrake, 0);
    this.vehicle.setBrake(frontBrake, 1);
    this.vehicle.setBrake(rearBrake, 2);
    this.vehicle.setBrake(rearBrake, 3);

    // Electronic Stability Control (yaw damping when sliding uncontrolled)
    if (this.assists.esc && groundedCount >= 3 && !this.handbrake && this.speedMs > 8) {
      const yawRate = this.chassisBody.angularVelocity.y;
      if (slipAngleApprox > 0.24 && Math.abs(yawRate) > 0.45) {
        this.escActive = true;
        // Apply corrective counter-yaw torque
        const corrYaw = -Math.sign(this.lateralSpeedMs) * spec.mass * 2.2 * Math.min(1, slipAngleApprox);
        this.chassisBody.torque.y += corrYaw;
        this.chassisBody.angularVelocity.y *= 0.975;
      }
    }

    // Aerodynamic Drag + Downforce
    if (this.speedMs > 1.0) {
      const v2 = this.speedMs * this.speedMs;
      const airDensity = 1.225;
      const dragMag = 0.5 * airDensity * aero.dragCoeff * aero.frontalArea * v2;
      const velDir = this.chassisBody.velocity.unit();
      this.chassisBody.force.vadd(velDir.scale(-dragMag), this.chassisBody.force);

      // Downforce pushes along chassis local -Y
      if (groundedCount > 0) {
        const downMag = 0.5 * airDensity * aero.downforceCoeff * aero.frontalArea * v2;
        const downVec = this.chassisBody.vectorToWorldFrame(new CANNON.Vec3(0, -downMag, 0));
        this.chassisBody.force.vadd(downVec, this.chassisBody.force);
      }
    }

    // Anti-roll & high-speed pitch stability (keeps fast cars & AI planted over hill crests and contacts)
    const upLocal = this.chassisBody.vectorToWorldFrame(new CANNON.Vec3(0, 1, 0));
    if (groundedCount >= 2 || this.isAI) {
      const angVelLocal = this.chassisBody.vectorToLocalFrame(this.chassisBody.angularVelocity);
      if (upLocal.y > 0.3) {
        angVelLocal.z *= this.isAI ? 0.84 : 0.92;
        if (this.isAI) angVelLocal.x *= 0.84;
      } else if (this.isAI) {
        angVelLocal.x *= 0.78;
        angVelLocal.z *= 0.78;
      }
      this.chassisBody.angularVelocity.copy(this.chassisBody.vectorToWorldFrame(angVelLocal));
    }
    if (this.isAI && upLocal.y < 0.88) {
      // Gentle self-righting torque so AI pack battles / kerb clips never flip vertical
      const stabilizeScale = spec.mass * 24;
      const axis = upLocal.cross(new CANNON.Vec3(0, 1, 0));
      this.chassisBody.torque.x += axis.x * stabilizeScale;
      this.chassisBody.torque.z += axis.z * stabilizeScale;
    }

    // Update wheel slip & temp telemetry
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheelInfos[i];
      if (!w.isInContact) {
        this.wheelSlip[i] = 0;
        this.wheelTemp[i] = Math.max(0.25, this.wheelTemp[i] - 0.08 * dt);
        continue;
      }
      const skid = Math.max(0, 1 - w.skidInfo);
      const latSlip = this.speedMs > 2.5 ? Math.min(1, absLateral / (this.speedMs * 0.65)) : 0;
      const hbBoost = this.handbrake && i >= 2 ? 0.65 : 0;
      const slip = Math.min(1.2, Math.max(skid * 1.4, latSlip * 0.9, hbBoost));
      this.wheelSlip[i] = slip;

      const heatGain = slip * 0.28 + (this.speedKmh / 350) * 0.04;
      this.wheelTemp[i] = Math.max(0.28, Math.min(1.0, this.wheelTemp[i] + (heatGain - 0.045) * dt));
    }
  }
}
