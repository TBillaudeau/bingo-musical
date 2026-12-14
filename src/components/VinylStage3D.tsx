import React, {useEffect, useRef, useState} from 'react';
import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {Disc3, Pause, Play} from 'lucide-react';

interface VinylStage3DProps {
  isPlaying: boolean;
  isDark: boolean;
  nowPlayingTitle?: string;
  nowPlayingArtist?: string;
  onTogglePlay?: () => void;
}

// Pre-allocated math helpers outside render loop (zero per-frame GC)
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const _lookMat = new THREE.Matrix4();
const _zero = new THREE.Vector3(0, 0, 0);

const _bgColorLight = new THREE.Color('#EAE2F8');
const _bgColorDark = new THREE.Color('#120D26');
const _plinthLight = new THREE.Color('#271F46');
const _plinthDark = new THREE.Color('#1E173B');

function createVinylGrooveTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;

    // Deep glossy midnight vinyl base
    ctx.fillStyle = '#110E1F';
    ctx.fillRect(0, 0, size, size);

    // Subtle iridescent disco anisotropic sheen wedge
    const grad = ctx.createConicGradient(0, cx, cy);
    grad.addColorStop(0, 'rgba(167,139,250,0.05)');
    grad.addColorStop(0.22, 'rgba(52,211,153,0.18)');
    grad.addColorStop(0.34, 'rgba(255,255,255,0.03)');
    grad.addColorStop(0.7, 'rgba(129,140,248,0.2)');
    grad.addColorStop(0.84, 'rgba(255,255,255,0.03)');
    grad.addColorStop(1, 'rgba(167,139,250,0.05)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Concentric vinyl micro-grooves
    for (let r = 98; r < 248; r += 3.2) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        r % 32 < 4 ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.055)';
      ctx.lineWidth = r % 32 < 4 ? 1.4 : 0.8;
      ctx.stroke();
    }

    // Retro disco sunburst center label (emerald -> indigo)
    const labelGrad = ctx.createRadialGradient(cx, cy, 10, cx, cy, 88);
    labelGrad.addColorStop(0, '#34D399');
    labelGrad.addColorStop(0.58, '#10B981');
    labelGrad.addColorStop(1, '#6366F1');
    ctx.beginPath();
    ctx.arc(cx, cy, 88, 0, Math.PI * 2);
    ctx.fillStyle = labelGrad;
    ctx.fill();

    // Vintage vinyl starburst rays on label
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 44, Math.sin(a) * 44);
      ctx.lineTo(Math.cos(a) * 82, Math.sin(a) * 82);
      ctx.stroke();
    }
    ctx.restore();

    // Inner label ring
    ctx.beginPath();
    ctx.arc(cx, cy, 78, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 3x3 bingo emblem on label
    const cell = 14;
    const gap = 5;
    const step = cell + gap;
    const startX = cx - step * 1.5 + gap / 2;
    const startY = cy - step * 1.5 + gap / 2;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const isCenter = row === 1 && col === 1;
        const isDiag = row === col || row + col === 2;
        ctx.fillStyle = isCenter
          ? '#FBBF24'
          : isDiag
            ? '#FFFFFF'
            : 'rgba(17,14,31,0.34)';
        ctx.beginPath();
        ctx.roundRect(startX + col * step, startY + row * step, cell, cell, 3);
        ctx.fill();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAnisotropy, 8);
  tex.needsUpdate = true;
  return tex;
}

function createDiscoFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const tiles = 8;
    const tileSize = size / tiles;
    const palette = [
      'rgba(16, 185, 129, 0.24)',
      'rgba(99, 102, 241, 0.28)',
      'rgba(139, 92, 246, 0.22)',
      'rgba(52, 211, 153, 0.16)',
      'rgba(30, 23, 59, 0.3)',
    ];
    ctx.clearRect(0, 0, size, size);
    for (let y = 0; y < tiles; y++) {
      for (let x = 0; x < tiles; x++) {
        const dist = Math.hypot(x - 3.5, y - 3.5) / 5;
        const alpha = Math.max(0, 1 - dist * 1.15);
        if (alpha <= 0.05) continue;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = palette[(x * 3 + y * 5) % palette.length];
        ctx.fillRect(
          x * tileSize + 4,
          y * tileSize + 4,
          tileSize - 8,
          tileSize - 8
        );
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(
          x * tileSize + 4,
          y * tileSize + 4,
          tileSize - 8,
          tileSize - 8
        );
        ctx.restore();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAnisotropy, 8);
  tex.needsUpdate = true;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.08,
      size / 2,
      size / 2,
      size * 0.48
    );
    grad.addColorStop(0, 'rgba(13,10,28,0.45)');
    grad.addColorStop(0.65, 'rgba(13,10,28,0.18)');
    grad.addColorStop(1, 'rgba(13,10,28,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export const VinylStage3D: React.FC<VinylStage3DProps> = ({
  isPlaying,
  isDark,
  nowPlayingTitle,
  nowPlayingArtist,
  onTogglePlay,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const isDarkRef = useRef(isDark);
  const requestStaticRenderRef = useRef<(() => void) | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    requestStaticRenderRef.current?.();
  }, [isPlaying]);

  useEffect(() => {
    isDarkRef.current = isDark;
    requestStaticRenderRef.current?.();
  }, [isDark]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const prefersReducedMotion = Boolean(
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
    const isCoarsePointer = Boolean(
      window.matchMedia?.('(pointer: coarse)').matches
    );
    const navConn = (
      navigator as Navigator & {connection?: {saveData?: boolean}}
    ).connection;
    const prefersSaveData = Boolean(navConn?.saveData);

    // Detect software WebGL strictly from GPU renderer string
    const probeCanvas = document.createElement('canvas');
    const probeGl = probeCanvas.getContext('webgl2');
    if (!probeGl) {
      setWebglUnavailable(true);
      return;
    }
    const debugExt = probeGl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = String(
      probeGl.getParameter(
        debugExt ? debugExt.UNMASKED_RENDERER_WEBGL : probeGl.RENDERER
      )
    );
    probeGl.getExtension('WEBGL_lose_context')?.loseContext();
    const isSoftwareGl =
      /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererStr);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl && !prefersSaveData,
        powerPreference: isCoarsePointer || prefersSaveData ? 'low-power' : 'default',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    const maxDpr = isSoftwareGl ? 1 : isCoarsePointer || prefersSaveData ? 1.5 : 2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.shadowMap.enabled = !isSoftwareGl && !prefersSaveData;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = container.clientWidth || 480;
    const height = container.clientHeight || 310;
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const currentBg = (isDarkRef.current ? _bgColorDark : _bgColorLight).clone();
    scene.background = currentBg;
    scene.fog = new THREE.FogExp2(currentBg.getHex(), 0.042);

    // Mandatory studio environment map for crisp mirrorball & aluminum PBR reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 60);
    const updateCameraFraming = (w: number, h: number) => {
      const aspect = Math.max(0.6, w / Math.max(1, h));
      camera.aspect = aspect;
      const pullBack = aspect < 1.45 ? (1.45 - aspect) * 2.4 : 0;
      camera.position.set(0.12, 3.6 + pullBack * 0.45, 5.2 + pullBack);
      camera.lookAt(0.15, 0.42, 0);
      camera.updateProjectionMatrix();
    };
    updateCameraFraming(width, height);

    // 3-point disco party studio lighting rig (emerald + indigo + warm champagne key)
    const hemiLight = new THREE.HemisphereLight(0xe9d5ff, 0x16122c, 1.05);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff4e0, 2.0);
    keyLight.position.set(4.0, 6.8, 3.8);
    if (!isSoftwareGl && !prefersSaveData) {
      const shadowRes = isCoarsePointer ? 512 : 1024;
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(shadowRes, shadowRes);
      keyLight.shadow.camera.left = -4.5;
      keyLight.shadow.camera.right = 4.5;
      keyLight.shadow.camera.top = 4.5;
      keyLight.shadow.camera.bottom = -4.5;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const indigoRim = new THREE.DirectionalLight(0x818cf8, 1.6);
    indigoRim.position.set(-4.5, 3.4, -3.2);
    scene.add(indigoRim);

    const emeraldFill = new THREE.PointLight(0x10b981, 3.5, 11, 1.8);
    emeraldFill.position.set(2.4, 2.6, 1.8);
    scene.add(emeraldFill);

    // Disposable resource tracking
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [envTex];
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };

    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    // Retro illuminated disco dancefloor pad at y = 0
    const discoFloorTex = createDiscoFloorTexture(maxAniso);
    textures.push(discoFloorTex);
    const discoFloor = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(7.8, 6.2)),
      trackMat(
        new THREE.MeshBasicMaterial({
          map: discoFloorTex,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        })
      )
    );
    discoFloor.rotation.x = -Math.PI / 2;
    discoFloor.position.y = 0.005;
    scene.add(discoFloor);

    // Soft contact shadow plane slightly above floor to prevent Z-fighting
    const shadowTex = createContactShadowTexture();
    textures.push(shadowTex);
    const contactPlane = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(6.8, 5.2)),
      trackMat(
        new THREE.MeshBasicMaterial({
          map: shadowTex,
          transparent: true,
          opacity: 0.52,
          depthWrite: false,
        })
      )
    );
    contactPlane.rotation.x = -Math.PI / 2;
    contactPlane.position.set(-0.22, 0.025, 0.05);
    scene.add(contactPlane);

    // Master Stage Group (moves gently with pointer parallax)
    const stageGroup = new THREE.Group();
    scene.add(stageGroup);

    // Master Turntable Group (grounded cleanly on the left-center)
    const turntable = new THREE.Group();
    turntable.position.set(-0.28, 0, 0.08);
    stageGroup.add(turntable);

    // 1. Isolation Feet (4 brushed chrome feet flush at y = 0)
    const footGeo = trackGeo(new THREE.CylinderGeometry(0.17, 0.2, 0.14, 24));
    const chromeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe5e7f0,
        metalness: 0.94,
        roughness: 0.14,
      })
    );
    const footOffsets: [number, number][] = [
      [-1.45, -1.08],
      [1.45, -1.08],
      [-1.45, 1.08],
      [1.45, 1.08],
    ];
    footOffsets.forEach(([fx, fz]) => {
      const foot = new THREE.Mesh(footGeo, chromeMat);
      foot.position.set(fx, 0.07, fz);
      foot.castShadow = !isSoftwareGl;
      turntable.add(foot);
    });

    // 2. Beveled Chamfered Plinth (deep retro midnight-plum)
    const plinthShape = new THREE.Shape();
    const pw = 3.5;
    const pd = 2.7;
    const pr = 0.26;
    plinthShape.moveTo(-pw / 2 + pr, -pd / 2);
    plinthShape.lineTo(pw / 2 - pr, -pd / 2);
    plinthShape.quadraticCurveTo(pw / 2, -pd / 2, pw / 2, -pd / 2 + pr);
    plinthShape.lineTo(pw / 2, pd / 2 - pr);
    plinthShape.quadraticCurveTo(pw / 2, pd / 2, pw / 2 - pr, pd / 2);
    plinthShape.lineTo(-pw / 2 + pr, pd / 2);
    plinthShape.quadraticCurveTo(-pw / 2, pd / 2, -pw / 2, pd / 2 - pr);
    plinthShape.lineTo(-pw / 2, -pd / 2 + pr);
    plinthShape.quadraticCurveTo(-pw / 2, -pd / 2, -pw / 2 + pr, -pd / 2);

    const plinthGeo = trackGeo(
      new THREE.ExtrudeGeometry(plinthShape, {
        depth: 0.25,
        bevelEnabled: true,
        bevelThickness: 0.05,
        bevelSize: 0.05,
        bevelSegments: 4,
      })
    );
    plinthGeo.rotateX(Math.PI / 2);
    const plinthMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: isDarkRef.current ? _plinthDark : _plinthLight,
        roughness: 0.42,
        metalness: 0.28,
      })
    );
    const plinthMesh = new THREE.Mesh(plinthGeo, plinthMat);
    plinthMesh.position.y = 0.43;
    plinthMesh.castShadow = !isSoftwareGl;
    plinthMesh.receiveShadow = !isSoftwareGl;
    turntable.add(plinthMesh);

    // 3. Machined Aluminum Platter
    const platter = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.12, 1.16, 0.12, 64)),
      chromeMat
    );
    platter.position.set(-0.32, 0.53, 0.02);
    platter.castShadow = !isSoftwareGl;
    platter.receiveShadow = !isSoftwareGl;
    turntable.add(platter);

    // 4. Spinning Disco Vinyl Record Group
    const vinylGroup = new THREE.Group();
    vinylGroup.position.set(-0.32, 0.615, 0.02);
    turntable.add(vinylGroup);

    const grooveTex = createVinylGrooveTexture(maxAniso);
    textures.push(grooveTex);

    const vinylTopMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        map: grooveTex,
        roughness: 0.22,
        metalness: 0.1,
        clearcoat: 0.92,
        clearcoatRoughness: 0.14,
      })
    );
    const vinylEdgeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0e0b1a,
        roughness: 0.32,
        metalness: 0.12,
      })
    );
    const vinylDisc = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.08, 1.08, 0.036, 64)),
      [vinylEdgeMat, vinylTopMat, vinylEdgeMat]
    );
    vinylDisc.castShadow = !isSoftwareGl;
    vinylGroup.add(vinylDisc);

    // 5. Center Chrome Spindle
    const spindle = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.036, 0.042, 0.14, 20)),
      chromeMat
    );
    spindle.position.y = 0.07;
    vinylGroup.add(spindle);

    // 6. Tonearm Gimbal Assembly
    const tonearmPivot = new THREE.Group();
    tonearmPivot.position.set(1.14, 0.55, -0.72);
    turntable.add(tonearmPivot);

    const gimbalBase = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.22, 0.25, 0.15, 32)),
      chromeMat
    );
    tonearmPivot.add(gimbalBase);

    const gimbalCap = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.13, 0.13, 0.2, 24)),
      trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x1b1536,
          roughness: 0.5,
          metalness: 0.25,
        })
      )
    );
    gimbalCap.position.y = 0.11;
    tonearmPivot.add(gimbalCap);

    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.15, -0.3),
      new THREE.Vector3(0, 0.16, 0.16),
      new THREE.Vector3(-0.08, 0.15, 0.86),
      new THREE.Vector3(-0.3, 0.12, 1.4),
    ]);
    const armMesh = new THREE.Mesh(
      trackGeo(new THREE.TubeGeometry(armCurve, 28, 0.026, 12, false)),
      chromeMat
    );
    armMesh.castShadow = !isSoftwareGl;
    tonearmPivot.add(armMesh);

    const counterweight = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.08, 0.08, 0.16, 24)),
      chromeMat
    );
    counterweight.rotation.x = Math.PI / 2;
    counterweight.position.set(0, 0.15, -0.32);
    tonearmPivot.add(counterweight);

    const headshell = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.13, 0.07, 0.24)),
      trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x6366f1,
          roughness: 0.3,
          metalness: 0.2,
          emissive: 0x4f46e5,
          emissiveIntensity: 0.2,
        })
      )
    );
    headshell.position.set(-0.34, 0.1, 1.48);
    headshell.rotation.y = 0.36;
    tonearmPivot.add(headshell);

    // 7. Luminous Emerald Start Button & Pitch Knob
    const startBtn = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.12, 0.13, 0.08, 28)),
      trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x10b981,
          roughness: 0.28,
          metalness: 0.15,
          emissive: 0x10b981,
          emissiveIntensity: 0.45,
        })
      )
    );
    startBtn.position.set(1.3, 0.51, 0.9);
    turntable.add(startBtn);

    const speedKnob = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.1, 0.11, 0.11, 24)),
      chromeMat
    );
    speedKnob.position.set(0.96, 0.53, 0.9);
    turntable.add(speedKnob);

    // 8. SUSPENDED 3D MIRRORED DISCO BALL (Composite Group: stem + collar + core + 152 mirror tiles!)
    const discoBallGroup = new THREE.Group();
    discoBallGroup.position.set(1.75, 1.72, -0.58);
    stageGroup.add(discoBallGroup);

    // Suspension rod going upward
    const rod = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 1.6, 12)),
      chromeMat
    );
    rod.position.y = 1.32;
    discoBallGroup.add(rod);

    const collar = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.08, 0.11, 0.08, 20)),
      chromeMat
    );
    collar.position.y = 0.55;
    discoBallGroup.add(collar);

    const ballSpinGroup = new THREE.Group();
    discoBallGroup.add(ballSpinGroup);

    const ballRadius = 0.54;
    const ballCore = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(ballRadius * 0.96, 24, 18)),
      trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x1a1433,
          roughness: 0.55,
          metalness: 0.35,
        })
      )
    );
    ballSpinGroup.add(ballCore);

    // Faceted chrome mirror tiles arranged on latitude/longitude bands
    const tilePositions: {pos: THREE.Vector3; quat: THREE.Quaternion; tint: number}[] = [];
    const latBands = 9;
    const mirrorTints = [0xffffff, 0xe0e7ff, 0xd1fae5, 0xfef3c7, 0xede9fe];
    for (let b = 1; b < latBands; b++) {
      const phi = (b / latBands) * Math.PI;
      const ringR = Math.sin(phi) * ballRadius;
      const y = Math.cos(phi) * ballRadius;
      const count = Math.max(8, Math.round(ringR * 40));
      for (let j = 0; j < count; j++) {
        const theta = (j / count) * Math.PI * 2 + (b % 2) * 0.12;
        const px = Math.cos(theta) * ringR;
        const pz = Math.sin(theta) * ringR;
        const p = new THREE.Vector3(px, y, pz);
        const m = new THREE.Matrix4().lookAt(p, _zero, _up);
        const q = new THREE.Quaternion().setFromRotationMatrix(m);
        tilePositions.push({
          pos: p,
          quat: q,
          tint: mirrorTints[(b * 7 + j * 3) % mirrorTints.length],
        });
      }
    }

    const tileGeo = trackGeo(new THREE.BoxGeometry(0.115, 0.115, 0.025));
    const tileMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        metalness: 0.98,
        roughness: 0.06,
        envMapIntensity: 1.45,
      })
    );
    const mirrorTiles = new THREE.InstancedMesh(tileGeo, tileMat, tilePositions.length);
    const tmpColor = new THREE.Color();
    tilePositions.forEach((tile, idx) => {
      _scale.set(1, 1, 1);
      _mat4.compose(tile.pos, tile.quat, _scale);
      mirrorTiles.setMatrixAt(idx, _mat4);
      tmpColor.setHex(tile.tint);
      mirrorTiles.setColorAt(idx, tmpColor);
    });
    mirrorTiles.instanceMatrix.needsUpdate = true;
    if (mirrorTiles.instanceColor) mirrorTiles.instanceColor.needsUpdate = true;
    mirrorTiles.computeBoundingSphere();
    ballSpinGroup.add(mirrorTiles);

    // 9. Orbiting Mirrorball Light Reflections on the Floor (24 sparkling disco spots)
    const SPOT_COUNT = 24;
    const spotGeo = trackGeo(new THREE.CircleGeometry(0.085, 12));
    spotGeo.rotateX(-Math.PI / 2);
    const spotMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
      })
    );
    const discoSpots = new THREE.InstancedMesh(spotGeo, spotMat, SPOT_COUNT);
    discoSpots.frustumCulled = false;
    const spotPalette = [0x34d399, 0x818cf8, 0xa78bfa, 0xfbbf24, 0x10b981];
    for (let i = 0; i < SPOT_COUNT; i++) {
      tmpColor.setHex(spotPalette[i % spotPalette.length]);
      discoSpots.setColorAt(i, tmpColor);
    }
    if (discoSpots.instanceColor) discoSpots.instanceColor.needsUpdate = true;
    stageGroup.add(discoSpots);

    // 10. 20-Bar Circular 3D Equalizer Ring (Emerald, Mint, Indigo & Lavender)
    const BAR_COUNT = 20;
    const barGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.52, 0.08));
    const barMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.25,
        metalness: 0.35,
      })
    );
    const eqBars = new THREE.InstancedMesh(barGeo, barMat, BAR_COUNT);
    eqBars.frustumCulled = false;
    const eqPalette = [0x10b981, 0x34d399, 0x6366f1, 0xa78bfa];
    for (let i = 0; i < BAR_COUNT; i++) {
      tmpColor.setHex(eqPalette[i % eqPalette.length]);
      eqBars.setColorAt(i, tmpColor);
    }
    if (eqBars.instanceColor) eqBars.instanceColor.needsUpdate = true;
    turntable.add(eqBars);

    // Interactive pointer parallax
    let targetRotY = -0.14;
    let targetRotX = 0.04;
    let currentRotY = -0.14;
    let currentRotX = 0.04;
    let armAngle = 0.16;

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      targetRotY = -0.14 + nx * 0.24;
      targetRotX = 0.04 + ny * 0.1;
    };

    const onPointerLeave = () => {
      targetRotY = -0.14;
      targetRotX = 0.04;
    };

    if (!isCoarsePointer) {
      renderer.domElement.addEventListener('pointermove', onPointerMove, {passive: true});
      renderer.domElement.addEventListener('pointerleave', onPointerLeave, {passive: true});
    }

    let frameId = 0;
    let contextLost = false;
    let contextFallbackTimer: number | null = null;
    let disposed = false;
    let isVisible = true;
    let isPageVisible = !document.hidden;
    let isLowBattery = prefersSaveData;
    let loopRunning = false;
    let frameSkipToggle = false;
    let lastTime = performance.now();

    function shouldRun() {
      return !disposed && !contextLost && isVisible && isPageVisible;
    }

    function stopLoop() {
      loopRunning = false;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
    }

    function renderFrame(dt: number, elapsed: number, snapImmediate = false) {
      if (disposed || contextLost) return;
      const gl = renderer.getContext();
      if (gl && gl.isContextLost()) return;

      const playing = isPlayingRef.current;

      // Smoothly transition Light/Dark palette
      const desiredBg = isDarkRef.current ? _bgColorDark : _bgColorLight;
      if (snapImmediate) {
        currentBg.copy(desiredBg);
        plinthMat.color.copy(isDarkRef.current ? _plinthDark : _plinthLight);
      } else {
        currentBg.lerp(desiredBg, 1 - Math.exp(-8 * dt));
        plinthMat.color.lerp(
          isDarkRef.current ? _plinthDark : _plinthLight,
          1 - Math.exp(-8 * dt)
        );
      }
      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.color.copy(currentBg);
      }

      // Exponentially damped interactive parallax
      currentRotY = THREE.MathUtils.damp(currentRotY, targetRotY, 5, dt);
      currentRotX = THREE.MathUtils.damp(currentRotX, targetRotX, 5, dt);
      stageGroup.rotation.y =
        currentRotY + (prefersReducedMotion ? 0 : Math.sin(elapsed * 0.55) * 0.04);
      stageGroup.rotation.x = currentRotX;

      if (!prefersReducedMotion) {
        vinylGroup.rotation.y -= dt * (playing ? 3.0 : 0.7);
        ballSpinGroup.rotation.y += dt * (playing ? 1.45 : 0.52);
        discoBallGroup.position.y = 1.72 + Math.sin(elapsed * 1.6) * 0.04;
      }

      // Swing tonearm onto vinyl when playing
      const desiredArm = playing ? 0.34 : 0.14;
      armAngle = snapImmediate ? desiredArm : THREE.MathUtils.damp(armAngle, desiredArm, 6, dt);
      tonearmPivot.rotation.y = armAngle;

      // Animate dancing disco reflection spots on the floor
      for (let i = 0; i < SPOT_COUNT; i++) {
        const ring = i < 12 ? 2.15 : 2.95;
        const speed = (i < 12 ? 0.42 : -0.28) * (playing ? 2.1 : 1);
        const angle = (i / 12) * Math.PI * 2 + (prefersReducedMotion ? 0 : elapsed * speed);
        const sx = Math.cos(angle) * ring + 0.15;
        const sz = Math.sin(angle) * ring * 0.72;
        const pulse = prefersReducedMotion
          ? 0.9
          : 0.65 + 0.55 * Math.abs(Math.sin(elapsed * (playing ? 4.2 : 1.9) + i * 1.1));
        _pos.set(sx, 0.032, sz);
        _lookMat.identity();
        _quat.setFromRotationMatrix(_lookMat);
        _scale.set(pulse, 1, pulse);
        _mat4.compose(_pos, _quat, _scale);
        discoSpots.setMatrixAt(i, _mat4);
      }
      discoSpots.instanceMatrix.needsUpdate = true;

      // Animate 20-bar circular 3D equalizer
      for (let i = 0; i < BAR_COUNT; i++) {
        const angle =
          (i / BAR_COUNT) * Math.PI * 2 + (prefersReducedMotion ? 0 : elapsed * 0.2);
        const radius = 2.32;
        const bx = Math.cos(angle) * radius;
        const bz = Math.sin(angle) * radius * 0.78;
        const wave = prefersReducedMotion
          ? 0.28
          : playing
            ? 0.36 +
              0.92 *
                Math.abs(
                  Math.sin(elapsed * 5.6 + i * 0.75) *
                    Math.cos(elapsed * 2.6 - i * 0.4)
                )
            : 0.2 + 0.26 * Math.abs(Math.sin(elapsed * 1.9 + i * 0.55));
        _pos.set(bx, 0.04 + (0.52 * wave) / 2, bz);
        _euler.set(0, -angle, 0);
        _quat.setFromEuler(_euler);
        _scale.set(1, wave, 1);
        _mat4.compose(_pos, _quat, _scale);
        eqBars.setMatrixAt(i, _mat4);
      }
      eqBars.instanceMatrix.needsUpdate = true;

      renderer.render(scene, camera);
    }

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || gl.isContextLost()) {
        loopRunning = false;
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (!shouldRun()) {
          if (sync) gl.deleteSync(sync);
          loopRunning = false;
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (!shouldRun()) {
        loopRunning = false;
        return;
      }

      // Battery-friendly pacing on mobile touch / low-battery when idle (~30fps idle, 60fps active)
      if (
        !isSoftwareGl &&
        (isCoarsePointer || isLowBattery) &&
        !isPlayingRef.current
      ) {
        frameSkipToggle = !frameSkipToggle;
        if (frameSkipToggle) {
          frameId = requestAnimationFrame(tick);
          return;
        }
      }

      const now = performance.now();
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      renderFrame(dt, now * 0.001, false);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    function renderStaticOnce() {
      if (!shouldRun()) return;
      renderFrame(0.016, performance.now() * 0.001, true);
    }

    function startLoop() {
      if (prefersReducedMotion) {
        renderStaticOnce();
        return;
      }
      if (loopRunning || !shouldRun()) return;
      loopRunning = true;
      lastTime = performance.now();
      tick();
    }

    requestStaticRenderRef.current = () => {
      if (prefersReducedMotion) {
        renderStaticOnce();
      }
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
      stopLoop();
      if (contextFallbackTimer !== null) {
        window.clearTimeout(contextFallbackTimer);
      }
      // Graceful fallback to lightweight 2D card if mobile OS doesn't restore WebGL quickly
      contextFallbackTimer = window.setTimeout(() => {
        if (!disposed && contextLost) {
          setWebglUnavailable(true);
        }
      }, 3500);
    };

    const onContextRestored = () => {
      contextLost = false;
      if (contextFallbackTimer !== null) {
        window.clearTimeout(contextFallbackTimer);
        contextFallbackTimer = null;
      }
      setWebglUnavailable(false);
      if (shouldRun()) {
        startLoop();
      }
    };

    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(1, Math.floor(entry.contentRect.width));
      const h = Math.max(1, Math.floor(entry.contentRect.height));
      updateCameraFraming(w, h);
      renderer.setSize(w, h);
      if (prefersReducedMotion) {
        renderStaticOnce();
      }
    });
    resizeObserver.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const onVisibilityChange = () => {
      isPageVisible = !document.hidden;
      if (shouldRun()) {
        startLoop();
      } else {
        stopLoop();
      }
    };
    const onPageHide = () => {
      isPageVisible = false;
      stopLoop();
    };
    const onPageShow = () => {
      isPageVisible = !document.hidden;
      if (shouldRun()) {
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    // Optional Battery Status API (Android Chrome) to automatically conserve power under 20%
    interface BatteryManagerLike {
      level: number;
      charging: boolean;
      addEventListener(type: string, listener: () => void): void;
      removeEventListener(type: string, listener: () => void): void;
    }
    let batteryManager: BatteryManagerLike | null = null;
    const updateBatteryState = () => {
      if (!batteryManager) return;
      isLowBattery =
        prefersSaveData || (!batteryManager.charging && batteryManager.level <= 0.2);
    };
    const navBattery = navigator as Navigator & {
      getBattery?: () => Promise<BatteryManagerLike>;
    };
    if (typeof navBattery.getBattery === 'function') {
      navBattery
        .getBattery()
        .then((bm) => {
          if (disposed) return;
          batteryManager = bm;
          updateBatteryState();
          bm.addEventListener('levelchange', updateBatteryState);
          bm.addEventListener('chargingchange', updateBatteryState);
        })
        .catch(() => {
          // Battery API unavailable
        });
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          isVisible = entry.isIntersecting;
          if (shouldRun()) {
            startLoop();
          } else {
            stopLoop();
          }
        },
        {threshold: 0.05}
      );
      intersectionObserver.observe(container);
    }

    startLoop();

    return () => {
      disposed = true;
      requestStaticRenderRef.current = null;
      stopLoop();
      if (contextFallbackTimer !== null) {
        window.clearTimeout(contextFallbackTimer);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      if (batteryManager) {
        batteryManager.removeEventListener('levelchange', updateBatteryState);
        batteryManager.removeEventListener('chargingchange', updateBatteryState);
      }
      intersectionObserver?.disconnect();
      resizeObserver.disconnect();
      if (!isCoarsePointer) {
        renderer.domElement.removeEventListener('pointermove', onPointerMove);
        renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      }
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="relative w-full h-[240px] sm:h-[300px] lg:h-[310px] rounded-3xl overflow-hidden border-2 border-[#6366F1]/25 dark:border-[#818CF8]/30 bg-[#EAE2F8] dark:bg-[#120D26] shadow-[0_8px_0_rgba(99,102,241,0.12)] dark:shadow-[0_8px_0_rgba(4,2,12,0.55)]">
      {webglUnavailable ? (
        <div
          onClick={onTogglePlay}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onTogglePlay?.();
            }
          }}
          aria-label={
            isPlaying
              ? 'Mettre en pause l’extrait sur la platine disco'
              : 'Lancer un extrait Deezer sur la platine disco'
          }
          className="h-full w-full flex flex-col items-center justify-center gap-3 p-6 pb-16 text-center cursor-pointer bg-gradient-to-br from-[#23194A] via-[#171133] to-[#101C2B]"
        >
          <div className="h-24 w-24 rounded-full bg-[#110D24] border-2 border-[#34D399]/50 shadow-lg flex items-center justify-center">
            <Disc3
              className={`w-14 h-14 text-[#34D399] ${isPlaying ? 'animate-vinyl-spin' : ''}`}
            />
          </div>
          <p className="font-display text-sm font-semibold text-white">
            Platine disco ChronoBingo
          </p>
        </div>
      ) : (
        <div
          ref={mountRef}
          onClick={onTogglePlay}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onTogglePlay?.();
            }
          }}
          aria-label={
            isPlaying
              ? 'Mettre en pause l’extrait sur la platine disco 3D'
              : 'Lancer un extrait Deezer sur la platine disco 3D'
          }
          className="h-full w-full cursor-pointer"
        />
      )}

      {/* Clean Solid Bottom Control Strip (zero backdrop-filter over WebGL) */}
      <div className="absolute bottom-2.5 left-2.5 right-2.5 sm:bottom-3 sm:left-3 sm:right-3 z-10 flex items-center justify-between gap-2.5 sm:gap-3 rounded-2xl bg-[#16112B]/95 border border-white/10 px-3 sm:px-3.5 py-2 text-white pointer-events-auto">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold truncate">
            {nowPlayingTitle ? nowPlayingTitle : 'Platine disco 3D'}
          </p>
          <p className="text-[11px] text-[#C4BBE3] truncate">
            {nowPlayingArtist ? nowPlayingArtist : 'Touchez la platine pour lancer un extrait'}
          </p>
        </div>
        {onTogglePlay && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlay();
            }}
            className="min-h-[36px] px-3 sm:px-3.5 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
          >
            {isPlaying ? (
              <>
                <Pause className="w-3.5 h-3.5 fill-current" />
                Pause
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                Écouter
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
};
