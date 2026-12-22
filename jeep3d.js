/**
 * jeep3d.js — Real-Time 3D Jeep Wrangler Sahara Unlimited (JL) Diorama Layer
 * Integrates Three.js r160 directly into MapLibre GL JS WebGL context (CustomLayerInterface 3D).
 *
 * Authentic Jeep Wrangler Sahara (JL) signature details:
 *   1. Body-color Punk'n Metallic Orange painted trapezoidal fender flares (with thin black inner lip)
 *   2. Wide Sahara black moulded side steps running between front and rear fenders
 *   3. Body-color Punk'n Metallic Orange surrounds around all 7 front grille slots + Satin Platinum / Silver round LED headlight bezels & front bumper applique
 *   4. Black tow hooks & clean sculpted Sahara hood (no Rubicon vents or red hooks)
 *   5. Bi-color machine-faced diamond silver / anthracite 5-spoke Sahara alloy wheels + matching 5th spare
 */
(() => {
  'use strict';

  // Carriage-fitting Sahara scale on smartphone road map (~2.08 at street zoom)
  const DIORAMA_SCALE = 2.08;
  const USER_BEACON_SCALE = 2.45;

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
   * Shared GPU BufferGeometries for all 5 Sahara 18" bi-color diamond-cut alloy wheels.
   */
  function createWheelGeoBank(THREE, radius = 0.42, width = 0.285) {
    const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 20);
    tireGeo.rotateZ(Math.PI / 2);

    const shoulderGeo = new THREE.TorusGeometry(radius * 0.85, width * 0.14, 8, 20);
    shoulderGeo.rotateY(Math.PI / 2);

    const lugGeo = new THREE.BoxGeometry(width * 0.88, 0.024, 0.072);

    const pocketGeo = new THREE.CylinderGeometry(radius * 0.65, radius * 0.65, width * 0.96, 18);
    pocketGeo.rotateZ(Math.PI / 2);

    const lipGeo = new THREE.TorusGeometry(radius * 0.62, 0.026, 6, 20);
    lipGeo.rotateY(Math.PI / 2);

    const spokeGeo = new THREE.BoxGeometry(width * 1.01, radius * 0.56, 0.038);

    const capGeo = new THREE.CylinderGeometry(radius * 0.21, radius * 0.21, width * 1.03, 14);
    capGeo.rotateZ(Math.PI / 2);

    const hubDotGeo = new THREE.CylinderGeometry(radius * 0.11, radius * 0.11, width * 1.05, 10);
    hubDotGeo.rotateZ(Math.PI / 2);

    return { radius, width, tireGeo, shoulderGeo, lugGeo, pocketGeo, lipGeo, spokeGeo, capGeo, hubDotGeo };
  }

  function buildSaharaAlloyWheel(THREE, materials, bank) {
    const { radius, width } = bank;
    const wheel = new THREE.Group();

    wheel.add(new THREE.Mesh(bank.tireGeo, materials.tireRubber));

    const leftShoulder = new THREE.Mesh(bank.shoulderGeo, materials.tireRubber);
    leftShoulder.position.x = -width * 0.36;
    const rightShoulder = new THREE.Mesh(bank.shoulderGeo, materials.tireRubber);
    rightShoulder.position.x = width * 0.36;
    wheel.add(leftShoulder, rightShoulder);

    for (let i = 0; i < 14; i++) {
      const angle = (i * Math.PI * 2) / 14;
      const lug = new THREE.Mesh(bank.lugGeo, materials.tireLug);
      lug.position.set(0, Math.cos(angle) * (radius + 0.006), Math.sin(angle) * (radius + 0.006));
      lug.rotation.x = -angle;
      wheel.add(lug);
    }

    wheel.add(new THREE.Mesh(bank.pocketGeo, materials.alloyPocket));

    [-width * 0.47, width * 0.47].forEach((lx) => {
      const lip = new THREE.Mesh(bank.lipGeo, materials.diamondSilver);
      lip.position.x = lx;
      wheel.add(lip);
    });

    for (let s = 0; s < 5; s++) {
      const baseAngle = (s * Math.PI * 2) / 5;
      [-0.13, 0.13].forEach((offsetAngle) => {
        const a = baseAngle + offsetAngle;
        const spoke = new THREE.Mesh(bank.spokeGeo, materials.diamondSilver);
        spoke.position.set(0, Math.cos(a) * (radius * 0.33), Math.sin(a) * (radius * 0.33));
        spoke.rotation.x = -a;
        wheel.add(spoke);
      });
    }

    wheel.add(new THREE.Mesh(bank.capGeo, materials.satinPlatinum));
    wheel.add(new THREE.Mesh(bank.hubDotGeo, materials.blackTrim));

    return wheel;
  }

  /**
   * Soft radial fan texture for the 3D User Magnetic Compass Cone on the street plane.
   */
  function createCompassConeTexture(isDaylight) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);

    const cx = 64;
    const cy = 116;
    const radius = 108;
    const halfAngle = (34 * Math.PI) / 180; // 68° total cone
    const startAngle = -Math.PI / 2 - halfAngle;
    const endAngle = -Math.PI / 2 + halfAngle;

    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
    if (isDaylight) {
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

    // Subtle crisp leading arc edge
    ctx.strokeStyle = isDaylight ? 'rgba(2, 132, 199, 0.36)' : 'rgba(56, 189, 248, 0.42)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.86, startAngle + 0.06, endAngle - 0.06);
    ctx.stroke();

    const tex = new window.THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Builds the Live 3D User Navigator Beacon (faceted 3D chevron + soft shadow + live compass cone).
   */
  function buildUserBeaconMesh(THREE) {
    const root = new THREE.Group();
    const headingGroup = new THREE.Group();
    const hoverGroup = new THREE.Group();

    // 1. Ground contact shadow (keeps the floating 3D arrow crisp even on #FFFFFF day streets)
    const shadowTex = createRadialGlowTexture(
      'rgba(6, 10, 18, 0.66)',
      'rgba(6, 10, 18, 0.28)',
      'rgba(0, 0, 0, 0)'
    );
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 2.7), shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.018, 0);
    root.add(shadowPlane);

    // 2. Ground luminous halo puck ring
    const ringGeo = new THREE.RingGeometry(0.76, 0.98, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.set(0, 0.025, 0);
    root.add(ringMesh);

    // 3. Magnetic Compass Cone on ground plane (rotates with smartphone heading)
    const coneTexNight = createCompassConeTexture(false);
    const coneTexDay = createCompassConeTexture(true);
    const coneMat = new THREE.MeshBasicMaterial({
      map: coneTexNight,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const conePlane = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 5.8), coneMat);
    conePlane.rotation.x = -Math.PI / 2;
    conePlane.position.set(0, 0.032, -2.55);
    headingGroup.add(conePlane);

    // 4. Faceted 3D Next-Gen Navigator Arrow/Chevron (nose points to -Z = North at 0°)
    const outerShape = new THREE.Shape();
    outerShape.moveTo(0, 1.18);      // Sharp forward nose
    outerShape.lineTo(0.86, -0.88);  // Right swept wingtip
    outerShape.lineTo(0, -0.42);     // Recessed tail notch
    outerShape.lineTo(-0.86, -0.88); // Left swept wingtip
    outerShape.closePath();

    const outerGeo = new THREE.ExtrudeGeometry(outerShape, {
      depth: 0.24,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.06,
      bevelThickness: 0.06,
    });
    outerGeo.rotateX(-Math.PI / 2); // +Y shape -> -Z forward!

    const titaniumMat = new THREE.MeshPhysicalMaterial({
      color: 0xf8fafc,
      emissive: 0x1e293b,
      emissiveIntensity: 0.22,
      metalness: 0.32,
      roughness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const outerChevron = new THREE.Mesh(outerGeo, titaniumMat);
    outerChevron.position.set(0, 0.36, 0);
    hoverGroup.add(outerChevron);

    // Inner luminous electric-cyan 3D prism core
    const innerShape = new THREE.Shape();
    innerShape.moveTo(0, 0.92);
    innerShape.lineTo(0.60, -0.64);
    innerShape.lineTo(0, -0.26);
    innerShape.lineTo(-0.60, -0.64);
    innerShape.closePath();

    const innerGeo = new THREE.ExtrudeGeometry(innerShape, {
      depth: 0.28,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.045,
      bevelThickness: 0.055,
    });
    innerGeo.rotateX(-Math.PI / 2);

    const cyanCoreMat = new THREE.MeshPhysicalMaterial({
      color: 0x00b8ff,
      emissive: 0x0284c7,
      emissiveIntensity: 0.65,
      metalness: 0.22,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
    });
    const innerChevron = new THREE.Mesh(innerGeo, cyanCoreMat);
    innerChevron.position.set(0, 0.41, 0.02);
    hoverGroup.add(innerChevron);

    // Sculpted dorsal spine ridge for crisp 3D facet contrast
    const spineGeo = new THREE.ConeGeometry(0.24, 1.32, 4);
    spineGeo.rotateX(-Math.PI / 2);
    spineGeo.scale(0.68, 0.42, 1.0);
    const spineMesh = new THREE.Mesh(spineGeo, titaniumMat);
    spineMesh.position.set(0, 0.72, -0.1);
    hoverGroup.add(spineMesh);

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
      coneTexNight,
      coneTexDay,
      ringMat,
      cyanCoreMat,
    };
  }
  /**
   * Builds a beveled box via ExtrudeGeometry for crisp automotive chamfered panels.
   */
  function createBeveledPanel(THREE, w, h, d, bevel = 0.035) {
    const iw = Math.max(0.05, w - bevel * 2);
    const ih = Math.max(0.05, h - bevel * 2);
    const shape = new THREE.Shape();
    const hw = iw / 2;
    const hh = ih / 2;
    shape.moveTo(-hw, -hh);
    shape.lineTo(hw, -hh);
    shape.lineTo(hw, hh);
    shape.lineTo(-hw, hh);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.04, d - bevel * 2),
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: bevel,
      bevelThickness: bevel,
    });
    geo.center();
    return geo;
  }

  /**
   * Constructs the complete 3D Jeep Wrangler Sahara Unlimited (JL) hierarchy.
   */
  function buildJeepWranglerMesh(THREE) {
    const root = new THREE.Group(); // Sits on ground y = 0, yaw-aligned to street
    const liftGroup = new THREE.Group(); // Elevates wheels + body during Refine Lift & Drop
    const sprungBody = new THREE.Group(); // Animates suspension bounce / pitch / roll

    const materials = {
      punknPaint: new THREE.MeshPhysicalMaterial({
        color: 0xf45300,
        emissive: 0x260900,
        emissiveIntensity: 0.28,
        metalness: 0.3,
        roughness: 0.24,
        clearcoat: 1.0,
        clearcoatRoughness: 0.12,
      }),
      satinPlatinum: new THREE.MeshPhysicalMaterial({
        color: 0xdbe3ee,
        emissive: 0x18202a,
        emissiveIntensity: 0.18,
        metalness: 0.76,
        roughness: 0.24,
        clearcoat: 0.6,
      }),
      diamondSilver: new THREE.MeshPhysicalMaterial({
        color: 0xe5ecf5,
        emissive: 0x18202a,
        emissiveIntensity: 0.16,
        metalness: 0.82,
        roughness: 0.2,
        clearcoat: 0.75,
      }),
      alloyPocket: new THREE.MeshStandardMaterial({
        color: 0x1d2330,
        roughness: 0.46,
        metalness: 0.58,
      }),
      // Sculpted matte anthracite seam & gasket material for Body-Color Sahara Freedom Hardtop
      hardtopSeam: new THREE.MeshStandardMaterial({
        color: 0x11141b,
        roughness: 0.72,
        metalness: 0.08,
      }),
      blackTrim: new THREE.MeshStandardMaterial({
        color: 0x0d1015,
        roughness: 0.7,
        metalness: 0.12,
      }),
      saharaBumper: new THREE.MeshStandardMaterial({
        color: 0x131720,
        roughness: 0.58,
        metalness: 0.22,
      }),
      smokedGlass: new THREE.MeshPhysicalMaterial({
        color: 0x0b1526,
        emissive: 0x060d18,
        emissiveIntensity: 0.24,
        metalness: 0.12,
        roughness: 0.09,
        clearcoat: 1.0,
        transparent: true,
        opacity: 0.9,
      }),
      tireRubber: new THREE.MeshStandardMaterial({
        color: 0x13161c,
        roughness: 0.88,
        metalness: 0.04,
      }),
      tireLug: new THREE.MeshStandardMaterial({
        color: 0x0c0e13,
        roughness: 0.92,
        metalness: 0.03,
      }),
      headlightLens: new THREE.MeshBasicMaterial({
        color: 0xfff9eb,
      }),
      fogLightLens: new THREE.MeshBasicMaterial({
        color: 0xfff3d6,
      }),
      taillightRed: new THREE.MeshBasicMaterial({
        color: 0xff2a1a,
      }),
      hazardAmber: new THREE.MeshBasicMaterial({
        color: 0xff9e00,
      }),
      hazardDim: new THREE.MeshStandardMaterial({
        color: 0x6b3400,
        emissive: 0xff7b00,
        emissiveIntensity: 0.34,
        roughness: 0.28,
      }),
    };

    // -----------------------------------------------------------------------
    // 1. Crisp Ground Contact Shadow + Night-Only Soft Asphalt Headlight Glow
    // -----------------------------------------------------------------------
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
    const underPlane = new THREE.Mesh(new THREE.PlaneGeometry(3.15, 5.9), underPlaneMat);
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

    // Soft ground-only headlight & taillight pools (NO vertical paper-cutout airBeam; hidden in Daylight!)
    const headlightGroup = new THREE.Group();
    [-0.56, 0.56].forEach((xOff) => {
      const groundBeam = new THREE.Mesh(new THREE.PlaneGeometry(2.35, 5.6), beamMat);
      groundBeam.rotation.x = -Math.PI / 2;
      groundBeam.position.set(xOff * 1.12, 0.032, -5.05);
      groundBeam.rotation.z = xOff < 0 ? 0.05 : -0.05;
      headlightGroup.add(groundBeam);
    });

    const tailGlowTex = createRadialGlowTexture(
      'rgba(255, 42, 24, 0.36)',
      'rgba(255, 42, 24, 0.11)',
      'rgba(0, 0, 0, 0)'
    );
    const tailPool = new THREE.Mesh(
      new THREE.PlaneGeometry(2.2, 1.35),
      new THREE.MeshBasicMaterial({
        map: tailGlowTex,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    tailPool.rotation.x = -Math.PI / 2;
    tailPool.position.set(0, 0.028, 2.75);
    headlightGroup.add(tailPool);

    root.add(headlightGroup);

    // -----------------------------------------------------------------------
    // 2. Four 18" Bi-Color Sahara Alloy Wheels + Axles + Wide Sahara Side Steps
    // -----------------------------------------------------------------------
    const wheelBank = createWheelGeoBank(THREE, 0.42, 0.285);
    const wheelPositions = [
      [-0.91, 0.42, -1.48], // Front Left
      [0.91, 0.42, -1.48],  // Front Right
      [-0.91, 0.42, 1.46],  // Rear Left
      [0.91, 0.42, 1.46],   // Rear Right
    ];
    wheelPositions.forEach(([wx, wy, wz]) => {
      const w = buildSaharaAlloyWheel(THREE, materials, wheelBank);
      w.position.set(wx, wy, wz);
      liftGroup.add(w);
    });

    const axleGeo = new THREE.CylinderGeometry(0.052, 0.052, 1.7, 8);
    axleGeo.rotateZ(Math.PI / 2);
    [-1.48, 1.46].forEach((az) => {
      const axle = new THREE.Mesh(axleGeo, materials.blackTrim);
      axle.position.set(0, 0.41, az);
      liftGroup.add(axle);
    });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.22, 4.16), materials.blackTrim);
    chassis.position.set(0, 0.52, 0);
    sprungBody.add(chassis);

    // Signature Jeep Wrangler Sahara Wide Flat Black Side Steps (shared geometries)
    const stepPlatformGeo = createBeveledPanel(THREE, 0.24, 0.065, 2.04, 0.018);
    const treadPadGeo = new THREE.BoxGeometry(0.17, 0.018, 1.86);
    [-0.91, 0.91].forEach((sx) => {
      const stepPlatform = new THREE.Mesh(stepPlatformGeo, materials.saharaBumper);
      stepPlatform.position.set(sx, 0.475, -0.01);
      sprungBody.add(stepPlatform);

      const treadPad = new THREE.Mesh(treadPadGeo, materials.blackTrim);
      treadPad.position.set(sx * 1.01, 0.512, -0.01);
      sprungBody.add(treadPad);
    });

    // -----------------------------------------------------------------------
    // 3. Punk'n Metallic Orange Sahara Body, Smooth Sculpted Hood & 7-Slot Platinum Grille
    // -----------------------------------------------------------------------
    const tubMesh = new THREE.Mesh(
      createBeveledPanel(THREE, 1.66, 0.64, 2.96, 0.045),
      materials.punknPaint
    );
    tubMesh.position.set(0, 0.92, 0.68);
    sprungBody.add(tubMesh);

    // Smooth sculpted Sahara hood (clean body-color dome, zero black Rubicon vents!)
    const hoodMesh = new THREE.Mesh(
      createBeveledPanel(THREE, 1.54, 0.54, 1.46, 0.05),
      materials.punknPaint
    );
    hoodMesh.position.set(0, 0.93, -1.48);
    sprungBody.add(hoodMesh);

    const saharaHoodCrown = new THREE.Mesh(
      createBeveledPanel(THREE, 0.92, 0.065, 1.14, 0.025),
      materials.punknPaint
    );
    saharaHoodCrown.position.set(0, 1.2, -1.42);
    sprungBody.add(saharaHoodCrown);

    // Subtle silver "SAHARA" fender badge plate behind front wheel arch
    [-0.838, 0.838].forEach((bx) => {
      const saharaBadge = new THREE.Mesh(
        new THREE.BoxGeometry(0.018, 0.042, 0.22),
        materials.satinPlatinum
      );
      saharaBadge.position.set(bx, 1.02, -0.78);
      sprungBody.add(saharaBadge);
    });

    // Iconic Vertical 7-Slot Front Grille Fascia in Punk'n Orange
    const grilleFascia = new THREE.Mesh(
      createBeveledPanel(THREE, 1.48, 0.54, 0.12, 0.025),
      materials.punknPaint
    );
    grilleFascia.position.set(0, 0.93, -2.18);
    sprungBody.add(grilleFascia);

    // Sculpted Punk'n Metallic Orange surrounds around each of the 7 vertical dark grille slots
    // (subtle shadow seam + raised orange bezel + recessed dark intake mesh so every orange surround reads crisply)
    const slotSeamMat = new THREE.MeshStandardMaterial({
      color: 0x6b2000,
      roughness: 0.65,
      metalness: 0.15,
    });
    const slotBevelMat = new THREE.MeshPhysicalMaterial({
      color: 0xff6208,
      emissive: 0x3d1200,
      emissiveIntensity: 0.34,
      metalness: 0.38,
      roughness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const slotSeamGeo = new THREE.BoxGeometry(0.092, 0.382, 0.028);
    const slotSurroundGeo = new THREE.BoxGeometry(0.082, 0.368, 0.038);
    const slotInnerGeo = new THREE.BoxGeometry(0.05, 0.332, 0.05);
    for (let i = 0; i < 7; i++) {
      const sx = (i - 3) * 0.106;
      const seam = new THREE.Mesh(slotSeamGeo, slotSeamMat);
      seam.position.set(sx, 0.93, -2.224);
      const surround = new THREE.Mesh(slotSurroundGeo, slotBevelMat);
      surround.position.set(sx, 0.93, -2.231);
      const slot = new THREE.Mesh(slotInnerGeo, materials.blackTrim);
      slot.position.set(sx, 0.93, -2.24);
      sprungBody.add(seam, surround, slot);
    }

    // 2 Iconic Round Halo LED Headlights with Satin Platinum Sahara Bezels!
    const hlPlatinumRingGeo = new THREE.CylinderGeometry(0.168, 0.168, 0.056, 24);
    hlPlatinumRingGeo.rotateX(Math.PI / 2);
    const hlInnerDarkGeo = new THREE.CylinderGeometry(0.138, 0.138, 0.064, 24);
    hlInnerDarkGeo.rotateX(Math.PI / 2);
    const hlCoreGeo = new THREE.CylinderGeometry(0.122, 0.122, 0.072, 24);
    hlCoreGeo.rotateX(Math.PI / 2);

    [-0.54, 0.54].forEach((hx) => {
      const platRing = new THREE.Mesh(hlPlatinumRingGeo, materials.satinPlatinum);
      platRing.position.set(hx, 0.96, -2.222);
      const innerBezel = new THREE.Mesh(hlInnerDarkGeo, materials.blackTrim);
      innerBezel.position.set(hx, 0.96, -2.228);
      const lens = new THREE.Mesh(hlCoreGeo, materials.headlightLens);
      lens.position.set(hx, 0.96, -2.236);
      sprungBody.add(platRing, innerBezel, lens);
    });

    // Door handles & trail mirrors
    [-0.84, 0.84].forEach((dx) => {
      [-0.22, 0.72].forEach((dz) => {
        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.045, 0.16), materials.blackTrim);
        handle.position.set(dx, 1.08, dz);
        sprungBody.add(handle);
      });
    });

    [-0.95, 0.95].forEach((mx) => {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.04), materials.blackTrim);
      arm.position.set(mx * 0.88, 1.28, -0.68);
      const mirrorHead = new THREE.Mesh(
        createBeveledPanel(THREE, 0.08, 0.19, 0.15, 0.015),
        materials.blackTrim
      );
      mirrorHead.position.set(mx, 1.33, -0.68);
      sprungBody.add(arm, mirrorHead);
    });

    // -----------------------------------------------------------------------
    // 4. Raked Punk'n Windshield Frame + Freedom Hardtop + Smoked Glass
    // -----------------------------------------------------------------------
    const windshieldGroup = new THREE.Group();
    windshieldGroup.position.set(0, 1.24, -0.72);
    windshieldGroup.rotation.x = 0.34;

    const wsFrame = new THREE.Mesh(
      createBeveledPanel(THREE, 1.58, 0.62, 0.09, 0.02),
      materials.punknPaint
    );
    wsFrame.position.set(0, 0.28, 0);
    const wsGlass = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.49, 0.098), materials.smokedGlass);
    wsGlass.position.set(0, 0.28, 0);
    windshieldGroup.add(wsFrame, wsGlass);
    sprungBody.add(windshieldGroup);

    // Body-Color Punk'n Metallic Orange 3-Piece Sahara Freedom Hardtop
    const hardtop = new THREE.Mesh(
      createBeveledPanel(THREE, 1.62, 0.64, 2.74, 0.045),
      materials.punknPaint
    );
    hardtop.position.set(0, 1.54, 0.76);
    sprungBody.add(hardtop);

    // Matte anthracite rain gutters (drip rails) framing the left & right edges of the orange roof
    [-0.795, 0.795].forEach((gx) => {
      const gutter = new THREE.Mesh(
        new THREE.BoxGeometry(0.036, 0.026, 2.66),
        materials.hardtopSeam
      );
      gutter.position.set(gx, 1.856, 0.76);
      sprungBody.add(gutter);
    });

    // Freedom Top Panel Seams (front windshield header seal + B-pillar cross channel + T-split center seam)
    const headerSeal = new THREE.Mesh(
      new THREE.BoxGeometry(1.54, 0.02, 0.032),
      materials.hardtopSeam
    );
    headerSeal.position.set(0, 1.862, -0.58);

    const freedomCrossSeam = new THREE.Mesh(
      new THREE.BoxGeometry(1.56, 0.022, 0.03),
      materials.hardtopSeam
    );
    freedomCrossSeam.position.set(0, 1.864, 0.34);

    const freedomCenterSeam = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.024, 0.92),
      materials.hardtopSeam
    );
    freedomCenterSeam.position.set(0, 1.865, -0.12);
    sprungBody.add(headerSeal, freedomCrossSeam, freedomCenterSeam);

    // Body-color sculpted longitudinal roof ribs over the rear cabin shell (behind Freedom Panels)
    [-0.46, -0.16, 0.16, 0.46].forEach((rx) => {
      const rib = new THREE.Mesh(
        createBeveledPanel(THREE, 0.068, 0.024, 1.58, 0.008),
        materials.punknPaint
      );
      rib.position.set(rx, 1.868, 1.22);
      sprungBody.add(rib);
    });

    // Deep smoked side windows with crisp dark rubber weatherstrip bezels against the orange pillars
    [-0.816, 0.816].forEach((sx) => {
      const sign = sx < 0 ? -1 : 1;
      [
        { z: -0.12, len: 0.76 },
        { z: 0.76, len: 0.72 },
        { z: 1.58, len: 0.68 },
      ].forEach(({ z, len }) => {
        const bezel = new THREE.Mesh(
          new THREE.BoxGeometry(0.018, 0.47, len + 0.05),
          materials.hardtopSeam
        );
        bezel.position.set(sx, 1.53, z);
        const glass = new THREE.Mesh(
          new THREE.BoxGeometry(0.022, 0.42, len),
          materials.smokedGlass
        );
        glass.position.set(sx + sign * 0.004, 1.53, z);
        sprungBody.add(bezel, glass);
      });
    });

    // Rear smoked liftgate window + matte black rubber surround + twin external upper hinges
    const rearGlassBezel = new THREE.Mesh(
      new THREE.BoxGeometry(1.43, 0.48, 0.026),
      materials.hardtopSeam
    );
    rearGlassBezel.position.set(0, 1.54, 2.126);
    const rearGlass = new THREE.Mesh(
      new THREE.BoxGeometry(1.36, 0.42, 0.032),
      materials.smokedGlass
    );
    rearGlass.position.set(0, 1.54, 2.134);
    sprungBody.add(rearGlassBezel, rearGlass);

    [-0.46, 0.46].forEach((hx) => {
      const hinge = new THREE.Mesh(
        new THREE.BoxGeometry(0.055, 0.115, 0.042),
        materials.blackTrim
      );
      hinge.position.set(hx, 1.77, 2.142);
      sprungBody.add(hinge);
    });

    // -----------------------------------------------------------------------
    // 5. SAHARA #1 SIGNATURE: Body-Color Punk'n Orange Painted Fender Flares!
    // -----------------------------------------------------------------------
    const hazardMeshes = [];
    const flareSpecs = [
      { x: -0.9, z: -1.48, len: 1.0, isFront: true },
      { x: 0.9, z: -1.48, len: 1.0, isFront: true },
      { x: -0.9, z: 1.46, len: 0.98, isFront: false },
      { x: 0.9, z: 1.46, len: 0.98, isFront: false },
    ];
    flareSpecs.forEach(({ x, z, len, isFront }) => {
      // Painted Punk'n Metallic Orange upper fender flare!
      const paintedFlare = new THREE.Mesh(
        createBeveledPanel(THREE, 0.26, 0.135, len, 0.026),
        materials.punknPaint
      );
      paintedFlare.position.set(x, 0.955, z);
      sprungBody.add(paintedFlare);

      // Thin black lower wheel-arch liner lip for crisp architectural separation over the tire
      const archLip = new THREE.Mesh(
        new THREE.BoxGeometry(0.245, 0.028, len * 0.96),
        materials.blackTrim
      );
      archLip.position.set(x, 0.878, z);
      sprungBody.add(archLip);

      // Sahara LED DRL / Amber Turn-Signal strip integrated on the leading edge of fender flare
      const blinker = new THREE.Mesh(
        new THREE.BoxGeometry(0.19, 0.048, 0.085),
        materials.hazardDim
      );
      blinker.position.set(x * 1.02, 0.935, isFront ? z - len * 0.48 : z + len * 0.48);
      sprungBody.add(blinker);
      hazardMeshes.push(blinker);
    });

    // -----------------------------------------------------------------------
    // 6. Sahara Bumper with Satin Silver Insert, Black Tow Hooks & 5th Sahara Spare
    // -----------------------------------------------------------------------
    const frontBumper = new THREE.Mesh(
      createBeveledPanel(THREE, 1.9, 0.23, 0.28, 0.03),
      materials.saharaBumper
    );
    frontBumper.position.set(0, 0.56, -2.33);
    sprungBody.add(frontBumper);

    // Sahara Signature Satin Platinum / Silver front bumper center valance + fog light bezels!
    const silverValance = new THREE.Mesh(
      createBeveledPanel(THREE, 1.04, 0.13, 0.06, 0.015),
      materials.satinPlatinum
    );
    silverValance.position.set(0, 0.55, -2.455);
    sprungBody.add(silverValance);

    const fogBezelGeo = new THREE.CylinderGeometry(0.058, 0.058, 0.04, 16);
    fogBezelGeo.rotateX(Math.PI / 2);
    const fogLensGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.048, 16);
    fogLensGeo.rotateX(Math.PI / 2);
    [-0.72, 0.72].forEach((fx) => {
      const fBezel = new THREE.Mesh(fogBezelGeo, materials.satinPlatinum);
      fBezel.position.set(fx, 0.56, -2.458);
      const fLens = new THREE.Mesh(fogLensGeo, materials.fogLightLens);
      fLens.position.set(fx, 0.56, -2.462);
      sprungBody.add(fBezel, fLens);
    });

    // BLACK Tow Hooks (Sahara authentic — never red!)
    [-0.42, 0.42].forEach((hx) => {
      const hook = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.105, 0.14), materials.blackTrim);
      hook.position.set(hx, 0.635, -2.475);
      sprungBody.add(hook);
    });

    // Rear Sahara bumper + satin silver lower accent + black rear tow hook
    const rearBumper = new THREE.Mesh(
      createBeveledPanel(THREE, 1.88, 0.23, 0.26, 0.03),
      materials.saharaBumper
    );
    rearBumper.position.set(0, 0.56, 2.24);
    sprungBody.add(rearBumper);

    const rearSilverAccent = new THREE.Mesh(
      createBeveledPanel(THREE, 0.96, 0.075, 0.04, 0.01),
      materials.satinPlatinum
    );
    rearSilverAccent.position.set(0, 0.52, 2.365);
    sprungBody.add(rearSilverAccent);

    const rearHook = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.1, 0.13), materials.blackTrim);
    rearHook.position.set(-0.52, 0.54, 2.38);
    sprungBody.add(rearHook);

    // Square Wrangler LED Taillights
    [-0.78, 0.78].forEach((tx) => {
      const tlHousing = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.11), materials.blackTrim);
      tlHousing.position.set(tx, 1.04, 2.17);
      const tlLens = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.19, 0.12), materials.taillightRed);
      tlLens.position.set(tx, 1.04, 2.175);
      sprungBody.add(tlHousing, tlLens);
    });

    // 5th Matching Sahara Bi-Color Diamond-Cut Alloy Spare Wheel on the tailgate (reuses wheelBank!)
    const spareWheel = buildSaharaAlloyWheel(THREE, materials, wheelBank);
    spareWheel.scale.setScalar(0.972);
    spareWheel.rotation.y = Math.PI / 2;
    spareWheel.position.set(0, 1.08, 2.32);
    sprungBody.add(spareWheel);

    liftGroup.add(sprungBody);
    root.add(liftGroup);

    // Prevent Three.js r160 frustum culler from discarding custom-projection MapLibre meshes
    root.traverse((obj) => {
      obj.frustumCulled = false;
    });
    beamMat.side = THREE.DoubleSide;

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
          state.jeep = buildJeepWranglerMesh(THREE);

          // Neutral slate-blue ground hemisphere (0x1e2430) so black Sahara hardtop NEVER turns brown!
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
          state.userBeacon = buildUserBeaconMesh(THREE);

          const uHemi = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 2.2);
          uHemi.position.set(0, 20, 0);
          state.userScene.add(uHemi);

          const uDir = new THREE.DirectionalLight(0xffffff, 2.9);
          uDir.position.set(-5, 16, -8);
          state.userScene.add(uDir);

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
        // Keep exact lane proportion at street zoom (>=16.3), boost gently when zoomed out to overview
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

        // 6. Render Live 3D User Navigator Beacon + Magnetic Compass Cone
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
          state.userBeacon.coneMat.map = state.isDaylight
            ? state.userBeacon.coneTexDay
            : state.userBeacon.coneTexNight;
          state.userBeacon.ringMat.color.setHex(state.isDaylight ? 0x0284c7 : 0x38bdf8);

          state.userCamera.position.copy(state.camera.position);
          state.userCamera.up.set(0, 1, 0);
          state.userCamera.lookAt(0, 0.45, 0);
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
        if (changed && state.map && !state.paused) {
          state.map.triggerRepaint();
        }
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
        if (changed && state.map && !state.paused) {
          state.map.triggerRepaint();
        }
      },
      setLifted(lifted, triggerDropBounce = false) {
        const next = Boolean(lifted);
        const wasLifted = state.lifted;
        state.lifted = next;
        if (wasLifted && !next && triggerDropBounce) {
          state.bounceStartMs = performance.now();
        }
        if ((wasLifted !== next || triggerDropBounce) && state.map && !state.paused) {
          state.map.triggerRepaint();
        }
      },
      setDaylight(isDaylight) {
        const next = Boolean(isDaylight);
        if (state.isDaylight === next) return;
        state.isDaylight = next;
        if (state.map && !state.paused) state.map.triggerRepaint();
      },
      setPaused(paused) {
        const next = Boolean(paused);
        if (state.paused === next) return;
        state.paused = next;
        if (!next && state.map) {
          state.map.triggerRepaint();
        }
      },
      triggerLockAnimation() {
        const now = performance.now();
        state.bounceStartMs = now;
        state.hazardEndMs = now + 1450;
        if (state.map && !state.paused) state.map.triggerRepaint();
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
   * Creates an on-demand Three.js Oblique 3D Gyroscopic Compass (~48° perspective)
   * for the fullscreen #radarOverlay. Renders 0 FPS whenever #radarOverlay is closed!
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
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 40);
    // ~48° oblique perspective with generous margin around the entire 3D bezel & cylinder base
    camera.position.set(0, 5.18, 5.68);
    camera.lookAt(0, -0.04, 0.04);

    // Studio lighting tailored for dark brushed titanium + metallic Punk'n Orange
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x090d16, 1.85);
    hemi.position.set(0, 12, 0);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfffaf2, 3.3);
    keyLight.position.set(-4.5, 8.5, 5.2);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.45);
    rimLight.position.set(5.5, 4.2, -5.8);
    scene.add(rimLight);

    const warmBounce = new THREE.PointLight(0xff5500, 2.1, 9.5);
    warmBounce.position.set(0, 1.4, 2.4);
    scene.add(warmBounce);

    const gimbalGroup = new THREE.Group();
    scene.add(gimbalGroup);

    // 1. Soft under-instrument ambient aura shadow/glow
    const auraTex = createRadialGlowTexture(
      'rgba(255, 85, 0, 0.34)',
      'rgba(15, 23, 42, 0.45)',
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

    // Materials
    const gunmetalMat = new THREE.MeshPhysicalMaterial({
      color: 0x151b26,
      emissive: 0x070a10,
      emissiveIntensity: 0.35,
      metalness: 0.82,
      roughness: 0.26,
      clearcoat: 0.55,
      clearcoatRoughness: 0.2,
    });
    const brushedRimMat = new THREE.MeshPhysicalMaterial({
      color: 0x334155,
      emissive: 0x0b111d,
      emissiveIntensity: 0.25,
      metalness: 0.86,
      roughness: 0.22,
      clearcoat: 0.7,
    });
    const dialDishMat = new THREE.MeshStandardMaterial({
      color: 0x070a10,
      roughness: 0.58,
      metalness: 0.35,
    });
    const platinumMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2e8f0,
      emissive: 0x1e293b,
      emissiveIntensity: 0.22,
      metalness: 0.78,
      roughness: 0.18,
      clearcoat: 0.8,
    });
    const minorTickMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.38,
      metalness: 0.55,
    });
    const punknOrangeMat = new THREE.MeshPhysicalMaterial({
      color: 0xff5500,
      emissive: 0x5c1900,
      emissiveIntensity: 0.48,
      metalness: 0.28,
      roughness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const lockRingMat = new THREE.MeshBasicMaterial({
      color: 0xff5500,
      transparent: true,
      opacity: 0.34,
    });

    // 2. Heavy 3D Cylindrical Satin Titanium Base + Chamfered Outer Bezel
    const baseCylinder = new THREE.Mesh(
      new THREE.CylinderGeometry(2.34, 2.45, 0.36, 72),
      gunmetalMat
    );
    baseCylinder.position.y = -0.1;
    gimbalGroup.add(baseCylinder);

    const lowerChromeLip = new THREE.Mesh(
      new THREE.TorusGeometry(2.41, 0.028, 12, 72),
      brushedRimMat
    );
    lowerChromeLip.rotation.x = Math.PI / 2;
    lowerChromeLip.position.y = -0.23;
    gimbalGroup.add(lowerChromeLip);

    const upperBezel = new THREE.Mesh(
      new THREE.TorusGeometry(2.22, 0.135, 22, 72),
      brushedRimMat
    );
    upperBezel.rotation.x = Math.PI / 2;
    upperBezel.scale.set(1, 1, 0.68);
    upperBezel.position.y = 0.09;
    gimbalGroup.add(upperBezel);

    const innerStepRing = new THREE.Mesh(
      new THREE.TorusGeometry(2.08, 0.025, 12, 72),
      platinumMat
    );
    innerStepRing.rotation.x = Math.PI / 2;
    innerStepRing.position.y = 0.12;
    gimbalGroup.add(innerStepRing);

    const dialDish = new THREE.Mesh(
      new THREE.CylinderGeometry(2.1, 2.1, 0.06, 64),
      dialDishMat
    );
    dialDish.position.y = 0.01;
    gimbalGroup.add(dialDish);

    // Concentric luminous rings on the recessed obsidian floor
    const lockRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.62, 0.028, 14, 72),
      lockRingMat
    );
    lockRing.rotation.x = Math.PI / 2;
    lockRing.position.y = 0.052;
    gimbalGroup.add(lockRing);

    const innerGuideRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.02, 0.014, 10, 64),
      new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.22,
      })
    );
    innerGuideRing.rotation.x = Math.PI / 2;
    innerGuideRing.position.y = 0.048;
    gimbalGroup.add(innerGuideRing);

    // Fixed 12-o'clock Lubber Wedge on the top bezel (points inward toward center)
    const lubberGeo = new THREE.ConeGeometry(0.11, 0.26, 4);
    lubberGeo.rotateX(Math.PI / 2);
    lubberGeo.scale(0.85, 0.45, 1);
    const lubberMesh = new THREE.Mesh(lubberGeo, punknOrangeMat);
    lubberMesh.position.set(0, 0.19, -2.18);
    gimbalGroup.add(lubberMesh);

    // 3. Rotating 3D Azimuth Dial Ring (72 raised 3D metallic ticks + Target Wrangler Pip + Cardinal Anchors)
    const dialGroup = new THREE.Group();
    gimbalGroup.add(dialGroup);

    const minorGeo = new THREE.BoxGeometry(0.024, 0.042, 0.11);
    const majorGeo = new THREE.BoxGeometry(0.038, 0.068, 0.18);
    const cardGeo = new THREE.BoxGeometry(0.062, 0.095, 0.24);

    for (let deg = 0; deg < 360; deg += 5) {
      const isCard = deg % 90 === 0;
      const isMajor = deg % 30 === 0;
      const rad = (deg * Math.PI) / 180;
      const r = isCard ? 1.92 : isMajor ? 1.95 : 1.98;
      const geo = isCard ? cardGeo : isMajor ? majorGeo : minorGeo;
      const mat = deg === 0 ? punknOrangeMat : isCard || isMajor ? platinumMat : minorTickMat;
      const tick = new THREE.Mesh(geo, mat);
      tick.position.set(Math.sin(rad) * r, isCard ? 0.095 : 0.075, -Math.cos(rad) * r);
      tick.rotation.y = -rad;
      dialGroup.add(tick);
    }

    // 3D Target Bearing Pip on the bezel rim (shows exact Wrangler azimuth on the dial)
    const targetPipGroup = new THREE.Group();
    const pipGem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.105, 0),
      punknOrangeMat
    );
    pipGem.scale.set(0.9, 0.65, 1.25);
    pipGem.position.set(0, 0.21, -2.22);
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
    pipHalo.position.set(0, 0.185, -2.22);
    targetPipGroup.add(pipGem, pipHalo);
    dialGroup.add(targetPipGroup);

    // Invisible 3D world anchors inside the recessed dial ring so N / E / S / O stay 100% upright & never clip edges
    const cardinalAnchors = {
      N: new THREE.Object3D(),
      E: new THREE.Object3D(),
      S: new THREE.Object3D(),
      O: new THREE.Object3D(),
    };
    const cardRadius = 1.64;
    cardinalAnchors.N.position.set(0, 0.14, -cardRadius);
    cardinalAnchors.E.position.set(cardRadius, 0.14, 0);
    cardinalAnchors.S.position.set(0, 0.14, cardRadius);
    cardinalAnchors.O.position.set(-cardRadius, 0.14, 0);
    dialGroup.add(cardinalAnchors.N, cardinalAnchors.E, cardinalAnchors.S, cardinalAnchors.O);

    // 4. Levitating Faceted 3D Jeep Precision Arrow + Real Cast Shadow on Dial
    const arrowYawGroup = new THREE.Group();
    gimbalGroup.add(arrowYawGroup);

    // Soft cast shadow on the recessed dial dish (rotates with arrow yaw, offset slightly down-right)
    const arrowShadowShape = new THREE.Shape();
    arrowShadowShape.moveTo(0, 1.38);
    arrowShadowShape.lineTo(0.56, -0.2);
    arrowShadowShape.lineTo(0.18, -0.05);
    arrowShadowShape.lineTo(0.18, -0.96);
    arrowShadowShape.lineTo(-0.18, -0.96);
    arrowShadowShape.lineTo(-0.18, -0.05);
    arrowShadowShape.lineTo(-0.56, -0.2);
    arrowShadowShape.closePath();

    const shadowGeo = new THREE.ShapeGeometry(arrowShadowShape);
    shadowGeo.rotateX(-Math.PI / 2);
    const arrowShadowMesh = new THREE.Mesh(
      shadowGeo,
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0.58,
        depthWrite: false,
      })
    );
    arrowShadowMesh.position.set(0.08, 0.058, 0.11);
    arrowShadowMesh.scale.setScalar(1.04);
    arrowYawGroup.add(arrowShadowMesh);

    const arrowFloatGroup = new THREE.Group();
    arrowFloatGroup.position.y = 0.34;

    const arrowBodyGeo = new THREE.ExtrudeGeometry(arrowShadowShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.045,
      bevelThickness: 0.05,
    });
    arrowBodyGeo.rotateX(-Math.PI / 2);
    const arrowBodyMesh = new THREE.Mesh(arrowBodyGeo, punknOrangeMat);
    arrowFloatGroup.add(arrowBodyMesh);

    // Crisp centerline light-catching spine + machined gyro hub cap on top of the 3D arrow
    const spineMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.035, 1.82),
      platinumMat
    );
    spineMesh.position.set(0, 0.225, -0.18);
    arrowFloatGroup.add(spineMesh);

    const hubBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.21, 0.25, 0.12, 28),
      gunmetalMat
    );
    hubBase.position.y = 0.22;
    const hubRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.17, 0.025, 10, 28),
      platinumMat
    );
    hubRing.rotation.x = Math.PI / 2;
    hubRing.position.y = 0.282;
    arrowFloatGroup.add(hubBase, hubRing);

    arrowYawGroup.add(arrowFloatGroup);

    // 5. 3D Arrived (<=10m) Levitating Wrangler 7-Slot Medallion
    const hereGroup = new THREE.Group();
    hereGroup.visible = false;
    hereGroup.position.y = 0.42;

    const medallionDisc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.92, 0.96, 0.18, 48),
      punknOrangeMat
    );
    const medallionRim = new THREE.Mesh(
      new THREE.TorusGeometry(0.92, 0.045, 14, 48),
      platinumMat
    );
    medallionRim.rotation.x = Math.PI / 2;
    medallionRim.position.y = 0.08;
    hereGroup.add(medallionDisc, medallionRim);

    // 7 iconic vertical Jeep slots + 2 round headlights sculpted on top of the 3D medallion
    const slotGeo3d = new THREE.BoxGeometry(0.075, 0.06, 0.56);
    for (let i = 0; i < 7; i++) {
      const sMesh = new THREE.Mesh(slotGeo3d, gunmetalMat);
      sMesh.position.set((i - 3) * 0.125, 0.095, 0);
      hereGroup.add(sMesh);
    }
    const hlMedGeo = new THREE.CylinderGeometry(0.13, 0.13, 0.065, 20);
    [-0.58, 0.58].forEach((hx) => {
      const hMesh = new THREE.Mesh(hlMedGeo, platinumMat);
      hMesh.position.set(hx, 0.095, -0.06);
      hereGroup.add(hMesh);
    });
    gimbalGroup.add(hereGroup);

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

        // Subtle ±6° handheld parallax from phone accelerometer/gyroscope
        const targetPitch =
          typeof tiltBeta === 'number' && Number.isFinite(tiltBeta)
            ? Math.max(-6, Math.min(6, (tiltBeta - 42) * 0.16)) * (Math.PI / 180)
            : 0;
        const targetRoll =
          typeof tiltGamma === 'number' && Number.isFinite(tiltGamma)
            ? Math.max(-6, Math.min(6, -tiltGamma * 0.18)) * (Math.PI / 180)
            : 0;
        smoothPitch += (targetPitch - smoothPitch) * 0.14;
        smoothRoll += (targetRoll - smoothRoll) * 0.14;
        gimbalGroup.rotation.set(smoothPitch, 0, smoothRoll);

        // Rotate 3D azimuth ring & target pip
        dialGroup.rotation.y = (displayHeading * Math.PI) / 180;
        targetPipGroup.rotation.y = -(targetAzimuth * Math.PI) / 180;

        // Levitating 3D arrow vs Arrived 3D Wrangler Medallion
        const pulse = Math.sin(nowMs / 420);
        arrowYawGroup.visible = !isHere;
        hereGroup.visible = isHere;

        if (!isHere) {
          arrowYawGroup.rotation.y = -(displayArrowAngle * Math.PI) / 180;
          arrowFloatGroup.position.y = 0.34 + pulse * 0.025;
          const shadowScale = 1.04 - pulse * 0.02;
          arrowShadowMesh.scale.setScalar(shadowScale);
          punknOrangeMat.emissive.setHex(isAligned ? 0x9a3400 : 0x5c1900);
          punknOrangeMat.emissiveIntensity = isAligned ? 0.78 + pulse * 0.15 : 0.48;
        } else {
          hereGroup.position.y = 0.42 + pulse * 0.04;
          hereGroup.rotation.y = Math.sin(nowMs / 900) * 0.12;
          punknOrangeMat.emissive.setHex(0x9a3400);
          punknOrangeMat.emissiveIntensity = 0.82 + pulse * 0.16;
        }

        // Lock ring & ambient bounce response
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

        // Project 3D cardinal anchors to exact 2D screen coordinates for crisp upright billboard labels
        const cardCoords = {};
        ['N', 'E', 'S', 'O'].forEach((key) => {
          cardinalAnchors[key].getWorldPosition(projVec);
          const worldZ = projVec.z; // +Z is closer to foreground camera, -Z is further back
          projVec.project(camera);
          const xPx = (projVec.x * 0.5 + 0.5) * cssW;
          const yPx = (-projVec.y * 0.5 + 0.5) * cssH;
          const depthScale = 0.96 + (worldZ / cardRadius) * 0.1;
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
