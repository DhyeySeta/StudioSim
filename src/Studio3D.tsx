/* StudioSim real-time 3D set — Three.js via React Three Fiber 9.
   Lights are real Three.js spot/directional lights driven by the shared
   light-physics engine (client/src/lightPhysics.ts): candela intensity
   from rated lux@1m × output, decay=2 (inverse-square in the renderer),
   spot angle = beam angle, penumbra from modifier softness, colour from
   Kelvin/gels. Display exposure is a fixed reference (1,600 lux ≈ well
   exposed) so dragging a light closer visibly brightens the set exactly
   as the meter says — ratios are physical, absolute screen brightness
   is the stated reference.
   Orbit + transform gizmo use Three.js addons (OrbitControls /
   TransformControls): @react-three/drei could not be installed on this
   platform (its dependency tree conflicts with the pinned three /
   @types/three versions — tried drei 10.0–10.7.9), so the equivalent
   first-party controls are wrapped here instead. Camera moves are GSAP
   timelines (@gsap/react lifecycle) easing the shared playback clock,
   so Plan, Frame and this viewport stay in sync.
   Fixtures are real GLB studio-gear models (vinish.dev, CC BY 4.0,
   bundled + lazy-loaded, emissive synced to the physics) with detailed
   procedural Three.js fixtures as fallback — see Studio3DModels.tsx.
   Cast are rigged vinish.dev people (CC BY 4.0, Idle/Walk/Run clips);
   environment reflections use Poly Haven CC0 HDRIs, floors/walls use
   Poly Haven CC0 PBR textures, contact shadows are gradient blobs
   (Drei unavailable), and @react-three/postprocessing adds bloom,
   vignette and aperture-driven depth of field, quality-gated. */
import {
  Component, memo, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { OrbitControls as OrbitControlsImpl } from "three/addons/controls/OrbitControls.js";
import { TransformControls as TransformControlsImpl } from "three/addons/controls/TransformControls.js";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { atmosphereSigma, volumetricBeam01 } from "./lightPhysics";
import {
  RoomEnvironmentLighting, StudioBackdropModel, StudioCameraModel,
  StudioDressing, StudioGripModel, StudioLightModel, StudioMicModel,
  StudioPersonModel, StudioPropModel, pbrTextures,
  type DetailTier, type PersonVariant,
} from "./Studio3DModels";
import {
  Bloom, DepthOfField, EffectComposer, Vignette,
} from "@react-three/postprocessing";

gsap.registerPlugin(useGSAP);

/* ---- adaptive quality -------------------------------------------------
   Smoothness budget: DPR is capped (never the raw device ratio), only
   the strongest light(s) + sun cast shadows, shadow maps re-render
   only when the set actually changes (orbiting is free), and Auto mode
   steps the tier down/up from measured frame rate. The toggle in the
   viewport lets the user pin High / Balanced / Fast. */
export type QualityMode = "auto" | "high" | "balanced" | "fast";
type Tier = Exclude<QualityMode, "auto">;
const TIERS: Record<Tier, {
  dpr: number; sunShadow: number; spotShadow: number;
  shadowLights: number; particles: number; beams: number; soft: boolean;
}> = {
  high:     { dpr: 1.5,  sunShadow: 2048, spotShadow: 1024, shadowLights: 2, particles: 1,    beams: 3, soft: true },
  balanced: { dpr: 1.25, sunShadow: 1024, spotShadow: 1024, shadowLights: 1, particles: 0.6,  beams: 2, soft: false },
  fast:     { dpr: 1,    sunShadow: 1024, spotShadow: 512,  shadowLights: 1, particles: 0.3,  beams: 0, soft: false },
};
const TIER_ORDER: Tier[] = ["fast", "balanced", "high"];
const QUALITY_KEY = "cbv-3d-quality";
function storedQuality(): QualityMode {
  try {
    const v = localStorage.getItem(QUALITY_KEY);
    if (v === "auto" || v === "high" || v === "balanced" || v === "fast") return v;
  } catch { /* private mode */ }
  return "auto";
}

export interface Item3D {
  id: string; kind: string; label: string;
  x: number; y: number; rot: number; w: number; h: number;
  color: string; heightFt: number; focal: number;
  modifier?: string; gearId?: string; skinTone?: string; hairColor?: string;
  outfitColor?: string; pose?: string; hairStyle?: string; outfitStyle?: string;
}
export interface LightFx3D {
  color: string; beamDeg: number; lux1mEff: number;
  penumbra: number; negative: boolean; off: boolean;
  luxAtSubject: number; distToSubjectM: number;
  /** Emitted fraction of full output (dimmer/flash × gel, solo/mute applied). */
  power01?: number; flash?: boolean;
}
export interface Scene3D {
  roomL: number; roomW: number; roomH: number;
  environment?: string; exterior: boolean; envLabel: string;
  sky: string; ground: string; wallColor: string;
  fog: number; rain: number; dust: number;
  sunDir: number; sunKelvinColor: string; sunLux: number;
  sunElevationDeg: number; ambientLux: number;
}
export type MoveKind = "dolly" | "pan" | "orbit" | "walk" | "tracking" | "handheld" | "crane";
export interface Studio3DProps {
  items: Item3D[]; scene: Scene3D;
  lightFx: Record<string, LightFx3D>;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onMoveItem?: (id: string, x: number, y: number, height?: number) => void;
  onMoveStart?: (id: string) => void;
  onShotSize?: (code: string, ratio: number, focal: number, height: number) => void;
  movingIds?: ReadonlySet<string>;
  playing: boolean; time: number; length: number; loop: boolean;
  moveKind: MoveKind | null; moveLabel: string; moveNonce: number;
  /** Preview camera aperture (f-number) + focus point for depth of field. */
  aperture?: number; focusTarget?: [number, number, number] | null;
  onTogglePlay: () => void; onScrub: (t: number) => void; onEnded: () => void;
}

const D2R = Math.PI / 180;
const EXPO = 2.2 / 550; /* display reference: 550 lux ≈ well exposed */
const FT2_PER_M2 = 10.7639;
const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const rotYOf = (rotDeg: number) => Math.PI - rotDeg * D2R;
/** Sky colour follows the sun curve: night navy → golden → env day sky. */
function skyFor(scene: Scene3D): string {
  const day = new THREE.Color(scene.sky);
  const night = new THREE.Color("#0d1226");
  const golden = new THREE.Color("#e8935c");
  const e = scene.sunElevationDeg;
  const dayMix = Math.min(1, Math.max(0, (e + 4) / 34));
  const c = night.clone().lerp(day, dayMix);
  if (e > -2 && e < 20) c.lerp(golden, 0.45 * (1 - Math.abs(e - 8) / 14));
  return `#${c.getHexString()}`;
}
const fwdOf = (rotDeg: number) => ({
  x: Math.sin(rotDeg * D2R), z: -Math.cos(rotDeg * D2R),
});

/* ---------------- controls (Three addons, Drei-equivalent) ---------------- */
const Controls = memo(function Controls({ autoRotate, targetY }: { autoRotate: boolean; targetY: number }) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const controls = useMemo(() => new OrbitControlsImpl(camera, gl.domElement), [camera, gl]);
  useEffect(() => {
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.rotateSpeed = 0.9;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 6;
    controls.maxDistance = 90;
    controls.target.set(0, targetY, 0);
    controls.update();
    return () => controls.dispose();
  }, [controls, targetY]);
  useEffect(() => { controls.autoRotate = autoRotate; controls.autoRotateSpeed = 0.9; }, [controls, autoRotate]);
  useFrame(() => controls.update());
  return <primitive object={controls} />;
});

/* Transform gizmo for the selected object: drag X/Z on the floor, Y for
   height. Writes back into the same doc model the Plan edits. */
function Gizmo({ object, onDragStart, onDrag, onDragEnd }: {
  object: THREE.Object3D | null;
  onDragStart: () => void;
  onDrag: (pos: THREE.Vector3) => void;
  onDragEnd: () => void;
}) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const controls = useMemo(
    () => new TransformControlsImpl(camera, gl.domElement), [camera, gl]);
  const cbRef = useRef({ onDragStart, onDrag, onDragEnd });
  cbRef.current = { onDragStart, onDrag, onDragEnd };
  useEffect(() => {
    const helper = controls.getHelper();
    scene.add(helper);
    /* Coalesce pointermove storms into one doc update per frame —
       each onDrag re-renders the editor, so unbatched moves jank. */
    let raf = 0;
    let pending: THREE.Vector3 | null = null;
    const flush = () => {
      raf = 0;
      if (pending) { const p = pending; pending = null; cbRef.current.onDrag(p); }
    };
    const onDragging = (e: { value: unknown }) => {
      if (e.value) cbRef.current.onDragStart();
      else { if (raf) cancelAnimationFrame(raf); flush(); cbRef.current.onDragEnd(); }
    };
    const onObject = () => {
      if (!controls.object) return;
      pending = controls.object.position;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    controls.addEventListener("dragging-changed", onDragging as never);
    controls.addEventListener("objectChange", onObject as never);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      controls.removeEventListener("dragging-changed", onDragging as never);
      controls.removeEventListener("objectChange", onObject as never);
      scene.remove(helper);
      controls.dispose();
    };
  }, [controls, scene]);
  useEffect(() => {
    if (object) controls.attach(object);
    else controls.detach();
  }, [controls, object]);
  return null;
}

