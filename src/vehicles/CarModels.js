import * as THREE from '../../vendor/three.module.min.js';
import { ModelCache } from '../graphics/ModelCache.js';
import { TextureLibrary } from '../graphics/ProceduralTextures.js';

const sharedTexLib = new TextureLibrary();
const recoloredTexCache = new Map();

function getRecoloredCarTexture(origMap, carId, paintHex) {
  if (!origMap || !origMap.image) return origMap;
  const targetCol = new THREE.Color(paintHex || '#00a8b5');
  const key = `${carId}_${origMap.uuid}_${targetCol.getHexString()}`;
  if (recoloredTexCache.has(key)) return recoloredTexCache.get(key);

  const img = origMap.image;
  const w = Math.min(1024, img.naturalWidth || img.width || 512);
  const h = Math.min(1024, img.naturalHeight || img.height || 512);
  if (!w || !h) return origMap;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const tr = Math.round(targetCol.r * 255);
  const tg = Math.round(targetCol.g * 255);
  const tb = Math.round(targetCol.b * 255);
  const baseLum = 0.54;

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx > 0 ? (mx - mn) / mx : 0;

    let isPaint = false;
    if (carId === 'hyper') {
      // Aventador atlas has saturated warm orange-gold paint vs neutral vents/tires & pure red taillights
      isPaint = r > b * 1.25 && g > r * 0.24 && sat > 0.24 && mx > 35;
    } else {
      isPaint = sat > 0.25 && mx > 35;
    }

    if (isPaint) {
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const shade = Math.max(0.58, Math.min(1.38, lum / baseLum));
      d[i] = Math.min(255, Math.round(tr * shade));
      d[i + 1] = Math.min(255, Math.round(tg * shade));
      d[i + 2] = Math.min(255, Math.round(tb * shade));
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = origMap.flipY;
  tex.wrapS = origMap.wrapS;
  tex.wrapT = origMap.wrapT;
  tex.colorSpace = origMap.colorSpace || THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  recoloredTexCache.set(key, tex);
  return tex;
}

function findWheelNodes(glb, id) {
  glb.updateMatrixWorld(true);
  const fullBox = new THREE.Box3().setFromObject(glb);
  const center = new THREE.Vector3();
  fullBox.getCenter(center);

  // Named Lamborghini Aventador wheels
  if (id === 'hyper') {
    const fl = glb.getObjectByName('Lamborghini_Aventador_Wheel_FL');
    const fr = glb.getObjectByName('Lamborghini_Aventador_Wheel_FR');
    const rl = glb.getObjectByName('Lamborghini_Aventador_Wheel_RL');
    const rr = glb.getObjectByName('Lamborghini_Aventador_Wheel_RR');
    if (fl && fr && rl && rr) return [fl, fr, rl, rr];
  }

  // Collect candidate wheel nodes (top-level wheel Group or single Mesh; GLTFLoader splits multi-material wheels into a Group)
  const isWheelName = (name) => {
    const n = (name || '').toLowerCase();
    return (
      (id === 'offroad' && n.startsWith('wheel')) ||
      (id === 'gtr' && n.startsWith('cylinder') && !n.includes('004'))
    );
  };

  const candidates = [];
  const box = new THREE.Box3();
  const c = new THREE.Vector3();

  glb.traverse((obj) => {
    if (obj === glb) return;
    if (!isWheelName(obj.name)) return;
    // Skip split primitive child meshes whose parent Group is already the wheel node
    if (obj.parent && isWheelName(obj.parent.name)) return;
    // Must contain at least one mesh (either itself or a child primitive)
    let hasMesh = obj.isMesh;
    if (!hasMesh && obj.children) {
      hasMesh = obj.children.some((ch) => ch.isMesh);
    }
    if (!hasMesh) return;

    box.setFromObject(obj);
    box.getCenter(c);
    if (Math.abs(c.x - center.x) > 0.45 && c.y < center.y + 0.1) {
      candidates.push({ obj, pos: c.clone() });
    }
  });

  if (candidates.length === 4) {
    const sortedZ = [...candidates].sort((a, b) => b.pos.z - a.pos.z);
    const fronts = sortedZ.slice(0, 2).sort((a, b) => b.pos.x - a.pos.x);
    const rears = sortedZ.slice(2, 4).sort((a, b) => b.pos.x - a.pos.x);
    return [fronts[0].obj, fronts[1].obj, rears[0].obj, rears[1].obj];
  }

  return [null, null, null, null];
}

export function buildCarModel(spec, paintHex = '#00a8b5', isPlayer = true) {
  const root = new THREE.Group();
  const { id, dimensions, wheelRadius, chassisYOffset } = spec;

  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = chassisYOffset;
  root.add(bodyGroup);

  const W = dimensions.width;
  const L = dimensions.length;

  const carbonTex = sharedTexLib.getCarbonFiberTexture();

  // Clean metallic body paint (subtle clearcoat: 0.6, roughness: 0.25 to avoid harsh door glare)
  const bodyPaintMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(paintHex || '#00a8b5'),
    metalness: 0.55,
    roughness: 0.25,
    clearcoat: 0.6,
    clearcoatRoughness: 0.16,
    reflectivity: 0.75,
    envMapIntensity: 1.05,
  });

  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: 0x1a1a1a,
    map: carbonTex,
    roughness: 0.52,
    metalness: 0.25,
    clearcoat: 0.2,
  });

  const windowMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b131e,
    transparent: true,
    opacity: 0.82,
    roughness: 0.22,
    metalness: 0.08,
    clearcoat: 0.25,
    envMapIntensity: 0.85,
  });

  const headLightMat = new THREE.MeshPhysicalMaterial({
    color: 0xe0f7ff,
    emissive: 0xe0f7ff,
    emissiveIntensity: 0.85,
    roughness: 0.12,
  });

  const tailLightMat = new THREE.MeshPhysicalMaterial({
    color: 0xff1a1a,
    emissive: 0xff1a1a,
    emissiveIntensity: 0.75,
    roughness: 0.18,
  });

  const sideLightMat = new THREE.MeshPhysicalMaterial({
    color: 0xff9900,
    emissive: 0xff8800,
    emissiveIntensity: 0.6,
    roughness: 0.2,
  });

  const tirePhysMat = new THREE.MeshPhysicalMaterial({
    color: 0x15171c,
    roughness: 0.88,
    metalness: 0.04,
  });

  const rimPhysMat = new THREE.MeshPhysicalMaterial({
    color: 0xc8d0da,
    roughness: 0.26,
    metalness: 0.82,
    clearcoat: 0.35,
  });

  const interiorMat = new THREE.MeshPhysicalMaterial({
    color: 0x2e3440,
    roughness: 0.68,
    metalness: 0.14,
    clearcoat: 0.12,
  });

  const clocksMat = new THREE.MeshPhysicalMaterial({
    color: 0x1e3a5f,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.75,
    roughness: 0.25,
  });

  const trimGunmetalMat = new THREE.MeshPhysicalMaterial({
    color: 0x22262e,
    roughness: 0.36,
    metalness: 0.45,
    clearcoat: 0.3,
  });

  const texturedPaintMats = [];
  const wheelMeshes = [];

  const upgradeMaterial = (origMat, isWheel = false) => {
    if (!origMat) return carbonMat;
    const n = (origMat.name || '').toLowerCase();

    if (origMat.map) {
      const baseMap = origMat.map;
      const m = new THREE.MeshPhysicalMaterial({
        map: getRecoloredCarTexture(baseMap, id, paintHex),
        color: new THREE.Color(0xffffff),
        metalness: 0.42,
        roughness: 0.24,
        clearcoat: 0.65,
        clearcoatRoughness: 0.14,
        reflectivity: 0.8,
        envMapIntensity: 1.05,
      });
      if (!isWheel) texturedPaintMats.push({ mat: m, origMap: baseMap });
      return m;
    }

    if (n.includes('window') || n.includes('glass')) return windowMat;
    if (n.includes('headlight')) return headLightMat;
    // In nissan-180mx.glb, 'Tailights' (charcoal) is shared by side mirrors & rear exhaust tips while 'Brakelights.001' is the red taillights
    if (id === 'gtr' && n === 'tailights') return trimGunmetalMat;
    if (n.includes('tailight') || n.includes('taillight') || n.includes('brakelight')) return tailLightMat;
    if (n.includes('sidelight')) return sideLightMat;
    if (n.includes('clocks')) return clocksMat;
    if (n.includes('tire')) return tirePhysMat;
    if (n.includes('breaks') || n.includes('caliper')) {
      return new THREE.MeshPhysicalMaterial({ color: 0xd91e36, roughness: 0.35, metalness: 0.45 });
    }
    // In nissan-180mx.glb wheel cylinders, the rubber tire material is named 'Body' while car paint is 'Body.001'
    if (isWheel && n.includes('body')) return tirePhysMat;
    if (n.includes('body')) return bodyPaintMat;
    if (n.includes('details 1.001') || n.includes('details 2') || n.includes('details 0.001') || n.includes('plate')) {
      return rimPhysMat;
    }
    if (n.includes('interior') || n.includes('chair')) {
      return interiorMat;
    }
    if (n.includes('detail') || n.includes('middle') || n.includes('cable') || n.includes('engine')) {
      return carbonMat;
    }
    return carbonMat;
  };

  let bodyHeightScaled = dimensions.height * 2;
  let bodyPivotY = -0.22;
  let glbScale = 1;
  let glbRootRef = null;
  let wheelArchInfo = null;

  const glb = ModelCache.clone(`car_${id}`);
  if (glb) {
    glbRootRef = glb;
    glb.position.set(0, 0, 0);
    glb.rotation.set(0, 0, 0);
    glb.scale.set(1, 1, 1);
    glb.updateMatrixWorld(true);

    const foundWheels = findWheelNodes(glb, id);
    const hasSeparateWheels = foundWheels.some(Boolean);
    const rawWheelBounds = foundWheels.map((w) => {
      if (!w) return null;
      const wb = new THREE.Box3().setFromObject(w);
      return {
        center: wb.getCenter(new THREE.Vector3()),
        size: wb.getSize(new THREE.Vector3()),
        minY: wb.min.y,
      };
    });

    foundWheels.forEach((w) => {
      if (w && w.parent) w.parent.remove(w);
    });
    glb.updateMatrixWorld(true);

    const bodyBox = new THREE.Box3().setFromObject(glb);
    const bodySize = new THREE.Vector3();
    const bodyCenter = new THREE.Vector3();
    bodyBox.getSize(bodySize);
    bodyBox.getCenter(bodyCenter);

    glb.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map(upgradeMaterial);
      } else {
        obj.material = upgradeMaterial(obj.material);
      }
    });

    glbScale = L / Math.max(0.1, bodySize.z);
    bodyHeightScaled = bodySize.y * glbScale;

    // Align wheel hubs and ground clearance directly from the GLB's own sculpted wheel arches
    let effectiveWheelRadius = wheelRadius;
    let desiredClearance = hasSeparateWheels ? 0.13 : 0.0;
    const hwDefault = spec.trackWidth * 0.5;
    const hlDefault = spec.wheelbase * 0.5;
    let wheelPositions = [
      { x: hwDefault, z: hlDefault },
      { x: -hwDefault, z: hlDefault },
      { x: hwDefault, z: -hlDefault },
      { x: -hwDefault, z: -hlDefault },
    ];

    if (hasSeparateWheels) {
      const radii = [];
      const clearances = [];
      wheelPositions = rawWheelBounds.map((rb, i) => {
        if (!rb) return wheelPositions[i];
        radii.push(rb.size.y * 0.5 * glbScale);
        clearances.push((bodyBox.min.y - rb.minY) * glbScale);
        return {
          x: (rb.center.x - bodyCenter.x) * glbScale,
          z: (rb.center.z - bodyCenter.z) * glbScale,
        };
      });
      if (radii.length > 0) {
        const avgR = radii.reduce((a, b) => a + b, 0) / radii.length;
        effectiveWheelRadius = Math.max(wheelRadius * 0.88, Math.min(wheelRadius * 1.03, avgR));
      }
      if (clearances.length > 0) {
        const avgC = clearances.reduce((a, b) => a + b, 0) / clearances.length;
        desiredClearance = Math.max(0.09, Math.min(0.17, avgC));
      }
    }

    const eqSag = 9.81 / Math.max(10, spec.suspension.stiffness);
    const eqCurrLen = Math.max(
      spec.suspension.restLength - spec.suspension.maxTravel,
      spec.suspension.restLength - eqSag
    );
    const attachY = chassisYOffset - 0.02;
    const eqWheelCenterLocalY = attachY - eqCurrLen;
    const groundLocalY = eqWheelCenterLocalY - effectiveWheelRadius;
    bodyPivotY = groundLocalY + desiredClearance - chassisYOffset;

    wheelArchInfo = {
      hasSeparateWheels,
      wheelRadius: effectiveWheelRadius,
      positions: wheelPositions,
      groundLocalY,
      eqWheelCenterLocalY,
      desiredClearance,
    };

    const bodyPivot = new THREE.Group();
    glb.position.set(-bodyCenter.x, -bodyBox.min.y, -bodyCenter.z);
    bodyPivot.add(glb);
    bodyPivot.scale.setScalar(glbScale);
    bodyPivot.position.y = bodyPivotY;
    bodyGroup.add(bodyPivot);

    // Build 4 centered & scaled GLB wheel meshes (preserving Blender rotation/scale)
    for (let i = 0; i < 4; i++) {
      const wg = new THREE.Group();
      const wNode = foundWheels[i];
      if (wNode) {
        wNode.position.set(0, 0, 0);
        wNode.traverse((m) => {
          if (m.isMesh) {
            m.castShadow = true;
            m.receiveShadow = true;
            if (Array.isArray(m.material)) m.material = m.material.map((om) => upgradeMaterial(om, true));
            else m.material = upgradeMaterial(m.material, true);
          }
        });
        const wrapper = new THREE.Group();
        wrapper.add(wNode);
        wrapper.updateMatrixWorld(true);

        const wBox = new THREE.Box3().setFromObject(wrapper);
        const wSize = new THREE.Vector3();
        const wCenter = new THREE.Vector3();
        wBox.getSize(wSize);
        wBox.getCenter(wCenter);

        wNode.position.set(-wCenter.x, -wCenter.y, -wCenter.z);
        const wScale = (effectiveWheelRadius * 2) / Math.max(0.05, wSize.y);
        wrapper.scale.setScalar(wScale);
        wg.add(wrapper);
      }
      wheelMeshes.push(wg);
    }
  } else {
    const m = new THREE.Mesh(new THREE.BoxGeometry(W * 0.94, 0.52, L * 0.92), bodyPaintMat);
    m.position.y = 0.22;
    m.castShadow = true;
    m.receiveShadow = true;
    bodyGroup.add(m);
    for (let i = 0; i < 4; i++) {
      const wg = new THREE.Group();
      const tGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, spec.wheelWidth, 20);
      tGeo.rotateZ(Math.PI / 2);
      const t = new THREE.Mesh(tGeo, tirePhysMat);
      t.castShadow = true;
      wg.add(t);
      wheelMeshes.push(wg);
    }
  }

  // Single lightweight forward SpotLight for night driving (off in daytime/menu)
  let spotLights = [];
  if (isPlayer) {
    const spot = new THREE.SpotLight(0xe6f6ff, 0, 150, Math.PI / 3.4, 0.65, 1.25);
    spot.position.set(0, 0.28, L * 0.45);
    const target = new THREE.Object3D();
    target.position.set(0, -0.5, L * 0.45 + 32);
    bodyGroup.add(spot);
    bodyGroup.add(target);
    spot.target = target;
    spotLights = [spot];
  }

  return {
    root,
    bodyGroup,
    wheelMeshes,
    wheelArchInfo,
    spotLights,
    baseChassisY: chassisYOffset,
    materials: { bodyPaintMat, carbonMat, windowMat, headLightMat, tailLightMat },
    setHeadlights(on) {
      headLightMat.emissiveIntensity = on ? 1.15 : 0.35;
      spotLights.forEach((s) => {
        s.intensity = on ? 22 : 0;
      });
    },
    updateLights(braking) {
      tailLightMat.emissiveIntensity = braking ? 1.45 : 0.72;
    },
    setPaint(hex) {
      if (!hex) return;
      bodyPaintMat.color.set(hex);
      texturedPaintMats.forEach(({ mat, origMap }) => {
        mat.map = getRecoloredCarTexture(origMap, id, hex);
        mat.color.setHex(0xffffff);
        mat.needsUpdate = true;
      });
    },
  };
}
