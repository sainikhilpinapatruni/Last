import * as THREE from '../../vendor/three.module.min.js';
import { GLTFLoader } from '../../vendor/GLTFLoader.js';

const MODEL_PATHS = {
  car_gtr: 'assets/models/nissan-180mx.glb',
  car_hyper: 'assets/models/aventador.glb',
  car_offroad: 'assets/models/dodge-challenger.glb',
  rock_1: 'assets/models/rock_1.glb',
  rock_2: 'assets/models/rock_2.glb',
  desert_tree: 'assets/models/desert_tree.glb',
  barrier_red: 'assets/models/barrierRed.glb',
  barrier_white: 'assets/models/barrierWhite.glb',
  start_arch: 'assets/models/overheadLights.glb',
};

function toStandardMaterial(mat) {
  if (!mat) return new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.75, metalness: 0.1 });
  if (mat.isMeshStandardMaterial) {
    mat.roughness = Math.min(0.95, Math.max(0.25, mat.roughness ?? 0.65));
    mat.metalness = Math.min(0.55, mat.metalness ?? 0.1);
    return mat;
  }
  return new THREE.MeshStandardMaterial({
    color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
    map: mat.map || null,
    vertexColors: Boolean(mat.vertexColors),
    roughness: 0.65,
    metalness: 0.1,
    side: mat.side ?? THREE.FrontSide,
  });
}

class ModelCacheImpl {
  constructor() {
    this.loader = new GLTFLoader();
    this.cache = new Map();
    this.itemPromises = new Map();
    this.loadPromise = null;
  }

  _loadOne(key, url) {
    if (this.itemPromises.has(key)) return this.itemPromises.get(key);
    const p = this.loader
      .loadAsync(url)
      .then((gltf) => {
        const root = gltf.scene;
        const toRemove = [];
        root.traverse((obj) => {
          if (obj.isLight || obj.isCamera) {
            toRemove.push(obj);
            return;
          }
          if (obj.isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
            if (obj.geometry) {
              if (!obj.geometry.getAttribute('normal')) {
                obj.geometry.computeVertexNormals();
              }
              const nAttr = obj.geometry.getAttribute('normal');
              if (nAttr) {
                for (let i = 0; i < nAttr.count; i++) {
                  const nx = nAttr.getX(i), ny = nAttr.getY(i), nz = nAttr.getZ(i);
                  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz) || (nx === 0 && ny === 0 && nz === 0)) {
                    nAttr.setXYZ(i, 0, 1, 0);
                  }
                }
                nAttr.needsUpdate = true;
              }
            }
            if (Array.isArray(obj.material)) {
              obj.material = obj.material.map(toStandardMaterial);
            } else {
              obj.material = toStandardMaterial(obj.material);
            }
          }
        });
        toRemove.forEach((o) => {
          if (o.parent) o.parent.remove(o);
        });
        this.cache.set(key, root);
      })
      .catch((err) => {
        console.warn(`Failed to load GLB model ${key} (${url}):`, err);
      });
    this.itemPromises.set(key, p);
    return p;
  }

  preloadPriority(carId = 'gtr') {
    const priorityKeys = [
      `car_${carId}`,
      'rock_1',
      'rock_2',
      'desert_tree',
      'barrier_red',
      'barrier_white',
      'start_arch',
    ];
    return Promise.all(
      priorityKeys
        .filter((k) => MODEL_PATHS[k])
        .map((k) => this._loadOne(k, MODEL_PATHS[k]))
    );
  }

  preloadAll() {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = Promise.all(
      Object.entries(MODEL_PATHS).map(([key, url]) => this._loadOne(key, url))
    );
    return this.loadPromise;
  }

  has(key) {
    return this.cache.has(key);
  }

  clone(key) {
    const src = this.cache.get(key);
    if (!src) return null;
    const copy = src.clone(true);
    // Clone materials on demand so per-car paint edits don't mutate cached template
    copy.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map((m) => m.clone());
        } else if (obj.material) {
          obj.material = obj.material.clone();
        }
      }
    });
    return copy;
  }
}

export const ModelCache = new ModelCacheImpl();