/* ---------------- labels (canvas sprites) ---------------- */
const Label = memo(function Label({ text, y, selected }: { text: string; y: number; selected?: boolean }) {
  const tex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 56;
    const g = c.getContext("2d");
    if (g) {
      g.fillStyle = selected ? "rgba(150,69,10,0.92)" : "rgba(20,14,6,0.78)";
      g.beginPath(); g.roundRect(28, 6, 200, 40, 9); g.fill();
      g.fillStyle = "#fff7e8";
      g.font = "700 21px system-ui, sans-serif";
      g.textAlign = "center"; g.textBaseline = "middle";
      const t = text.length > 18 ? `${text.slice(0, 17)}…` : text;
      g.fillText(t, 128, 27);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [text, selected]);
  useEffect(() => () => tex.dispose(), [tex]);
  return (
    <sprite position={[0, y, 0]} scale={[4.4, 0.96, 1]}>
      <spriteMaterial map={tex} transparent depthWrite={false} />
    </sprite>
  );
});

/* Soft round particle sprite (PointsMaterial without a map = squares). */
function useDotTexture() {
  const tex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    if (g) {
      const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.5, "rgba(255,255,255,0.45)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    }
    return new THREE.CanvasTexture(c);
  }, []);
  useEffect(() => () => tex.dispose(), [tex]);
  return tex;
}

/* Rain / dust particles: opacity rises with density and rig brightness,
   so backlit rain sparkles the way the physics readout predicts. */
const Atmosphere = memo(function Atmosphere({ scene, rigLux, particleScale }: {
  scene: Scene3D; rigLux: number; particleScale: number;
}) {
  const dot = useDotTexture();
  const rainRef = useRef<THREE.Points>(null);
  const dustRef = useRef<THREE.Points>(null);
  const mk = (n: number, spread: number, top: number) => {
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.sin(i * 127.1) * 0.5 + Math.sin(i * 311.7) * 0.5) * spread;
      pos[i * 3 + 1] = ((i * 37) % 100) / 100 * top;
      pos[i * 3 + 2] = (Math.cos(i * 269.5) * 0.5 + Math.sin(i * 183.3) * 0.5) * spread * 0.8;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return geo;
  };
  const rainGeo = useMemo(() => mk(900, scene.roomL, 16), [scene.roomL]);
  const dustGeo = useMemo(() => mk(500, scene.roomL * 0.9, 11), [scene.roomL]);
  useEffect(() => () => { rainGeo.dispose(); dustGeo.dispose(); }, [rainGeo, dustGeo]);
  /* Quality tier caps particle counts via draw range — no rebuild. */
  useEffect(() => {
    rainGeo.setDrawRange(0, Math.floor(900 * particleScale));
    dustGeo.setDrawRange(0, Math.floor(500 * particleScale));
  }, [rainGeo, dustGeo, particleScale]);
  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    if (rainRef.current && scene.rain > 0) {
      rainRef.current.position.y = -((t * 14) % 16);
    }
    if (dustRef.current && scene.dust > 0) {
      dustRef.current.rotation.y = t * 0.014;
      dustRef.current.position.y = Math.sin(t * 0.35) * 0.35;
    }
    void dt;
  });
  const sparkle = Math.min(1, rigLux / 900);
  return (
    <group>
      {scene.rain > 2 && (
        <points ref={rainRef} geometry={rainGeo}>
          <pointsMaterial map={dot} size={0.14} transparent depthWrite={false}
            color="#cfe4ff" opacity={Math.min(0.85, scene.rain / 100 * (0.35 + sparkle))} />
        </points>
      )}
      {scene.dust > 2 && (
        <points ref={dustRef} geometry={dustGeo}>
          <pointsMaterial map={dot} size={0.1} transparent depthWrite={false}
            color="#ffe9c4" opacity={Math.min(0.7, scene.dust / 100 * (0.3 + sparkle))} />
        </points>
      )}
    </group>
  );
}, (a, b) =>
  a.particleScale === b.particleScale &&
  Math.round(a.rigLux / 25) === Math.round(b.rigLux / 25) &&
  a.scene.rain === b.scene.rain && a.scene.dust === b.scene.dust &&
  a.scene.roomL === b.scene.roomL);

/* ---------------- environment dressing (low-poly set) ---------------- */
const pseudo = (i: number, salt = 0) =>
  0.5 + 0.5 * Math.sin(i * 127.1 + salt * 311.7) * Math.cos(i * 74.7 + salt);

function Tree({ pos, s = 1, tone = "#3d5a34" }: { pos: [number, number, number]; s?: number; tone?: string }) {
  return (
    <group position={pos} scale={s}>
      <mesh position={[0, 2.6, 0]}>
        <cylinderGeometry args={[0.28, 0.42, 5.2, 7]} />
        <meshStandardMaterial color="#5a4230" roughness={0.95} />
      </mesh>
      {[5.6, 7.2, 8.6].map((y, i) => (
        <mesh key={y} position={[Math.sin(i * 2.1) * 0.7, y, Math.cos(i * 1.7) * 0.7]}>
          <sphereGeometry args={[2.3 - i * 0.45, 10, 8]} />
          <meshStandardMaterial color={tone} roughness={0.95} flatShading />
        </mesh>
      ))}
    </group>
  );
}
function Building({ pos, w, h, tone, neon }: {
  pos: [number, number, number]; w: number; h: number; tone: string; neon?: string;
}) {
  return (
    <group position={pos}>
      <mesh position={[0, h / 2, 0]}>
        <boxGeometry args={[w, h, w * 0.8]} />
        <meshStandardMaterial color={tone} roughness={0.9} />
      </mesh>
      {neon && (
        <mesh position={[0, h * 0.62, w * 0.41]}>
          <planeGeometry args={[w * 0.55, h * 0.3]} />
          <meshStandardMaterial color="#111111" emissive={neon} emissiveIntensity={2.4} />
        </mesh>
      )}
      {Array.from({ length: 6 }, (_, i) => (
        <mesh key={i} position={[-w / 3 + (i % 3) * w / 3, h * (0.3 + Math.floor(i / 3) * 0.35), w * 0.405]}>
          <planeGeometry args={[w * 0.16, h * 0.14]} />
          <meshStandardMaterial color="#2a2f38" emissive="#ffd98a"
            emissiveIntensity={pseudo(i, w) > 0.45 ? 0.9 : 0.05} />
        </mesh>
      ))}
    </group>
  );
}

/* Static dressing is memoized on the scene fields it actually reads,
   so playback/slider re-renders never reconcile ~100 dressing meshes. */
