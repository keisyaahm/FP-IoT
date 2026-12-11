// Interactive 3D Digital Twin for PaketProof Wall-45 Compact Final (Three.js r147 UMD)
// Matches exact final physical hardware (casing-iot-kelompok3.stl):
// - Compact White Matte PETG Casing (114 x 88 x 46 mm), drill-free wall mount (3M VHB)
// - Bottom-Left HC-SR04 Ultrasonic dual-eye sensor pointing straight 90 deg down
// - Bottom-Right OV7670 Camera pod angled 45 deg down with front retainer clamp
// - Top-Right Active Buzzer (12 mm) on front press-fit lid (no LED strip)
// - Internal 5x7 cm Green FR4 PCB + ESP32-WROOM-32 USB-C (visible in X-Ray / Lihat Isi mode)
// - Bright modern Cobalt Blue + White studio scene overlooking 30x30 cm drop zone

window.createPaketProof3D = function (container) {
  if (!container || typeof THREE === 'undefined') return null;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeef4ff);

  const w = container.clientWidth || 640;
  const h = container.clientHeight || 360;
  const camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 100);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  // Bright Modern Studio Lighting
  scene.add(new THREE.AmbientLight(0xffffff, 0.88));
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
  keyLight.position.set(4.5, 7.5, 6.2);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.42);
  fillLight.position.set(-4.5, 3.2, 2.5);
  scene.add(fillLight);

  // ================= BRIGHT WALL & DOORSTEP DROP ZONE =================
  // Clean porch floor
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(6.4, 0.16, 4.4),
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.85 })
  );
  floor.position.set(0, -0.08, 0.55);
  floor.receiveShadow = true;
  scene.add(floor);

  // Clean architectural white wall behind the Wall-45 casing
  const wall = new THREE.Mesh(
    new THREE.BoxGeometry(5.6, 3.6, 0.16),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9 })
  );
  wall.position.set(0, 1.72, -1.05);
  wall.receiveShadow = true;
  scene.add(wall);

  // Subtle wall baseboard
  const baseboard = new THREE.Mesh(
    new THREE.BoxGeometry(5.62, 0.18, 0.19),
    new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.8 })
  );
  baseboard.position.set(0, 0.09, -1.04);
  scene.add(baseboard);

  // Drop-zone mat (30 x 30 cm landing area directly under HC-SR04 & OV7670)
  const dropMat = new THREE.Mesh(
    new THREE.BoxGeometry(1.75, 0.025, 1.55),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 })
  );
  dropMat.position.set(0, 0.013, -0.15);
  dropMat.receiveShadow = true;
  scene.add(dropMat);

  // Crisp Cobalt Blue border strips around the drop zone
  const borderMat = new THREE.MeshBasicMaterial({ color: 0x1668ff });
  const bTop = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.03, 0.045), borderMat);
  bTop.position.set(0, 0.016, -0.92);
  scene.add(bTop);
  const bBot = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.03, 0.045), borderMat);
  bBot.position.set(0, 0.016, 0.62);
  scene.add(bBot);
  const bLeft = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.03, 1.58), borderMat);
  bLeft.position.set(-0.88, 0.016, -0.15);
  scene.add(bLeft);
  const bRight = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.03, 1.58), borderMat);
  bRight.position.set(0.88, 0.016, -0.15);
  scene.add(bRight);

  // ================= FINAL WALL-45 WHITE MATTE PETG CASING (114 x 88 x 46 mm) =================
  // Mounted on wall at Y = 2.15 (~45 cm above drop pad)
  const deviceGroup = new THREE.Group();
  deviceGroup.position.set(0, 2.2, -0.74);
  scene.add(deviceGroup);

  const whitePetgMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc, roughness: 0.42, metalness: 0.05, transparent: true, opacity: 1.0
  });
  const lidPetgMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.36, metalness: 0.05, transparent: true, opacity: 1.0
  });

  // Main casing body (114 x 88 x 46 mm -> 1.14 x 0.88 x 0.46)
  const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.88, 0.44), whitePetgMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  deviceGroup.add(bodyMesh);

  // Subtle front press-fit lid lip
  const lidMesh = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.86, 0.05), lidPetgMat);
  lidMesh.position.set(0, 0, 0.235);
  lidMesh.castShadow = true;
  deviceGroup.add(lidMesh);

  // 3M VHB Drill-Free adhesive mounting pad on back (against wall)
  const vhbPad = new THREE.Mesh(
    new THREE.BoxGeometry(0.92, 0.68, 0.04),
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.7 })
  );
  vhbPad.position.set(0, 0, -0.23);
  deviceGroup.add(vhbPad);

  // Side Left USB-C slot + USB-C power/data plug
  const usbSlot = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.2, 0.2),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 })
  );
  usbSlot.position.set(-0.56, 0.06, -0.02);
  deviceGroup.add(usbSlot);

  const usbPlug = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.11, 0.08),
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4 })
  );
  usbPlug.position.set(-0.66, 0.06, -0.02);
  deviceGroup.add(usbPlug);

  // USB Cable curving neatly down left wall
  const usbCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.75, 2.26, -0.76),
    new THREE.Vector3(-1.05, 2.1, -0.84),
    new THREE.Vector3(-1.12, 1.1, -0.94),
    new THREE.Vector3(-1.12, 0.06, -0.94)
  ]);
  const usbCable = new THREE.Mesh(
    new THREE.TubeGeometry(usbCurve, 18, 0.022, 8, false),
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 })
  );
  scene.add(usbCable);

  // --- INTERNAL FR4 GREEN 5x7 cm PCB + ESP32-WROOM-32 (Visible in X-Ray / Lihat Isi!) ---
  const pcb = new THREE.Mesh(
    new THREE.BoxGeometry(0.7, 0.5, 0.03),
    new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.45 })
  );
  pcb.position.set(-0.14, 0.06, -0.08);
  deviceGroup.add(pcb);

  const espBoard = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.27, 0.06),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4 })
  );
  espBoard.position.set(-0.18, 0.06, -0.02);
  deviceGroup.add(espBoard);

  const espShield = new THREE.Mesh(
    new THREE.BoxGeometry(0.17, 0.16, 0.03),
    new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.8, roughness: 0.22 })
  );
  espShield.position.set(-0.04, 0.06, 0.02);
  deviceGroup.add(espShield);

  // --- TOP-RIGHT ACTIVE BUZZER (12 mm) ON FRONT LID ---
  const buzzerRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.085, 0.085, 0.06, 24),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35 })
  );
  buzzerRing.rotation.x = Math.PI / 2;
  buzzerRing.position.set(0.32, 0.22, 0.25);
  deviceGroup.add(buzzerRing);

  const buzzerHole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.026, 0.026, 0.07, 16),
    new THREE.MeshStandardMaterial({ color: 0xf39543, roughness: 0.4 })
  );
  buzzerHole.rotation.x = Math.PI / 2;
  buzzerHole.position.set(0.32, 0.22, 0.255);
  deviceGroup.add(buzzerHole);

  // Expanding Alarm Pulse Ring on Buzzer
  const pulseMat = new THREE.MeshBasicMaterial({
    color: 0xef4444, transparent: true, opacity: 0, side: THREE.DoubleSide
  });
  const pulseRing = new THREE.Mesh(new THREE.RingGeometry(0.1, 0.16, 28), pulseMat);
  pulseRing.position.set(0.32, 0.22, 0.29);
  deviceGroup.add(pulseRing);

  // Small blue brand status dot on lid
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x1668ff, emissive: 0x1668ff, emissiveIntensity: 0.9, roughness: 0.2
  });
  const statusDot = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 14), ledMat);
  statusDot.position.set(-0.42, 0.3, 0.265);
  deviceGroup.add(statusDot);

  // --- BOTTOM-LEFT HC-SR04 ULTRASONIC SENSOR (STRAIGHT 90 DEG DOWNWARD) ---
  const sensorCylMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.82, roughness: 0.2 });
  const sensorMeshMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65 });
  for (const sx of [-0.36, -0.1]) {
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.12, 24), sensorCylMat);
    cyl.position.set(sx, -0.46, 0.03);
    deviceGroup.add(cyl);
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.13, 20), sensorMeshMat);
    face.position.set(sx, -0.465, 0.03);
    deviceGroup.add(face);
  }

  // HC-SR04 Ultrasonic Cone Beam (straight 90 deg down)
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x1668ff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false
  });
  const beamGeo = new THREE.CylinderGeometry(0.14, 0.44, 1.0, 28, 1, true);
  beamGeo.translate(0, -0.5, 0);
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.set(-0.23, 1.68, -0.71);
  scene.add(beam);

  // --- BOTTOM-RIGHT 45-DEG OV7670 CAMERA POD WITH FRONT RETAINER CLAMP ---
  const camPod = new THREE.Group();
  camPod.position.set(0.28, -0.46, 0.16);
  camPod.rotation.x = 0.785; // Exact 45 degrees downward
  deviceGroup.add(camPod);

  const podCradle = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.14), whitePetgMat);
  podCradle.castShadow = true;
  camPod.add(podCradle);

  const camPcb = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.34, 0.03),
    new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.4 })
  );
  camPcb.position.set(0, 0, 0.06);
  camPod.add(camPcb);

  const camClamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.035), lidPetgMat);
  camClamp.position.set(0, 0, 0.085);
  camPod.add(camClamp);

  const camBarrel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.075, 0.085, 0.12, 24),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.25, metalness: 0.3 })
  );
  camBarrel.rotation.x = Math.PI / 2;
  camBarrel.position.set(0, 0, 0.12);
  camPod.add(camBarrel);

  const camLens = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.045, 0.02, 20),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.9, roughness: 0.1 })
  );
  camLens.rotation.x = Math.PI / 2;
  camLens.position.set(0, 0, 0.18);
  camPod.add(camLens);

  // OV7670 45-deg FOV Pyramid Cone aimed cleanly at drop zone
  const fovMat = new THREE.MeshBasicMaterial({
    color: 0x3b82f6, transparent: true, opacity: 0.11, side: THREE.DoubleSide, depthWrite: false
  });
  const fovGeo = new THREE.ConeGeometry(0.72, 2.35, 4, 1, true);
  fovGeo.rotateX(-Math.PI / 2);
  fovGeo.translate(0, 0, 1.18);
  const fovCone = new THREE.Mesh(fovGeo, fovMat);
  fovCone.position.set(0, 0, 0.16);
  camPod.add(fovCone);

  // ================= 3D OBJECTS ON DROP PAD: KRAFT PARCEL & FOREIGN OBJECT =================
  const parcelGroup = new THREE.Group();
  parcelGroup.position.set(-0.08, 0.025, -0.22);
  scene.add(parcelGroup);

  const parcelBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.96, 0.72, 0.84),
    new THREE.MeshStandardMaterial({ color: 0xe5974e, roughness: 0.78 })
  );
  parcelBox.position.y = 0.36;
  parcelBox.castShadow = true;
  parcelBox.receiveShadow = true;
  parcelGroup.add(parcelBox);

  const tapeMat = new THREE.MeshStandardMaterial({ color: 0xb55425, roughness: 0.55 });
  const tapeTop = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.015, 0.85), tapeMat);
  tapeTop.position.y = 0.725;
  parcelGroup.add(tapeTop);

  const shipLabel = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.2, 0.015),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 })
  );
  shipLabel.position.set(0.22, 0.46, 0.425);
  parcelGroup.add(shipLabel);

  // Foreign Object (Water Bottle for non-package demo)
  const bottleGroup = new THREE.Group();
  bottleGroup.position.set(-0.15, 0.025, -0.35);
  bottleGroup.visible = false;
  scene.add(bottleGroup);

  const bottleBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.15, 0.15, 0.64, 24),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.82, roughness: 0.2 })
  );
  bottleBody.position.y = 0.32;
  bottleBody.castShadow = true;
  bottleGroup.add(bottleBody);

  const bottleCap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.075, 0.085, 0.13, 20),
    new THREE.MeshStandardMaterial({ color: 0x1668ff, roughness: 0.35 })
  );
  bottleCap.position.y = 0.7;
  bottleGroup.add(bottleCap);

  // ================= CAMERA ORBIT & ZOOM CONTROLLER =================
  const target = new THREE.Vector3(0, 1.15, -0.35);
  let theta = 0.58, phi = 1.18, radius = 4.9;
  let targetTheta = theta, targetPhi = phi, targetRadius = radius;
  let dragging = false, prevX = 0, prevY = 0;

  const presets = {
    miring:  { theta: 0.58,  phi: 1.18, radius: 4.9 },
    depan:   { theta: 0.0,   phi: 1.34, radius: 4.7 },
    samping: { theta: 1.42,  phi: 1.28, radius: 4.8 },
    atas:    { theta: 0.25,  phi: 0.58, radius: 4.9 }
  };

  function setView(name) {
    const p = presets[name];
    if (!p) return;
    targetTheta = p.theta;
    targetPhi = p.phi;
    targetRadius = p.radius;
  }

  function zoomIn() { targetRadius = Math.max(2.5, targetRadius - 0.65); }
  function zoomOut() { targetRadius = Math.min(7.8, targetRadius + 0.65); }

  const dom = renderer.domElement;
  dom.style.cursor = 'grab';
  dom.addEventListener('pointerdown', (e) => {
    dragging = true;
    prevX = e.clientX;
    prevY = e.clientY;
    dom.style.cursor = 'grabbing';
    dom.setPointerCapture(e.pointerId);
  });
  dom.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - prevX;
    const dy = e.clientY - prevY;
    prevX = e.clientX;
    prevY = e.clientY;
    targetTheta -= dx * 0.008;
    targetPhi = Math.max(0.32, Math.min(1.92, targetPhi - dy * 0.007));
  });
  const endDrag = () => { dragging = false; dom.style.cursor = 'grab'; };
  dom.addEventListener('pointerup', endDrag);
  dom.addEventListener('pointercancel', endDrag);
  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    targetRadius = Math.max(2.5, Math.min(7.8, targetRadius + e.deltaY * 0.004));
  }, { passive: false });

  // Dynamic State
  let curState = { packagePresent: false, foreignObject: false, authorized: false, alarm: false, online: true };
  let xray = false;
  let parcelScale = 0.001;
  let bottleScale = 0.001;
  let clock = 0;

  function updateDeviceState(next, immediate) {
    curState = { ...curState, ...next };
    if (immediate) {
      parcelScale = (curState.packagePresent && !curState.foreignObject) ? 1 : 0.001;
      bottleScale = curState.foreignObject ? 1 : 0.001;
    }
  }

  function toggleXray() {
    xray = !xray;
    whitePetgMat.opacity = xray ? 0.25 : 1.0;
    whitePetgMat.depthWrite = !xray;
    lidPetgMat.opacity = xray ? 0.16 : 1.0;
    lidPetgMat.depthWrite = !xray;
    return xray;
  }

  function handleResize() {
    const nw = container.clientWidth;
    const nh = container.clientHeight;
    if (nw > 0 && nh > 0) {
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
    }
  }
  window.addEventListener('resize', handleResize);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => handleResize());
    ro.observe(container);
  }

  function animate() {
    requestAnimationFrame(animate);
    clock += 0.04;

    theta += (targetTheta - theta) * 0.12;
    phi += (targetPhi - phi) * 0.12;
    radius += (targetRadius - radius) * 0.12;
    camera.position.set(
      target.x + radius * Math.sin(phi) * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * Math.sin(phi) * Math.cos(theta)
    );
    camera.lookAt(target);

    const tParcel = (curState.packagePresent && !curState.foreignObject) ? 1 : 0.001;
    parcelScale += (tParcel - parcelScale) * 0.15;
    parcelGroup.scale.set(parcelScale, parcelScale, parcelScale);
    parcelGroup.visible = parcelScale > 0.02;

    const tBottle = curState.foreignObject ? 1 : 0.001;
    bottleScale += (tBottle - bottleScale) * 0.15;
    bottleGroup.scale.set(bottleScale, bottleScale, bottleScale);
    bottleGroup.visible = bottleScale > 0.02;

    // HC-SR04 Beam length
    const hasAnyObj = curState.packagePresent || curState.foreignObject;
    const targetBeamLen = hasAnyObj ? 0.96 : 1.64;
    beam.scale.y += (targetBeamLen - beam.scale.y) * 0.14;

    if (curState.alarm) {
      const blink = Math.sin(clock * 4) > 0;
      ledMat.color.setHex(0xef4444);
      ledMat.emissive.setHex(0xef4444);
      ledMat.emissiveIntensity = blink ? 1.8 : 0.3;
      beamMat.color.setHex(0xef4444);
      beamMat.opacity = 0.25 + Math.abs(Math.sin(clock * 3)) * 0.15;
      fovMat.color.setHex(0xef4444);
      fovMat.opacity = 0.16;
      const p = (clock * 0.9) % 1;
      pulseRing.scale.setScalar(1 + p * 2.4);
      pulseMat.opacity = (1 - p) * 0.85;
    } else if (curState.foreignObject) {
      ledMat.color.setHex(0xf59e0b);
      ledMat.emissive.setHex(0xf59e0b);
      ledMat.emissiveIntensity = 1.1;
      beamMat.color.setHex(0xf59e0b);
      beamMat.opacity = 0.22;
      fovMat.color.setHex(0xf59e0b);
      fovMat.opacity = 0.14;
      pulseMat.opacity = 0;
    } else if (curState.authorized) {
      ledMat.color.setHex(0x16a34a);
      ledMat.emissive.setHex(0x16a34a);
      ledMat.emissiveIntensity = 1.1;
      beamMat.color.setHex(0x16a34a);
      beamMat.opacity = 0.22;
      fovMat.color.setHex(0x16a34a);
      fovMat.opacity = 0.14;
      pulseMat.opacity = 0;
    } else {
      const col = curState.online ? 0x1668ff : 0x94a3b8;
      ledMat.color.setHex(col);
      ledMat.emissive.setHex(col);
      ledMat.emissiveIntensity = curState.online ? 0.95 : 0.2;
      beamMat.color.setHex(col);
      beamMat.opacity = 0.18;
      fovMat.color.setHex(0x3b82f6);
      fovMat.opacity = 0.11;
      pulseMat.opacity = 0;
    }

    renderer.render(scene, camera);
  }
  animate();

  return { setView, zoomIn, zoomOut, updateDeviceState, toggleXray, resize: handleResize };
};
