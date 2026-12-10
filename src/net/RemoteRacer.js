import * as THREE from '../../vendor/three.module.min.js';
import { buildCarModel } from '../vehicles/CarModels.js';

function createNameTagSprite(text, isHuman) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');

  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = isHuman ? 'rgba(8, 22, 36, 0.82)' : 'rgba(24, 18, 12, 0.72)';
  ctx.strokeStyle = isHuman ? 'rgba(24, 224, 255, 0.85)' : 'rgba(251, 191, 36, 0.6)';
  ctx.lineWidth = 3;

  const r = 14;
  ctx.beginPath();
  ctx.moveTo(14 + r, 12);
  ctx.lineTo(242 - r, 12);
  ctx.quadraticCurveTo(242, 12, 242, 12 + r);
  ctx.lineTo(242, 52 - r);
  ctx.quadraticCurveTo(242, 52, 242 - r, 52);
  ctx.lineTo(14 + r, 52);
  ctx.quadraticCurveTo(14, 52, 14, 52 - r);
  ctx.lineTo(14, 12 + r);
  ctx.quadraticCurveTo(14, 12, 14 + r, 12);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.font = '800 22px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isHuman ? '#67f5ff' : '#fde68a';
  ctx.fillText(String(text).slice(0, 14), 128, 33);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(2.2, 0.55, 1);
  sp.position.set(0, 1.58, 0);
  sp.userData.disposable = true;
  return sp;
}

export class RemoteRacer {
  constructor(id, spec, paintHex, options = {}) {
    this.id = id;
    this.spec = spec;
    this.isHuman = Boolean(options.isHuman);
    this.name = options.name || (this.isHuman ? 'Racer' : 'AI Rival');

    this.model = buildCarModel(spec, paintHex, false);
    this.nameSprite = createNameTagSprite(this.name, this.isHuman);
    this.model.bodyGroup.add(this.nameSprite);

    this.pos = new THREE.Vector3();
    this.targetPos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.targetQuat = new THREE.Quaternion();
    this.vel = new THREE.Vector3();

    this.steer = 0;
    this.brake = false;
    this.speedMs = 0;
    this.wheelSpin = 0;
    this.totalProgress = options.startIdx || 0;
    this.finished = false;
    this.finishTime = null;
    this._tmpOffset = new THREE.Vector3();

    // Compatible stub shape so HUDController minimap & race progress bar work identically
    this.physics = {
      chassisBody: {
        position: this.pos,
        quaternion: this.quat,
      },
      nitroActive: false,
    };
  }

  setInitialTransform(pos, yaw) {
    this.pos.set(pos.x, pos.y, pos.z);
    this.targetPos.copy(this.pos);
    this.quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.targetQuat.copy(this.quat);
    this.syncVisual(0.016);
  }

  applySnapshot(snap) {
    if (!snap) return;
    if (Number.isFinite(snap.x) && Number.isFinite(snap.y) && Number.isFinite(snap.z)) {
      this.targetPos.set(snap.x, snap.y, snap.z);
    }
    if (Number.isFinite(snap.qx) && Number.isFinite(snap.qy) && Number.isFinite(snap.qz) && Number.isFinite(snap.qw)) {
      this.targetQuat.set(snap.qx, snap.qy, snap.qz, snap.qw);
    }
    this.vel.set(snap.vx || 0, snap.vy || 0, snap.vz || 0);
    this.speedMs = Math.hypot(this.vel.x, this.vel.z);
    this.steer = snap.steer || 0;
    this.brake = Boolean(snap.brake);
    this.physics.nitroActive = Boolean(snap.nitro);
    if (Number.isFinite(snap.prog)) this.totalProgress = snap.prog;
    if (snap.finished) {
      this.finished = true;
      this.finishTime = snap.finishTime ?? this.finishTime;
    }
  }

  update(dt) {
    // Light dead-reckoning prediction + smooth frame-rate-independent interpolation
    this.targetPos.addScaledVector(this.vel, Math.min(0.04, dt) * 0.45);
    const alpha = 1 - Math.exp(-16 * dt);
    this.pos.lerp(this.targetPos, alpha);
    this.quat.slerp(this.targetQuat, alpha);
    this.syncVisual(dt);
  }

  syncVisual(dt) {
    this.model.root.position.copy(this.pos);
    this.model.root.quaternion.copy(this.quat);

    const arch = this.model.wheelArchInfo;
    const hw = this.spec.trackWidth * 0.5;
    const hl = this.spec.wheelbase * 0.5;
    const wy = arch ? arch.eqWheelCenterLocalY : this.spec.chassisYOffset - 0.14;
    const wRad = arch ? arch.wheelRadius : this.spec.wheelRadius;
    this.wheelSpin += (this.speedMs / Math.max(0.15, wRad)) * dt;

    const wPos = arch
      ? arch.positions
      : [
          { x: hw, z: hl },
          { x: -hw, z: hl },
          { x: hw, z: -hl },
          { x: -hw, z: -hl },
        ];

    for (let i = 0; i < 4; i++) {
      const wm = this.model.wheelMeshes[i];
      if (!wm) continue;
      const localOffset = this._tmpOffset.set(wPos[i].x, wy, wPos[i].z).applyQuaternion(this.quat);
      wm.position.copy(this.pos).add(localOffset);
      wm.quaternion.copy(this.quat);
      if (i < 2) wm.rotateY(this.steer * 0.45);
      wm.rotateX(this.wheelSpin);
    }

    this.model.updateLights(this.brake);
  }
}