const EnvironmentSet = memo(function EnvironmentSet({ scene, detail }: { scene: Scene3D; detail: DetailTier }) {
  const { roomL: L, roomW: W, roomH: H, environment: env } = scene;
  const pbr = pbrTextures();
  /* Poly Haven CC0 surfaces: wood floor indoors, worn concrete in the
     studio / street / rooftop, painted plaster on interior walls
     (tinted by the scene wall colour). Natural exteriors keep their
     graded ground colour — no fake sand/grass texture. */
  const floorTex: { map: THREE.Texture; normalMap: THREE.Texture;
    roughnessMap?: THREE.Texture } | null =
    env === "room" || env === "cafe" ? pbr.wood
    : env === "studio" || env === "street" || env === "neon" ||
      env === "rain" || env === "rooftop" ? pbr.concrete : null;
  const wallTint = useMemo(() =>
    `#${new THREE.Color(scene.wallColor).lerp(new THREE.Color("#ffffff"), 0.45).getHexString()}`,
    [scene.wallColor]);
  const ring = (n: number, r: number, a0: number, a1: number) =>
    Array.from({ length: n }, (_, i) => {
      const a = a0 + (a1 - a0) * (n === 1 ? 0 : i / (n - 1));
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, i };
    });
  return (
    <group>
      {/* floor + shadow catcher (contact shadows) */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[scene.exterior ? L * 4.2 : L, scene.exterior ? W * 4.2 : W]} />
        <meshStandardMaterial
          color={env === "studio" ? "#4a4d52" : floorTex ? "#b9b4aa" : scene.ground}
          map={floorTex?.map}
          normalMap={floorTex?.normalMap}
          normalScale={new THREE.Vector2(0.55, 0.55)}
          roughnessMap={floorTex?.roughnessMap}
          roughness={env === "rain" ? 0.18 : env === "studio" ? 0.42 : 0.92}
          metalness={env === "rain" ? 0.25 : env === "studio" ? 0.08 : 0}
          envMapIntensity={env === "studio" ? 0.9 : 0.4} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]} receiveShadow>
        <planeGeometry args={[L * 1.6, W * 1.6]} />
        <shadowMaterial opacity={0.34} />
      </mesh>
      <gridHelper args={[Math.max(L, W), Math.round(Math.max(L, W) / 2), "#9a8a6c", "#6d6049"]}
        position={[0, 0.03, 0]}
        ref={(g: THREE.GridHelper | null) => {
          if (g) {
            const m = g.material as THREE.Material;
            m.transparent = true; m.opacity = env === "studio" ? 0.14 : 0.28; m.depthWrite = false;
          }
        }} />
      {!scene.exterior && (
        <group>
          <mesh position={[0, H / 2, -W / 2]} receiveShadow>
            <boxGeometry args={[L, H, 0.35]} />
            <meshStandardMaterial color={env === "studio" ? "#17181c" : wallTint}
              map={env === "studio" ? undefined : pbr.plaster.map} roughness={0.95} />
          </mesh>
          <mesh position={[-L / 2, H / 2, 0]} receiveShadow>
            <boxGeometry args={[0.35, H, W]} />
            <meshStandardMaterial color={env === "studio" ? "#17181c" : wallTint}
              map={env === "studio" ? undefined : pbr.plaster.map} roughness={0.95} />
          </mesh>
          {(env === "room" || env === "cafe") && (
            <group position={[L * 0.22, H * 0.58, -W / 2 + 0.22]}>
              <mesh>
                <planeGeometry args={[5.4, 5.8]} />
                <meshStandardMaterial color="#dfeaf2" emissive="#cfe4f4"
                  emissiveIntensity={scene.sunLux > 40 ? 1.5 : 0.12} />
              </mesh>
              <mesh position={[0, 0, 0.03]}><boxGeometry args={[0.18, 5.8, 0.06]} />
                <meshStandardMaterial color="#4a3a28" roughness={0.8} /></mesh>
              <mesh position={[0, 0, 0.03]}><boxGeometry args={[5.4, 0.18, 0.06]} />
                <meshStandardMaterial color="#4a3a28" roughness={0.8} /></mesh>
            </group>
          )}
          {env === "studio" && <StudioDressing scene={scene} detail={detail} />}
          {env === "cafe" && [-0.28, 0, 0.28].map((f) => (
            <group key={f} position={[L * f, 0, -W * 0.18]}>
              <mesh position={[0, H - 1.1, 0]}>
                <cylinderGeometry args={[0.05, 0.05, 2.2, 6]} />
                <meshStandardMaterial color="#2c2618" roughness={0.7} />
              </mesh>
              <mesh position={[0, H - 2.35, 0]}>
                <sphereGeometry args={[0.42, 12, 10]} />
                <meshStandardMaterial color="#ffd9a0" emissive="#ffb45e" emissiveIntensity={1.8} />
              </mesh>
            </group>
          ))}
        </group>
      )}
      {env === "forest" && ring(11, Math.max(L, W) * 0.78, Math.PI * 0.65, Math.PI * 2.15)
        .map(({ x, z, i }) => (
          <Tree key={i} pos={[x, 0, z]} s={0.9 + pseudo(i, 3) * 0.9}
            tone={i % 3 ? "#3d5a34" : "#4d6b3a"} />
        ))}
      {(env === "street" || env === "neon" || env === "rain") && (
        <group>
          {ring(7, Math.max(L, W) * 0.95, Math.PI * 0.8, Math.PI * 1.9).map(({ x, z, i }) => (
            <Building key={i} pos={[x, 0, z]} w={7 + pseudo(i, 5) * 5}
              h={11 + pseudo(i, 9) * 15}
              tone={env === "street" ? "#8a8f96" : "#232a44"}
              neon={env === "neon" ? (i % 2 ? "#d93a8c" : "#1fa8c8") : undefined} />
          ))}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.015, W * 0.34]} receiveShadow>
            <planeGeometry args={[L * 2.6, 7]} />
            <meshStandardMaterial color="#33363c" roughness={env === "rain" ? 0.15 : 0.85} />
          </mesh>
        </group>
      )}
      {env === "rooftop" && (
        <group>
          {ring(9, Math.max(L, W) * 1.15, Math.PI * 0.7, Math.PI * 2.05).map(({ x, z, i }) => (
            <Building key={i} pos={[x, -6, z]} w={8 + pseudo(i, 4) * 6}
              h={13 + pseudo(i, 8) * 16} tone="#5c4a3a" />
          ))}
          <mesh position={[0, 0.55, -W / 2]} receiveShadow>
            <boxGeometry args={[L, 1.1, 0.5]} />
            <meshStandardMaterial color="#7a6a58" roughness={0.95} />
          </mesh>
        </group>
      )}
      {env === "beach" && (
        <group>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, -W * 1.25]}>
            <planeGeometry args={[L * 4, W * 1.5]} />
            <meshStandardMaterial color="#2e7fa8" roughness={0.22} metalness={0.1} />
          </mesh>
          {ring(5, Math.max(L, W) * 0.72, Math.PI * 1.15, Math.PI * 1.85).map(({ x, z, i }) => (
            <Tree key={i} pos={[x, 0, z]} s={0.75} tone="#5d7d4f" />
          ))}
        </group>
      )}
      {env === "desert" && ring(6, Math.max(L, W) * 0.95, Math.PI * 0.7, Math.PI * 2.1)
        .map(({ x, z, i }) => (
          <mesh key={i} position={[x, -1.6, z]} scale={[1, 0.32, 0.7]}>
            <sphereGeometry args={[7 + pseudo(i, 6) * 6, 14, 10]} />
            <meshStandardMaterial color="#d9a968" roughness={1} flatShading />
          </mesh>
        ))}
    </group>
  );
}, (a, b) => {
  if (a.detail !== b.detail) return false;
  const x = a.scene, y = b.scene;
  return x.roomL === y.roomL && x.roomW === y.roomW && x.roomH === y.roomH &&
    x.environment === y.environment && x.exterior === y.exterior &&
    x.ground === y.ground && x.wallColor === y.wallColor &&
    (x.sunLux > 40) === (y.sunLux > 40);
});

