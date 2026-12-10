import * as THREE from '../../vendor/three.module.min.js';
import * as CANNON from '../../vendor/cannon-es.js';
import { ModelCache } from '../graphics/ModelCache.js';

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export class TrackBuilder {
  constructor(scene, world, textures) {
    this.scene = scene;
    this.world = world;
    this.textures = textures;
    this.animatedProps = [];
  }

  build(levelCfg) {
    this.animatedProps = [];
    const isClosed = levelCfg.type === 'circuit';
    const rawPts = levelCfg.waypoints.map((w) => new THREE.Vector3(w[0], w[1], w[2]));
    const rawBanks = levelCfg.waypoints.map((w) => (w[3] || 0) * (Math.PI / 180));

    const curve = new THREE.CatmullRomCurve3(rawPts, isClosed, 'catmullrom', 0.45);
    const totalLength = curve.getLength();
    const segmentLenTarget = 6.5;
    const numSamples = Math.max(120, Math.round(totalLength / segmentLenTarget));

    // Sample curve points, tangents, frames, and interpolated bank angles
    const samples = [];
    for (let i = 0; i <= numSamples; i++) {
      const u = i / numSamples;
      const pos = curve.getPointAt(u);
      const tan = curve.getTangentAt(u).normalize();

      // Interpolate bank angle along waypoints
      const wpFloat = u * (isClosed ? rawBanks.length : rawBanks.length - 1);
      const i0 = Math.floor(wpFloat) % rawBanks.length;
      const i1 = (i0 + 1) % rawBanks.length;
      const frac = wpFloat - Math.floor(wpFloat);
      const bank = rawBanks[i0] * (1 - frac) + rawBanks[i1] * frac;

      const worldUp = new THREE.Vector3(0, 1, 0);
      const right = new THREE.Vector3().crossVectors(worldUp, tan).normalize();
      const up = new THREE.Vector3().crossVectors(tan, right).normalize();
      right.applyAxisAngle(tan, bank);
      up.applyAxisAngle(tan, bank);

      samples.push({ u, pos, tan, right, up, bank });
    }

    // 1. Build Visual Road Ribbon + Physics Road Boxes
    this._buildRoadGeometryAndPhysics(samples, levelCfg, isClosed);

    // 2. Build Terrain Mesh + Cannon Heightfield (with road corridor carved cleanly below road)
    this._buildTerrain(samples, levelCfg);

    // 3. Ocean water plane if applicable
    if (levelCfg.hasOcean) {
      const oceanGeo = new THREE.PlaneGeometry(3200, 3200, 1, 1);
      oceanGeo.rotateX(-Math.PI / 2);
      const oceanMat = new THREE.MeshStandardMaterial({
        color: levelCfg.id === 'dockyard' ? 0x16384a : 0x0c4266,
        roughness: 0.14,
        metalness: 0.65,
      });
      const ocean = new THREE.Mesh(oceanGeo, oceanMat);
      ocean.position.y = levelCfg.oceanY;
      ocean.receiveShadow = true;
      this.scene.add(ocean);
    }

    // 4. Start / Finish Gate + Checkpoints
    const checkpoints = this._buildCheckpoints(samples, levelCfg, isClosed);

    // 5. Roadside Scenery & Level-Specific Props
    this._buildScenery(samples, levelCfg);

    // 6. Spinning 3D Collectible Track Coins (apexes, drift lines & jump crests)
    const coins = this._buildCoins(samples, levelCfg);

    return {
      curve,
      samples,
      checkpoints,
      coins,
      totalLength,
      isClosed,
      animatedProps: this.animatedProps,
    };
  }

  _buildRoadGeometryAndPhysics(samples, levelCfg, isClosed) {
    const halfW = levelCfg.roadWidth * 0.5;
    const n = samples.length;

    // Road Mesh
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];

    // Curbs Mesh
    const curbPos = [];
    const curbNorm = [];
    const curbUv = [];
    const curbIdx = [];

    let distAccum = 0;
    for (let i = 0; i < n; i++) {
      const s = samples[i];
      if (i > 0) distAccum += s.pos.distanceTo(samples[i - 1].pos);

      const leftPt = s.pos.clone().addScaledVector(s.right, halfW);
      const rightPt = s.pos.clone().addScaledVector(s.right, -halfW);

      positions.push(leftPt.x, leftPt.y, leftPt.z);
      positions.push(rightPt.x, rightPt.y, rightPt.z);
      normals.push(s.up.x, s.up.y, s.up.z, s.up.x, s.up.y, s.up.z);
      uvs.push(0, distAccum / 14, 1, distAccum / 14);

      if (i < n - 1) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2);
        indices.push(base + 1, base + 3, base + 2);
      }

      if (levelCfg.curbs) {
        const curbW = 1.05;
        // Left curb
        const lcOut = s.pos.clone().addScaledVector(s.right, halfW + curbW).addScaledVector(s.up, 0.04);
        const lcIn = leftPt.clone().addScaledVector(s.up, 0.03);
        curbPos.push(lcOut.x, lcOut.y, lcOut.z, lcIn.x, lcIn.y, lcIn.z);
        curbNorm.push(s.up.x, s.up.y, s.up.z, s.up.x, s.up.y, s.up.z);
        curbUv.push(0, distAccum / 3.5, 1, distAccum / 3.5);
      }
    }

    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    roadGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    roadGeo.setIndex(indices);

    let texBundle;
    if (levelCfg.surface === 'gravel' || levelCfg.surface === 'dirt') {
      texBundle = this.textures.getDirtRoadTexture();
    } else if (levelCfg.surface === 'concrete') {
      texBundle = this.textures.getConcreteTexture();
    } else if (levelCfg.surface === 'wet') {
      texBundle = this.textures.getAsphaltTexture('wet');
    } else if (levelCfg.surface === 'highway') {
      texBundle = this.textures.getAsphaltTexture('highway');
    } else {
      texBundle = this.textures.getAsphaltTexture('dry');
    }

    const roadMat = new THREE.MeshStandardMaterial({
      map: texBundle.map,
      roughnessMap: texBundle.roughnessMap || null,
      roughness: levelCfg.surface === 'wet' ? 0.34 : 0.85,
      metalness: levelCfg.surface === 'wet' ? 0.22 : 0.04,
      side: THREE.DoubleSide,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    roadMesh.userData.disposable = true;
    this.scene.add(roadMesh);

    if (levelCfg.curbs && curbPos.length > 0) {
      for (let i = 0; i < n - 1; i++) {
        const b = i * 2;
        curbIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
      const cGeo = new THREE.BufferGeometry();
      cGeo.setAttribute('position', new THREE.Float32BufferAttribute(curbPos, 3));
      cGeo.setAttribute('normal', new THREE.Float32BufferAttribute(curbNorm, 3));
      cGeo.setAttribute('uv', new THREE.Float32BufferAttribute(curbUv, 2));
      cGeo.setIndex(curbIdx);
      const cMat = new THREE.MeshStandardMaterial({
        map: this.textures.getCurbTexture('#d92638', '#f1f5f9'),
        roughness: 0.7,
        side: THREE.DoubleSide,
      });
      const leftCurbMesh = new THREE.Mesh(cGeo, cMat);
      leftCurbMesh.receiveShadow = true;
      this.scene.add(leftCurbMesh);

      // Right side curb
      const rPos = [];
      for (let i = 0; i < n; i++) {
        const s = samples[i];
        const rcIn = s.pos.clone().addScaledVector(s.right, -halfW).addScaledVector(s.up, 0.03);
        const rcOut = s.pos.clone().addScaledVector(s.right, -halfW - 1.05).addScaledVector(s.up, 0.04);
        rPos.push(rcIn.x, rcIn.y, rcIn.z, rcOut.x, rcOut.y, rcOut.z);
      }
      const rcGeo = cGeo.clone();
      rcGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
      const rightCurbMesh = new THREE.Mesh(rcGeo, cMat);
      rightCurbMesh.receiveShadow = true;
      this.scene.add(rightCurbMesh);
    }

    // Physics road slabs & guardrails
    const rotMat = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const guardVisuals = [];
    const neonVisuals = [];

    for (let i = 0; i < n - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const mid = a.pos.clone().add(b.pos).multiplyScalar(0.5);
      const segVec = b.pos.clone().sub(a.pos);
      const segLen = segVec.length();
      if (segLen < 0.1) continue;

      const fwd = segVec.clone().normalize();
      const up = a.up.clone().add(b.up).normalize();
      const right = new THREE.Vector3().crossVectors(up, fwd).normalize();
      up.crossVectors(fwd, right).normalize();

      rotMat.makeBasis(right, up, fwd);
      quat.setFromRotationMatrix(rotMat);

      const slabBody = new CANNON.Body({ mass: 0 });
      slabBody.userData = { surface: levelCfg.surface };
      const slabHalfThick = 0.65;
      slabBody.addShape(new CANNON.Box(new CANNON.Vec3(halfW + 1.8, slabHalfThick, segLen * 0.5 + 0.35)));
      const slabCenter = mid.clone().addScaledVector(up, -slabHalfThick);
      slabBody.position.set(slabCenter.x, slabCenter.y, slabCenter.z);
      slabBody.quaternion.set(quat.x, quat.y, quat.z, quat.w);
      this.world.addBody(slabBody);

      // Guardrails (physical + instanced visuals)
      if (levelCfg.guardrails === 'both') {
        const railOffset = halfW + 1.35;
        for (const side of [1, -1]) {
          const rPos = mid.clone().addScaledVector(right, side * railOffset).addScaledVector(up, 0.55);
          const railBody = new CANNON.Body({ mass: 0 });
          railBody.addShape(new CANNON.Box(new CANNON.Vec3(0.28, 0.75, segLen * 0.5 + 0.2)));
          railBody.position.set(rPos.x, rPos.y, rPos.z);
          railBody.quaternion.set(quat.x, quat.y, quat.z, quat.w);
          this.world.addBody(railBody);

          guardVisuals.push({ pos: rPos, quat: quat.clone(), len: segLen + 0.15 });
          if (levelCfg.id === 'midnight' && i % 2 === 0) {
            neonVisuals.push({
              pos: rPos.clone().addScaledVector(up, 0.32),
              quat: quat.clone(),
              len: segLen * 0.85,
              side,
            });
          }
        }
      }
    }

    // Batch visual guardrails with InstancedMesh for high FPS
    if (guardVisuals.length > 0) {
      const gGeo = new THREE.BoxGeometry(0.22, 0.52, 1);
      const gMat = new THREE.MeshStandardMaterial({
        color: levelCfg.id === 'midnight' ? 0x2a3342 : 0x9aa4b2,
        metalness: 0.65,
        roughness: 0.38,
      });
      const inst = new THREE.InstancedMesh(gGeo, gMat, guardVisuals.length);
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.userData.disposable = true;
      const m4 = new THREE.Matrix4();
      const sVec = new THREE.Vector3();
      guardVisuals.forEach((gv, idx) => {
        sVec.set(1, 1, gv.len);
        m4.compose(gv.pos, gv.quat, sVec);
        inst.setMatrixAt(idx, m4);
      });
      this.scene.add(inst);
    }

    // Neon edge strips for Midnight GP (MeshStandardMaterial emissive)
    if (neonVisuals.length > 0) {
      const nGeo = new THREE.BoxGeometry(0.14, 0.12, 1);
      const cyanMat = new THREE.MeshStandardMaterial({ color: 0x00e5ff, emissive: 0x00e5ff, emissiveIntensity: 2.1 });
      const magMat = new THREE.MeshStandardMaterial({ color: 0xff2a6d, emissive: 0xff2a6d, emissiveIntensity: 2.1 });
      const leftList = neonVisuals.filter((v) => v.side > 0);
      const rightList = neonVisuals.filter((v) => v.side < 0);
      const makeNeonInst = (list, mat) => {
        const im = new THREE.InstancedMesh(nGeo, mat, list.length);
        im.userData.disposable = true;
        const m4 = new THREE.Matrix4();
        const sVec = new THREE.Vector3();
        list.forEach((nv, idx) => {
          sVec.set(1, 1, nv.len);
          m4.compose(nv.pos, nv.quat, sVec);
          im.setMatrixAt(idx, m4);
        });
        this.scene.add(im);
      };
      makeNeonInst(leftList, cyanMat);
      makeNeonInst(rightList, magMat);
    }

    // Add 2 stunt jump ramps on Dockyard Gymkhana
    if (levelCfg.id === 'dockyard') {
      this._addJumpRamp(new THREE.Vector3(75, 0.5, 110), 0.35, 10, 2.1, 12);
      this._addJumpRamp(new THREE.Vector3(145, 0.5, -100), -Math.PI * 0.65, 10, 1.9, 11);
    }
  }

  _addJumpRamp(pos, yaw, width, height, length) {
    const pitch = Math.atan2(height, length);
    const rampMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.65, metalness: 0.2 });
    const geo = new THREE.BoxGeometry(width, 0.5, length);
    const mesh = new THREE.Mesh(geo, rampMat);
    mesh.position.set(pos.x, pos.y + height * 0.35, pos.z);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw;
    mesh.rotation.x = -pitch;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const body = new CANNON.Body({ mass: 0 });
    body.userData = { surface: 'concrete' };
    body.addShape(new CANNON.Box(new CANNON.Vec3(width * 0.5, 0.25, length * 0.5)));
    body.position.set(mesh.position.x, mesh.position.y, mesh.position.z);
    body.quaternion.set(mesh.quaternion.x, mesh.quaternion.y, mesh.quaternion.z, mesh.quaternion.w);
    this.world.addBody(body);
  }

  _buildTerrain(samples, levelCfg) {
    // Compute bounding box around track + margin
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of samples) {
      if (s.pos.x < minX) minX = s.pos.x;
      if (s.pos.x > maxX) maxX = s.pos.x;
      if (s.pos.z < minZ) minZ = s.pos.z;
      if (s.pos.z > maxZ) maxZ = s.pos.z;
    }
    const pad = 260;
    minX = Math.floor((minX - pad) / 10) * 10;
    maxX = Math.ceil((maxX + pad) / 10) * 10;
    minZ = Math.floor((minZ - pad) / 10) * 10;
    maxZ = Math.ceil((maxZ + pad) / 10) * 10;

    const span = Math.max(maxX - minX, maxZ - minZ);
    const gridN = 152;
    const elemSize = span / gridN;
    const startX = minX;
    const startZ = minZ + gridN * elemSize;

    const roadHalf = levelCfg.roadWidth * 0.5 + 3.4;
    const clearSkirt = roadHalf + Math.max(4.8, elemSize * 0.95);
    const blendSpan = 30;

    // Matrix[ix][iy] for Cannon Heightfield (worldX = startX + ix * elemSize, worldZ = startZ - iy * elemSize)
    const matrix = [];
    for (let ix = 0; ix <= gridN; ix++) {
      const col = [];
      const wx = startX + ix * elemSize;
      for (let iy = 0; iy <= gridN; iy++) {
        const wz = startZ - iy * elemSize;
        let h = levelCfg.terrainHeight(wx, wz);

        // Check every road sample so switchbacks & tight mountain hairpins stay 100% unblocked
        let bestD2 = Infinity;
        let roadY = 0;
        for (let k = 0; k < samples.length; k++) {
          const sp = samples[k].pos;
          const dx = wx - sp.x;
          const dz = wz - sp.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            roadY = sp.y;
          }
        }
        const dist = Math.sqrt(bestD2);
        const corridorY = roadY - 0.68;
        if (dist <= clearSkirt) {
          h = Math.min(h, corridorY);
        } else if (dist < clearSkirt + blendSpan) {
          const blend = smoothstep(clearSkirt, clearSkirt + blendSpan, dist);
          h = corridorY * (1 - blend) + h * blend;
        }
        col.push(h);
      }
      matrix.push(col);
    }

    // Physics Heightfield
    const hfShape = new CANNON.Heightfield(matrix, { elementSize: elemSize });
    const hfBody = new CANNON.Body({ mass: 0 });
    hfBody.userData = { surface: levelCfg.surface === 'gravel' ? 'sand' : 'grass' };
    hfBody.addShape(hfShape);
    hfBody.position.set(startX, 0, startZ);
    hfBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(hfBody);

    // Visual Terrain Mesh matching exact Heightfield vertices
    const verts = [];
    const uvs = [];
    const colors = [];
    const idx = [];

    for (let ix = 0; ix <= gridN; ix++) {
      const wx = startX + ix * elemSize;
      for (let iy = 0; iy <= gridN; iy++) {
        const wz = startZ - iy * elemSize;
        const wy = matrix[ix][iy];
        verts.push(wx, wy, wz);
        uvs.push(ix / gridN, iy / gridN);

        // Subtle vertex tinting (snow on alpine peaks, terracotta cliff bands on desert mesas, sand near ocean)
        let r = 1, g = 1, b = 1;
        if (levelCfg.id === 'alpine' && wy > 68) {
          const snow = Math.min(1, (wy - 68) / 22);
          r = 1 + snow * 0.55;
          g = 1 + snow * 0.55;
          b = 1 + snow * 0.6;
        } else if (levelCfg.id === 'rally' && wy > 14) {
          const cliff = Math.min(1, (wy - 14) / 14);
          const band = Math.sin(wy * 0.85) * 0.08;
          r = 1.0 - cliff * 0.14 + band;
          g = 1.0 - cliff * 0.30 + band * 0.5;
          b = 1.0 - cliff * 0.36;
        } else if (levelCfg.hasOcean && wy < levelCfg.oceanY + 4) {
          r = 1.15;
          g = 1.05;
          b = 0.85;
        }
        colors.push(r, g, b);
      }
    }

    for (let ix = 0; ix < gridN; ix++) {
      for (let iy = 0; iy < gridN; iy++) {
        const a = ix * (gridN + 1) + iy;
        const b = (ix + 1) * (gridN + 1) + iy;
        const c = (ix + 1) * (gridN + 1) + (iy + 1);
        const d = ix * (gridN + 1) + (iy + 1);
        idx.push(a, b, d);
        idx.push(b, c, d);
      }
    }

    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    tGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    tGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    tGeo.setIndex(idx);
    tGeo.computeVertexNormals();

    const tMat = new THREE.MeshStandardMaterial({
      map: this.textures.getTerrainTexture(levelCfg.terrainTheme),
      roughness: 0.94,
      metalness: 0.02,
      vertexColors: true,
    });
    const terrainMesh = new THREE.Mesh(tGeo, tMat);
    terrainMesh.receiveShadow = true;
    terrainMesh.userData.disposable = true;
    this.scene.add(terrainMesh);

    this.getTerrainHeightAt = (wx, wz) => {
      const fx = (wx - startX) / elemSize;
      const fy = (startZ - wz) / elemSize;
      const ix = Math.max(0, Math.min(gridN - 1, Math.floor(fx)));
      const iy = Math.max(0, Math.min(gridN - 1, Math.floor(fy)));
      const tx = Math.max(0, Math.min(1, fx - ix));
      const ty = Math.max(0, Math.min(1, fy - iy));
      const h00 = matrix[ix][iy];
      const h10 = matrix[ix + 1][iy];
      const h01 = matrix[ix][iy + 1];
      const h11 = matrix[ix + 1][iy + 1];
      return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
    };
  }

  _buildCheckpoints(samples, levelCfg, isClosed) {
    const count = 8;
    const checkpoints = [];
    const halfW = levelCfg.roadWidth * 0.5;

    for (let c = 0; c < count; c++) {
      const idx =
        c === 0
          ? 2
          : !isClosed && c === count - 1
          ? samples.length - 4
          : Math.floor((c / count) * (samples.length - 3));
      const s = samples[idx];
      checkpoints.push({
        index: c,
        pos: s.pos.clone(),
        tan: s.tan.clone(),
        radius: halfW + 6,
      });

      // Start/Finish Arch at c === 0, and Final Finish Arch on stage
      if (c === 0 || (!isClosed && c === count - 1)) {
        const arch = new THREE.Group();
        arch.position.copy(s.pos);
        const m4 = new THREE.Matrix4().makeBasis(s.right, s.up, s.tan);
        arch.quaternion.setFromRotationMatrix(m4);

        const archGlb = ModelCache.clone('start_arch');
        if (archGlb) {
          archGlb.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(archGlb);
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);
          const targetSpan = levelCfg.roadWidth + 2.4;
          const sc = targetSpan / Math.max(0.2, size.x);
          const pivot = new THREE.Group();
          archGlb.position.set(-center.x, -box.min.y, -center.z);
          pivot.add(archGlb);
          pivot.scale.setScalar(sc);
          arch.add(pivot);
        } else {
          const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.6, roughness: 0.3 });
          const pL = new THREE.Mesh(new THREE.BoxGeometry(0.8, 6.2, 0.8), pillarMat);
          pL.position.set(halfW + 0.6, 3.1, 0);
          const pR = pL.clone();
          pR.position.x = -(halfW + 0.6);
          const bannerMat = new THREE.MeshStandardMaterial({
            map: this.textures.getStartFinishTexture(),
            emissive: c === 0 ? 0x112233 : 0x221100,
            roughness: 0.4,
          });
          const banner = new THREE.Mesh(new THREE.BoxGeometry(levelCfg.roadWidth + 1.8, 1.4, 0.6), bannerMat);
          banner.position.set(0, 5.8, 0);
          arch.add(pL, pR, banner);
        }

        // Road start strip using MeshStandardMaterial
        const strip = new THREE.Mesh(
          new THREE.PlaneGeometry(levelCfg.roadWidth, 2.4),
          new THREE.MeshStandardMaterial({
            map: this.textures.getStartFinishTexture(),
            roughness: 0.75,
            polygonOffset: true,
            polygonOffsetFactor: -3,
          })
        );
        strip.rotation.x = -Math.PI / 2;
        strip.position.y = 0.04;
        strip.receiveShadow = true;

        arch.add(strip);
        this.scene.add(arch);
      }
    }

    if (!isClosed) {
      // Ensure final checkpoint is near end of stage
      const endS = samples[samples.length - 4];
      checkpoints[checkpoints.length - 1] = {
        index: checkpoints.length - 1,
        pos: endS.pos.clone(),
        tan: endS.tan.clone(),
        radius: halfW + 8,
      };
    }

    return checkpoints;
  }

  _addInstancedGlb(key, worldMatrices) {
    if (!worldMatrices || worldMatrices.length === 0) return;
    const template = ModelCache.clone(key);
    if (!template) return;
    template.updateMatrixWorld(true);

    const tempMat = new THREE.Matrix4();
    template.traverse((child) => {
      if (!child.isMesh) return;
      const inst = new THREE.InstancedMesh(child.geometry, child.material, worldMatrices.length);
      inst.castShadow = true;
      inst.receiveShadow = true;
      for (let i = 0; i < worldMatrices.length; i++) {
        tempMat.multiplyMatrices(worldMatrices[i], child.matrixWorld);
        inst.setMatrixAt(i, tempMat);
      }
      inst.instanceMatrix.needsUpdate = true;
      this.scene.add(inst);
    });
  }

  _isNearRoad(wx, wz, samples, minClearDist) {
    const minD2 = minClearDist * minClearDist;
    for (let k = 0; k < samples.length; k++) {
      const sp = samples[k].pos;
      const dx = wx - sp.x;
      const dz = wz - sp.z;
      if (dx * dx + dz * dz < minD2) return true;
    }
    return false;
  }

  _buildScenery(samples, levelCfg) {
    const halfW = levelCfg.roadWidth * 0.5;
    const propType = levelCfg.props;
    const minPropClear = halfW + 4.8;

    // Trees / Cacti / Lamp posts / Containers
    const treePositions = [];
    const lampPositions = [];
    const rockPositions = [];
    const containerSpecs = [];

    for (let i = 4; i < samples.length - 4; i += 2) {
      const s = samples[i];
      const side = i % 4 === 0 ? 1 : -1;

      if (propType === 'coastal' || propType === 'alpine' || propType === 'autobahn') {
        const dist = halfW + 8.5 + ((i * 17) % 24);
        const p = s.pos.clone().addScaledVector(s.right, side * dist);
        if (!this._isNearRoad(p.x, p.z, samples, minPropClear)) {
          const gy = this.getTerrainHeightAt ? this.getTerrainHeightAt(p.x, p.z) : levelCfg.terrainHeight(p.x, p.z);
          if (gy > (levelCfg.oceanY ?? -999) + 2) {
            p.y = gy - 0.18;
            treePositions.push({ pos: p, scale: 0.9 + ((i * 13) % 7) * 0.14 });
          }
        }
        // Scatter rocky alpine/coastal outcrops further off the road shoulder
        if ((propType === 'alpine' || propType === 'coastal') && i % 8 === 0) {
          const rDist = halfW + 13 + ((i * 23) % 26);
          const rp = s.pos.clone().addScaledVector(s.right, -side * rDist);
          if (!this._isNearRoad(rp.x, rp.z, samples, halfW + 6.5)) {
            rp.y = this.getTerrainHeightAt ? this.getTerrainHeightAt(rp.x, rp.z) : levelCfg.terrainHeight(rp.x, rp.z);
            if (rp.y > (levelCfg.oceanY ?? -999) + 2) {
              rockPositions.push({ pos: rp, scale: 1.1 + ((i * 5) % 4) * 0.45 });
            }
          }
        }
      }

      if (propType === 'rally' && i % 3 === 0) {
        const dist = halfW + 7.5 + ((i * 19) % 24);
        const p = s.pos.clone().addScaledVector(s.right, side * dist);
        if (!this._isNearRoad(p.x, p.z, samples, minPropClear)) {
          p.y = (this.getTerrainHeightAt ? this.getTerrainHeightAt(p.x, p.z) : levelCfg.terrainHeight(p.x, p.z)) - 0.15;
          if (i % 6 === 0) rockPositions.push({ pos: p, scale: 1.2 + ((i * 7) % 5) * 0.5 });
          else treePositions.push({ pos: p, scale: 0.9 + ((i * 11) % 5) * 0.15 }); // cacti!
        }
      }

      if (propType === 'midnight' && i % 6 === 0) {
        const p = s.pos.clone().addScaledVector(s.right, side * (halfW + 2.2));
        lampPositions.push({ pos: p, tan: s.tan, side });
      }

      if (propType === 'dockyard' && i % 8 === 0) {
        const dist = halfW + 6.0 + ((i * 7) % 8);
        const p = s.pos.clone().addScaledVector(s.right, side * dist);
        if (!this._isNearRoad(p.x, p.z, samples, halfW + 4.2)) {
          p.y = 0.4;
          containerSpecs.push({ pos: p, tan: s.tan, colorIdx: i % 4 });
        }
      }
    }

    // Render Desert GLB Trees or Realistic Multi-Tiered Instanced Pine/Cypress Trees
    if (treePositions.length > 0) {
      if (propType === 'rally') {
        if (ModelCache.has('desert_tree')) {
          const matrices = treePositions.map((t, idx) => {
            const sc = 0.55 * t.scale;
            const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), idx * 1.4);
            return new THREE.Matrix4().compose(
              new THREE.Vector3(t.pos.x, t.pos.y - 0.15, t.pos.z),
              q,
              new THREE.Vector3(sc, sc, sc)
            );
          });
          this._addInstancedGlb('desert_tree', matrices);
        }
      } else {
        // Multi-tiered organic pine / cypress trees with natural foliage variation & Alpine snow tips
        const makeWobbledCone = (rad, h, radSegs, seed) => {
          const g = new THREE.ConeGeometry(rad, h, radSegs, 3);
          const posAttr = g.attributes.position;
          for (let v = 0; v < posAttr.count; v++) {
            const vx = posAttr.getX(v);
            const vy = posAttr.getY(v);
            const vz = posAttr.getZ(v);
            if (vy < h * 0.42) {
              const wobble = 1.0 + 0.16 * Math.sin(vx * 3.1 + seed) * Math.cos(vz * 3.1 - seed);
              posAttr.setX(v, vx * wobble);
              posAttr.setZ(v, vz * wobble);
            }
          }
          g.computeVertexNormals();
          return g;
        };

        const trunkGeo = new THREE.CylinderGeometry(0.18, 0.44, 4.2, 7);
        const trunkMat = new THREE.MeshStandardMaterial({ color: 0x453120, roughness: 0.94 });
        const bough1Geo = makeWobbledCone(2.45, 3.5, 9, 1.1);
        const bough2Geo = makeWobbledCone(1.88, 3.1, 9, 2.4);
        const bough3Geo = makeWobbledCone(1.22, 2.6, 8, 3.7);

        const baseLeafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0.02 });
        const tipLeafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.02 });

        const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
        const boughs1 = new THREE.InstancedMesh(bough1Geo, baseLeafMat, treePositions.length);
        const boughs2 = new THREE.InstancedMesh(bough2Geo, baseLeafMat, treePositions.length);
        const boughs3 = new THREE.InstancedMesh(bough3Geo, tipLeafMat, treePositions.length);

        [trunks, boughs1, boughs2, boughs3].forEach((im) => {
          im.castShadow = true;
          im.receiveShadow = true;
          im.userData.disposable = true;
        });

        const m4 = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const scVec = new THREE.Vector3();
        const posVec = new THREE.Vector3();
        const upAxis = new THREE.Vector3(0, 1, 0);
        const cBody = new THREE.Color();
        const cTip = new THREE.Color();

        treePositions.forEach((t, idx) => {
          const s = t.scale;
          q.setFromAxisAngle(upAxis, idx * 1.37);
          scVec.set(s, s, s);

          posVec.set(t.pos.x, t.pos.y + 1.9 * s, t.pos.z);
          m4.compose(posVec, q, scVec);
          trunks.setMatrixAt(idx, m4);

          posVec.set(t.pos.x, t.pos.y + 3.2 * s, t.pos.z);
          m4.compose(posVec, q, scVec);
          boughs1.setMatrixAt(idx, m4);

          posVec.set(t.pos.x, t.pos.y + 5.0 * s, t.pos.z);
          m4.compose(posVec, q, scVec);
          boughs2.setMatrixAt(idx, m4);

          posVec.set(t.pos.x, t.pos.y + 6.7 * s, t.pos.z);
          m4.compose(posVec, q, scVec);
          boughs3.setMatrixAt(idx, m4);

          const shade = 0.82 + ((idx * 17) % 10) * 0.036;
          if (propType === 'alpine') {
            cBody.setRGB(0.11 * shade, 0.25 * shade, 0.16 * shade);
            const snowAmt = t.pos.y > 46 ? Math.min(1, (t.pos.y - 46) / 28) : 0;
            cTip.copy(cBody).lerp(new THREE.Color(0xdbe8f5), 0.18 + snowAmt * 0.72);
          } else {
            cBody.setRGB(0.15 * shade, 0.36 * shade, 0.17 * shade);
            cTip.setRGB(0.20 * shade, 0.44 * shade, 0.21 * shade);
          }
          boughs1.setColorAt(idx, cBody);
          boughs2.setColorAt(idx, cBody);
          boughs3.setColorAt(idx, cTip);
        });

        boughs1.instanceColor.needsUpdate = true;
        boughs2.instanceColor.needsUpdate = true;
        boughs3.instanceColor.needsUpdate = true;
        this.scene.add(trunks, boughs1, boughs2, boughs3);
      }
    }

    // Instanced Natural Boulders (GLB rock_1 & rock_2) along Rally dunes, Alpine mountains & Coastal cliffs
    if (rockPositions.length > 0 && ModelCache.has('rock_1') && ModelCache.has('rock_2')) {
      const m1 = [];
      const m2 = [];
      const allRocks = [...rockPositions];
      if (propType === 'rally') {
        for (let i = 5; i < samples.length - 5; i += 5) {
          const s = samples[i];
          const side = i % 2 === 0 ? -1 : 1;
          const dist = halfW + 24 + ((i * 29) % 45);
          const p = s.pos.clone().addScaledVector(s.right, side * dist);
          if (this._isNearRoad(p.x, p.z, samples, minPropClear)) continue;
          p.y = this.getTerrainHeightAt ? this.getTerrainHeightAt(p.x, p.z) : levelCfg.terrainHeight(p.x, p.z);
          allRocks.push({ pos: p, scale: 1.4 + ((i * 3) % 5) * 0.45 });
        }
      }
      allRocks.forEach((r, idx) => {
        const sc = r.scale * 0.95;
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), idx * 1.15);
        const mat4 = new THREE.Matrix4().compose(
          new THREE.Vector3(r.pos.x, r.pos.y - 0.45, r.pos.z),
          q,
          new THREE.Vector3(sc, sc, sc)
        );
        if (idx % 2 === 0) m1.push(mat4);
        else m2.push(mat4);
      });
      this._addInstancedGlb('rock_1', m1);
      this._addInstancedGlb('rock_2', m2);
    }

    // Instanced GLB Track Barriers along outer curves on Rally / Circuit tracks
    if ((propType === 'rally' || propType === 'coastal' || propType === 'midnight') && ModelCache.has('barrier_red')) {
      const template = ModelCache.clone('barrier_red');
      template.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(template);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const sc = 2.6 / Math.max(0.1, size.x);

      const redMats = [];
      const whiteMats = [];
      const localOffset = new THREE.Matrix4().compose(
        new THREE.Vector3(-center.x * sc, -box.min.y * sc, -center.z * sc),
        new THREE.Quaternion(),
        new THREE.Vector3(sc, sc, sc)
      );

      for (let i = 6; i < samples.length - 6; i += 4) {
        const sPrev = samples[i - 2];
        const sNext = samples[i + 2];
        const turnDot = sPrev.tan.dot(sNext.tan);
        if (turnDot > 0.997 && propType !== 'rally') continue;
        if (propType === 'rally' && turnDot > 0.997 && i % 8 !== 0) continue;

        const s = samples[i];
        const crossY = new THREE.Vector3().crossVectors(sPrev.tan, sNext.tan).y;
        const outerSide = crossY >= 0 ? -1 : 1;
        const bPos = s.pos.clone().addScaledVector(s.right, outerSide * (halfW + 1.35));
        const yaw = Math.atan2(s.tan.x, s.tan.z) + Math.PI * 0.5;
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        const worldMat = new THREE.Matrix4().compose(bPos, q, new THREE.Vector3(1, 1, 1)).multiply(localOffset);

        if ((i / 4) % 2 === 0) redMats.push(worldMat);
        else whiteMats.push(worldMat);
      }
      if (redMats.length > 0) this._addInstancedGlb('barrier_red', redMats);
      if (whiteMats.length > 0) this._addInstancedGlb('barrier_white', whiteMats);
    }

    // Roadside Stacked Tire Barriers & Yellow/Black Chevron Corner Signs on Rally
    if (propType === 'rally') {
      const tireStackPos = [];
      const chevronSpecs = [];
      for (let i = 8; i < samples.length - 8; i += 3) {
        const sPrev = samples[i - 2];
        const sNext = samples[i + 2];
        const turnDot = sPrev.tan.dot(sNext.tan);
        if (turnDot > 0.994) continue;
        const s = samples[i];
        const crossY = new THREE.Vector3().crossVectors(sPrev.tan, sNext.tan).y;
        const outerSide = crossY >= 0 ? -1 : 1;
        const tp = s.pos.clone().addScaledVector(s.right, outerSide * (halfW + 2.4));
        tireStackPos.push(tp);
        if (i % 9 === 0) {
          chevronSpecs.push({
            pos: s.pos.clone().addScaledVector(s.right, outerSide * (halfW + 3.4)),
            yaw: Math.atan2(s.tan.x, s.tan.z),
          });
        }
      }

      if (tireStackPos.length > 0) {
        const tireGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.85, 12);
        const tireMat = new THREE.MeshStandardMaterial({ color: 0x1e2025, roughness: 0.88, metalness: 0.05 });
        const tireInst = new THREE.InstancedMesh(tireGeo, tireMat, tireStackPos.length * 2);
        tireInst.castShadow = true;
        tireInst.receiveShadow = true;
        tireInst.userData.disposable = true;
        const m4 = new THREE.Matrix4();
        tireStackPos.forEach((p, idx) => {
          m4.makeTranslation(p.x, p.y + 0.42, p.z);
          tireInst.setMatrixAt(idx * 2, m4);
          m4.makeTranslation(p.x + 0.75, p.y + 0.42, p.z + 0.2);
          tireInst.setMatrixAt(idx * 2 + 1, m4);
        });
        this.scene.add(tireInst);
      }

      if (chevronSpecs.length > 0) {
        const postGeo = new THREE.BoxGeometry(0.12, 1.8, 0.12);
        const signGeo = new THREE.BoxGeometry(1.1, 0.75, 0.08);
        const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 });
        const signMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 });
        const posts = new THREE.InstancedMesh(postGeo, postMat, chevronSpecs.length);
        const signs = new THREE.InstancedMesh(signGeo, signMat, chevronSpecs.length);
        posts.userData.disposable = true;
        signs.userData.disposable = true;
        const m4 = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        chevronSpecs.forEach((cs, idx) => {
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), cs.yaw);
          m4.compose(new THREE.Vector3(cs.pos.x, cs.pos.y + 0.9, cs.pos.z), q, new THREE.Vector3(1, 1, 1));
          posts.setMatrixAt(idx, m4);
          m4.compose(new THREE.Vector3(cs.pos.x, cs.pos.y + 1.85, cs.pos.z), q, new THREE.Vector3(1, 1, 1));
          signs.setMatrixAt(idx, m4);
        });
        this.scene.add(posts, signs);
      }
    }

    // Midnight Floodlight Towers + Illuminated Grandstand
    if (lampPositions.length > 0) {
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 });
      const bulbMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, emissive: 0xdbeafe, emissiveIntensity: 1.8 });
      const poleGeo = new THREE.BoxGeometry(0.25, 7.5, 0.25);
      const bulbGeo = new THREE.BoxGeometry(1.6, 0.35, 0.6);

      const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPositions.length);
      const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, lampPositions.length);
      poles.userData.disposable = true;
      bulbs.userData.disposable = true;
      const m4 = new THREE.Matrix4();
      lampPositions.forEach((lp, idx) => {
        m4.makeTranslation(lp.pos.x, lp.pos.y + 3.75, lp.pos.z);
        poles.setMatrixAt(idx, m4);
        m4.makeTranslation(lp.pos.x, lp.pos.y + 7.4, lp.pos.z);
        bulbs.setMatrixAt(idx, m4);
      });
      this.scene.add(poles, bulbs);

      // Add brighter floodlight PointLights along Neon Midnight circuit for crisp night visibility
      for (let i = 0; i < lampPositions.length; i += 3) {
        const lp = lampPositions[i];
        const pt = new THREE.PointLight(0xa5cbff, 26, 68, 1.25);
        pt.position.set(lp.pos.x, lp.pos.y + 7.2, lp.pos.z);
        this.scene.add(pt);
      }

      // Grandstand & illuminated skyline towers beside Neon Midnight GP
      const stand = new THREE.Mesh(
        new THREE.BoxGeometry(12, 11, 70),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 })
      );
      stand.position.set(-22, 5.5, 90);
      stand.userData.disposable = true;
      this.scene.add(stand);

      const cityMat = new THREE.MeshStandardMaterial({ color: 0x141d30, roughness: 0.6 });
      const winGlowMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 1.3 });
      for (let k = 0; k < 12; k++) {
        const angle = (k / 12) * Math.PI * 2;
        const bx = 160 + Math.cos(angle) * 340;
        const bz = 40 + Math.sin(angle) * 340;
        const bh = 38 + (k * 13) % 48;
        const tower = new THREE.Mesh(new THREE.BoxGeometry(22, bh, 22), cityMat);
        tower.position.set(bx, bh * 0.5 - 1, bz);
        tower.userData.disposable = true;
        const band = new THREE.Mesh(new THREE.BoxGeometry(22.4, 1.4, 22.4), winGlowMat);
        band.position.set(bx, bh * 0.72, bz);
        band.userData.disposable = true;
        this.scene.add(tower, band);
      }
    }

    // Dockyard Shipping Containers + Giant Port Cranes
    if (containerSpecs.length > 0) {
      const palette = [0xc0392b, 0x2980b9, 0xd35400, 0x27ae60];
      containerSpecs.forEach((cs) => {
        const cMesh = new THREE.Mesh(
          new THREE.BoxGeometry(3.2, 3.0, 7.5),
          new THREE.MeshStandardMaterial({ color: palette[cs.colorIdx], roughness: 0.65, metalness: 0.25 })
        );
        cMesh.position.set(cs.pos.x, cs.pos.y + 1.5, cs.pos.z);
        cMesh.rotation.y = Math.atan2(cs.tan.x, cs.tan.z);
        cMesh.castShadow = true;
        cMesh.receiveShadow = true;
        this.scene.add(cMesh);

        // Physics box for container so you can collide with it!
        const cBody = new CANNON.Body({ mass: 0 });
        cBody.addShape(new CANNON.Box(new CANNON.Vec3(1.6, 1.5, 3.75)));
        cBody.position.set(cMesh.position.x, cMesh.position.y, cMesh.position.z);
        cBody.quaternion.set(cMesh.quaternion.x, cMesh.quaternion.y, cMesh.quaternion.z, cMesh.quaternion.w);
        this.world.addBody(cBody);
      });

      // Tall harbor cranes
      for (const cx of [70, 210]) {
        const crane = new THREE.Group();
        const steelMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.5, metalness: 0.5 });
        const leg = new THREE.Mesh(new THREE.BoxGeometry(2.2, 26, 2.2), steelMat);
        leg.position.y = 13;
        const boom = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.8, 34), steelMat);
        boom.position.set(0, 25, 8);
        crane.add(leg, boom);
        crane.position.set(cx, 0, 150);
        this.scene.add(crane);
      }
    }

    // Autobahn Rotating Wind Turbines + Highway Gantries
    if (propType === 'autobahn') {
      const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4 });
      for (const [wx, wz] of [[-95, 160], [-110, 380], [430, 120], [440, -140]]) {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.2, 34, 10), whiteMat);
        tower.position.set(wx, 17, wz);
        tower.castShadow = true;
        this.scene.add(tower);

        const rotor = new THREE.Group();
        rotor.position.set(wx, 34, wz);
        for (let b = 0; b < 3; b++) {
          const blade = new THREE.Mesh(new THREE.BoxGeometry(0.7, 13, 0.25), whiteMat);
          const pivot = new THREE.Group();
          blade.position.y = 6.5;
          pivot.add(blade);
          pivot.rotation.z = (b * Math.PI * 2) / 3;
          rotor.add(pivot);
        }
        this.scene.add(rotor);
        this.animatedProps.push({ type: 'rotor', obj: rotor, speed: 1.4 });
      }
    }
  }

  _buildCoins(samples, levelCfg) {
    const coins = [];
    const n = samples.length;
    const halfW = levelCfg.roadWidth * 0.5;
    const count = 28;

    const rimGeo = new THREE.TorusGeometry(0.64, 0.085, 14, 32);
    const faceGeo = new THREE.CylinderGeometry(0.59, 0.59, 0.11, 28);
    faceGeo.rotateX(Math.PI * 0.5);
    const haloGeo = new THREE.RingGeometry(0.78, 0.87, 32);
    const orbitGeo = new THREE.TorusGeometry(0.86, 0.025, 8, 32);
    const sparkGemGeo = new THREE.OctahedronGeometry(0.085, 0);

    const goldRimMat = new THREE.MeshStandardMaterial({
      color: 0xffe066,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.55,
      metalness: 0.92,
      roughness: 0.14,
      envMapIntensity: 1.4,
    });
    const goldFaceMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.getCoinTexture(false),
      emissive: 0xd97706,
      emissiveIntensity: 0.36,
      metalness: 0.84,
      roughness: 0.16,
      envMapIntensity: 1.35,
    });
    const goldHaloMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const bonusRimMat = new THREE.MeshStandardMaterial({
      color: 0x7df9ff,
      emissive: 0x06b6d4,
      emissiveIntensity: 0.78,
      metalness: 0.92,
      roughness: 0.12,
      envMapIntensity: 1.45,
    });
    const bonusFaceMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.getCoinTexture(true),
      emissive: 0x0284c7,
      emissiveIntensity: 0.45,
      metalness: 0.86,
      roughness: 0.14,
      envMapIntensity: 1.4,
    });
    const bonusHaloMat = new THREE.MeshBasicMaterial({
      color: 0x38f2ff,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    for (let i = 0; i < count; i++) {
      const sIdx = Math.min(n - 6, Math.max(12, Math.round(12 + (i / count) * (n - 20))));
      const sPrev = samples[Math.max(0, sIdx - 3)];
      const sNext = samples[Math.min(n - 1, sIdx + 3)];
      const crossY = new THREE.Vector3().crossVectors(sPrev.tan, sNext.tan).y;
      const turnAmt = Math.abs(crossY);

      const isBonus = i % 4 === 2;
      let laneFrac = 0;
      if (turnAmt > 0.04) {
        // Place normal coins near inside racing apex, bonus coins on wider high-speed drift line
        const apexSide = crossY > 0 ? 1 : -1;
        laneFrac = isBonus ? -apexSide * 0.48 : apexSide * 0.42;
      } else {
        laneFrac = (i % 3 - 1) * 0.34;
      }

      const s = samples[sIdx];
      const pos = s.pos
        .clone()
        .addScaledVector(s.right, laneFrac * halfW * 0.75)
        .addScaledVector(s.up, isBonus ? 1.15 : 0.98);

      const coinGroup = new THREE.Group();
      const bodyGroup = new THREE.Group();
      const rim = new THREE.Mesh(rimGeo, isBonus ? bonusRimMat : goldRimMat);
      const face = new THREE.Mesh(faceGeo, isBonus ? bonusFaceMat : goldFaceMat);
      const halo = new THREE.Mesh(haloGeo, isBonus ? bonusHaloMat : goldHaloMat);
      bodyGroup.add(rim, face);

      // Tilted orbital energy ring with satellite spark gem
      const orbitPivot = new THREE.Group();
      orbitPivot.rotation.x = 0.58;
      orbitPivot.rotation.z = 0.25;
      const orbitRing = new THREE.Mesh(orbitGeo, isBonus ? bonusRimMat : goldRimMat);
      const sparkGem = new THREE.Mesh(sparkGemGeo, isBonus ? bonusHaloMat : goldHaloMat);
      sparkGem.position.set(0.86, 0, 0);
      orbitPivot.add(orbitRing, sparkGem);

      rim.userData.disposable =
        face.userData.disposable =
        halo.userData.disposable =
        orbitRing.userData.disposable =
        sparkGem.userData.disposable =
          true;
      coinGroup.add(bodyGroup, halo, orbitPivot);

      coinGroup.position.copy(pos);
      bodyGroup.rotation.y = i * 0.45;
      this.scene.add(coinGroup);

      coins.push({
        mesh: coinGroup,
        body: bodyGroup,
        halo,
        orbitPivot,
        pos,
        baseY: pos.y,
        phase: i * 0.55,
        value: isBonus ? 40 : 15,
        isBonus,
        pulling: false,
        collecting: false,
        collectTimer: 0,
        collected: false,
        respawnTimer: 0,
      });
    }
    return coins;
  }
}
