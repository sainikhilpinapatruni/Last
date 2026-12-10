import * as THREE from '../../vendor/three.module.min.js';
import { EffectComposer } from '../../vendor/postprocessing/EffectComposer.js';
import { RenderPass } from '../../vendor/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../../vendor/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../../vendor/postprocessing/OutputPass.js';
import { TextureLibrary } from './ProceduralTextures.js';

export class GameRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.textures = new TextureLibrary();

    this.isMobileScreen =
      (navigator.maxTouchPoints || 0) > 0 &&
      Math.min(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight) <= 920;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.isMobileScreen,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isMobileScreen ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.15, 2400);

    // Post-Processing Composer with subtle UnrealBloomPass (threshold: 1.15, strength: 0.25, radius: 0.3)
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.25,
      0.3,
      1.15
    );
    this.outputPass = new OutputPass();
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();
    this.envRT = null;

    this.sunLight = null;
    this.hemiLight = null;
    this.skyMesh = null;
    this.weatherSystem = null;
    this.weatherType = 'none';
    this._tmpSunDir = new THREE.Vector3();

    // Object-pooled volumetric dust / smoke emitter
    this.poolSize = this.isMobileScreen ? 160 : 340;
    this.particlePool = [];
    this.poolCursor = 0;
    this.particleGroup = new THREE.Group();
    this.particleTexture = this.textures.getSoftParticleTexture();
    const confCanvas = document.createElement('canvas');
    confCanvas.width = 64;
    confCanvas.height = 64;
    const cctx = confCanvas.getContext('2d');
    cctx.clearRect(0, 0, 64, 64);
    cctx.fillStyle = '#ffffff';
    cctx.fillRect(16, 22, 32, 20);
    cctx.globalAlpha = 0.75;
    cctx.fillRect(22, 16, 20, 32);
    this.confettiTexture = new THREE.CanvasTexture(confCanvas);
    this.confettiTexture.colorSpace = THREE.SRGBColorSpace;
    for (let i = 0; i < this.poolSize; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.particleTexture,
        color: 0xd4a36a,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.particleGroup.add(sprite);
      this.particlePool.push({
        active: false,
        sprite,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        size: 1,
        grow: 1,
        gravity: 0.45,
        initialOpacity: 0.58,
        drag: 0.955,
        curlAmp: 1.8,
        curlSign: i % 2 === 0 ? 1 : -1,
      });
    }

    // 4 Ground dust swirl rings directly beneath hover pads
    this.swirlGroup = new THREE.Group();
    this.swirlMeshes = [];
    const swirlGeo = new THREE.PlaneGeometry(1.75, 1.75);
    swirlGeo.rotateX(-Math.PI / 2);
    const swirlTex = this.textures.getDustSwirlTexture();
    for (let i = 0; i < 4; i++) {
      const sm = new THREE.Mesh(
        swirlGeo,
        new THREE.MeshBasicMaterial({
          map: swirlTex,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
        })
      );
      sm.visible = false;
      this.swirlGroup.add(sm);
      this.swirlMeshes.push(sm);
    }

    // Skid marks pool (MeshStandardMaterial)
    this.skids = [];
    this.skidIndex = 0;
    this.maxSkids = this.isMobileScreen ? 200 : 420;
    this.skidGeo = new THREE.PlaneGeometry(0.32, 0.9);
    this.skidGeo.rotateX(-Math.PI / 2);
    this.skidMat = new THREE.MeshStandardMaterial({
      color: 0x0b0c10,
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.skidMeshGroup = new THREE.Group();

    this.quality = 'high';
    this.setQuality('high');
    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());
  }

  setQuality(quality) {
    this.quality = quality;
    const dpr = window.devicePixelRatio || 1;
    const isMobileScreen = this.isMobileScreen;
    let pr = Math.min(dpr, isMobileScreen ? 1.15 : 1.5);
    if (quality === 'medium') {
      pr = Math.min(dpr, 1.0);
      this.shadowSize = isMobileScreen ? 512 : 1024;
      this.bloomPass.enabled = false;
    } else if (quality === 'high') {
      pr = Math.min(dpr, isMobileScreen ? 1.15 : 1.5);
      this.shadowSize = isMobileScreen ? 1024 : 2048;
      this.bloomPass.enabled = !isMobileScreen;
    } else {
      pr = Math.min(dpr, isMobileScreen ? 1.35 : 2.0);
      this.shadowSize = isMobileScreen ? 1024 : 2048;
      this.bloomPass.enabled = !isMobileScreen;
    }
    this.renderer.setPixelRatio(pr);
    this.composer.setPixelRatio(pr);
    if (this.sunLight) {
      this.sunLight.shadow.mapSize.set(this.shadowSize, this.shadowSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }
  }

  handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloomPass.resolution.set(w, h);
  }

  clearScene() {
    const disposeNode = (obj) => {
      if (obj.userData?.disposable) {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m?.dispose?.());
          else obj.material.dispose?.();
        }
      }
      if (obj.children) {
        for (let i = 0; i < obj.children.length; i++) disposeNode(obj.children[i]);
      }
    };
    while (this.scene.children.length > 0) {
      const obj = this.scene.children[0];
      this.scene.remove(obj);
      disposeNode(obj);
    }
    for (const p of this.particlePool) {
      p.active = false;
      p.sprite.visible = false;
    }
    for (const sm of this.swirlMeshes) {
      sm.visible = false;
    }
    this.skids = [];
    this.skidIndex = 0;
    this.skidMeshGroup = new THREE.Group();
    this.weatherSystem = null;
    this.sunLight = null;
    this.hemiLight = null;
    this.skyMesh = null;
  }

  setupAtmosphere(cfg) {
    const {
      skyTop = '#1e5799',
      skyHorizon = '#b5d6f2',
      groundBounce = '#2e3528',
      sunColor = '#fff4e0',
      sunIntensity = 2.6,
      sunDir = [60, 80, 40],
      fogColor = '#a8c6df',
      fogDensity = 0.0014,
      isNight = false,
      weather = 'none',
      exposure = 0.95,
      showcaseMode = false,
    } = cfg;

    this.renderer.toneMappingExposure = showcaseMode
      ? 1.04
      : isNight
      ? 1.06
      : Math.min(0.98, exposure);
    this.scene.fog = new THREE.FogExp2(fogColor, showcaseMode ? fogDensity * 0.72 : fogDensity);
    this.scene.background = new THREE.Color(skyHorizon);

    // Procedural HDRI Sky Dome Shader with Sunset Clouds & Distant Mesa Silhouettes
    const sunVec = new THREE.Vector3(...sunDir).normalize();
    const skyGeo = new THREE.SphereGeometry(1800, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(skyTop) },
        uHorizon: { value: new THREE.Color(skyHorizon) },
        uGround: { value: new THREE.Color(groundBounce) },
        uSunDir: { value: sunVec },
        uSunColor: { value: new THREE.Color(sunColor) },
        uIsNight: { value: isNight ? 1.0 : 0.0 },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uIsNight;
        varying vec3 vWorldPos;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          vec3 dir = normalize(vWorldPos);
          float h = dir.y;
          vec3 col;
          if (h >= 0.0) {
            float t = pow(clamp(h, 0.0, 1.0), 0.55);
            col = mix(uHorizon, uTop, t);
          } else {
            float t = clamp(-h * 3.0, 0.0, 1.0);
            col = mix(uHorizon, uGround, t);
          }

          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float sunGlow = pow(sunDot, 14.0) * (uIsNight > 0.5 ? 0.15 : 0.52);
          float sunDisc = smoothstep(0.9982, 0.9995, sunDot) * (uIsNight > 0.5 ? 0.8 : 2.2);
          col += uSunColor * (sunGlow + sunDisc);

          // Sunset clouds & distant horizon mesas for rich PMREM clearcoat reflections
          if (uIsNight < 0.5 && h > 0.01) {
            vec2 cloudUv = dir.xz / (h + 0.18) * 1.4;
            float c = noise(cloudUv) * 0.6 + noise(cloudUv * 2.3) * 0.4;
            float cloudMask = smoothstep(0.52, 0.82, c) * smoothstep(0.02, 0.18, h) * smoothstep(0.75, 0.2, h);
            vec3 cloudCol = mix(uHorizon * 1.15, uSunColor * 1.35, pow(sunDot, 2.0));
            col = mix(col, cloudCol, cloudMask * 0.45);
          }

          if (uIsNight < 0.5 && h > -0.02 && h < 0.055) {
            float ang = atan(dir.z, dir.x);
            float mesaH = 0.014 + 0.024 * step(0.42, noise(vec2(ang * 4.5, 1.2)));
            if (h < mesaH) {
              vec3 mesaCol = mix(uGround * 0.85, uHorizon * 0.72, 0.45);
              col = mix(col, mesaCol, smoothstep(mesaH, mesaH - 0.008, h) * 0.55);
            }
          }

          if (uIsNight > 0.5 && h > 0.05) {
            float lon = atan(dir.z, dir.x);
            float lat = asin(clamp(dir.y, -1.0, 1.0));
            vec2 grid = vec2(lon * 45.0, lat * 45.0);
            vec2 cell = floor(grid);
            vec2 f = fract(grid) - 0.5;
            float s = hash(cell);
            if (s > 0.965) {
              float d = length(f);
              float star = smoothstep(0.18, 0.02, d) * ((s - 0.965) * 28.0);
              col += vec3(0.85, 0.92, 1.0) * star * smoothstep(0.05, 0.28, h);
            }
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyMesh);

    // Generate Sunset HDRI Environment Map from sky/cloud/mesa dome
    if (this.envRT) this.envRT.dispose();
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(skyGeo, skyMat));
    this.envRT = this.pmrem.fromScene(envScene, 0.035);
    this.scene.environment = this.envRT.texture;

    // Hemisphere Light (clear showcase fill on homepage; atmospheric bounce in-game)
    this.hemiLight = new THREE.HemisphereLight(
      showcaseMode ? '#f8fafc' : skyHorizon,
      showcaseMode ? (isNight ? '#2c3c60' : '#6c5c4a') : groundBounce,
      showcaseMode ? 1.28 : isNight ? 0.85 : 0.82
    );
    this.scene.add(this.hemiLight);

    // Directional Sun/Moon Light (shadowless & balanced on homepage showcase for crystal-clear car visibility)
    this.sunLight = new THREE.DirectionalLight(sunColor, showcaseMode ? 1.15 : sunIntensity * (isNight ? 0.88 : 0.76));
    this.sunLight.position.copy(sunVec).multiplyScalar(120);
    this.sunLight.castShadow = !showcaseMode;
    if (!showcaseMode) {
      this.sunLight.shadow.mapSize.set(this.shadowSize, this.shadowSize);
      this.sunLight.shadow.camera.near = 10;
      this.sunLight.shadow.camera.far = 300;
      const d = 68;
      this.sunLight.shadow.camera.left = -d;
      this.sunLight.shadow.camera.right = d;
      this.sunLight.shadow.camera.top = d;
      this.sunLight.shadow.camera.bottom = -d;
      this.sunLight.shadow.bias = -0.0004;
      this.sunLight.shadow.radius = 2.6;
    }
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    if (showcaseMode) {
      // Opposing shadowless studio fill lights so 360-degree car orbit never has a dark side or harsh glare
      const fillFront = new THREE.DirectionalLight(0xeef6ff, 0.62);
      fillFront.position.set(-45, 22, 55);
      const fillSide = new THREE.DirectionalLight(0xfff1dc, 0.55);
      fillSide.position.set(55, 20, -45);
      this.scene.add(fillFront, fillSide);
    } else if (isNight) {
      // Soft moonlight fill in night races for sharp track & corner visibility
      const nightFill = new THREE.DirectionalLight(0xa5c8ff, 0.58);
      nightFill.position.set(60, 55, 60);
      this.scene.add(nightFill);
    }

    // Skid, Dust Swirls & Object-Pooled Particle groups
    this.scene.add(this.skidMeshGroup);
    this.scene.add(this.swirlGroup);
    this.scene.add(this.particleGroup);

    // Continuous Weather (snow, rain, or desert dust)
    this.weatherType = weather;
    if (weather === 'snow' || weather === 'rain' || weather === 'dust') {
      const count = weather === 'snow' ? 1800 : weather === 'rain' ? 1400 : 600;
      const pos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        pos[i * 3] = (Math.random() - 0.5) * 96;
        pos[i * 3 + 1] = Math.random() * 34;
        pos[i * 3 + 2] = (Math.random() - 0.5) * 96;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        map: this.particleTexture,
        color: weather === 'snow' ? 0xe6f2ff : weather === 'rain' ? 0xaad4ff : 0xdcb888,
        size: weather === 'snow' ? 0.52 : weather === 'rain' ? 0.28 : 0.35,
        transparent: true,
        opacity: weather === 'snow' ? 0.82 : weather === 'rain' ? 0.58 : 0.32,
        alphaTest: 0.02,
        depthWrite: false,
      });
      this.weatherSystem = new THREE.Points(geo, mat);
      this.weatherSystem.frustumCulled = false;
      this.weatherSystem.userData.disposable = true;
      this.scene.add(this.weatherSystem);
    }
  }

  updateSunTarget(focusPos) {
    if (!this.sunLight) return;
    if (this.skyMesh) {
      this.skyMesh.position.set(focusPos.x, 0, focusPos.z);
    }
    this._tmpSunDir.subVectors(this.sunLight.position, this.sunLight.target.position).normalize();
    this.sunLight.target.position.copy(focusPos);
    this.sunLight.position.copy(focusPos).addScaledVector(this._tmpSunDir, 120);
  }

  spawnParticle(pos, vel, colorHex, size = 1.2, life = 0.75, grow = 2.0, opts = {}) {
    const p = this.particlePool[this.poolCursor];
    this.poolCursor = (this.poolCursor + 1) % this.poolSize;

    p.active = true;
    p.vel.copy(vel);
    p.life = life;
    p.maxLife = life;
    p.size = size;
    p.grow = grow;
    p.gravity = opts.gravity ?? 0.45;
    p.initialOpacity = opts.opacity ?? 0.58;
    p.drag = opts.drag ?? 0.955;
    p.curlAmp = opts.curlAmp ?? 1.8;
    p.sprite.position.copy(pos);
    p.sprite.scale.set(size, size, 1);
    const wantMap = opts.map || this.particleTexture;
    if (p.sprite.material.map !== wantMap) {
      p.sprite.material.map = wantMap;
      p.sprite.material.needsUpdate = true;
    }
    p.sprite.material.color.setHex(colorHex);
    p.sprite.material.opacity = p.initialOpacity;
    p.sprite.visible = true;
  }

  spawnFinishCelebration(carPos, forwardDir, isWinner = true) {
    const fwd = forwardDir.clone().setY(0).normalize();
    if (fwd.lengthSq() < 0.01) fwd.set(0, 0, 1);
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fwd).normalize();
    const palette = isWinner
      ? [0xfbbf24, 0x18e0ff, 0xffffff, 0xff9e00, 0x34d399]
      : [0x18e0ff, 0xffffff, 0x60a5fa, 0xfbbf24];

    for (let side of [-1, 1]) {
      const originBase = carPos
        .clone()
        .addScaledVector(right, side * 5.0)
        .addScaledVector(fwd, 3.2);
      originBase.y += 0.6;
      for (let i = 0; i < 28; i++) {
        const origin = originBase.clone();
        origin.x += (Math.random() - 0.5) * 1.4;
        origin.y += Math.random() * 1.6;
        origin.z += (Math.random() - 0.5) * 1.4;
        const vel = new THREE.Vector3(
          (Math.random() - 0.5) * 7.5 - right.x * side * (1.5 + Math.random() * 4.5),
          8.5 + Math.random() * 10.5,
          (Math.random() - 0.5) * 7.5 - right.z * side * (1.5 + Math.random() * 4.5)
        );
        const col = palette[i % palette.length];
        this.spawnParticle(
          origin,
          vel,
          col,
          0.22 + Math.random() * 0.20,
          1.5 + Math.random() * 0.9,
          0.12,
          { gravity: -7.5, opacity: 0.98, drag: 0.982, curlAmp: 4.5, map: this.confettiTexture }
        );
      }
    }
  }

  updateHoverSwirls(swirlInfos, dt) {
    for (let i = 0; i < 4; i++) {
      const sm = this.swirlMeshes[i];
      const info = swirlInfos[i];
      if (!info || !info.visible) {
        sm.visible = false;
        continue;
      }
      sm.visible = true;
      sm.position.set(info.pos.x, info.pos.y + 0.04, info.pos.z);
      sm.rotation.y += dt * (i % 2 === 0 ? 7.5 : -7.5);
      sm.scale.setScalar(info.scale);
      sm.material.opacity = info.opacity;
    }
  }

  addSkidMark(pos, yaw, pitch = 0, opacity = 0.45) {
    let mesh;
    if (this.skids.length < this.maxSkids) {
      mesh = new THREE.Mesh(this.skidGeo, this.skidMat.clone());
      this.skidMeshGroup.add(mesh);
      this.skids.push(mesh);
    } else {
      mesh = this.skids[this.skidIndex % this.maxSkids];
    }
    this.skidIndex++;
    mesh.position.set(pos.x, pos.y + 0.03, pos.z);
    mesh.rotation.set(pitch, yaw, 0, 'YXZ');
    mesh.material.opacity = opacity;
    mesh.visible = true;
  }

  updateEffects(dt, focusPos) {
    // Update object-pooled volumetric dust particles with billowing & curl drift
    for (let i = 0; i < this.poolSize; i++) {
      const p = this.particlePool[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      const t = 1 - p.life / p.maxLife;
      // Curl swirl dispersion
      p.vel.x += Math.cos(t * 9.0) * p.curlAmp * p.curlSign * dt;
      p.vel.z += Math.sin(t * 9.0) * p.curlAmp * p.curlSign * dt;
      p.vel.y += p.gravity * dt;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(p.drag);

      const s = p.size + p.grow * t;
      p.sprite.scale.set(s, s, 1);
      p.sprite.material.opacity = p.initialOpacity * (1 - t);
    }

    // Update weather continuously around moving focusPos (wraps all 3 axes seamlessly)
    if (this.weatherSystem) {
      const arr = this.weatherSystem.geometry.attributes.position.array;
      const isSnow = this.weatherType === 'snow';
      const isRain = this.weatherType === 'rain';
      const fallSpeed = isSnow ? 11.5 : isRain ? 36 : 1.5;
      const driftX = isSnow ? 2.4 : isRain ? -4 : 6;
      const driftZ = isSnow ? 1.6 : 0;
      const halfSpan = 48;
      const span = halfSpan * 2;
      const minX = focusPos.x - halfSpan;
      const maxX = focusPos.x + halfSpan;
      const minZ = focusPos.z - halfSpan;
      const maxZ = focusPos.z + halfSpan;
      const minY = focusPos.y - 2;
      const maxY = focusPos.y + 32;

      for (let i = 0; i < arr.length; i += 3) {
        arr[i] += driftX * dt;
        arr[i + 1] -= fallSpeed * dt;
        arr[i + 2] += driftZ * dt;

        // Wrap horizontally so precipitation stays continuous around high-speed cars
        if (arr[i] < minX || arr[i] > maxX) {
          arr[i] = minX + ((((arr[i] - minX) % span) + span) % span);
        }
        if (arr[i + 2] < minZ || arr[i + 2] > maxZ) {
          arr[i + 2] = minZ + ((((arr[i + 2] - minZ) % span) + span) % span);
        }
        if (arr[i + 1] < minY || arr[i + 1] > maxY + 4) {
          arr[i + 1] = maxY - Math.random() * 3;
        }
      }
      this.weatherSystem.geometry.attributes.position.needsUpdate = true;
    }
  }

  render() {
    if (this.composer && this.bloomPass.enabled) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