/* ---------------- item meshes ---------------- */
function ProceduralPerson({ it, walking }: { it: Item3D; walking: boolean }) {
  const H = Math.max(1.6, it.heightFt);
  const skin = it.skinTone ?? "#c68863";
  const outfit = it.outfitColor ?? "#3f6b8a";
  const hair = it.hairColor ?? "#171310";
  const legL = useRef<THREE.Group>(null);
  const legR = useRef<THREE.Group>(null);
  const armL = useRef<THREE.Group>(null);
  const armR = useRef<THREE.Group>(null);
  const wasWalking = useRef(false);
  useFrame((state) => {
    if (!walking && !wasWalking.current) return;
    wasWalking.current = walking;
    const t = state.clock.elapsedTime;
    const swing = walking ? Math.sin(t * 7.5) * 0.55 : 0;
    if (legL.current) legL.current.rotation.x = swing;
    if (legR.current) legR.current.rotation.x = -swing;
    if (armL.current) armL.current.rotation.x = -swing * 0.7;
    if (armR.current) armR.current.rotation.x = swing * 0.7;
  });
  if (it.label === "Dog") {
    return (
      <group>
        <mesh position={[0, 0.95, 0]} rotation={[0, 0, Math.PI / 2]}>
          <capsuleGeometry args={[0.42, 1.1, 6, 10]} />
          <meshStandardMaterial color="#a9764a" roughness={0.95} />
        </mesh>
        <mesh position={[0, 1.45, 0.95]}>
          <sphereGeometry args={[0.4, 12, 10]} />
          <meshStandardMaterial color="#b98556" roughness={0.95} />
        </mesh>
        {[-0.3, 0.3].map((x) => [-0.55, 0.55].map((z) => (
          <mesh key={`${x}${z}`} position={[x, 0.4, z]}>
            <cylinderGeometry args={[0.11, 0.09, 0.8, 7]} />
            <meshStandardMaterial color="#96683e" roughness={0.95} />
          </mesh>
        )))}
      </group>
    );
  }
  const crowd = it.label.includes("Crowd");
  const people = crowd ? [-2.2, -1.1, 0, 1.1, 2.2] : [0];
  return (
    <group>
      {people.map((off, pi) => (
        <group key={pi} position={[off, 0, pi % 2 ? 0.7 : -0.3]}>
          <group ref={pi === 0 ? legL : undefined} position={[-0.34, H * 0.5, 0]}>
            <mesh position={[0, -H * 0.25, 0]}>
              <capsuleGeometry args={[0.21, H * 0.34, 5, 9]} />
              <meshStandardMaterial color="#2e3440" roughness={0.9} />
            </mesh>
            <mesh position={[0, -H * 0.485, 0.16]}>
              <boxGeometry args={[0.3, 0.14, 0.72]} />
              <meshStandardMaterial color="#1c1a18" roughness={0.75} />
            </mesh>
          </group>
          <group ref={pi === 0 ? legR : undefined} position={[0.34, H * 0.5, 0]}>
            <mesh position={[0, -H * 0.25, 0]}>
              <capsuleGeometry args={[0.21, H * 0.34, 5, 9]} />
              <meshStandardMaterial color="#2e3440" roughness={0.9} />
            </mesh>
            <mesh position={[0, -H * 0.485, 0.16]}>
              <boxGeometry args={[0.3, 0.14, 0.72]} />
              <meshStandardMaterial color="#1c1a18" roughness={0.75} />
            </mesh>
          </group>
          <mesh position={[0, H * 0.515, 0]}>
            <cylinderGeometry args={[0.47, 0.5, H * 0.045, 14]} />
            <meshStandardMaterial color="#241d16" roughness={0.7} />
          </mesh>
          <mesh position={[0, H * 0.68, 0]}>
            <capsuleGeometry args={[0.52, H * 0.3, 6, 12]} />
            <meshStandardMaterial color={pi ? ["#7a2e35", "#5d7d4f", "#c9a24b", "#7a4a6b"][pi % 4] : outfit}
              roughness={0.85} />
          </mesh>
          <group ref={pi === 0 ? armL : undefined} position={[-0.66, H * 0.82, 0]}>
            <mesh position={[0, -H * 0.17, 0]} rotation={[0, 0, 0.12]}>
              <capsuleGeometry args={[0.16, H * 0.26, 5, 9]} />
              <meshStandardMaterial color={outfit} roughness={0.85} />
            </mesh>
            <mesh position={[-0.06, -H * 0.36, 0]}>
              <sphereGeometry args={[0.15, 10, 8]} />
              <meshStandardMaterial color={skin} roughness={0.62} />
            </mesh>
          </group>
          <group ref={pi === 0 ? armR : undefined} position={[0.66, H * 0.82, 0]}>
            <mesh position={[0, -H * 0.17, 0]} rotation={[0, 0, -0.12]}>
              <capsuleGeometry args={[0.16, H * 0.26, 5, 9]} />
              <meshStandardMaterial color={outfit} roughness={0.85} />
            </mesh>
            <mesh position={[0.06, -H * 0.36, 0]}>
              <sphereGeometry args={[0.15, 10, 8]} />
              <meshStandardMaterial color={skin} roughness={0.62} />
            </mesh>
          </group>
          <mesh position={[0, H * 0.875, 0]}>
            <cylinderGeometry args={[H * 0.032, H * 0.038, H * 0.07, 10]} />
            <meshStandardMaterial color={skin} roughness={0.62} />
          </mesh>
          <mesh position={[0, H * 0.94, 0]}>
            <sphereGeometry args={[H * 0.082, 16, 13]} />
            <meshStandardMaterial color={skin} roughness={0.62} />
          </mesh>
          <mesh position={[0, H * 0.965, -H * 0.018]} scale={[1, 0.82, 1]}>
            <sphereGeometry args={[H * 0.086, 16, 12]} />
            <meshStandardMaterial color={hair} roughness={0.92} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/* Cast: real rigged people (vinish.dev CC BY 4.0 — man/woman variants,
   Idle/Walk/Run clips, tinted skin/hair/outfit). Couple = man + woman,
   Group/Crowd = four variants. The procedural figure is the loading /
   load-failure fallback and still draws the Dog. */
const GROUP_LOOKS: { variant: PersonVariant; skin: string; hair: string; outfit: string }[] = [
  { variant: "man", skin: "#c68863", hair: "#171310", outfit: "#3f6b8a" },
  { variant: "woman", skin: "#eec39b", hair: "#4a2f1a", outfit: "#7a2e35" },
  { variant: "man2", skin: "#7d4f30", hair: "#171310", outfit: "#c9a24b" },
  { variant: "woman2", skin: "#dfa878", hair: "#2b1d13", outfit: "#5d7d4f" },
];
function personVariant(it: Item3D): PersonVariant {
  const L = it.label.toLowerCase();
  if (L.includes("woman") || L.includes("model") || L.includes("girl")) return "woman";
  if (it.outfitStyle === "dress" || it.hairStyle === "long" || it.hairStyle === "bun")
    return "woman";
  return "man";
}
function Person({ it, walking }: { it: Item3D; walking: boolean }) {
  if (it.label === "Dog") return <ProceduralPerson it={it} walking={walking} />;
  const L = it.label.toLowerCase();
  const H = Math.max(1.6, it.heightFt);
  const one = (variant: PersonVariant, key: number,
    pos: [number, number, number], rotY: number, hScale: number,
    look: { skin?: string; hair?: string; outfit?: string }) => (
    <group key={key} position={pos} rotation={[0, rotY, 0]}>
      <StudioPersonModel variant={variant} heightFt={H * hScale}
        pose={it.pose} walking={walking}
        skinTone={look.skin} hairColor={look.hair} outfitColor={look.outfit}
        phaseOffset={(key * 0.37) % 1}
        fallback={<ProceduralPerson
          it={{ ...it, label: "Actor", heightFt: H * hScale,
            skinTone: look.skin, hairColor: look.hair, outfitColor: look.outfit }}
          walking={walking} />} />
    </group>
  );
  if (L.includes("couple") || L.includes("pair")) {
    return (
      <group>
        {one("man", 0, [-1.05, 0, 0], 0.32, 1,
          { skin: it.skinTone, hair: it.hairColor, outfit: it.outfitColor })}
        {one("woman", 1, [1.05, 0, 0.25], -0.32, 0.96,
          { skin: "#eec39b", hair: "#4a2f1a", outfit: "#7a2e35" })}
      </group>
    );
  }
  if (L.includes("group") || L.includes("crowd")) {
    const spots: [number, number, number][] = [
      [-2.5, 0, 0.5], [-0.85, 0, -0.35], [0.85, 0, 0.45], [2.5, 0, -0.3],
    ];
    return (
      <group>
        {spots.map(([x, y, z], i) => {
          const g = GROUP_LOOKS[i]!;
          return one(g.variant, i, [x, y, z], (i % 2 ? -1 : 1) * 0.14,
            [1, 0.96, 1.02, 0.94][i]!,
            i === 0
              ? { skin: it.skinTone ?? g.skin, hair: it.hairColor ?? g.hair,
                  outfit: it.outfitColor ?? g.outfit }
              : g);
        })}
        {L.includes("crowd") &&
          one("man2", 4, [0, 0, 1.5], 0.05, 0.98,
            { skin: "#5d3a24", hair: "#171310", outfit: "#26303e" })}
      </group>
    );
  }
  return (
    <group>
      {one(personVariant(it), 0, [0, 0, 0], 0, 1,
        { skin: it.skinTone, hair: it.hairColor, outfit: it.outfitColor })}
    </group>
  );
}

/* Light fixture: real GLB gear model (or detailed procedural fallback)
   driven by the physics spotlight — candela intensity, beam angle,
   penumbra and Kelvin/gel colour all come from LightFx3D. */
function LightFixture({ it, fx, fog, detail, castShadow, shadowSize, allowBeam }: {
  it: Item3D; fx?: LightFx3D; fog: number; detail: DetailTier;
  castShadow: boolean; shadowSize: number; allowBeam: boolean;
}) {
  const H = Math.max(1, it.heightFt || 6.4);
  const spotRef = useRef<THREE.SpotLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const f = fwdOf(it.rot);
  useEffect(() => {
    target.position.set(f.x * 12, Math.max(0.4, H - 2.2), f.z * 12);
    if (spotRef.current) spotRef.current.target = target;
  }, [target, f.x, f.z, H]);
  const beamLen = 15;
  const beamR = Math.tan(Math.min(80, (fx?.beamDeg ?? 55) / 2) * D2R) * beamLen;
  const vol = allowBeam && fx && !fx.off && !fx.negative
    ? volumetricBeam01(fx.luxAtSubject, fog, Math.max(0.5, fx.distToSubjectM)) : 0;
  /* Resizing a shadow map needs the old render target dropped. */
  useEffect(() => {
    const s = spotRef.current;
    if (s && s.shadow.map) { s.shadow.map.dispose(); s.shadow.map = null; }
  }, [shadowSize, castShadow]);
  return (
    <group>
      <group rotation={[0, rotYOf(it.rot), 0]}>
        <StudioLightModel it={it} fx={fx} detail={detail} height={H} />
      </group>
      <primitive object={target} />
      {fx && !fx.negative && (
        <spotLight ref={spotRef}
          position={[0, H, 0]}
          color={fx.color}
          intensity={fx.off ? 0 : fx.lux1mEff * FT2_PER_M2 * EXPO}
          angle={Math.min(1.45, Math.max(0.06, (fx.beamDeg / 2) * D2R))}
          penumbra={fx.penumbra}
          decay={2}
          distance={0}
          castShadow={castShadow}
          shadow-mapSize={[shadowSize, shadowSize]}
          shadow-bias={-0.0004}
          shadow-radius={2 + fx.penumbra * 6}
        />
      )}
      {vol > 0.02 && (
        <group position={[0, H, 0]} rotation={[0, rotYOf(it.rot), 0]}>
          <mesh position={[0, -beamLen * 0.08, beamLen / 2]} rotation={[Math.PI / 2 - 0.1, 0, 0]}
            name="no-shadow">
            <coneGeometry args={[beamR, beamLen, 16, 1, true]} />
            <meshBasicMaterial color={fx!.color} transparent opacity={vol * 0.16}
              blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        </group>
      )}
    </group>
  );
}

function CameraRig({ it, selected, detail }: {
  it: Item3D; selected: boolean; detail: DetailTier;
}) {
  const H = Math.max(0.8, it.heightFt || 5.2);
  const fov = 2 * Math.atan(18 / Math.max(8, it.focal || 50));
  const len = Math.min(26, Math.max(9, 620 / Math.max(8, it.focal || 50)));
  const r = Math.tan(fov / 2) * len;
  return (
    <group>
      <StudioCameraModel it={it} detail={detail} selected={selected} height={H} />
      {/* FOV cone — real focal-length field of view */}
      <mesh position={[0, H + 0.35 - len * 0.03, len / 2 + 1.4]}
        rotation={[Math.PI / 2, 0, 0]} name="no-shadow">
        <coneGeometry args={[r, len, 4, 1, true]} />
        <meshBasicMaterial color="#5ea8e8" transparent opacity={selected ? 0.13 : 0.06}
          blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function SetPiece({ it, detail, phase }: { it: Item3D; detail: DetailTier; phase: number }) {
  const L = it.label;
  const H = Math.max(0.06, it.heightFt);
  const mat = (color: string, rough = 0.9) => (
    <meshStandardMaterial color={color} roughness={rough} />
  );
  /* Poly Haven cotton fabric (CC0), tinted by the set colour. */
  const fabricMat = (color: string) => (
    <meshStandardMaterial color={color} map={pbrTextures().fabric.map}
      roughness={0.96} />
  );
  if (L === "Tree") return <Tree pos={[0, 0, 0]} s={Math.max(0.7, H / 13)} />;
  if (L === "Plant") {
    return (
      <group>
        <mesh position={[0, 0.55, 0]}>
          <cylinderGeometry args={[0.55, 0.42, 1.1, 10]} />{mat("#8a5a3a")}
        </mesh>
        {[2, 2.9, 3.7].map((y, i) => (
          <mesh key={y} position={[Math.sin(i * 2.4) * 0.45, y, Math.cos(i * 1.9) * 0.45]}>
            <sphereGeometry args={[1.05 - i * 0.18, 9, 7]} />
            <meshStandardMaterial color="#4d6b3a" roughness={0.95} flatShading />
          </mesh>
        ))}
      </group>
    );
  }
  if (L === "Car") {
    return (
      <group>
        <mesh position={[0, 1.35, 0]}>
          <boxGeometry args={[it.w, 1.7, it.h]} />{mat(it.color, 0.32)}
        </mesh>
        <mesh position={[0, 2.75, -0.2]}>
          <boxGeometry args={[it.w * 0.86, 1.35, it.h * 0.52]} />
          <meshStandardMaterial color="#1c2733" roughness={0.18} metalness={0.35} />
        </mesh>
        {[-1, 1].map((sx) => [-1, 1].map((sz) => (
          <mesh key={`${sx}${sz}`} position={[sx * it.w * 0.42, 0.62, sz * it.h * 0.36]}
            rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.62, 0.62, 0.4, 14]} />{mat("#17181c", 0.7)}
          </mesh>
        )))}
      </group>
    );
  }
  if (L.includes("Sofa") || L.includes("Armchair")) {
    return (
      <group>
        <mesh position={[0, 1.05, 0]}>
          <boxGeometry args={[it.w, 1.5, it.h]} />{fabricMat(it.color)}
        </mesh>
        <mesh position={[0, 2.05, -it.h / 2 + 0.42]}>
          <boxGeometry args={[it.w, 2.1, 0.85]} />{fabricMat(it.color)}
        </mesh>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * (it.w / 2 - 0.4), 1.65, 0]}>
            <boxGeometry args={[0.8, 1.7, it.h]} />{fabricMat(it.color)}
          </mesh>
        ))}
      </group>
    );
  }
  if (L.includes("Table") || L.includes("Desk") || L.includes("Counter")) {
    return (
      <group>
        <mesh position={[0, H - 0.16, 0]}>
          <boxGeometry args={[it.w, 0.32, it.h]} />{mat("#7d5a38", 0.72)}
        </mesh>
        {[-1, 1].map((sx) => [-1, 1].map((sz) => (
          <mesh key={`${sx}${sz}`}
            position={[sx * (it.w / 2 - 0.3), (H - 0.3) / 2, sz * (it.h / 2 - 0.3)]}>
            <boxGeometry args={[0.24, H - 0.3, 0.24]} />{mat("#4a3a28", 0.8)}
          </mesh>
        )))}
      </group>
    );
  }
  if (L.includes("Chair")) {
    return (
      <group>
        <mesh position={[0, 1.5, 0]}>
          <boxGeometry args={[it.w, 0.28, it.h]} />{mat(it.color, 0.9)}
        </mesh>
        <mesh position={[0, 2.5, -it.h / 2 + 0.16]}>
          <boxGeometry args={[it.w, 2.2, 0.3]} />{mat(it.color, 0.9)}
        </mesh>
        {[-1, 1].map((sx) => [-1, 1].map((sz) => (
          <mesh key={`${sx}${sz}`} position={[sx * (it.w / 2 - 0.18), 0.72, sz * (it.h / 2 - 0.18)]}>
            <cylinderGeometry args={[0.09, 0.09, 1.45, 7]} />{mat("#3a342c", 0.7)}
          </mesh>
        )))}
      </group>
    );
  }
  if (it.kind === "backdrop") return <StudioBackdropModel it={it} detail={detail} />;
  if (it.kind === "mic" || L.includes("Boom")) return <StudioMicModel it={it} detail={detail} />;
  if (it.kind === "grip") return <StudioGripModel it={it} detail={detail} phase={phase} />;
  if (L.includes("Teleprompter") || L.includes("Clapperboard"))
    return <StudioPropModel it={it} detail={detail} />;
  /* generic set / prop / wall / road: footprint × real height */
  return (
    <mesh position={[0, H / 2, 0]}>
      <boxGeometry args={[Math.max(0.2, it.w), H, Math.max(0.2, it.h)]} />
      <meshStandardMaterial color={it.color}
        roughness={it.kind === "road" ? 0.85 : 0.9} />
    </mesh>
  );
}

