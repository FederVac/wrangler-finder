/**
 * jeep3d.js — Real-Time 3D Sculta GLB Diorama & Compass Engine
 * Integrates Three.js r160 directly into MapLibre GL JS WebGL context (CustomLayerInterface 3D)
 * with strictly on-demand rendering (0.0 FPS idle) and cached zero-dependency binary .glb loading:
 *   - ./wrangler-sahara.glb : European-spec Jeep Wrangler Unlimited (JLU) Sahara 4-Door
 *   - ./compass-3d.glb      : Rounded ~21° 3D Gyroscopic Compass & Bicolore Needle
 *   - ./user-fede.glb       : Federico figurine (blond middle-part hair + sky-blue theme)
 *   - ./user-alice.glb      : Alice figurine (chestnut tied ponytail + rose-pink theme)
 */
(() => {
  'use strict';

  const DIORAMA_SCALE = 2.08;
  const USER_BEACON_SCALE = 2.32;

  // In-memory Promise cache so each .glb is fetched & parsed at most once per session
  const glbPromiseCache = new Map();

  function shortestDegDiff(a, b) {
    let d = ((b - a + 540) % 360) - 180;
    if (d === -180) d = 180;
    return d;
  }

  function createRadialGlowTexture(innerRgba, midRgba, outerRgba) {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
    grad.addColorStop(0, innerRgba);
    grad.addColorStop(0.42, midRgba);
    grad.addColorStop(1, outerRgba);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new window.THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Soft conical beam texture projected onto the asphalt ahead of the two round Wrangler LED headlights.
   */
  function createHeadlightBeamTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, 64, 128);
    const grad = ctx.createLinearGradient(32, 125, 32, 3);
    grad.addColorStop(0, 'rgba(255, 246, 222, 0.94)');
    grad.addColorStop(0.24, 'rgba(255, 234, 190, 0.58)');
    grad.addColorStop(0.64, 'rgba(255, 198, 124, 0.19)');
    grad.addColorStop(1, 'rgba(255, 165, 80, 0)');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(26, 126);
    ctx.lineTo(3, 2);
    ctx.lineTo(61, 2);
    ctx.lineTo(38, 126);
    ctx.closePath();
    ctx.fill();

    ctx.globalCompositeOperation = 'destination-in';
    const sideMask = ctx.createLinearGradient(0, 0, 64, 0);
    sideMask.addColorStop(0, 'rgba(0,0,0,0)');
    sideMask.addColorStop(0.18, 'rgba(0,0,0,0.85)');
    sideMask.addColorStop(0.5, 'rgba(0,0,0,1)');
    sideMask.addColorStop(0.82, 'rgba(0,0,0,0.85)');
    sideMask.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sideMask;
    ctx.fillRect(0, 0, 64, 128);

    const tex = new window.THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Soft radial fan texture for the 3D User Magnetic Compass Cone on the street plane.
   * Supports both Federico (sky-blue) and Alice (rose-pink) across Night & Daylight themes.
   */
  function createCompassConeTexture(isDaylight, isPink) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);

    const cx = 64;
    const cy = 116;
    const radius = 108;
    const halfAngle = (34 * Math.PI) / 180;
    const startAngle = -Math.PI / 2 - halfAngle;
    const endAngle = -Math.PI / 2 + halfAngle;

    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
    if (isPink) {
      if (isDaylight) {
        grad.addColorStop(0, 'rgba(219, 39, 119, 0.60)');
        grad.addColorStop(0.45, 'rgba(236, 72, 153, 0.30)');
        grad.addColorStop(0.85, 'rgba(244, 114, 182, 0.09)');
        grad.addColorStop(1, 'rgba(244, 114, 182, 0)');
      } else {
        grad.addColorStop(0, 'rgba(244, 114, 182, 0.66)');
        grad.addColorStop(0.45, 'rgba(236, 72, 153, 0.32)');
        grad.addColorStop(0.85, 'rgba(244, 114, 182, 0.10)');
        grad.addColorStop(1, 'rgba(244, 114, 182, 0)');
      }
    } else if (isDaylight) {
      grad.addColorStop(0, 'rgba(2, 132, 199, 0.58)');
      grad.addColorStop(0.45, 'rgba(14, 165, 233, 0.28)');
      grad.addColorStop(0.85, 'rgba(14, 165, 233, 0.08)');
      grad.addColorStop(1, 'rgba(14, 165, 233, 0)');
    } else {
      grad.addColorStop(0, 'rgba(0, 216, 255, 0.62)');
      grad.addColorStop(0.45, 'rgba(56, 189, 248, 0.30)');
      grad.addColorStop(0.85, 'rgba(56, 189, 248, 0.09)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, startAngle, endAngle);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = isPink
      ? isDaylight
        ? 'rgba(219, 39, 119, 0.42)'
        : 'rgba(244, 114, 182, 0.48)'
      : isDaylight
        ? 'rgba(2, 132, 199, 0.36)'
        : 'rgba(56, 189, 248, 0.42)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.86, startAngle + 0.06, endAngle - 0.06);
    ctx.stroke();

    const tex = new window.THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Minimal, zero-dependency glTF 2.0 binary (.glb) parser for Sculta multi-part meshes.
   * Preserves linear-sRGB PBR colors, smooth normals, indices, and node transforms.
   */
  const GLTF_COMPONENT_ARRAY = {
    5120: Int8Array,
    5121: Uint8Array,
    5122: Int16Array,
    5123: Uint16Array,
    5125: Uint32Array,
    5126: Float32Array,
  };
  const GLTF_TYPE_SIZE = {
    SCALAR: 1,
    VEC2: 2,
    VEC3: 3,
    VEC4: 4,
    MAT4: 16,
  };

  function setLinearColor(THREE, colorObj, rgb) {
    if (!rgb || rgb.length < 3) return colorObj;
    if (THREE.LinearSRGBColorSpace) {
      colorObj.setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace);
    } else {
      colorObj.setRGB(Math.pow(rgb[0], 1 / 2.2), Math.pow(rgb[1], 1 / 2.2), Math.pow(rgb[2], 1 / 2.2));
    }
    return colorObj;
  }

  function parseGlbBuffer(THREE, arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) {
      throw new Error('Invalid GLB header');
    }

    let offset = 12;
    let gltf = null;
    let binChunk = null;

    while (offset + 8 <= dv.byteLength) {
      const chunkLen = dv.getUint32(offset, true);
      const chunkType = dv.getUint32(offset + 4, true);
      const chunkStart = offset + 8;
      if (chunkType === 0x4e4f534a) {
        const jsonBytes = new Uint8Array(arrayBuffer, chunkStart, chunkLen);
        gltf = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));
      } else if (chunkType === 0x004e4942) {
        binChunk = arrayBuffer.slice(chunkStart, chunkStart + chunkLen);
      }
      offset = chunkStart + chunkLen;
    }

    if (!gltf || !binChunk) {
      throw new Error('Incomplete GLB chunks');
    }

    function readAccessorArray(accIdx) {
      const acc = gltf.accessors[accIdx];
      const bv = gltf.bufferViews[acc.bufferView];
      const TypedArr = GLTF_COMPONENT_ARRAY[acc.componentType];
      const itemSize = GLTF_TYPE_SIZE[acc.type] || 1;
      const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const count = acc.count * itemSize;
      const byteStride = bv.byteStride || 0;
      const elemBytes = TypedArr.BYTES_PER_ELEMENT;

      if (!byteStride || byteStride === itemSize * elemBytes) {
        return { array: new TypedArr(binChunk, byteOffset, count), itemSize };
      }

      const out = new TypedArr(count);
      const srcView = new DataView(binChunk);
      for (let i = 0; i < acc.count; i++) {
        const base = byteOffset + i * byteStride;
        for (let c = 0; c < itemSize; c++) {
          const p = base + c * elemBytes;
          out[i * itemSize + c] =
            acc.componentType === 5126
              ? srcView.getFloat32(p, true)
              : acc.componentType === 5123
                ? srcView.getUint16(p, true)
                : srcView.getUint32(p, true);
        }
      }
      return { array: out, itemSize };
    }

    const materials = (gltf.materials || []).map((m) => {
      const pbr = m.pbrMetallicRoughness || {};
      const base = pbr.baseColorFactor || [0.8, 0.8, 0.8, 1];
      const metalness = typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 0.1;
      const roughness = typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 0.45;
      const mat = new THREE.MeshPhysicalMaterial({
        name: m.name || '',
        metalness,
        roughness,
        clearcoat: roughness < 0.36 ? 0.65 : 0.15,
        clearcoatRoughness: Math.max(0.08, roughness * 0.6),
      });
      setLinearColor(THREE, mat.color, base);
      if (base[3] !== undefined && base[3] < 0.999) {
        mat.transparent = true;
        mat.opacity = base[3];
      }
      if (Array.isArray(m.emissiveFactor)) {
        setLinearColor(THREE, mat.emissive, m.emissiveFactor);
        mat.emissiveIntensity = 1.0;
      }
      return mat;
    });

    const fallbackMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.45 });
    const parsedNodes = {};

    (gltf.nodes || []).forEach((nodeDef, nodeIdx) => {
      if (nodeDef.mesh === undefined) return;
      const meshDef = gltf.meshes[nodeDef.mesh];
      if (!meshDef || !meshDef.primitives || !meshDef.primitives.length) return;

      const buildMeshFromPrim = (prim) => {
        const geo = new THREE.BufferGeometry();
        const attrs = prim.attributes || {};
        if (attrs.POSITION !== undefined) {
          const pos = readAccessorArray(attrs.POSITION);
          geo.setAttribute('position', new THREE.BufferAttribute(pos.array, pos.itemSize));
        }
        if (attrs.NORMAL !== undefined) {
          const norm = readAccessorArray(attrs.NORMAL);
          geo.setAttribute('normal', new THREE.BufferAttribute(norm.array, norm.itemSize));
        }
        if (attrs.TEXCOORD_0 !== undefined) {
          const uv = readAccessorArray(attrs.TEXCOORD_0);
          geo.setAttribute('uv', new THREE.BufferAttribute(uv.array, uv.itemSize));
        }
        if (prim.indices !== undefined) {
          const idx = readAccessorArray(prim.indices);
          geo.setIndex(new THREE.BufferAttribute(idx.array, 1));
        }
        if (!geo.attributes.normal) {
          geo.computeVertexNormals();
        }
        const mat = prim.material !== undefined && materials[prim.material] ? materials[prim.material] : fallbackMat;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.frustumCulled = false;
        return mesh;
      };

      let obj;
      if (meshDef.primitives.length === 1) {
        obj = buildMeshFromPrim(meshDef.primitives[0]);
      } else {
        obj = new THREE.Group();
        meshDef.primitives.forEach((prim) => obj.add(buildMeshFromPrim(prim)));
      }

      const name = nodeDef.name || meshDef.name || `node_${nodeIdx}`;
      obj.name = name;
      if (Array.isArray(nodeDef.translation)) obj.position.fromArray(nodeDef.translation);
      if (Array.isArray(nodeDef.rotation)) obj.quaternion.fromArray(nodeDef.rotation);
      if (Array.isArray(nodeDef.scale)) obj.scale.fromArray(nodeDef.scale);
      obj.frustumCulled = false;
      parsedNodes[name] = obj;
    });

    return { nodes: parsedNodes, materials };
  }

  function loadGlbParsed(THREE, url) {
    if (!glbPromiseCache.has(url)) {
      const p = fetch(url, { credentials: 'same-origin' })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
          return res.arrayBuffer();
        })
        .then((buf) => parseGlbBuffer(THREE, buf))
        .catch((err) => {
          glbPromiseCache.delete(url);
          throw err;
        });
      glbPromiseCache.set(url, p);
    }
    return glbPromiseCache.get(url);
  }

  function cloneParsedNode(node, materialOverride) {
    const clone = node.clone(true);
    clone.traverse((child) => {
      child.frustumCulled = false;
      if (child.isMesh) {
        child.material = materialOverride || child.material.clone();
      }
    });
    return clone;
  }

  /**
   * Builds the Live 3D User Character Beacon (Federico sky-blue vs Alice rose-pink)
   * with ground contact shadow, luminous halo ring, and live magnetic compass cone.
   */
  function buildUserBeaconMesh(THREE, onAssetReady) {
    const root = new THREE.Group();
    const headingGroup = new THREE.Group();
    const hoverGroup = new THREE.Group();

    // 1. Ground contact shadow
    const shadowTex = createRadialGlowTexture(
      'rgba(6, 10, 18, 0.68)',
      'rgba(6, 10, 18, 0.28)',
      'rgba(0, 0, 0, 0)'
    );
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.55, 2.55),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.018, 0);
    root.add(shadowPlane);

    // 2. Ground outer subtle aura ring
    const ringGeo = new THREE.RingGeometry(0.68, 0.86, 40);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.set(0, 0.022, 0);
    root.add(ringMesh);

    // 3. Magnetic Compass Cone on ground plane (Federico blue vs Alice pink)
    const coneTextures = {
      blueNight: createCompassConeTexture(false, false),
      blueDay: createCompassConeTexture(true, false),
      pinkNight: createCompassConeTexture(false, true),
      pinkDay: createCompassConeTexture(true, true),
    };
    const coneMat = new THREE.MeshBasicMaterial({
      map: coneTextures.blueNight,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const conePlane = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 5.7), coneMat);
    conePlane.rotation.x = -Math.PI / 2;
    conePlane.position.set(0, 0.028, -2.52);
    headingGroup.add(conePlane);

    // 4. Lightweight instant placeholder puck shown only during the ~10ms first GLB read
    const fallbackGroup = new THREE.Group();
    const fbPuck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.58, 0.62, 0.14, 32),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.3 })
    );
    fbPuck.position.y = 0.08;
    const fbHead = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 20, 16),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.28, metalness: 0.15 })
    );
    fbHead.position.y = 0.65;
    fallbackGroup.add(fbPuck, fbHead);
    hoverGroup.add(fallbackGroup);

    // 5. Sculta 3D Character Groups: Federico (./user-fede.glb) & Alice (./user-alice.glb)
    const fedeGroup = new THREE.Group();
    const aliceGroup = new THREE.Group();
    fedeGroup.scale.setScalar(0.88);
    aliceGroup.scale.setScalar(0.88);
    fedeGroup.visible = true;
    aliceGroup.visible = false;
    hoverGroup.add(fedeGroup, aliceGroup);

    let fedeLoaded = false;
    let aliceLoaded = false;
    let currentIsAlice = false;

    const syncFallbackVisibility = () => {
      const activeReady = currentIsAlice ? aliceLoaded : fedeLoaded;
      fallbackGroup.visible = !activeReady;
    };

    const populateCharacterGroup = (targetGroup, parsed) => {
      Object.keys(parsed.nodes).forEach((name) => {
        const clone = cloneParsedNode(parsed.nodes[name]);
        clone.traverse((m) => {
          if (m.isMesh && m.material) {
            if (name.includes('halo')) {
              m.material.emissiveIntensity = 1.25;
            } else if (name.includes('skin')) {
              m.material.roughness = 0.36;
              m.material.clearcoat = 0.22;
              m.material.clearcoatRoughness = 0.34;
              m.material.emissiveIntensity = 1.15;
            } else if (name.includes('eyes')) {
              m.material.roughness = 0.05;
              m.material.clearcoat = 1.0;
              m.material.clearcoatRoughness = 0.03;
            } else if (name.includes('hair')) {
              m.material.roughness = 0.28;
              m.material.clearcoat = 0.42;
              m.material.clearcoatRoughness = 0.24;
              m.material.emissiveIntensity = 1.1;
            } else if (name.includes('outfit')) {
              m.material.roughness = 0.36;
              m.material.clearcoat = 0.24;
              m.material.clearcoatRoughness = 0.32;
            }
          }
        });
        targetGroup.add(clone);
      });
    };

    loadGlbParsed(THREE, './user-fede.glb?v=16')
      .then((parsed) => {
        populateCharacterGroup(fedeGroup, parsed);
        fedeLoaded = true;
        syncFallbackVisibility();
        if (typeof onAssetReady === 'function') onAssetReady();
      })
      .catch(() => {});

    loadGlbParsed(THREE, './user-alice.glb?v=16')
      .then((parsed) => {
        populateCharacterGroup(aliceGroup, parsed);
        aliceLoaded = true;
        syncFallbackVisibility();
        if (typeof onAssetReady === 'function') onAssetReady();
      })
      .catch(() => {});

    headingGroup.add(hoverGroup);
    root.add(headingGroup);

    root.traverse((obj) => {
      obj.frustumCulled = false;
    });

    return {
      root,
      headingGroup,
      hoverGroup,
      coneMat,
      coneTextures,
      ringMat,
      fedeGroup,
      aliceGroup,
      setProfile(isAlice) {
        currentIsAlice = Boolean(isAlice);
        fedeGroup.visible = !currentIsAlice;
        aliceGroup.visible = currentIsAlice;
        fbHead.material.color.setHex(currentIsAlice ? 0xf472b6 : 0x38bdf8);
        syncFallbackVisibility();
      },
    };
  }

  /**
   * Constructs the 3D European Jeep Wrangler Sahara Unlimited (JLU) hierarchy from ./wrangler-sahara.glb
   * with ground contact shadow, night-only headlight asphalt beams, suspension rig, and amber hazard flashers.
   */
  function buildJeepWranglerMesh(THREE, onAssetReady) {
    const root = new THREE.Group();
    const liftGroup = new THREE.Group();
    const sprungBody = new THREE.Group();

    const materials = {
      punknPaint: new THREE.MeshPhysicalMaterial({
        color: 0xf45300,
        emissive: 0x260900,
        emissiveIntensity: 0.24,
        metalness: 0.30,
        roughness: 0.22,
        clearcoat: 1.0,
        clearcoatRoughness: 0.10,
      }),
      satinPlatinum: new THREE.MeshPhysicalMaterial({
        color: 0xdbe3ee,
        emissive: 0x18202a,
        emissiveIntensity: 0.16,
        metalness: 0.84,
        roughness: 0.19,
        clearcoat: 0.72,
      }),
      saharaBumper: new THREE.MeshPhysicalMaterial({
        color: 0x151a24,
        roughness: 0.50,
        metalness: 0.24,
        clearcoat: 0.22,
      }),
      smokedGlass: new THREE.MeshPhysicalMaterial({
        color: 0x091322,
        emissive: 0x050c17,
        emissiveIntensity: 0.26,
        metalness: 0.18,
        roughness: 0.07,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
      }),
      tireRubber: new THREE.MeshStandardMaterial({
        color: 0x12151c,
        roughness: 0.85,
        metalness: 0.06,
      }),
      headlightLens: new THREE.MeshStandardMaterial({
        color: 0xfef9ee,
        emissive: 0xfff5dc,
        emissiveIntensity: 1.1,
        roughness: 0.12,
        metalness: 0.1,
      }),
      taillightRed: new THREE.MeshStandardMaterial({
        color: 0xe11d24,
        emissive: 0xff2214,
        emissiveIntensity: 0.95,
        roughness: 0.16,
        metalness: 0.12,
      }),
      hazardAmber: new THREE.MeshBasicMaterial({
        color: 0xffa200,
      }),
      hazardDim: new THREE.MeshStandardMaterial({
        color: 0xff8500,
        emissive: 0xff6a00,
        emissiveIntensity: 0.45,
        roughness: 0.22,
        metalness: 0.15,
      }),
    };

    // 1. Crisp Ground Contact Shadow + Night-Only Soft Asphalt Headlight & Taillight Pools
    const underShadowTex = createRadialGlowTexture(
      'rgba(6, 8, 13, 0.84)',
      'rgba(6, 8, 13, 0.48)',
      'rgba(0, 0, 0, 0)'
    );
    const underPlaneMat = new THREE.MeshBasicMaterial({
      map: underShadowTex,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const underPlane = new THREE.Mesh(new THREE.PlaneGeometry(3.05, 5.75), underPlaneMat);
    underPlane.rotation.x = -Math.PI / 2;
    underPlane.position.set(0, 0.02, 0.02);
    root.add(underPlane);

    const beamTex = createHeadlightBeamTexture();
    const beamMat = new THREE.MeshBasicMaterial({
      map: beamTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const headlightGroup = new THREE.Group();
    [-0.54, 0.54].forEach((xOff) => {
      const groundBeam = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 5.5), beamMat);
      groundBeam.rotation.x = -Math.PI / 2;
      groundBeam.position.set(xOff * 1.1, 0.032, -4.95);
      groundBeam.rotation.z = xOff < 0 ? 0.05 : -0.05;
      headlightGroup.add(groundBeam);
    });

    const tailGlowTex = createRadialGlowTexture(
      'rgba(255, 42, 24, 0.36)',
      'rgba(255, 42, 24, 0.11)',
      'rgba(0, 0, 0, 0)'
    );
    const tailPool = new THREE.Mesh(
      new THREE.PlaneGeometry(2.15, 1.3),
      new THREE.MeshBasicMaterial({
        map: tailGlowTex,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    tailPool.rotation.x = -Math.PI / 2;
    tailPool.position.set(0, 0.028, 2.68);
    headlightGroup.add(tailPool);
    root.add(headlightGroup);

    // 2. Minimal instant silhouette shown only during the ~10ms initial GLB read
    const fallbackShell = new THREE.Mesh(
      new THREE.BoxGeometry(1.74, 1.12, 4.35),
      materials.punknPaint
    );
    fallbackShell.position.set(0, 0.96, 0.02);
    sprungBody.add(fallbackShell);

    const hazardMeshes = [];

    // 3. Load Sculta fused & smoothed ./wrangler-sahara.glb?v=16
    loadGlbParsed(THREE, './wrangler-sahara.glb?v=16')
      .then((parsed) => {
        if (fallbackShell.parent) fallbackShell.parent.remove(fallbackShell);
        const nodeMatMap = {
          body_orange: materials.punknPaint,
          bumpers_trim: materials.saharaBumper,
          cabin_glass: materials.smokedGlass,
          silver_accents: materials.satinPlatinum,
          tires_rubber: materials.tireRubber,
          headlights: materials.headlightLens,
          taillights: materials.taillightRed,
          blinkers: materials.hazardDim,
        };

        Object.keys(parsed.nodes).forEach((name) => {
          const overrideMat = nodeMatMap[name] || null;
          const meshObj = cloneParsedNode(parsed.nodes[name], overrideMat);
          if (name === 'tires_rubber') {
            liftGroup.add(meshObj);
          } else {
            sprungBody.add(meshObj);
          }
          if (name === 'blinkers') {
            meshObj.traverse((m) => {
              if (m.isMesh) hazardMeshes.push(m);
            });
          }
        });

        if (typeof onAssetReady === 'function') onAssetReady();
      })
      .catch(() => {});

    liftGroup.add(sprungBody);
    root.add(liftGroup);

    root.traverse((obj) => {
      obj.frustumCulled = false;
    });

    return {
      root,
      liftGroup,
      sprungBody,
      underPlane,
      underPlaneMat,
      headlightGroup,
      beamMat,
      hazardMeshes,
      materials,
    };
  }

  /**
   * Creates the MapLibre CustomLayerInterface ('jeep-3d-wrangler') rendering ONLY the 2 3D stars:
   *   1. 3D Jeep Wrangler Sahara Unlimited (JL)
   *   2. Live 3D User Navigator Beacon + Magnetic Compass Cone
   */
  function createJeep3DController() {
    const THREE = window.THREE;
    if (!THREE || !window.maplibregl) return null;

    // Reusable math scratch objects (zero per-frame heap allocations!)
    const modelMatrix = new THREE.Matrix4();
    const projMatrix = new THREE.Matrix4();
    const rotXHalfPi = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    const scaleVec = new THREE.Vector3();

    const state = {
      lng: 11.332742,
      lat: 44.493861,
      bearingDeg: 58,
      visible: true,
      paused: false,
      isDaylight: false,
    isAliceProfile: false,
      lifted: false,
      liftProgress: 0,
      lastFrameMs: 0,
      bounceStartMs: 0,
      hazardEndMs: 0,
      // Live 3D User Navigator Beacon state
      userVisible: true,
      userLng: 11.33468,
      userLat: 44.49454,
      userTargetLng: 11.33468,
      userTargetLat: 44.49454,
      userHeadingDeg: 248,
      userTargetHeadingDeg: 248,
      map: null,
      gl: null,
      camera: null,
      userCamera: null,
      scene: null,
      userScene: null,
      renderer: null,
      jeep: null,
      userBeacon: null,
    };

    const requestRepaint = () => {
    if (state.map && !state.paused) {
      state.map.triggerRepaint();
    }
    };

    const customLayer = {
      id: 'jeep-3d-wrangler',
      type: 'custom',
      renderingMode: '3d',

      onAdd(map, gl) {
        state.map = map;
        state.gl = gl;

        // Reuse existing Three.js scenes & 3D hierarchies across theme switches
        if (!state.scene || !state.jeep) {
          state.camera = new THREE.Camera();
          state.scene = new THREE.Scene();
        state.jeep = buildJeepWranglerMesh(THREE, requestRepaint);

          const hemiLight = new THREE.HemisphereLight(0xf1f5f9, 0x1e2430, 2.05);
          hemiLight.position.set(0, 25, 0);
          state.scene.add(hemiLight);

          const keyLight = new THREE.DirectionalLight(0xfffaf2, 3.15);
          keyLight.position.set(-7, 16, -11);
          keyLight.target = state.jeep.sprungBody;
          state.jeep.root.add(keyLight);

          const frontFillLight = new THREE.DirectionalLight(0xf1f5f9, 1.85);
          frontFillLight.position.set(6, 9, -14);
          frontFillLight.target = state.jeep.sprungBody;
          state.jeep.root.add(frontFillLight);

          const rimLight = new THREE.DirectionalLight(0xff9a52, 1.05);
          rimLight.position.set(9, 10, 12);
          rimLight.target = state.jeep.sprungBody;
          state.jeep.root.add(rimLight);

          state.scene.add(state.jeep.root);
        }

        if (!state.userScene || !state.userBeacon) {
          state.userCamera = new THREE.Camera();
          state.userScene = new THREE.Scene();
        state.userBeacon = buildUserBeaconMesh(THREE, requestRepaint);
        state.userBeacon.setProfile(state.isAliceProfile);

        const uHemi = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 2.25);
          uHemi.position.set(0, 20, 0);
          state.userScene.add(uHemi);

        const uDir = new THREE.DirectionalLight(0xffffff, 2.95);
          uDir.position.set(-5, 16, -8);
          state.userScene.add(uDir);

        const uFront = new THREE.DirectionalLight(0xf1f5f9, 1.35);
        uFront.position.set(5, 11, 10);
        state.userScene.add(uFront);

          state.userScene.add(state.userBeacon.root);
        }

        if (!state.renderer || state.renderer.getContext() !== gl) {
          state.renderer = new THREE.WebGLRenderer({
            canvas: map.getCanvas(),
            context: gl,
            antialias: true,
            powerPreference: 'high-performance',
          });
          state.renderer.autoClear = false;
          state.renderer.toneMapping = THREE.ACESFilmicToneMapping;
          state.renderer.toneMappingExposure = 1.08;
        }
      },

      render(gl, matrixOrOptions) {
        if (!state.visible || state.paused || !state.renderer || !state.jeep) return;

        const rawMatrix =
          Array.isArray(matrixOrOptions) || ArrayBuffer.isView(matrixOrOptions)
            ? matrixOrOptions
            : matrixOrOptions &&
                matrixOrOptions.defaultProjectionData &&
                matrixOrOptions.defaultProjectionData.mainMatrix
              ? matrixOrOptions.defaultProjectionData.mainMatrix
              : null;
        if (!rawMatrix) return;

        const now = performance.now();
        const frameDt = state.lastFrameMs > 0 ? Math.min(0.05, (now - state.lastFrameMs) / 1000) : 0.016;
        state.lastFrameMs = now;
        let needsNextFrame = false;

        // 0. Uber / Apple Maps Lift & Drop physics during Refine Pin mode
        const targetLift = state.lifted ? 1 : 0;
        if (Math.abs(targetLift - state.liftProgress) > 0.004) {
          const liftRate = 1 - Math.exp(-frameDt * 18);
          state.liftProgress += (targetLift - state.liftProgress) * liftRate;
          if (Math.abs(targetLift - state.liftProgress) <= 0.004) {
            state.liftProgress = targetLift;
          } else {
            needsNextFrame = true;
          }
        }
        const lp = state.liftProgress;
        state.jeep.liftGroup.position.y = lp * 0.68;
        state.jeep.liftGroup.rotation.x = -0.045 * lp;
        state.jeep.underPlane.scale.set(1 + lp * 0.34, 1 + lp * 0.24, 1);
        state.jeep.underPlaneMat.opacity = (state.isDaylight ? 0.78 : 0.94) * (1 - lp * 0.35);

        // 1. Suspension spring bounce + body pitch when parking, dropping, or locking
        if (state.bounceStartMs > 0) {
          const dt = (now - state.bounceStartMs) / 1000;
          if (dt < 1.25) {
            const decay = Math.exp(-4.8 * dt);
            const bounceY = -0.14 * decay * Math.sin(dt * 19.5);
            const pitchX = 0.068 * decay * Math.sin(dt * 15);
            const rollZ = 0.038 * decay * Math.cos(dt * 17);
            state.jeep.sprungBody.position.y = bounceY;
            state.jeep.sprungBody.rotation.set(pitchX, 0, rollZ);
            needsNextFrame = true;
          } else {
            state.bounceStartMs = 0;
            state.jeep.sprungBody.position.y = 0;
            state.jeep.sprungBody.rotation.set(0, 0, 0);
          }
        }

        // 2. Headlights STRICTLY OFF in Daylight, ON in Night; Amber Hazard Blinkers on lock/save
        state.jeep.headlightGroup.visible = !state.isDaylight && lp < 0.5;
      state.jeep.materials.headlightLens.emissiveIntensity = state.isDaylight ? 0.16 : 1.15;
      state.jeep.materials.taillightRed.emissiveIntensity = state.isDaylight ? 0.18 : 0.95;

        if (state.hazardEndMs > now) {
          const remain = state.hazardEndMs - now;
          const phaseOn = Math.floor(remain / 155) % 2 === 0;
          const activeMat = phaseOn
            ? state.jeep.materials.hazardAmber
            : state.jeep.materials.hazardDim;
          for (let i = 0; i < state.jeep.hazardMeshes.length; i++) {
            state.jeep.hazardMeshes[i].material = activeMat;
          }
          if (!state.isDaylight) {
            state.jeep.beamMat.opacity = phaseOn ? 0.92 : 0.64;
          }
          needsNextFrame = true;
        } else if (state.hazardEndMs !== 0) {
          state.hazardEndMs = 0;
          for (let i = 0; i < state.jeep.hazardMeshes.length; i++) {
            state.jeep.hazardMeshes[i].material = state.jeep.materials.hazardDim;
          }
          state.jeep.beamMat.opacity = 0.72;
        } else {
          state.jeep.beamMat.opacity = 0.72;
        }

        // 3. Orient Jeep along street azimuth
        state.jeep.root.rotation.y = -(state.bearingDeg * Math.PI) / 180;

        // 4. Right-handed meter-space camera view matrix for accurate PBR reflections
        const mapBearing = state.map ? state.map.getBearing() : 0;
        const mapPitch = state.map ? Math.max(12, state.map.getPitch()) : 32;
        const mapZoom = state.map ? state.map.getZoom() : 16.5;
        const zoomBoost = Math.max(1.0, Math.min(2.55, Math.pow(2, Math.max(0, 16.3 - mapZoom) * 0.52)));

        const bRad = (mapBearing * Math.PI) / 180;
        const pRad = (mapPitch * Math.PI) / 180;
        const camDist = 22;
        const horiz = camDist * Math.sin(pRad);
        state.camera.position.set(
          -Math.sin(bRad) * horiz,
          Math.cos(pRad) * camDist,
          Math.cos(bRad) * horiz
        );
        state.camera.up.set(0, 1, 0);
        state.camera.lookAt(0, 0.9, 0);
        state.camera.updateMatrixWorld(true);

        // 5. Render 3D Jeep Wrangler Sahara
        const mc = window.maplibregl.MercatorCoordinate.fromLngLat([state.lng, state.lat], 0);
        const s = mc.meterInMercatorCoordinateUnits() * DIORAMA_SCALE * zoomBoost;

        scaleVec.set(s, -s, s);
        modelMatrix
          .makeTranslation(mc.x, mc.y, mc.z)
          .scale(scaleVec)
          .multiply(rotXHalfPi);

        projMatrix.fromArray(rawMatrix);
        state.camera.projectionMatrix
          .copy(projMatrix)
          .multiply(modelMatrix)
          .multiply(state.camera.matrixWorld);
        state.camera.projectionMatrixInverse.copy(state.camera.projectionMatrix).invert();

        state.renderer.resetState();
        gl.depthMask(true);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        state.renderer.render(state.scene, state.camera);

      // 6. Render Live 3D User Character Figurine (Federico blue vs Alice pink) + Magnetic Compass Cone
        if (state.userVisible && state.userBeacon && state.userScene && state.userCamera) {
          const dLng = state.userTargetLng - state.userLng;
          const dLat = state.userTargetLat - state.userLat;
          if (Math.abs(dLng) > 1e-7 || Math.abs(dLat) > 1e-7) {
            const glide = 1 - Math.exp(-frameDt * 12);
            state.userLng += dLng * glide;
            state.userLat += dLat * glide;
            if (Math.abs(state.userTargetLng - state.userLng) <= 1e-7) state.userLng = state.userTargetLng;
            if (Math.abs(state.userTargetLat - state.userLat) <= 1e-7) state.userLat = state.userTargetLat;
            needsNextFrame = true;
          }

          const dHead = shortestDegDiff(state.userHeadingDeg, state.userTargetHeadingDeg);
          if (Math.abs(dHead) > 0.25) {
            const turn = 1 - Math.exp(-frameDt * 16);
            state.userHeadingDeg = ((state.userHeadingDeg + dHead * turn) % 360 + 360) % 360;
            if (Math.abs(shortestDegDiff(state.userHeadingDeg, state.userTargetHeadingDeg)) <= 0.25) {
              state.userHeadingDeg = state.userTargetHeadingDeg;
            } else {
              needsNextFrame = true;
            }
          }

          state.userBeacon.headingGroup.rotation.y = -(state.userHeadingDeg * Math.PI) / 180;
        const texSet = state.userBeacon.coneTextures;
        state.userBeacon.coneMat.map = state.isAliceProfile
          ? state.isDaylight
            ? texSet.pinkDay
            : texSet.pinkNight
          : state.isDaylight
            ? texSet.blueDay
            : texSet.blueNight;
        state.userBeacon.ringMat.color.setHex(
          state.isAliceProfile
            ? state.isDaylight
              ? 0xdb2777
              : 0xf472b6
            : state.isDaylight
              ? 0x0284c7
              : 0x38bdf8
        );

          state.userCamera.position.copy(state.camera.position);
          state.userCamera.up.set(0, 1, 0);
        state.userCamera.lookAt(0, 0.72, 0);
          state.userCamera.updateMatrixWorld(true);

          const umc = window.maplibregl.MercatorCoordinate.fromLngLat([state.userLng, state.userLat], 0);
          const us = umc.meterInMercatorCoordinateUnits() * USER_BEACON_SCALE * zoomBoost;
          scaleVec.set(us, -us, us);
          modelMatrix
            .makeTranslation(umc.x, umc.y, umc.z)
            .scale(scaleVec)
            .multiply(rotXHalfPi);

          state.userCamera.projectionMatrix
            .copy(projMatrix)
            .multiply(modelMatrix)
            .multiply(state.userCamera.matrixWorld);
          state.userCamera.projectionMatrixInverse.copy(state.userCamera.projectionMatrix).invert();

          state.renderer.render(state.userScene, state.userCamera);
        }

        if (needsNextFrame && state.map && !state.paused) {
          state.map.triggerRepaint();
        } else {
          state.lastFrameMs = 0;
        }
      },
    };

    return {
      layer: customLayer,
      setPose({ lng, lat, bearingDeg }) {
        let changed = false;
        if (typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng - state.lng) > 1e-7) {
          state.lng = lng;
          changed = true;
        }
        if (typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat - state.lat) > 1e-7) {
          state.lat = lat;
          changed = true;
        }
        if (typeof bearingDeg === 'number' && Number.isFinite(bearingDeg)) {
          const norm = ((bearingDeg % 360) + 360) % 360;
          if (Math.abs(shortestDegDiff(state.bearingDeg, norm)) > 0.12) {
            state.bearingDeg = norm;
            changed = true;
          }
        }
      if (changed) requestRepaint();
      },
      setUserPose({ lng, lat, headingDeg, visible, immediate }) {
        let changed = false;
        if (typeof visible === 'boolean' && state.userVisible !== visible) {
          state.userVisible = visible;
          changed = true;
        }
        if (typeof lng === 'number' && Number.isFinite(lng)) {
          if (immediate) {
            if (Math.abs(lng - state.userLng) > 1e-7) changed = true;
            state.userLng = lng;
            state.userTargetLng = lng;
          } else if (Math.abs(lng - state.userTargetLng) > 1e-7) {
            state.userTargetLng = lng;
            changed = true;
          }
        }
        if (typeof lat === 'number' && Number.isFinite(lat)) {
          if (immediate) {
            if (Math.abs(lat - state.userLat) > 1e-7) changed = true;
            state.userLat = lat;
            state.userTargetLat = lat;
          } else if (Math.abs(lat - state.userTargetLat) > 1e-7) {
            state.userTargetLat = lat;
            changed = true;
          }
        }
        if (typeof headingDeg === 'number' && Number.isFinite(headingDeg)) {
          const norm = ((headingDeg % 360) + 360) % 360;
          if (immediate) {
            if (Math.abs(shortestDegDiff(state.userHeadingDeg, norm)) > 0.35) changed = true;
            state.userHeadingDeg = norm;
            state.userTargetHeadingDeg = norm;
          } else if (Math.abs(shortestDegDiff(state.userTargetHeadingDeg, norm)) > 0.35) {
            state.userTargetHeadingDeg = norm;
            changed = true;
          }
        }
      if (changed) requestRepaint();
    },
    setDriverProfile(profileName) {
      const nextIsAlice = String(profileName || '').trim().toLowerCase() === 'alice';
      if (state.isAliceProfile === nextIsAlice) return;
      state.isAliceProfile = nextIsAlice;
      if (state.userBeacon) {
        state.userBeacon.setProfile(nextIsAlice);
        }
      requestRepaint();
      },
      setLifted(lifted, triggerDropBounce = false) {
        const next = Boolean(lifted);
        const wasLifted = state.lifted;
        state.lifted = next;
        if (wasLifted && !next && triggerDropBounce) {
          state.bounceStartMs = performance.now();
        }
      if (wasLifted !== next || triggerDropBounce) requestRepaint();
      },
      setDaylight(isDaylight) {
        const next = Boolean(isDaylight);
        if (state.isDaylight === next) return;
        state.isDaylight = next;
      requestRepaint();
      },
      setPaused(paused) {
        const next = Boolean(paused);
        if (state.paused === next) return;
        state.paused = next;
      if (!next) requestRepaint();
      },
      triggerLockAnimation() {
        const now = performance.now();
        state.bounceStartMs = now;
        state.hazardEndMs = now + 1450;
      requestRepaint();
      },
      getState: () => ({
        lng: state.lng,
        lat: state.lat,
        bearingDeg: state.bearingDeg,
        dioramaScale: DIORAMA_SCALE,
        lifted: state.lifted,
        liftProgress: Number(state.liftProgress.toFixed(3)),
        headlightsVisible: state.jeep ? state.jeep.headlightGroup.visible : false,
        userVisible: state.userVisible,
      userProfile: state.isAliceProfile ? 'Alice' : 'Federico',
        userLng: state.userLng,
        userLat: state.userLat,
        userHeadingDeg: Number(state.userHeadingDeg.toFixed(1)),
        paused: state.paused,
        hasRenderer: Boolean(state.renderer),
        meshCount: state.jeep ? state.jeep.sprungBody.children.length : 0,
      }),
    };
  }

  /**
   * Creates an on-demand Three.js Less-Tilted (~21°) 3D Gyroscopic Compass
   * powered by Sculta ./compass-3d.glb with smooth rounded bicolore needle & details.
   * Renders 0 FPS whenever #radarOverlay is closed!
   */
  function createRadarCompass3DController(canvas) {
    const THREE = window.THREE;
    if (!THREE || !canvas) return null;

    let renderer = null;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch {
      return null;
    }

    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.16;

    const scene = new THREE.Scene();
    // ~21.0° from zenith (atan2(3.02, 7.85)): nearly parallel to the screen for bold round legibility
    // while keeping tangible 3D rim thickness, raised rounded ticks, and levitating needle depth!
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 40);
    camera.position.set(0, 7.85, 3.02);
    camera.lookAt(0, 0.0, 0.08);

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x090d16, 1.9);
    hemi.position.set(0, 12, 0);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfffaf2, 3.35);
    keyLight.position.set(-4.2, 9.2, 4.6);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.5);
    rimLight.position.set(5.2, 4.8, -5.2);
    scene.add(rimLight);

    const warmBounce = new THREE.PointLight(0xff5500, 2.1, 9.5);
    warmBounce.position.set(0, 1.8, 2.2);
    scene.add(warmBounce);

    const gimbalGroup = new THREE.Group();
    scene.add(gimbalGroup);

    // 1. Soft under-instrument ambient aura shadow/glow
    const auraTex = createRadialGlowTexture(
    'rgba(255, 85, 0, 0.32)',
    'rgba(15, 23, 42, 0.46)',
      'rgba(0, 0, 0, 0)'
    );
    const auraPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(6.1, 6.1),
      new THREE.MeshBasicMaterial({
        map: auraTex,
        transparent: true,
        depthWrite: false,
      })
    );
    auraPlane.rotation.x = -Math.PI / 2;
    auraPlane.position.y = -0.29;
    gimbalGroup.add(auraPlane);

    const punknOrangeMat = new THREE.MeshPhysicalMaterial({
      color: 0xff5500,
      emissive: 0x5c1900,
      emissiveIntensity: 0.48,
      metalness: 0.28,
    roughness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const lockRingMat = new THREE.MeshBasicMaterial({
      color: 0xff5500,
      transparent: true,
      opacity: 0.34,
    });

    // Concentric luminous guide rings on the recessed obsidian floor
    const lockRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.62, 0.026, 14, 72),
      lockRingMat
    );
    lockRing.rotation.x = Math.PI / 2;
    lockRing.position.y = 0.042;
    gimbalGroup.add(lockRing);

    const innerGuideRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.02, 0.013, 10, 64),
      new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.22,
      })
    );
    innerGuideRing.rotation.x = Math.PI / 2;
    innerGuideRing.position.y = 0.038;
    gimbalGroup.add(innerGuideRing);

    const caseGroup = new THREE.Group();
    gimbalGroup.add(caseGroup);

    const dialGroup = new THREE.Group();
    gimbalGroup.add(dialGroup);

    const targetPipGroup = new THREE.Group();
    const pipHalo = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.165, 24),
      new THREE.MeshBasicMaterial({
        color: 0xfff7ed,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      })
    );
    pipHalo.rotation.x = -Math.PI / 2;
    pipHalo.position.set(0, 0.188, -2.22);
    targetPipGroup.add(pipHalo);
    dialGroup.add(targetPipGroup);

    // Invisible 3D world anchors inside the recessed dial ring so N / E / S / O stay 100% upright
    const cardinalAnchors = {
      N: new THREE.Object3D(),
      E: new THREE.Object3D(),
      S: new THREE.Object3D(),
      O: new THREE.Object3D(),
    };
    const cardRadius = 1.62;
    cardinalAnchors.N.position.set(0, 0.12, -cardRadius);
    cardinalAnchors.E.position.set(cardRadius, 0.12, 0);
    cardinalAnchors.S.position.set(0, 0.12, cardRadius);
    cardinalAnchors.O.position.set(-cardRadius, 0.12, 0);
    dialGroup.add(cardinalAnchors.N, cardinalAnchors.E, cardinalAnchors.S, cardinalAnchors.O);

    const arrowYawGroup = new THREE.Group();
    gimbalGroup.add(arrowYawGroup);

    // Smooth filleted cast shadow on the recessed dial dish (zero sharp corners!)
    const shadowShape = new THREE.Shape();
    shadowShape.moveTo(0, 1.34);
    shadowShape.quadraticCurveTo(0.08, 1.34, 0.50, -0.10);
    shadowShape.quadraticCurveTo(0.54, -0.22, 0.42, -0.18);
    shadowShape.quadraticCurveTo(0.21, -0.10, 0.19, -0.22);
    shadowShape.lineTo(0.16, -0.88);
    shadowShape.quadraticCurveTo(0.15, -0.98, 0.0, -0.98);
    shadowShape.quadraticCurveTo(-0.15, -0.98, -0.16, -0.88);
    shadowShape.lineTo(-0.19, -0.22);
    shadowShape.quadraticCurveTo(-0.21, -0.10, -0.42, -0.18);
    shadowShape.quadraticCurveTo(-0.54, -0.22, -0.50, -0.10);
    shadowShape.quadraticCurveTo(-0.08, 1.34, 0, 1.34);
    shadowShape.closePath();

    const shadowGeo = new THREE.ShapeGeometry(shadowShape, 20);
    shadowGeo.rotateX(-Math.PI / 2);
    const arrowShadowMesh = new THREE.Mesh(
      shadowGeo,
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
      opacity: 0.52,
        depthWrite: false,
      })
    );
    arrowShadowMesh.position.set(0.05, 0.048, 0.08);
    arrowShadowMesh.scale.setScalar(1.02);
    arrowYawGroup.add(arrowShadowMesh);

    const arrowFloatGroup = new THREE.Group();
    arrowYawGroup.add(arrowFloatGroup);

    const hereGroup = new THREE.Group();
    hereGroup.visible = false;
    gimbalGroup.add(hereGroup);

    // Lightweight instant smooth placeholder while ./compass-3d.glb parses (~8ms)
    const fbRing = new THREE.Mesh(
    new THREE.TorusGeometry(2.22, 0.13, 20, 64),
    new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.8, roughness: 0.24 })
    );
    fbRing.rotation.x = Math.PI / 2;
    fbRing.position.y = 0.08;
    caseGroup.add(fbRing);

    const fbNeedle = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.16, 1.65, 10, 20),
    punknOrangeMat
    );
    fbNeedle.rotation.x = Math.PI / 2;
    fbNeedle.position.set(0, 0.36, -0.18);
    arrowFloatGroup.add(fbNeedle);

    // Load Sculta fused & smoothed ./compass-3d.glb?v=16
    loadGlbParsed(THREE, './compass-3d.glb?v=16')
    .then((parsed) => {
      caseGroup.clear();
      arrowFloatGroup.clear();

      ['case_body', 'case_bezel', 'case_step'].forEach((n) => {
        if (parsed.nodes[n]) caseGroup.add(cloneParsedNode(parsed.nodes[n]));
      });
      if (parsed.nodes.case_lubber) {
        caseGroup.add(cloneParsedNode(parsed.nodes.case_lubber, punknOrangeMat));
      }

      ['dial_ticks_major', 'dial_ticks_minor'].forEach((n) => {
        if (parsed.nodes[n]) dialGroup.add(cloneParsedNode(parsed.nodes[n]));
      });
      if (parsed.nodes.dial_north_tick) {
        dialGroup.add(cloneParsedNode(parsed.nodes.dial_north_tick, punknOrangeMat));
      }
      if (parsed.nodes.target_pip) {
        targetPipGroup.add(cloneParsedNode(parsed.nodes.target_pip, punknOrangeMat));
      }

      if (parsed.nodes.needle_north) {
        arrowFloatGroup.add(cloneParsedNode(parsed.nodes.needle_north, punknOrangeMat));
      }
      ['needle_south', 'needle_hub', 'needle_hub_ring'].forEach((n) => {
        if (parsed.nodes[n]) arrowFloatGroup.add(cloneParsedNode(parsed.nodes[n]));
      });

      ['here_disc', 'here_trim'].forEach((n) => {
        if (parsed.nodes[n]) hereGroup.add(cloneParsedNode(parsed.nodes[n]));
      });
    })
    .catch(() => {});

    const projVec = new THREE.Vector3();
    let lastW = 0;
    let lastH = 0;
    let smoothPitch = 0;
    let smoothRoll = 0;

    function syncSize() {
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(220, Math.round(rect.width || 308));
      const cssH = Math.max(200, Math.round(rect.height || 276));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (targetW !== lastW || targetH !== lastH) {
        lastW = targetW;
        lastH = targetH;
        renderer.setSize(cssW, cssH, false);
        renderer.setPixelRatio(dpr);
        camera.aspect = cssW / cssH;
        camera.updateProjectionMatrix();
      }
      return { cssW, cssH };
    }

    return {
      renderFrame({
        displayHeading = 0,
        displayArrowAngle = 0,
        targetAzimuth = 0,
        isAligned = false,
        isHere = false,
        tiltBeta = null,
        tiltGamma = null,
        nowMs = performance.now(),
      }) {
        const { cssW, cssH } = syncSize();

      // Gentle ±4.5° handheld gyroscopic parallax calibrated around natural smartphone hold (~52°)
        const targetPitch =
          typeof tiltBeta === 'number' && Number.isFinite(tiltBeta)
          ? Math.max(-4.5, Math.min(4.5, (tiltBeta - 52) * 0.12)) * (Math.PI / 180)
            : 0;
        const targetRoll =
          typeof tiltGamma === 'number' && Number.isFinite(tiltGamma)
          ? Math.max(-4.5, Math.min(4.5, -tiltGamma * 0.14)) * (Math.PI / 180)
            : 0;
        smoothPitch += (targetPitch - smoothPitch) * 0.14;
        smoothRoll += (targetRoll - smoothRoll) * 0.14;
        gimbalGroup.rotation.set(smoothPitch, 0, smoothRoll);

        // Rotate 3D azimuth ring & target pip
        dialGroup.rotation.y = (displayHeading * Math.PI) / 180;
        targetPipGroup.rotation.y = -(targetAzimuth * Math.PI) / 180;

      // Levitating 3D rounded bicolore needle vs Arrived 3D Wrangler Medallion
        const pulse = Math.sin(nowMs / 420);
        arrowYawGroup.visible = !isHere;
        hereGroup.visible = isHere;

        if (!isHere) {
          arrowYawGroup.rotation.y = -(displayArrowAngle * Math.PI) / 180;
        arrowFloatGroup.position.y = pulse * 0.022;
        const shadowScale = 1.02 - pulse * 0.018;
          arrowShadowMesh.scale.setScalar(shadowScale);
          punknOrangeMat.emissive.setHex(isAligned ? 0x9a3400 : 0x5c1900);
          punknOrangeMat.emissiveIntensity = isAligned ? 0.78 + pulse * 0.15 : 0.48;
        } else {
        hereGroup.position.y = 0.05 + pulse * 0.035;
          hereGroup.rotation.y = Math.sin(nowMs / 900) * 0.12;
          punknOrangeMat.emissive.setHex(0x9a3400);
          punknOrangeMat.emissiveIntensity = 0.82 + pulse * 0.16;
        }

        if (isHere) {
          lockRingMat.color.setHex(0x10b981);
          lockRingMat.opacity = 0.88;
          warmBounce.color.setHex(0x10b981);
        } else if (isAligned) {
          lockRingMat.color.setHex(0x10b981);
          lockRingMat.opacity = 0.78;
          warmBounce.color.setHex(0xff6a1a);
        } else {
          lockRingMat.color.setHex(0xff5500);
          lockRingMat.opacity = 0.32;
          warmBounce.color.setHex(0xff5500);
        }

        gimbalGroup.updateMatrixWorld(true);
        renderer.render(scene, camera);

        const cardCoords = {};
        ['N', 'E', 'S', 'O'].forEach((key) => {
          cardinalAnchors[key].getWorldPosition(projVec);
        const worldZ = projVec.z;
          projVec.project(camera);
          const xPx = (projVec.x * 0.5 + 0.5) * cssW;
          const yPx = (-projVec.y * 0.5 + 0.5) * cssH;
        const depthScale = 0.97 + (worldZ / cardRadius) * 0.06;
          cardCoords[key] = { xPx, yPx, depthScale };
        });

        return cardCoords;
      },
    };
  }

  window.JeepWrangler3D = {
    createJeep3DController,
    createRadarCompass3DController,
  };
})();