interface ItemNodeProps {
  it: Item3D; fx?: LightFx3D; fog: number; selected: boolean; walking: boolean;
  castShadow: boolean; shadowSize: number; allowBeam: boolean;
  detail: DetailTier; phase: number;
  onSelect?: (id: string) => void;
  registerRef: (id: string, obj: THREE.Group | null) => void;
}
/* Playback rebuilds the items array every frame; this comparator keeps
   unchanged objects out of React reconciliation entirely — only the
   object that actually moved re-renders. */
/* Soft contact shadow: radial-gradient blob under actors and gear
   (Drei ContactShadows is unavailable on this platform, so this is the
   equivalent baked-style catcher). Quality-gated: off on Fast. */
let blobTexture: THREE.CanvasTexture | null = null;
function contactBlobTexture(): THREE.CanvasTexture {
  if (blobTexture) return blobTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, "rgba(0,0,0,0.85)");
    grad.addColorStop(0.55, "rgba(0,0,0,0.42)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  blobTexture = new THREE.CanvasTexture(c);
  return blobTexture;
}
function ContactShadow({ it, detail }: { it: Item3D; detail: DetailTier }) {
  if (detail === "fast" || it.kind === "road" || it.kind === "wall" ||
      it.kind === "backdrop") return null;
  const wide = it.label.includes("Couple") || it.label.includes("Group") ||
    it.label.includes("Crowd");
  const rx = wide ? Math.max(it.w, 6.4) * 0.62
    : Math.max(1.15, it.w * 0.78);
  const rz = wide ? 1.7 : Math.max(0.95, it.h * 0.72);
  return (
    <mesh position={[0, 0.045, 0]} rotation={[-Math.PI / 2, 0, 0]}
      scale={[rx * 2, rz * 2, 1]} name="no-shadow" renderOrder={2}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial map={contactBlobTexture()} transparent
        opacity={detail === "high" ? 0.5 : 0.36} depthWrite={false} />
    </mesh>
  );
}

const ItemNode = memo(function ItemNode({ it, fx, fog, selected, walking, castShadow, shadowSize, allowBeam, detail, phase, onSelect, registerRef }: ItemNodeProps) {
  const groupRef = useRef<THREE.Group>(null);
  useEffect(() => {
    registerRef(it.id, groupRef.current);
    groupRef.current?.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name !== "no-shadow") {
        const matName = (o.material as THREE.Material)?.name ?? "";
        const glow = ["Diffuser", "Lens_Warm", "LED_Panel", "LED_Ring"].includes(matName);
        o.castShadow = !glow; o.receiveShadow = true;
      }
    });
    return () => registerRef(it.id, null);
  }, [it.id, registerRef, it.kind, it.label, it.modifier, detail]);
  const labelY = it.kind === "cast" ? it.heightFt + 0.9
    : it.kind === "light" || it.kind === "camera" ? it.heightFt + 1.7 : null;
  return (
    <group ref={groupRef} position={[it.x, 0, it.y]}
      rotation={[0, it.kind === "light" ? 0 : rotYOf(it.rot), 0]}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        if (onSelect && it.kind !== "road") { e.stopPropagation(); onSelect(it.id); }
      }}>
      <ContactShadow it={it} detail={detail} />
      {it.kind === "cast" && <Person it={it} walking={walking} />}
      {it.kind === "light" && <LightFixture it={it} fx={fx} fog={fog} detail={detail}
        castShadow={castShadow} shadowSize={shadowSize} allowBeam={allowBeam} />}
      {it.kind === "camera" && <CameraRig it={it} selected={selected} detail={detail} />}
      {it.kind !== "cast" && it.kind !== "light" && it.kind !== "camera" &&
        <SetPiece it={it} detail={detail} phase={phase} />}
      {selected && (
        <mesh position={[0, 0.06, 0]} rotation={[-Math.PI / 2, 0, 0]} name="no-shadow">
          <ringGeometry args={[Math.max(it.w, it.h) * 0.62, Math.max(it.w, it.h) * 0.62 + 0.22, 36]} />
          <meshBasicMaterial color="#f5b95e" transparent opacity={0.95} depthWrite={false} />
        </mesh>
      )}
      {labelY != null && <Label text={it.label} y={labelY} selected={selected} />}
    </group>
  );
}, (a, b) => {
  if (a.selected !== b.selected || a.walking !== b.walking ||
      a.castShadow !== b.castShadow || a.shadowSize !== b.shadowSize ||
      a.allowBeam !== b.allowBeam || a.fog !== b.fog || a.detail !== b.detail ||
      a.onSelect !== b.onSelect || a.registerRef !== b.registerRef) return false;
  /* Dolly/jib node motion rides the playback phase (quantized). */
  if (a.it.kind === "grip" &&
      Math.round(a.phase * 60) !== Math.round(b.phase * 60)) return false;
  const x = a.it, y = b.it;
  if (x.id !== y.id || x.kind !== y.kind || x.label !== y.label ||
      x.x !== y.x || x.y !== y.y || x.rot !== y.rot || x.w !== y.w || x.h !== y.h ||
      x.color !== y.color || x.heightFt !== y.heightFt || x.focal !== y.focal ||
      x.modifier !== y.modifier || x.gearId !== y.gearId || x.skinTone !== y.skinTone ||
      x.hairColor !== y.hairColor || x.outfitColor !== y.outfitColor ||
      x.pose !== y.pose || x.hairStyle !== y.hairStyle ||
      x.outfitStyle !== y.outfitStyle) return false;
  const f = a.fx, g = b.fx;
  if (!f || !g) return f === g;
  return f.color === g.color && f.beamDeg === g.beamDeg &&
    f.lux1mEff === g.lux1mEff && f.penumbra === g.penumbra &&
    f.negative === g.negative && f.off === g.off && f.flash === g.flash &&
    Math.abs((f.power01 ?? 0) - (g.power01 ?? 0)) < 0.004 &&
    Math.round(f.luxAtSubject) === Math.round(g.luxAtSubject) &&
    Math.abs(f.distToSubjectM - g.distToSubjectM) < 0.05;
});

/* ---------------- scene root ---------------- */
/* Reports measured FPS once a second (EMA of frame deltas) so Auto
   quality can step tiers and the viewport chip can show the number. */
function FpsMonitor({ onFps }: { onFps: (fps: number) => void }) {
  const acc = useRef({ frames: 0, time: 0 });
  const cb = useRef(onFps);
  cb.current = onFps;
  useFrame((_, dt) => {
    if (dt <= 0 || dt > 0.5) return;
    acc.current.frames += 1;
    acc.current.time += dt;
    if (acc.current.time >= 1) {
      cb.current(Math.round(acc.current.frames / acc.current.time));
      acc.current = { frames: 0, time: 0 };
    }
  });
  return null;
}

function SceneRoot(props: Studio3DProps & { autoRotate: boolean; tier: Tier; onFps: (fps: number) => void }) {
  const { items, scene, lightFx, selectedId, onMoveItem, onMoveStart,
    movingIds, autoRotate, tier, onFps, time, length } = props;
  const phase = length > 0 ? Math.min(1, Math.max(0, time / length)) : 0;
  const quality = TIERS[tier];
  const gl = useThree((s) => s.gl);
  const threeScene = useThree((s) => s.scene);
  /* Stable select handler (latest closure via ref) so ItemNode memo
     is not defeated by a fresh callback identity every render. */
  const selectRef = useRef(props.onSelect);
  selectRef.current = props.onSelect;
  const stableSelect = useMemo(
    () => (id: string) => selectRef.current?.(id), []);
  const sky = useMemo(() => skyFor(scene),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scene.sky, scene.sunElevationDeg]);
  /* Only the strongest fixture(s) cast shadows — every extra shadow
     light re-renders the whole set into its own shadow map. */
  const rankedLights = useMemo(() => Object.entries(lightFx)
    .filter(([, f]) => !f.off && !f.negative && f.lux1mEff > 0)
    .sort((a, b) => b[1].luxAtSubject - a[1].luxAtSubject)
    .map(([id]) => id), [lightFx]);
  const shadowIds = useMemo(
    () => new Set(rankedLights.slice(0, quality.shadowLights)),
    [rankedLights, quality.shadowLights]);
  const beamIds = useMemo(
    () => new Set(rankedLights.slice(0, quality.beams)),
    [rankedLights, quality.beams]);
  /* Shadow maps are cached (autoUpdate off): re-render them only when
     something that affects shadows actually changed. Orbiting, zooming
     and idle frames cost no shadow pass at all. */
  const shadowSig = useMemo(() => {
    let s = `${tier}|${scene.sunDir}|${Math.round(scene.sunElevationDeg)}|${scene.sunLux > 0.5}|${scene.environment}|${scene.roomL}x${scene.roomW}x${scene.roomH}|`;
    for (const it of items)
      s += `${it.id}:${it.kind},${it.label},${it.x.toFixed(2)},${it.y.toFixed(2)},${Math.round(it.rot)},${it.heightFt.toFixed(1)},${it.w.toFixed(2)}x${it.h.toFixed(2)},${it.modifier ?? ""};`;
    for (const id of rankedLights) {
      const f = lightFx[id];
      s += `L${id}:${f ? `${Math.round(f.beamDeg)},${f.penumbra.toFixed(2)},${f.off},${f.negative}` : ""};`;
    }
    return s;
  }, [tier, scene, items, rankedLights, lightFx]);
  useEffect(() => { gl.shadowMap.needsUpdate = true; }, [gl, shadowSig]);
  /* Soft shadows only on High; switching type recompiles materials. */
  useEffect(() => {
    const want = quality.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (gl.shadowMap.type !== want) {
      gl.shadowMap.type = want;
      threeScene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          const m = o.material as THREE.Material | THREE.Material[];
          (Array.isArray(m) ? m : [m]).forEach((mm) => { mm.needsUpdate = true; });
        }
      });
      gl.shadowMap.needsUpdate = true;
    }
  }, [gl, threeScene, quality.soft]);
  const sunRef = useRef<THREE.DirectionalLight>(null);
  useEffect(() => {
    const s = sunRef.current;
    if (s && s.shadow.map) { s.shadow.map.dispose(); s.shadow.map = null; }
    gl.shadowMap.needsUpdate = true;
  }, [gl, quality.sunShadow]);
  const refs = useRef(new Map<string, THREE.Group>());
  const registerRef = useMemo(() => (id: string, obj: THREE.Group | null) => {
    if (obj) refs.current.set(id, obj); else refs.current.delete(id);
  }, []);
  const [gizmoObj, setGizmoObj] = useState<THREE.Object3D | null>(null);
  useEffect(() => {
    setGizmoObj(selectedId && onMoveItem ? refs.current.get(selectedId) ?? null : null);
  }, [selectedId, onMoveItem, items]);
  const rigLux = useMemo(
    () => Object.values(lightFx).reduce((a, f) => a + (f.off ? 0 : f.luxAtSubject), 0),
    [lightFx]);
  const sigma = atmosphereSigma(scene.fog, scene.rain, scene.dust);
  const sunF = fwdOf(scene.sunDir);
  const sunElev = Math.max(-8, scene.sunElevationDeg) * D2R;
  const sunPos: [number, number, number] = [
    sunF.x * Math.cos(sunElev) * 55,
    Math.max(3, Math.sin(sunElev) * 55),
    sunF.z * Math.cos(sunElev) * 55,
  ];
  const dragging = useRef(false);
  const sunHalf = Math.max(scene.roomL, scene.roomW) / 2 + 7;
  return (
    <group>
      <fogExp2 attach="fog" args={[sky, Math.min(0.05, sigma * 0.16)]} />
      <hemisphereLight args={[sky, scene.ground,
        Math.max(0.16, Math.min(1.7, scene.ambientLux * EXPO * 1.15))]} />
      <ambientLight intensity={Math.max(0.06, Math.min(0.95, scene.ambientLux * EXPO * 0.55))} />
      {scene.sunLux > 0.5 && (
        <directionalLight ref={sunRef} position={sunPos} color={scene.sunKelvinColor}
          intensity={Math.min(26, scene.sunLux * EXPO)} castShadow
          shadow-mapSize={[quality.sunShadow, quality.sunShadow]} shadow-bias={-0.00035}
          shadow-camera-left={-sunHalf} shadow-camera-right={sunHalf}
          shadow-camera-top={sunHalf} shadow-camera-bottom={-sunHalf}
          shadow-camera-near={5} shadow-camera-far={140} />
      )}
      <RoomEnvironmentLighting detail={tier} exterior={scene.exterior}
        sunElevationDeg={scene.sunElevationDeg} />
      <EnvironmentSet scene={scene} detail={tier} />
      {items.map((it) => (
        <ItemNode key={it.id} it={it} fx={lightFx[it.id]} fog={scene.fog}
          selected={it.id === selectedId}
          walking={!!movingIds?.has(it.id)}
          castShadow={shadowIds.has(it.id)}
          shadowSize={quality.spotShadow}
          allowBeam={beamIds.has(it.id)} detail={tier} phase={phase}
          onSelect={stableSelect} registerRef={registerRef} />
      ))}
      <Atmosphere scene={scene} rigLux={rigLux} particleScale={quality.particles} />
      <FpsMonitor onFps={onFps} />
      <Controls autoRotate={autoRotate} targetY={2.6} />
      {onMoveItem && (
        <Gizmo object={gizmoObj}
          onDragStart={() => {
            dragging.current = true;
            if (selectedId) onMoveStart?.(selectedId);
          }}
          onDrag={(pos) => {
            if (!selectedId || !dragging.current) return;
            const it = items.find((i) => i.id === selectedId);
            if (!it) return;
            const height = it.kind === "light" || it.kind === "camera"
              ? Math.max(0.8, Math.min(18, it.heightFt + pos.y)) : undefined;
            onMoveItem(selectedId, pos.x, pos.z, height);
          }}
          onDragEnd={() => { dragging.current = false; }} />
      )}
    </group>
  );
}

class WebGLBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (this.state.failed) {
      return (
        <div className="grid h-full place-items-center bg-[#171310] p-6 text-center">
          <p className="max-w-sm text-[13.5px] leading-relaxed text-[#e8dcc2]">
            WebGL could not start on this device, so the 3D set is unavailable.
            Plan and Frame views keep working with the same light physics.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

const MOVE_EASE: Record<MoveKind, string> = {
  dolly: "power2.inOut", pan: "sine.inOut", orbit: "power1.inOut",
  walk: "none", tracking: "power1.inOut", handheld: "sine.inOut",
  crane: "power2.inOut",
};
const SHOT_SIZES_3D = [
  ["ECU", "Extreme close-up", 2.6, 85, 5.4], ["CU", "Close-up", 1.7, 85, 5.4],
  ["MS", "Medium shot", 1.05, 50, 5.2], ["WS", "Wide shot", 0.62, 35, 6],
  ["EWS", "Extreme wide", 0.34, 24, 9],
] as const;

function Studio3DInner(props: Studio3DProps) {
  const { scene, playing, time, length, loop, moveKind, moveLabel, moveNonce,
    onTogglePlay, onScrub, onEnded, onShotSize } = props;
  const [autoRotate, setAutoRotate] = useState(false);
  const [viewNonce, setViewNonce] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const tlRef = useRef<gsap.core.Timeline | null>(null);
  const proxyRef = useRef({ p: 0 });
  const lastScrub = useRef(-1);
  const cbRef = useRef({ onScrub, onEnded, length });
  cbRef.current = { onScrub, onEnded, length };
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const reduced = reducedMotion();
  const isPhone = typeof window !== "undefined" && window.innerWidth < 640;
  /* Quality: Auto starts High on desktop / Balanced on phone, then the
     FPS monitor steps it down below ~45 fps and back up with headroom. */
  const [qualityMode, setQualityMode] = useState<QualityMode>(storedQuality);
  const [autoTier, setAutoTier] = useState<Tier>(isPhone ? "balanced" : "high");
  const [fps, setFps] = useState<number | null>(null);
  const tier: Tier = qualityMode === "auto" ? autoTier : qualityMode;
  const fpsStreak = useRef({ low: 0, high: 0 });
  const onFps = useMemo(() => (value: number) => {
    setFps((prev) => (prev === value ? prev : value));
    setAutoTier((current) => {
      const idx = TIER_ORDER.indexOf(current);
      if (value < 45) {
        fpsStreak.current.low += 1; fpsStreak.current.high = 0;
        if (fpsStreak.current.low >= 2 && idx > 0) {
          fpsStreak.current.low = 0;
          return TIER_ORDER[idx - 1] ?? current;
        }
      } else if (value >= 57) {
        fpsStreak.current.high += 1; fpsStreak.current.low = 0;
        const cap = isPhone ? 1 : 2;
        if (fpsStreak.current.high >= 4 && idx < cap) {
          fpsStreak.current.high = 0;
          return TIER_ORDER[idx + 1] ?? current;
        }
      } else { fpsStreak.current = { low: 0, high: 0 }; }
      return current;
    });
  }, [isPhone]);
  const pickQuality = (mode: QualityMode) => {
    setQualityMode(mode);
    fpsStreak.current = { low: 0, high: 0 };
    try { localStorage.setItem(QUALITY_KEY, mode); } catch { /* private mode */ }
  };

  /* GSAP cinematic move: one timeline easing the shared playback clock.
     Keyframes (written by the move preset) interpolate position/aim in
     the doc model, so the Three.js camera object, Plan and Frame all
     ride the same eased timeline. useGSAP scopes + reverts on unmount. */
  useGSAP(() => {
    /* No lag smoothing: a throttled frame still advances the move by
       the real elapsed time instead of crawling at 33 ms per frame. */
    gsap.ticker.lagSmoothing(0);
    const proxy = proxyRef.current;
    proxy.p = length > 0 ? Math.min(1, time / length) : 0;
    const tl = gsap.timeline({
      paused: true,
      repeat: loop ? -1 : 0,
      onUpdate: () => {
        const t = proxy.p * cbRef.current.length;
        if (Math.abs(t - lastScrub.current) < 0.004 && proxy.p < 1) return;
        lastScrub.current = t;
        cbRef.current.onScrub(t);
      },
      onComplete: () => { if (!loop) cbRef.current.onEnded(); },
    });
    tl.fromTo(proxy, { p: proxy.p }, {
      p: 1,
      duration: Math.max(0.1, length * (1 - proxy.p)),
      ease: reduced ? "none" : (moveKind ? MOVE_EASE[moveKind] : "none"),
    });
    tlRef.current = tl;
    if (playingRef.current) tl.play();
    /* Watchdog only: GSAP's own rAF ticker is the single animation
       loop. This slow interval just rescues playback when the browser
       throttles rAF (background/headless) — it never competes with
       the ticker while frames are flowing. */
    let baseP = tl.progress();
    let baseT = performance.now();
    let lastP = tl.progress();
    const tickId = window.setInterval(() => {
      const now = performance.now();
      if (!playingRef.current) { baseP = tl.progress(); baseT = now; lastP = tl.progress(); return; }
      const dur = Math.max(0.1, tl.duration());
      const target = baseP + (now - baseT) / 1000 / dur;
      /* Ticker alive (progress moved on its own): rebase and stay out
         of the way. Only intervene when progress is frozen while
         real time passes — the throttled-rAF case. */
      if (tl.progress() > lastP + 0.0005 || tl.progress() >= target - 0.35 / dur) {
        if (tl.progress() > lastP + 0.0005) { baseP = tl.progress(); baseT = now; }
        lastP = tl.progress();
        return;
      }
      gsap.ticker.tick();
      if (tl.paused()) tl.play();
      if (target >= 1) {
        if (loop) { tl.progress(target % 1); baseP = target % 1; baseT = now; }
        else tl.progress(1);
        return;
      }
      tl.progress(target);
    }, 250);
    return () => {
      window.clearInterval(tickId);
      tl.kill();
      if (tlRef.current === tl) tlRef.current = null;
    };
    // Rebuild only for a new move / loop change; play-pause handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, { scope: rootRef, dependencies: [moveNonce, loop, moveKind], revertOnUpdate: true });

  useEffect(() => {
    const tl = tlRef.current;
    if (!tl) return;
    if (!playing) { tl.pause(); return; }
    if (tl.progress() >= 0.999 && !loop) tl.restart();
    else tl.play();
  }, [playing, loop, moveNonce]);

  /* External scrub (REC bar / timeline) syncs into the GSAP timeline. */
  useEffect(() => {
    const tl = tlRef.current;
    if (!tl || playing || length <= 0) return;
    const p = Math.min(1, Math.max(0, time / length));
    if (Math.abs(tl.progress() - p) > 0.002) tl.progress(p);
  }, [time, length, playing]);

  const ctrl = "rounded-[3px] bg-black/55 px-2.5 py-1.5 text-[11.5px] font-bold text-[#e8dcc2] ring-1 ring-[#453a26] transition hover:bg-[#372c1b] hover:text-[#fff7e8]";
  const camPos: [number, number, number] = [
    scene.roomL * 0.72, scene.roomH + 9, scene.roomW * 0.98,
  ];
  return (
    <div ref={rootRef} className="relative h-[min(68vh,560px)] min-h-[380px] overflow-hidden rounded-[4px] bg-black ring-1 ring-[#453a26]">
      <WebGLBoundary>
        <Canvas
          key={viewNonce}
          shadows
          dpr={[1, TIERS[tier].dpr]}
          camera={{ position: camPos, fov: 42, near: 0.5, far: 320 }}
          gl={{ antialias: true, powerPreference: "high-performance", stencil: false }}
          onCreated={({ gl }) => {
            gl.shadowMap.enabled = true;
            gl.shadowMap.type = TIERS[tier].soft
              ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
            /* Cached shadow maps: SceneRoot flags needsUpdate only
               when the set changes, so orbiting stays smooth. */
            gl.shadowMap.autoUpdate = false;
            gl.shadowMap.needsUpdate = true;
            gl.toneMapping = THREE.ACESFilmicToneMapping;
            gl.toneMappingExposure = 1.28;
            gl.outputColorSpace = THREE.SRGBColorSpace;
          }}
          onPointerMissed={() => { /* keep selection; Plan click deselects */ }}
          aria-label={`3D set viewport — ${scene.envLabel}. Drag to orbit, scroll or pinch to zoom, click an object to select it.`}
          role="img"
        >
          <color attach="background" args={[skyFor(scene)]} />
          <SceneRoot {...props} autoRotate={autoRotate && !reduced}
            tier={tier} onFps={onFps} />
          {/* Post: bloom on emissive diffusers/LEDs/neon + vignette on
              Balanced/High; depth of field (High only) focused on the
              actor, range/bokeh from the preview camera aperture.
              Fast tier renders with no post passes at all. */}
          {tier !== "fast" && (
            <EffectComposer multisampling={tier === "high" ? 4 : 0}>
              <>
                {tier === "high" && props.focusTarget ? (
                  <DepthOfField
                    target={new THREE.Vector3(...props.focusTarget)}
                    focusRange={Math.min(42, 4 + (props.aperture ?? 2.8) * 2.4)}
                    bokehScale={Math.min(1.5, Math.max(0.3, 3.4 / (props.aperture ?? 2.8)))}
                  />
                ) : <></>}
                <Bloom intensity={tier === "high" ? 0.85 : 0.6}
                  luminanceThreshold={0.52} luminanceSmoothing={0.28}
                  mipmapBlur radius={0.72} />
                <Vignette offset={0.24} darkness={0.52} />
              </>
            </EffectComposer>
          )}
        </Canvas>
      </WebGLBoundary>
      <div className="absolute left-3 top-3 flex items-center gap-2 rounded-[3px] bg-black/50 py-1.5 pl-3 pr-3.5 text-[11.5px] font-bold text-[#eec27a] ring-1 ring-[#453a26]">
        3D SET · {scene.envLabel} · Three.js
        {fps != null && (
          <span className="font-mono text-[11px] font-semibold text-[#e8dcc2]"
            aria-label={`3D frame rate ${fps} frames per second, ${tier} quality`}>
            {fps} fps · {tier}
          </span>
        )}
      </div>
      <div className="absolute right-3 top-12 flex items-center gap-0.5 rounded-[3px] bg-black/55 p-1 ring-1 ring-[#453a26] sm:top-3"
        role="group" aria-label="3D quality">
        {(["auto", "high", "balanced", "fast"] as QualityMode[]).map((mode) => (
          <button key={mode} type="button" aria-pressed={qualityMode === mode}
            aria-label={`3D quality ${mode}${mode === "auto" ? " — adapts to frame rate" : ""}`}
            title={mode === "auto"
              ? "Auto — steps quality down if frame rate drops, up with headroom"
              : `${mode[0]!.toUpperCase()}${mode.slice(1)} quality`}
            className={`rounded-[3px] px-2 py-1 text-[11px] font-bold capitalize ${
              qualityMode === mode
                ? "bg-[#372c1b] text-[#fff7e8]"
                : "text-[#e8dcc2] hover:bg-[#372c1b] hover:text-[#fff7e8]"}`}
            onClick={() => pickQuality(mode)}>{mode}</button>
        ))}
      </div>
      <span className="absolute left-3 top-12 hidden rounded-[3px] bg-black/45 px-3 py-1.5 text-[11px] font-semibold text-[#e8dcc2] ring-1 ring-[#453a26] md:block">
        Drag to orbit · scroll / pinch to zoom · click to select · drag gizmo to move
      </span>
      <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={ctrl} aria-label="Reset 3D view"
            onClick={() => setViewNonce((n) => n + 1)}>Reset view</button>
          <button type="button" className={ctrl} aria-pressed={autoRotate}
            aria-label="Toggle 3D auto-rotate"
            onClick={() => setAutoRotate((v) => !v)}>
            {autoRotate ? "❚❚ Auto-rotate" : "▶ Auto-rotate"}
          </button>
          <div className="flex items-center gap-1.5 rounded-[3px] bg-black/55 px-2 py-1 ring-1 ring-[#453a26]">
            <button type="button" aria-pressed={playing}
              aria-label={playing ? "Pause camera move" : "Play camera move"}
              className="px-1.5 py-0.5 text-[12px] font-bold text-[#eec27a]"
              onClick={onTogglePlay}>{playing ? "❚❚" : "▶"}</button>
            <input type="range" min={0} max={Math.max(0.1, length)} step={0.05}
              value={Math.min(time, length)}
              aria-label={`Scrub camera move${moveLabel ? ` — ${moveLabel}` : ""}`}
              className="w-28 sm:w-40"
              onChange={(e) => {
                const t = Number(e.target.value);
                tlRef.current?.progress(length > 0 ? t / length : 0);
                onScrub(t);
              }} />
            <span className="font-mono text-[11px] font-semibold text-[#e8dcc2]">
              {time.toFixed(1)}s
            </span>
            {moveLabel && (
              <span className="hidden max-w-[150px] truncate text-[11px] font-bold text-[#eec27a] sm:inline">
                {moveLabel} · GSAP
              </span>
            )}
          </div>
        </div>
        {onShotSize && (
          <div className="flex items-center gap-1 rounded-[3px] bg-black/55 p-1 ring-1 ring-[#453a26]"
            role="group" aria-label="Framing shortcuts — shot sizes">
            <span className="hidden px-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[#eec27a] sm:inline">Frame</span>
            {SHOT_SIZES_3D.map(([code, name, ratio, focal, height]) => (
              <button key={code} type="button"
                aria-label={`Frame a ${name.toLowerCase()} (${code})`}
                title={`${name} — reframes the preview camera on the actor`}
                className="rounded-[3px] px-2 py-1.5 font-mono text-[11.5px] font-bold text-[#e8dcc2] hover:bg-[#372c1b] hover:text-[#fff7e8]"
                onClick={() => onShotSize(code, ratio, focal, height)}>{code}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export const Studio3D = memo(Studio3DInner);
