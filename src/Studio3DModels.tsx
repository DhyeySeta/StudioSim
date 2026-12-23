/* Studio-gear models for the StudioSim 3D set: real bundled GLB gear
   (vinish.dev, CC BY 4.0 — see imports below) plus detailed procedural
   fixtures built from Three.js primitives for modifiers without a GLB
   (umbrella, snoot, tube, diffusion) and as load-failure fallback.
   Parts are merged by material (one draw call per material per fixture)
   and detail is tiered, so the realistic touch does not cost the
   smoothness the adaptive-quality system protects. Emissive diffuser
   materials are driven by the shared light-physics values (power,
   Kelvin/gel colour, solo/mute, flash pop) passed in as LightFx3D. */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import type { Item3D, LightFx3D, Scene3D } from "./Studio3D";
/* Real film/studio gear GLB models by vinish.dev, CC BY 4.0 — credit in
   the site footer + Help. Bundled locally (lazy-loaded per model on
   first use); emissive materials are recoloured/rescaled at runtime to
   follow StudioSim's light physics (a modification, noted in credits). */
/* Rigged casual people by vinish.dev, CC BY 4.0 (credit in footer + Help):
   man/woman variants with Idle/Walk/Run clips, ~14-16k triangles each,
   real heights in metres. Skin/outfit/hair materials are tinted at
   runtime from the editor's model-look colours (a modification). */
/* Poly Haven CC0 PBR textures (512px downscales of the 1k maps) and
   CC0 HDRIs (512x256 downscales of the 1k .hdr) — credit in Help. */

import { clapperboardUrl, boomMicUrl, softboxUrl, fresnelUrl, cStandFlagUrl, dollyUrl, jibUrl, gimbalUrl, ledPanelUrl, teleprompterUrl, reflectorUrl, ringLightUrl } from "./assets/models";
import { peopleManHoodieUrl, peopleWomanDenimUrl, peopleManFlannelUrl, peopleWomanSweaterUrl } from "./assets/people";
import { woodDiffUrl, woodNorUrl, woodRoughUrl, concreteDiffUrl, concreteNorUrl, plasterDiffUrl, fabricDiffUrl, studioHdriUrl, outdoorHdriUrl } from "./assets/textures";

export type DetailTier = "high" | "balanced" | "fast";
type Vec3 = [number, number, number];
type MatKey =
  | "blackMetal" | "satin" | "fabric" | "silver" | "chrome" | "rubber"
  | "sandbag" | "paper" | "diffusion" | "bounce" | "negative" | "wood"
  | "woodDark" | "accent" | "screen" | "glass" | "warmGlow" | "green"
  | "curtain" | "acoustic" | "glow" | "glowGrid" | "glowLed";

/* ---------------- shared procedural textures ---------------- */
function canvasTexture(draw: (g: CanvasRenderingContext2D, s: number) => void, repeat = 1) {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d");
  if (g) draw(g, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 4;
  return t;
}
/* Subtle woven-fabric grain for softbox/umbrella cloth. */
const fabricTex = canvasTexture((g, s) => {
  g.fillStyle = "#8a8a8a"; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 5200; i++) {
    const v = 96 + ((i * 37) % 72);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect((i * 53) % s, (i * 97) % s, 2, 1);
  }
  g.strokeStyle = "rgba(60,60,60,0.35)";
  for (let y = 0; y < s; y += 4) { g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); }
}, 3);
/* Honeycomb grid: dark cells over the glowing diffuser. */
const honeycombTex = canvasTexture((g, s) => {
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, s, s);
  g.strokeStyle = "#0a0a0a"; g.lineWidth = 5;
  const r = 17, w = Math.sqrt(3) * r;
  for (let row = -1; row < s / (1.5 * r) + 1; row++) {
    for (let col = -1; col < s / w + 1; col++) {
      const cx = col * w + (row % 2 ? w / 2 : 0), cy = row * 1.5 * r;
      g.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 3 * k + Math.PI / 6;
        const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
        if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.closePath(); g.stroke();
    }
  }
}, 2);
/* LED panel diode array. */
const ledTex = canvasTexture((g, s) => {
  g.fillStyle = "#101114"; g.fillRect(0, 0, s, s);
  for (let y = 14; y < s; y += 26) {
    for (let x = 14; x < s; x += 26) {
      const grad = g.createRadialGradient(x, y, 1, x, y, 10);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.55, "#e8e2d2");
      grad.addColorStop(1, "rgba(40,40,44,0)");
      g.fillStyle = grad;
      g.beginPath(); g.arc(x, y, 10, 0, Math.PI * 2); g.fill();
    }
  }
}, 2);

/* ---------------- shared materials ---------------- */
const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o);
export const MODEL_MATERIALS: Record<Exclude<MatKey, "glow" | "glowGrid" | "glowLed">, THREE.Material> = {
  blackMetal: std({ color: "#17191d", roughness: 0.38, metalness: 0.74, envMapIntensity: 0.9 }),
  satin: std({ color: "#222329", roughness: 0.56, metalness: 0.38, envMapIntensity: 0.65 }),
  fabric: std({ color: "#2a2b2e", map: fabricTex, roughness: 0.94, metalness: 0, side: THREE.DoubleSide }),
  silver: std({ color: "#c9ced4", roughness: 0.27, metalness: 0.88, envMapIntensity: 1.1, side: THREE.DoubleSide }),
  chrome: std({ color: "#d7dce2", roughness: 0.16, metalness: 0.95, envMapIntensity: 1.25 }),
  rubber: std({ color: "#0e0e10", roughness: 0.92, metalness: 0.05 }),
  sandbag: std({ color: "#33301f", roughness: 1, metalness: 0 }),
  paper: std({ color: "#e3ddd0", roughness: 0.86, metalness: 0, side: THREE.DoubleSide }),
  diffusion: std({ color: "#f6f1e4", roughness: 0.9, metalness: 0, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
  bounce: std({ color: "#f2ead8", roughness: 0.82, metalness: 0.04, side: THREE.DoubleSide }),
  negative: std({ color: "#0b0b0d", roughness: 0.98, metalness: 0, side: THREE.DoubleSide }),
  wood: std({ color: "#9a6b3d", roughness: 0.78, metalness: 0 }),
  woodDark: std({ color: "#5d4023", roughness: 0.85, metalness: 0 }),
  accent: std({ color: "#2e5fe8", roughness: 0.42, metalness: 0.4, envMapIntensity: 0.7 }),
  screen: std({ color: "#0d1620", emissive: "#2e6b8a", emissiveIntensity: 0.85, roughness: 0.35, metalness: 0.2 }),
  glass: std({ color: "#7ec3e8", emissive: "#1d4e7a", emissiveIntensity: 0.9, roughness: 0.12, metalness: 0.55, envMapIntensity: 1.4 }),
  warmGlow: std({ color: "#fff1d6", emissive: "#ffb45e", emissiveIntensity: 1.9, roughness: 0.6 }),
  green: std({ color: "#1d9e4b", roughness: 0.92, metalness: 0, side: THREE.DoubleSide }),
  curtain: std({ color: "#4a2432", map: fabricTex, roughness: 0.96, metalness: 0, side: THREE.DoubleSide }),
  acoustic: std({ color: "#3a3f47", roughness: 0.95, metalness: 0 }),
};

/* ---------------- merged-geometry builder ----------------
   Collects transformed primitives per material, then merges each bucket
   into a single geometry: a detailed fixture is ~4-7 draw calls instead
   of 30-60 individual meshes. */
interface BuiltPart { geometry: THREE.BufferGeometry; mat: MatKey }
const UP = new THREE.Vector3(0, 1, 0);
class PartBuilder {
  private buckets = new Map<MatKey, THREE.BufferGeometry[]>();
  add(geo: THREE.BufferGeometry, mat: MatKey, pos: Vec3 = [0, 0, 0],
      rot: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
    geo.applyMatrix4(new THREE.Matrix4().compose(
      new THREE.Vector3(pos[0], pos[1], pos[2]), q,
      new THREE.Vector3(scale[0], scale[1], scale[2])));
    const list = this.buckets.get(mat) ?? [];
    list.push(geo);
    this.buckets.set(mat, list);
    return this;
  }
  box(size: Vec3, mat: MatKey, pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0]) {
    return this.add(new THREE.BoxGeometry(size[0], size[1], size[2]), mat, pos, rot);
  }
  cyl(rTop: number, rBottom: number, len: number, mat: MatKey,
      pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0], seg = 16, open = false) {
    return this.add(new THREE.CylinderGeometry(rTop, rBottom, len, seg, 1, open), mat, pos, rot);
  }
  /** Cylinder whose axis runs front-back (+Z), front radius first. */
  cylZ(rFront: number, rBack: number, len: number, mat: MatKey,
       pos: Vec3 = [0, 0, 0], seg = 20, open = false) {
    return this.cyl(rFront, rBack, len, mat, pos, [Math.PI / 2, 0, 0], seg, open);
  }
  sphere(r: number, mat: MatKey, pos: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1], seg = 14) {
    return this.add(new THREE.SphereGeometry(r, seg, Math.max(8, seg - 3)), mat, pos, [0, 0, 0], scale);
  }
  torus(r: number, tube: number, mat: MatKey, pos: Vec3 = [0, 0, 0],
        rot: Vec3 = [0, 0, 0], tubular = 32, radial = 8) {
    return this.add(new THREE.TorusGeometry(r, tube, radial, tubular), mat, pos, rot);
  }
  capsule(r: number, len: number, mat: MatKey, pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0]) {
    return this.add(new THREE.CapsuleGeometry(r, len, 5, 12), mat, pos, rot);
  }
  plane(w: number, h: number, mat: MatKey, pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0]) {
    return this.add(new THREE.PlaneGeometry(w, h), mat, pos, rot);
  }
  circle(r: number, mat: MatKey, pos: Vec3 = [0, 0, 0], seg = 24) {
    return this.add(new THREE.CircleGeometry(r, seg), mat, pos);
  }
  rod(a: Vec3, b: Vec3, r: number, mat: MatKey, seg = 8) {
    const va = new THREE.Vector3(a[0], a[1], a[2]);
    const vb = new THREE.Vector3(b[0], b[1], b[2]);
    const dir = vb.clone().sub(va);
    const len = Math.max(0.01, dir.length());
    const geo = new THREE.CylinderGeometry(r, r, len, seg);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
    geo.applyMatrix4(new THREE.Matrix4().compose(
      va.add(vb).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
    const list = this.buckets.get(mat) ?? [];
    list.push(geo);
    this.buckets.set(mat, list);
    return this;
  }
  /** Lathe profile [radius, z] revolved around the +Z (aim) axis. */
  latheZ(profile: [number, number][], mat: MatKey, pos: Vec3 = [0, 0, 0], seg = 28) {
    const pts = profile.map(([r, z]) => new THREE.Vector2(Math.max(0.001, r), z));
    const geo = new THREE.LatheGeometry(pts, seg);
    geo.rotateX(Math.PI / 2); /* lathe Y axis -> +Z */
    return this.add(geo, mat, pos);
  }
  /** Rectangular tapered softbox body: front w×h at +depth/2, rear scaled. */
  frustumBox(w: number, h: number, rearScale: number, depth: number,
             mat: MatKey, pos: Vec3 = [0, 0, 0]) {
    const geo = new THREE.CylinderGeometry(0.7071, 0.7071 * rearScale, depth, 4, 1, true);
    geo.rotateY(Math.PI / 4);
    geo.rotateX(Math.PI / 2);
    return this.add(geo, mat, pos, [0, 0, 0], [w, h, 1]);
  }
  build(): BuiltPart[] {
    const parts: BuiltPart[] = [];
    for (const [mat, geos] of this.buckets) {
      if (geos.length === 1) {
        parts.push({ geometry: geos[0]!, mat });
      } else {
        const merged = mergeGeometries(geos, false);
        if (merged) {
          geos.forEach((g) => g.dispose());
          parts.push({ geometry: merged, mat });
        } else {
          geos.forEach((geometry) => parts.push({ geometry, mat }));
        }
      }
    }
    return parts;
  }
}

function useBuiltParts(factory: () => BuiltPart[], deps: unknown[]): BuiltPart[] {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const parts = useMemo(factory, deps);
  useEffect(() => () => parts.forEach((p) => p.geometry.dispose()), [parts]);
  return parts;
}

const GLOW_KEYS: ReadonlySet<MatKey> = new Set(["glow", "glowGrid", "glowLed"]);
function BuiltMeshes({ parts, glowMaterials }: {
  parts: BuiltPart[];
  glowMaterials?: Partial<Record<MatKey, THREE.Material>>;
}) {
  return (
    <group>
      {parts.map((p, i) => {
        const isGlow = GLOW_KEYS.has(p.mat);
        const material = isGlow
          ? (glowMaterials?.[p.mat] ?? MODEL_MATERIALS.warmGlow)
          : MODEL_MATERIALS[p.mat as Exclude<MatKey, "glow" | "glowGrid" | "glowLed">];
        const noShadow = isGlow || p.mat === "diffusion";
        return (
          <mesh key={i} geometry={p.geometry} material={material}
            castShadow={!noShadow} receiveShadow={!isGlow}
            name={noShadow ? "no-shadow" : undefined} />
        );
      })}
    </group>
  );
}


/* ---------------- Poly Haven CC0 PBR textures ----------------
   Wood floor / worn concrete / painted plaster / cotton fabric,
   tiled at set scale. Textures load once (module singleton) and fill
   in asynchronously; repeat is fixed per surface type. */
export interface PbrSet {
  wood: { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture };
  concrete: { map: THREE.Texture; normalMap: THREE.Texture };
  plaster: { map: THREE.Texture };
  fabric: { map: THREE.Texture };
}
let pbrCache: PbrSet | null = null;
export function pbrTextures(): PbrSet {
  if (pbrCache) return pbrCache;
  const loader = new THREE.TextureLoader();
  const load = (url: string, srgb: boolean, rx: number, ry: number) => {
    const t = loader.load(url);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    t.anisotropy = 4;
    return t;
  };
  pbrCache = {
    wood: {
      map: load(woodDiffUrl, true, 4, 4),
      normalMap: load(woodNorUrl, false, 4, 4),
      roughnessMap: load(woodRoughUrl, false, 4, 4),
    },
    concrete: {
      map: load(concreteDiffUrl, true, 5, 5),
      normalMap: load(concreteNorUrl, false, 5, 5),
    },
    plaster: { map: load(plasterDiffUrl, true, 3, 1.6) },
    fabric: { map: load(fabricDiffUrl, true, 3, 3) },
  };
  return pbrCache;
}

/* Environment reflections from a real CC0 HDRI (Poly Haven
   studio_small_09 indoors, venice_sunset outdoors; 512px downscales),
   PMREM-filtered. Intensity follows the quality tier and, outdoors,
   the sun elevation (time of day). RoomEnvironment is the fallback
   if the HDRI fails to load. */
const hdriCache = new Map<string, Promise<THREE.Texture | null>>();
function loadHdri(url: string): Promise<THREE.Texture | null> {
  let pending = hdriCache.get(url);
  if (!pending) {
    pending = new RGBELoader().loadAsync(url)
      .then((t) => { t.mapping = THREE.EquirectangularReflectionMapping; return t; })
      .catch(() => null);
    hdriCache.set(url, pending);
  }
  return pending;
}
export const RoomEnvironmentLighting = memo(function RoomEnvironmentLighting(
  { detail, exterior = false, sunElevationDeg = 35 }: {
    detail: DetailTier; exterior?: boolean; sunElevationDeg?: number;
  }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    let live = true;
    let pmremTex: THREE.Texture | null = null;
    const pmrem = new THREE.PMREMGenerator(gl);
    const dayMix = exterior
      ? Math.min(1, Math.max(0.12, (sunElevationDeg + 6) / 42)) : 1;
    const base = detail === "fast" ? 0.2 : detail === "balanced" ? 0.34 : 0.46;
    scene.environmentIntensity = base * (exterior ? 0.35 + 0.85 * dayMix : 1);
    loadHdri(exterior ? outdoorHdriUrl : studioHdriUrl).then((hdr) => {
      if (!live) return;
      pmremTex = hdr
        ? pmrem.fromEquirectangular(hdr).texture
        : pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = pmremTex;
    });
    return () => {
      live = false;
      if (pmremTex && scene.environment === pmremTex) scene.environment = null;
      pmremTex?.dispose();
      pmrem.dispose();
    };
  }, [gl, scene, detail, exterior, sunElevationDeg]);
  return null;
});

/* ---------------- stands ---------------- */
function addKnob(b: PartBuilder, pos: Vec3, axis: "x" | "z" = "x", r = 0.14) {
  const rot: Vec3 = axis === "x" ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0];
  b.cyl(r, r, 0.14, "rubber", pos, rot, 10);
  b.box(axis === "x" ? [0.1, r * 2.5, 0.12] : [r * 2.5, 0.1, 0.12], "rubber", pos);
}
/** C-stand / light stand: splayed two-segment legs with feet, telescoping
    column sections with collars + knobs, grip head, sandbag on one leg. */
function buildStand(height: number, detail: DetailTier,
                    opts: { sandbag?: boolean; spreader?: boolean; legSpread?: number } = {}) {
  const b = new PartBuilder();
  const H = Math.max(0.8, height);
  const hubY = Math.min(1.25, H * 0.32);
  const spread = opts.legSpread ?? 1.62;
  const legAngles = [Math.PI / 2, Math.PI / 2 + 2.09, Math.PI / 2 + 4.19]; /* one leg forward (+Z) */
  const feet: Vec3[] = [];
  for (const a of legAngles) {
    const fx = Math.cos(a) * spread, fz = Math.sin(a) * spread;
    feet.push([fx, 0.07, fz]);
    const knee: Vec3 = [fx * 0.52, hubY * 0.72, fz * 0.52];
    b.rod([0, hubY, 0], knee, 0.062, "blackMetal");
    b.rod(knee, [fx, 0.09, fz], 0.052, "blackMetal");
    if (detail !== "fast") {
      b.sphere(0.085, "satin", knee);
      b.box([0.34, 0.09, 0.2], "rubber", [fx, 0.045, fz], [0, -a, 0]);
    }
  }
  if (opts.spreader && detail !== "fast") {
    for (let i = 0; i < 3; i++) {
      const f1 = feet[i]!, f2 = feet[(i + 1) % 3]!;
      b.rod([f1[0] * 0.55, 0.62, f1[2] * 0.55], [f2[0] * 0.55, 0.62, f2[2] * 0.55], 0.028, "satin", 6);
    }
  }
  /* telescoping column: three sections, collars and locking knobs */
  const y0 = hubY - 0.25, y1 = Math.max(y0 + 0.4, H * 0.52), y2 = Math.max(y1 + 0.3, H * 0.8);
  b.cyl(0.105, 0.115, y1 - y0, "blackMetal", [0, (y0 + y1) / 2, 0], [0, 0, 0], 12);
  b.cyl(0.085, 0.09, y2 - y1 + 0.3, "satin", [0, (y1 + y2) / 2, 0], [0, 0, 0], 12);
  b.cyl(0.062, 0.066, Math.max(0.3, H - y2 + 0.25), "chrome", [0, (y2 + H) / 2, 0], [0, 0, 0], 10);
  b.cyl(0.16, 0.16, 0.34, "satin", [0, hubY, 0], [0, 0, 0], 12);
  if (detail !== "fast") {
    b.cyl(0.145, 0.145, 0.22, "rubber", [0, y1, 0], [0, 0, 0], 12);
    b.cyl(0.12, 0.12, 0.2, "rubber", [0, y2, 0], [0, 0, 0], 12);
    addKnob(b, [0.24, y1, 0], "x", 0.11);
    addKnob(b, [-0.21, y2, 0], "x", 0.1);
  }
  /* grip head at the top */
  b.box([0.34, 0.3, 0.34], "satin", [0, H - 0.05, 0]);
  b.cyl(0.09, 0.09, 0.55, "chrome", [0, H - 0.05, 0], [0, 0, Math.PI / 2], 10);
  if (detail === "high") addKnob(b, [0.38, H - 0.05, 0], "x", 0.15);
  if (opts.sandbag && detail === "high") {
    const a = legAngles[1]!;
    const sx = Math.cos(a) * spread * 0.62, sz = Math.sin(a) * spread * 0.62;
    b.sphere(0.42, "sandbag", [sx - 0.28, 0.34, sz], [1.15, 0.62, 0.8], 12);
    b.sphere(0.42, "sandbag", [sx + 0.3, 0.3, sz + 0.08], [1.15, 0.58, 0.8], 12);
    b.box([0.16, 0.5, 0.3], "rubber", [sx, 0.52, sz], [0, -a, 0.2]);
  }
  return b.build();
}
export const DetailedStand = memo(function DetailedStand({ height, detail, sandbag, spreader }: {
  height: number; detail: DetailTier; sandbag?: boolean; spreader?: boolean;
}) {
  const parts = useBuiltParts(
    () => buildStand(height, detail, { sandbag, spreader }),
    [height, detail, sandbag, spreader]);
  return <BuiltMeshes parts={parts} />;
});

/* Drooping power cable: CatmullRom tube from the head to the floor with
   slack, ending in a plug. Low segment counts keep it cheap. */
function Cable({ height, detail, startZ = -1.05 }: {
  height: number; detail: DetailTier; startZ?: number;
}) {
  const geo = useMemo(() => {
    if (detail === "fast") return null;
    const H = Math.max(1, height);
    const pts = [
      new THREE.Vector3(0.26, H - 0.18, startZ),
      new THREE.Vector3(0.58, H - 1.15, startZ + 0.3),
      new THREE.Vector3(0.4, Math.max(1.4, H * 0.55), -0.34),
      new THREE.Vector3(0.78, 1.12, 0.28),
      new THREE.Vector3(1.38, 0.07, 0.9),
      new THREE.Vector3(2.18, 0.06, 0.48),
      new THREE.Vector3(2.82, 0.06, 1.12),
    ];
    const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.35);
    return new THREE.TubeGeometry(curve, detail === "high" ? 36 : 22, 0.036, 6, false);
  }, [height, detail, startZ]);
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!geo) return null;
  return (
    <group>
      <mesh geometry={geo} material={MODEL_MATERIALS.rubber} castShadow receiveShadow />
      <mesh position={[2.95, 0.09, 1.2]} rotation={[0, 0.7, 0]} castShadow>
        <boxGeometry args={[0.34, 0.16, 0.22]} />
        <meshStandardMaterial color="#141416" roughness={0.8} />
      </mesh>
    </group>
  );
}

/* ---------------- fixture building blocks ---------------- */
/** COB monolight body behind a modifier: finned cylinder, rear controls,
    top handle, Bowens ring, yoke arms down to the stand mount. */
function addCobBody(b: PartBuilder, detail: DetailTier, frontZ: number, r = 0.47) {
  const len = 1.35, cz = frontZ - len / 2;
  b.cylZ(r, r * 0.92, len, "satin", [0, 0, cz], 24);
  b.cylZ(r * 1.04, r * 1.04, 0.16, "blackMetal", [0, 0, frontZ - 0.06], 24); /* Bowens ring */
  b.cylZ(r * 0.8, r * 0.72, 0.22, "blackMetal", [0, 0, frontZ - len - 0.08], 20);
  if (detail !== "fast") {
    for (let i = 0; i < 4; i++)
      b.torus(r + 0.015, 0.028, "blackMetal", [0, 0, frontZ - 0.32 - i * 0.24], [0, 0, 0], 28, 6);
    /* rear control dial + tiny display */
    b.cylZ(0.13, 0.13, 0.1, "rubber", [0.16, -0.14, frontZ - len - 0.22], 14);
    b.box([0.34, 0.2, 0.04], "screen", [-0.08, 0.16, frontZ - len - 0.2]);
    /* top handle */
    b.rod([-0.3, r - 0.02, cz + 0.3], [-0.3, r + 0.3, cz + 0.05], 0.05, "blackMetal");
    b.rod([0.3, r - 0.02, cz + 0.3], [0.3, r + 0.3, cz + 0.05], 0.05, "blackMetal");
    b.rod([-0.3, r + 0.3, cz + 0.05], [0.3, r + 0.3, cz + 0.05], 0.055, "rubber");
  }
  /* yoke: side arms + crossbar to the mount point below */
  const yokeZ = cz + 0.1;
  b.rod([-r - 0.14, 0, yokeZ], [-r - 0.14, -0.78, yokeZ], 0.055, "blackMetal");
  b.rod([r + 0.14, 0, yokeZ], [r + 0.14, -0.78, yokeZ], 0.055, "blackMetal");
  b.rod([-r - 0.14, -0.78, yokeZ], [r + 0.14, -0.78, yokeZ], 0.055, "blackMetal");
  b.cyl(0.09, 0.09, 0.5, "chrome", [0, -0.95, yokeZ], [0, 0, 0], 10);
  if (detail !== "fast") {
    addKnob(b, [-r - 0.3, 0, yokeZ], "x", 0.15);
    addKnob(b, [r + 0.3, 0, yokeZ], "x", 0.15);
  }
}
function addRectRim(b: PartBuilder, w: number, h: number, z: number, r = 0.045) {
  const x = w / 2, y = h / 2;
  b.rod([-x, -y, z], [x, -y, z], r, "blackMetal", 6);
  b.rod([-x, y, z], [x, y, z], r, "blackMetal", 6);
  b.rod([-x, -y, z], [-x, y, z], r, "blackMetal", 6);
  b.rod([x, -y, z], [x, y, z], r, "blackMetal", 6);
}
function addBarnDoors(b: PartBuilder, w: number, h: number, z: number, len = 0.85) {
  const t = 0.035;
  b.box([w, len, t], "negative", [0, h / 2 + len * 0.36, z + len * 0.3], [-0.62, 0, 0]);
  b.box([w, len, t], "negative", [0, -h / 2 - len * 0.36, z + len * 0.3], [0.62, 0, 0]);
  b.box([len, h, t], "negative", [-w / 2 - len * 0.36, 0, z + len * 0.3], [0, 0.62, 0]);
  b.box([len, h, t], "negative", [w / 2 + len * 0.36, 0, z + len * 0.3], [0, -0.62, 0]);
  addRectRim(b, w, h, z, 0.04);
}
/** Flat panel (bounce / negative / flag / diffusion) in an alloy frame
    with a grip arm back to the stand. */
function addPanel(b: PartBuilder, detail: DetailTier, w: number, h: number,
                  mat: MatKey, z = 0.55) {
  b.plane(w, h, mat, [0, 0, z]);
  if (mat !== "diffusion") b.plane(w, h, mat === "bounce" ? "negative" : "bounce", [0, 0, z - 0.03]);
  addRectRim(b, w, h, z, 0.05);
  if (detail === "high") {
    b.rod([-w / 2, -h / 2, z - 0.05], [w / 2, h / 2, z - 0.05], 0.03, "satin", 6);
    b.rod([-w / 2, h / 2, z - 0.05], [w / 2, -h / 2, z - 0.05], 0.03, "satin", 6);
  }
  b.rod([0, -h / 2 + 0.2, z - 0.08], [0, -0.85, -0.35], 0.055, "blackMetal");
  b.cyl(0.09, 0.09, 0.45, "chrome", [0, -1.0, -0.38], [0, 0, 0], 10);
  if (detail !== "fast") addKnob(b, [0.22, -0.8, -0.32], "x", 0.13);
}

type FixtureKind =
  | "softbox" | "stripbox" | "octabox" | "umbrella" | "beauty" | "fresnel"
  | "snoot" | "grid" | "reflector" | "bare" | "panel" | "tube" | "ring"
  | "practical" | "flag" | "negative" | "bounce" | "diffusion";
function fixtureKind(it: Item3D): FixtureKind {
  const label = it.label.toLowerCase();
  const mod = it.modifier ?? "bare";
  if (label.includes("tube")) return "tube";
  if (label.includes("ring")) return "ring";
  if (label.includes("practical") || it.gearId === "generic-practical") return "practical";
  if (mod === "softbox" || mod === "stripbox" || mod === "octabox" || mod === "umbrella" ||
      mod === "beauty" || mod === "fresnel" || mod === "snoot" || mod === "grid" ||
      mod === "flag" || mod === "negative" || mod === "bounce" || mod === "diffusion")
    return mod;
  if (label.includes("panel")) return "panel";
  if (label.includes("bounce") || label.includes("reflector") && mod === "bare" && it.gearId === "generic-bounce")
    return "bounce";
  return mod === "reflector" ? "reflector" : "bare";
}

function buildFixture(kind: FixtureKind, detail: DetailTier, height: number): BuiltPart[] {
  const b = new PartBuilder();
  const hi = detail === "high", fast = detail === "fast";
  switch (kind) {
    case "softbox":
    case "stripbox": {
      const w = kind === "stripbox" ? 1.3 : 3.15;
      const h = kind === "stripbox" ? 3.5 : 3.15;
      const depth = 1.75;
      b.frustumBox(w, h, 0.34, depth, "fabric", [0, 0, 0]);
      b.frustumBox(w * 0.965, h * 0.965, 0.34, depth * 0.98, "silver", [0, 0, 0.01]);
      b.plane(w * 0.94, h * 0.94, "glow", [0, 0, depth / 2 + 0.02]);
      if (!fast) b.plane(w * 0.7, h * 0.7, "diffusion", [0, 0, depth / 2 - 0.34]);
      addRectRim(b, w, h, depth / 2 + 0.02, 0.055);
      if (hi) {
        for (const sx of [-1, 1]) for (const sy of [-1, 1])
          b.rod([sx * w / 2, sy * h / 2, depth / 2],
                [sx * w * 0.17, sy * h * 0.17, -depth / 2], 0.028, "rubber", 5);
        addRectRim(b, w * 0.36, h * 0.36, -depth / 2, 0.04);
      }
      addCobBody(b, detail, -depth / 2 + 0.05);
      break;
    }
    case "octabox": {
      const R = 1.92, depth = 1.45;
      b.cylZ(R, 0.58, depth, "fabric", [0, 0, 0], 8, true);
      b.cylZ(R * 0.965, 0.55, depth * 0.98, "silver", [0, 0, 0.01], 8, true);
      b.circle(R * 0.94, "glow", [0, 0, depth / 2 + 0.02], 8);
      b.torus(R, 0.055, "blackMetal", [0, 0, depth / 2 + 0.02], [0, 0, Math.PI / 8], 8, 6);
      if (hi) {
        for (let i = 0; i < 8; i++) {
          const a = i / 8 * Math.PI * 2 + Math.PI / 8;
          b.rod([Math.cos(a) * R, Math.sin(a) * R, depth / 2],
                [Math.cos(a) * 0.58, Math.sin(a) * 0.58, -depth / 2], 0.026, "rubber", 5);
        }
      }
      addCobBody(b, detail, -depth / 2 + 0.05);
      break;
    }
    case "umbrella": {
      /* Shoot-through umbrella: glowing translucent canopy, ribs, shaft. */
      const profile: [number, number][] =
        [[0.03, 0.62], [0.75, 0.54], [1.4, 0.34], [1.95, 0.02], [2.28, -0.38]];
      b.latheZ(profile, "glow", [0, 0, 0.15], fast ? 18 : 30);
      b.torus(2.28, 0.035, "blackMetal", [0, 0, -0.23], [0, 0, 0], fast ? 24 : 40, 6);
      const ribs = fast ? 6 : 10;
      for (let i = 0; i < ribs; i++) {
        const a = i / ribs * Math.PI * 2;
        b.rod([0, 0, 0.82], [Math.cos(a) * 2.28, Math.sin(a) * 2.28, -0.2], 0.026, "blackMetal", 5);
        if (hi) b.sphere(0.05, "rubber", [Math.cos(a) * 2.3, Math.sin(a) * 2.3, -0.22], [1, 1, 1], 8);
      }
      b.cylZ(0.045, 0.045, 2.5, "chrome", [0, 0, -0.45], 8);
      b.sphere(0.11, "blackMetal", [0, 0, 0.84], [1, 1, 1], 10);
      addCobBody(b, detail, -0.95, 0.42);
      break;
    }
    case "beauty": {
      const R = 1.28, depth = 0.72;
      const dish: [number, number][] =
        [[0.05, -depth], [0.55, -depth * 0.78], [0.95, -depth * 0.4], [R, 0]];
      b.latheZ(dish, "silver", [0, 0, 0.55], 32);
      b.latheZ(dish.map(([r, z]) => [r * 1.03, z - 0.05] as [number, number]),
               "satin", [0, 0, 0.55], 32);
      b.torus(R, 0.045, "blackMetal", [0, 0, 0.55], [0, 0, 0], 36, 7);
      /* centre deflector disc on a stem, glowing ring around it */
      b.cylZ(0.34, 0.38, 0.1, "blackMetal", [0, 0, 0.42], 24);
      b.torus(0.42, 0.07, "glow", [0, 0, 0.34], [0, 0, 0], 28, 8);
      b.cylZ(0.05, 0.05, 0.55, "chrome", [0, 0, 0.08], 8);
      addCobBody(b, detail, -0.2, 0.44);
      break;
    }
    case "fresnel": {
      const R = 0.74;
      b.cylZ(R, R * 0.9, 1.55, "satin", [0, 0, -0.15], 28);
      b.cylZ(R * 1.03, R * 1.03, 0.22, "blackMetal", [0, 0, 0.68], 28);
      b.circle(R * 0.88, "glow", [0, 0, 0.8], 28);
      if (!fast) {
        for (const rr of [0.24, 0.42, 0.58])
          b.torus(rr, 0.022, "silver", [0, 0, 0.82], [0, 0, 0], 32, 5);
        for (let i = 0; i < 3; i++)
          b.torus(R + 0.015, 0.03, "blackMetal", [0, 0, -0.55 + i * 0.42], [0, 0, 0], 32, 6);
        addKnob(b, [R + 0.2, -0.25, -0.5], "x", 0.14);
      }
      addBarnDoors(b, R * 2.05, R * 2.05, 0.82, 0.95);
      addCobBody(b, detail, -0.95, 0.5);
      break;
    }
    case "snoot": {
      b.cylZ(0.34, 0.62, 1.65, "blackMetal", [0, 0, 0.35], 24, true);
      b.cylZ(0.32, 0.58, 1.6, "negative", [0, 0, 0.36], 24, true);
      b.torus(0.34, 0.04, "satin", [0, 0, 1.18], [0, 0, 0], 24, 6);
      b.circle(0.24, "glow", [0, 0, 0.62], 20);
      if (hi) b.torus(0.5, 0.03, "satin", [0, 0, -0.1], [0, 0, 0], 24, 6);
      addCobBody(b, detail, -0.5);
      break;
    }
    case "grid":
    case "reflector":
    case "bare": {
      const R = kind === "bare" ? 0.68 : 0.92, depth = 0.72;
      const dish: [number, number][] =
        [[0.05, -depth], [R * 0.5, -depth * 0.72], [R * 0.82, -depth * 0.3], [R, 0]];
      b.latheZ(dish, "silver", [0, 0, 0.72], 32);
      b.latheZ(dish.map(([r, z]) => [r * 1.03, z - 0.05] as [number, number]),
               "satin", [0, 0, 0.72], 32);
      b.torus(R, 0.045, "blackMetal", [0, 0, 0.72], [0, 0, 0], 36, 7);
      if (kind === "grid") {
        b.circle(R * 0.96, "glowGrid", [0, 0, 0.74], 32);
        addBarnDoors(b, R * 2.02, R * 2.02, 0.76, 0.8);
      } else {
        b.circle(0.3, "glow", [0, 0, 0.18], 20);
        b.cylZ(0.34, 0.4, 0.18, "blackMetal", [0, 0, 0.05], 20);
      }
      addCobBody(b, detail, -0.05);
      break;
    }
    case "panel": {
      const w = 2.7, h = 1.6;
      b.box([w, h, 0.3], "satin", [0, 0, 0]);
      b.plane(w * 0.93, h * 0.9, "glowLed", [0, 0, 0.17]);
      addRectRim(b, w, h, 0.16, 0.05);
      if (!fast) {
        for (let i = 0; i < 7; i++)
          b.box([0.09, h * 0.86, 0.16], "blackMetal", [-w / 2 + 0.3 + i * (w - 0.6) / 6, 0, -0.22]);
        b.box([0.85, 1.05, 0.22], "blackMetal", [0.55, 0, -0.34]); /* battery plate */
        b.box([0.4, 0.24, 0.04], "screen", [-0.7, 0.3, -0.18]);
        addKnob(b, [-0.7, -0.32, -0.24], "z", 0.13);
      }
      b.rod([-w / 2 - 0.12, 0, -0.05], [-w / 2 - 0.12, -0.85, -0.05], 0.055, "blackMetal");
      b.rod([w / 2 + 0.12, 0, -0.05], [w / 2 + 0.12, -0.85, -0.05], 0.055, "blackMetal");
      b.rod([-w / 2 - 0.12, -0.85, -0.05], [w / 2 + 0.12, -0.85, -0.05], 0.055, "blackMetal");
      b.cyl(0.09, 0.09, 0.45, "chrome", [0, -1.02, -0.05], [0, 0, 0], 10);
      if (!fast) { addKnob(b, [-w / 2 - 0.28, 0, -0.05], "x", 0.15); addKnob(b, [w / 2 + 0.28, 0, -0.05], "x", 0.15); }
      break;
    }
    case "tube": {
      b.capsule(0.17, 3.3, "glow", [0, 0, 0], [0, 0, Math.PI / 2]);
      b.cyl(0.19, 0.19, 0.3, "blackMetal", [-1.82, 0, 0], [0, 0, Math.PI / 2], 14);
      b.cyl(0.19, 0.19, 0.3, "blackMetal", [1.82, 0, 0], [0, 0, Math.PI / 2], 14);
      b.box([3.1, 0.14, 0.2], "satin", [0, 0, -0.22]);
      if (!fast) {
        b.box([0.34, 0.2, 0.05], "screen", [1.45, 0, -0.34]);
        for (const sx of [-1.1, 1.1]) b.torus(0.2, 0.035, "rubber", [sx, 0, 0], [0, Math.PI / 2, 0], 18, 6);
      }
      b.box([0.4, 0.34, 0.4], "blackMetal", [0, -0.32, -0.18]);
      b.cyl(0.09, 0.09, 0.5, "chrome", [0, -0.72, -0.18], [0, 0, 0], 10);
      if (!fast) addKnob(b, [0.32, -0.32, -0.18], "x", 0.13);
      break;
    }
    case "ring": {
      b.torus(1.08, 0.17, "satin", [0, 0, -0.05], [0, 0, 0], 40, 10);
      b.torus(1.08, 0.115, "glow", [0, 0, 0.09], [0, 0, 0], 40, 10);
      b.box([0.5, 0.85, 0.12], "blackMetal", [0, 0, -0.12]); /* phone mount */
      b.box([0.42, 0.72, 0.04], "screen", [0, 0, -0.04]);
      b.rod([0, -0.45, -0.14], [0, -1.15, -0.14], 0.06, "blackMetal");
      b.rod([-0.55, -0.95, -0.14], [0.55, -0.95, -0.14], 0.045, "blackMetal");
      b.cyl(0.09, 0.09, 0.45, "chrome", [0, -1.32, -0.14], [0, 0, 0], 10);
      if (!fast) addKnob(b, [0.24, -1.12, -0.14], "x", 0.13);
      break;
    }
    case "practical": {
      /* Floor/table lamp: base + stem reach the floor from head height. */
      const H = Math.max(1.2, height);
      b.cyl(0.52, 0.62, 0.14, "blackMetal", [0, -H + 0.07, 0], [0, 0, 0], 20);
      b.cyl(0.055, 0.055, H - 0.55, "blackMetal", [0, -H / 2 - 0.12, 0], [0, 0, 0], 10);
      b.cyl(0.62, 0.92, 1.05, "fabric", [0, 0.18, 0], [0, 0, 0], 24, true);
      b.cyl(0.58, 0.87, 1.0, "bounce", [0, 0.18, 0], [0, 0, 0], 24, true);
      b.torus(0.92, 0.035, "blackMetal", [0, -0.35, 0], [Math.PI / 2, 0, 0], 28, 6);
      b.torus(0.62, 0.03, "blackMetal", [0, 0.71, 0], [Math.PI / 2, 0, 0], 28, 6);
      b.sphere(0.3, "glow", [0, -0.08, 0], [1, 1.15, 1], 16);
      if (!fast) b.cyl(0.09, 0.09, 0.3, "chrome", [0, 0.32, 0], [0, 0, 0], 10);
      break;
    }
    case "flag": {
      addPanel(b, detail, 2.7, 3.5, "negative", 0.75);
      addCobBody(b, detail, -0.85, 0.42); /* the head the flag is cutting */
      break;
    }
    case "negative": addPanel(b, detail, 3.5, 4.5, "negative"); break;
    case "bounce": addPanel(b, detail, 3.5, 4.5, "bounce"); break;
    case "diffusion": {
      addPanel(b, detail, 3.7, 3.7, "diffusion", 0.95);
      addCobBody(b, detail, -0.75, 0.44); /* head behind the frame */
      break;
    }
  }
  return b.build();
}

const PASSIVE: ReadonlySet<FixtureKind> = new Set(["negative", "bounce"]);
const NO_STAND: ReadonlySet<FixtureKind> = new Set(["practical"]);

/** Full studio light: detailed fixture + C-stand + cable, head tilted
    down toward the subject the way the spotlight target aims. Diffuser
    emissive follows physics power/colour; flash mode pops on change. */
const ProceduralLightModel = memo(function ProceduralLightModel({ it, fx, detail, height }: {
  it: Item3D; fx?: LightFx3D; detail: DetailTier; height: number;
}) {
  const kind = fixtureKind(it);
  const parts = useBuiltParts(
    () => buildFixture(kind, detail, height), [kind, detail, height]);
  const power = !fx || fx.off || fx.negative ? 0
    : Math.min(1, Math.max(0, fx.power01 ?? Math.min(1, fx.lux1mEff / 9000)));
  const baseIntensity = power <= 0 ? 0 : 0.4 + 3.4 * Math.pow(power, 0.5);
  const glowMaterials = useMemo(() => {
    const color = fx && !fx.negative ? fx.color : "#3a342c";
    const mk = (tex?: THREE.Texture) => new THREE.MeshStandardMaterial({
      color: "#fff6e8", emissive: new THREE.Color(color),
      emissiveIntensity: baseIntensity, roughness: 0.55, metalness: 0,
      side: THREE.DoubleSide, map: tex, emissiveMap: tex,
    });
    return { glow: mk(), glowGrid: mk(honeycombTex), glowLed: mk(ledTex) };
    // baseIntensity is applied per-frame below; rebuild only on colour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fx?.color, fx?.negative]);
  useEffect(() => () => Object.values(glowMaterials).forEach((m) => m.dispose()),
    [glowMaterials]);
  const pop = useRef(0);
  const prevFlash = useRef<{ flash: boolean; power: number } | null>(null);
  useEffect(() => {
    const flash = !!fx?.flash;
    const prev = prevFlash.current;
    if (flash && power > 0 && prev && (!prev.flash || Math.abs(prev.power - power) > 0.001))
      pop.current = 1;
    prevFlash.current = { flash, power };
  }, [fx?.flash, power]);
  const baseRef = useRef(baseIntensity);
  baseRef.current = baseIntensity;
  useFrame((_, dt) => {
    if (pop.current > 0.001) pop.current *= Math.exp(-dt * 7.5);
    else if (pop.current !== 0) pop.current = 0;
    const v = baseRef.current * (1 + pop.current * 6);
    for (const m of Object.values(glowMaterials)) m.emissiveIntensity = v;
  });
  const tilt = kind === "practical" || PASSIVE.has(kind) ? 0 : 0.16;
  return (
    <group>
      {!NO_STAND.has(kind) && (
        <DetailedStand height={height} detail={detail}
          sandbag={detail === "high"} />
      )}
      <group position={[0, height, 0]} rotation={[tilt, 0, 0]}>
        <BuiltMeshes parts={parts} glowMaterials={glowMaterials} />
      </group>
      {!PASSIVE.has(kind) && (
        <Cable height={height} detail={detail}
          startZ={kind === "tube" || kind === "ring" ? -0.35 : -1.05} />
      )}
    </group>
  );
});

/* ---------------- camera / mic / grip detail ---------------- */
function buildCamera(it: Item3D, detail: DetailTier, selected: boolean, height: number) {
  const b = new PartBuilder();
  const label = it.label.toLowerCase();
  const fast = detail === "fast";
  const body: MatKey = selected ? "accent" : "satin";
  if (label.includes("drone")) {
    b.box([1.15, 0.42, 1.5], body, [0, 0, 0]);
    b.sphere(0.3, "blackMetal", [0, -0.32, 0.55], [1, 0.9, 1], 14);
    b.circle(0.17, "glass", [0, -0.32, 0.84], 16);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      b.rod([sx * 0.4, 0.08, sz * 0.45], [sx * 1.25, 0.22, sz * 1.05], 0.07, "blackMetal");
      b.cyl(0.13, 0.13, 0.24, "blackMetal", [sx * 1.25, 0.3, sz * 1.05], [0, 0, 0], 10);
      b.box([1.5, 0.035, 0.16], "rubber", [sx * 1.25, 0.46, sz * 1.05], [0, sx * sz * 0.6, 0]);
      b.rod([sx * 0.35, -0.2, sz * 0.4], [sx * 0.55, -0.95, sz * 0.55], 0.045, "blackMetal");
    }
    return b.build();
  }
  const cinema = label.includes("cinema") || label.includes("arri") || label.includes("red") ||
    label.includes("blackmagic") || label.includes("fx6") || label.includes("c400");
  const bw = cinema ? 1.35 : 1.15, bh = cinema ? 1.05 : 0.85, bd = cinema ? 1.9 : 1.45;
  b.box([bw, bh, bd], body, [0, 0, 0]);
  b.box([bw * 0.92, bh * 0.24, bd * 0.7], "blackMetal", [0, bh / 2 + 0.1, -0.1]);
  if (!fast) {
    /* top handle + EVF + tilted monitor with a live-looking screen */
    b.rod([-0.32, bh / 2 + 0.2, 0.35], [-0.32, bh / 2 + 0.48, 0.05], 0.05, "blackMetal");
    b.rod([0.32, bh / 2 + 0.2, 0.35], [0.32, bh / 2 + 0.48, 0.05], 0.05, "blackMetal");
    b.rod([-0.32, bh / 2 + 0.48, 0.05], [0.32, bh / 2 + 0.48, 0.05], 0.06, "rubber");
    b.box([0.42, 0.34, 0.55], "blackMetal", [0, bh / 2 + 0.08, -bd / 2 - 0.18]);
    b.box([0.95, 0.62, 0.09], "blackMetal", [0, bh / 2 + 0.42, -bd / 2 + 0.28], [-0.5, 0, 0]);
    b.plane(0.84, 0.52, "screen", [0, bh / 2 + 0.46, -bd / 2 + 0.24], [-0.5 + Math.PI, 0, 0]);
    /* side grip, dials, battery */
    b.box([0.3, bh * 0.8, bd * 0.55], "rubber", [bw / 2 + 0.14, -0.05, 0.1]);
    b.cyl(0.14, 0.14, 0.1, "blackMetal", [-bw / 2 + 0.25, bh / 2 + 0.26, -0.35], [0, 0, 0], 14);
    b.box([0.7, 0.85, 0.35], "blackMetal", [0, -0.05, -bd / 2 - 0.2]);
  }
  /* lens: mount, focus/aperture rings, glass */
  const lensZ = bd / 2;
  b.cylZ(0.42, 0.45, 0.3, "blackMetal", [0, 0.02, lensZ + 0.12], 24);
  b.cylZ(0.38, 0.4, 0.85, "satin", [0, 0.02, lensZ + 0.65], 24);
  if (!fast) {
    b.torus(0.4, 0.045, "rubber", [0, 0.02, lensZ + 0.5], [0, 0, 0], 28, 7);
    b.torus(0.39, 0.04, "rubber", [0, 0.02, lensZ + 0.88], [0, 0, 0], 28, 7);
    b.torus(0.36, 0.025, "accent", [0, 0.02, lensZ + 1.06], [0, 0, 0], 28, 6);
  }
  b.circle(0.32, "glass", [0, 0.02, lensZ + 1.09], 24);
  if (cinema && !fast) {
    /* matte box + rails + follow focus */
    b.frustumBox(1.5, 1.15, 0.62, 0.7, "negative", [0, 0.02, lensZ + 1.45]);
    addRectRim(b, 1.5, 1.15, lensZ + 1.81, 0.04);
    b.rod([-0.42, -bh / 2 - 0.18, -0.4], [-0.42, -bh / 2 - 0.18, lensZ + 1.3], 0.04, "chrome", 8);
    b.rod([0.42, -bh / 2 - 0.18, -0.4], [0.42, -bh / 2 - 0.18, lensZ + 1.3], 0.04, "chrome", 8);
    b.cyl(0.17, 0.17, 0.12, "rubber", [-0.72, -0.28, lensZ + 0.45], [0, 0, Math.PI / 2], 16);
  }
  if (label.includes("gimbal") || label.includes("ronin")) {
    b.rod([-bw / 2 - 0.25, 0.1, 0], [-bw / 2 - 0.25, -1.15, -0.2], 0.07, "blackMetal");
    b.rod([bw / 2 + 0.25, 0.1, 0], [bw / 2 + 0.25, -1.15, -0.2], 0.07, "blackMetal");
    b.rod([-bw / 2 - 0.25, -1.15, -0.2], [bw / 2 + 0.25, -1.15, -0.2], 0.07, "blackMetal");
    b.cyl(0.11, 0.13, 1.5, "rubber", [0, -1.95, -0.2], [0.12, 0, 0], 12);
    b.sphere(0.17, "blackMetal", [-bw / 2 - 0.25, 0.1, 0], [1, 1, 1], 12);
    b.sphere(0.17, "blackMetal", [bw / 2 + 0.25, 0.1, 0], [1, 1, 1], 12);
  } else if (!label.includes("handheld")) {
    /* fluid head sits on the tripod (stand rendered separately) */
    b.box([0.62, 0.42, 0.85], "blackMetal", [0, -bh / 2 - 0.28, -0.05]);
    b.rod([0.3, -bh / 2 - 0.3, -0.35], [0.85, -bh / 2 - 0.75, -1.7], 0.045, "blackMetal");
    b.capsule(0.07, 0.5, "rubber", [0.92, -bh / 2 - 0.82, -1.95], [1.05, 0, -0.35]);
    void height;
  }
  return b.build();
}
const ProceduralCameraModel = memo(function ProceduralCameraModel({ it, detail, selected, height }: {
  it: Item3D; detail: DetailTier; selected: boolean; height: number;
}) {
  const label = it.label.toLowerCase();
  const parts = useBuiltParts(
    () => buildCamera(it, detail, selected, height),
    [it.label, detail, selected, height]);
  const onTripod = !label.includes("drone") && !label.includes("gimbal") &&
    !label.includes("ronin") && !label.includes("handheld");
  return (
    <group>
      {onTripod && (
        <DetailedStand height={Math.max(0.8, height - 0.55)} detail={detail} spreader />
      )}
      <group position={[0, height + 0.35, 0]}>
        <BuiltMeshes parts={parts} />
      </group>
    </group>
  );
});

function buildMic(it: Item3D, detail: DetailTier) {
  const b = new PartBuilder();
  const label = it.label.toLowerCase();
  const fast = detail === "fast";
  if (label.includes("boom") || label.includes("416")) {
    /* boom pole on a stand, shock-mounted shotgun mic, counterweight */
    b.rod([0, 2.6, -1.6], [0, 5.9, 3.9], 0.055, "blackMetal");
    b.rod([0, 2.6, -1.6], [0, 2.15, -2.5], 0.07, "satin");
    b.cyl(0.22, 0.22, 0.7, "blackMetal", [0, 2.0, -2.75], [0.85, 0, 0], 14);
    b.capsule(0.17, 1.05, "satin", [0, 5.72, 4.35], [1.12, 0, 0]);
    b.capsule(0.2, 0.55, "rubber", [0, 5.98, 4.95], [1.12, 0, 0]);
    if (!fast) {
      b.torus(0.3, 0.035, "rubber", [0, 5.62, 4.1], [0.45, 0, 0], 20, 6);
      b.torus(0.3, 0.035, "rubber", [0, 5.85, 4.62], [0.45, 0, 0], 20, 6);
      addKnob(b, [0.26, 3.4, -0.2], "x", 0.14);
    }
    return b.build();
  }
  if (label.includes("lavalier") || label.includes("wireless") || label.includes("dji mic")) {
    b.box([0.55, 0.8, 0.28], "satin", [0, 2.6, 0]);
    b.circle(0.13, "screen", [0, 2.72, 0.15], 16);
    b.rod([0, 3.0, 0], [0.5, 4.4, 0.3], 0.022, "rubber", 5);
    b.sphere(0.11, "blackMetal", [0.52, 4.45, 0.32], [1, 1, 1], 10);
    return b.build();
  }
  if (label.includes("recorder") || label.includes("h6")) {
    b.box([0.95, 1.5, 0.5], "satin", [0, 2.4, 0], [-0.35, 0, 0]);
    b.plane(0.7, 0.55, "screen", [0, 2.72, 0.2], [-0.35, 0, 0]);
    b.capsule(0.13, 0.55, "blackMetal", [-0.3, 3.45, 0.15], [0, 0, 0.5]);
    b.capsule(0.13, 0.55, "blackMetal", [0.3, 3.45, 0.15], [0, 0, -0.5]);
    return b.build();
  }
  /* podcast / studio condenser on a desk arm with shock mount + pop filter */
  b.capsule(0.34, 0.95, "satin", [0, 4.35, 0.9], [0.5, 0, 0]);
  b.capsule(0.37, 0.5, "rubber", [0, 4.72, 1.12], [0.5, 0, 0]);
  if (!fast) {
    b.torus(0.52, 0.04, "blackMetal", [0, 4.3, 0.88], [0.5, 0, 0], 24, 6);
    b.torus(0.62, 0.035, "blackMetal", [0, 4.75, 1.75], [0.25, 0, 0], 28, 6);
    b.circle(0.58, "diffusion", [0, 4.75, 1.74], 28);
    b.rod([0.45, 4.25, 1.35], [0.2, 3.4, 0.4], 0.03, "blackMetal", 6);
  }
  b.rod([0, 3.9, 0.62], [0, 2.5, -0.7], 0.06, "blackMetal");
  b.rod([0, 2.5, -0.7], [0, 1.15, -1.5], 0.06, "blackMetal");
  b.sphere(0.14, "satin", [0, 2.5, -0.7], [1, 1, 1], 10);
  b.cyl(0.55, 0.65, 0.16, "blackMetal", [0, 0.08, -1.7], [0, 0, 0], 18);
  b.rod([0, 1.15, -1.5], [0, 0.16, -1.7], 0.07, "blackMetal");
  return b.build();
}
const ProceduralMicModel = memo(function ProceduralMicModel({ it, detail }: {
  it: Item3D; detail: DetailTier;
}) {
  const parts = useBuiltParts(() => buildMic(it, detail), [it.label, detail]);
  const boom = it.label.toLowerCase().includes("boom") || it.label.includes("416");
  return (
    <group>
      {boom && <DetailedStand height={3.1} detail={detail} sandbag={detail === "high"} />}
      <BuiltMeshes parts={parts} />
    </group>
  );
});

function buildGrip(it: Item3D, detail: DetailTier) {
  const b = new PartBuilder();
  const label = it.label.toLowerCase();
  const fast = detail === "fast";
  if (label.includes("apple")) {
    b.box([1.7, 1.05, 1.25], "wood", [0, 0.53, 0]);
    b.box([1.74, 0.14, 1.29], "woodDark", [0, 1.02, 0]);
    b.box([1.74, 0.14, 1.29], "woodDark", [0, 0.08, 0]);
    b.box([0.85, 0.22, 0.06], "negative", [0, 0.55, 0.64]);
    b.box([0.85, 0.22, 0.06], "negative", [0, 0.55, -0.64]);
    if (!fast) b.box([1.45, 0.85, 1.05], "wood", [0.25, 1.55, 0.1], [0, 0.35, 0]);
    return b.build();
  }
  if (label.includes("dolly")) {
    for (const sx of [-1, 1]) {
      b.box([0.16, 0.14, Math.max(6, it.h)], "chrome", [sx * 0.85, 0.22, 0]);
      if (!fast) for (let i = 0; i < 7; i++)
        b.box([2.1, 0.09, 0.42], "woodDark", [0, 0.08, -it.h / 2 + 0.6 + i * (it.h - 1.2) / 6]);
    }
    b.box([2.3, 0.28, 2.6], "satin", [0, 0.55, 0]);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      b.cyl(0.3, 0.3, 0.18, "rubber", [sx * 0.85, 0.32, sz * 0.95], [0, 0, Math.PI / 2], 16);
    b.cyl(0.5, 0.6, 0.5, "blackMetal", [0, 0.95, 0], [0, 0, 0], 16);
    return b.build();
  }
  if (label.includes("slider")) {
    b.box([0.5, 0.22, Math.max(4, it.h)], "blackMetal", [0, 2.2, 0]);
    b.box([0.9, 0.3, 1.1], "satin", [0, 2.45, 0]);
    b.cyl(0.3, 0.35, 0.4, "blackMetal", [0, 2.8, 0], [0, 0, 0], 14);
    for (const sz of [-1, 1]) {
      b.rod([0, 2.1, sz * it.h * 0.42], [-0.9, 0.05, sz * it.h * 0.48], 0.05, "blackMetal");
      b.rod([0, 2.1, sz * it.h * 0.42], [0.9, 0.05, sz * it.h * 0.48], 0.05, "blackMetal");
    }
    return b.build();
  }
  if (label.includes("crane") || label.includes("jib")) {
    b.rod([0, 3.4, -2.6], [0, 6.4, 4.6], 0.11, "blackMetal");
    b.rod([0, 3.9, -2.6], [0, 6.9, 4.6], 0.05, "satin");
    b.box([0.8, 0.7, 1.1], "satin", [0, 6.15, 4.9]);
    b.cyl(0.42, 0.42, 0.5, "blackMetal", [0, 3.2, -3.1], [Math.PI / 2, 0, 0], 16);
    b.box([1.5, 0.3, 1.5], "satin", [0, 0.5, -0.6]);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      b.cyl(0.34, 0.34, 0.2, "rubber", [sx * 0.62, 0.34, -0.6 + sz * 0.62], [0, 0, Math.PI / 2], 14);
    return b.build();
  }
  if (label.includes("tripod")) return null; /* stand alone, below */
  /* C-stand + flag (default grip) */
  return null;
}
const ProceduralGripModel = memo(function ProceduralGripModel({ it, detail }: {
  it: Item3D; detail: DetailTier;
}) {
  const label = it.label.toLowerCase();
  const parts = useBuiltParts(() => buildGrip(it, detail) ?? [], [it.label, it.h, detail]);
  if (label.includes("tripod")) {
    return (
      <group>
        <DetailedStand height={5.2} detail={detail} spreader />
        <mesh position={[0, 5.45, 0]} castShadow>
          <boxGeometry args={[0.7, 0.45, 0.95]} />
          <meshStandardMaterial color="#1d2126" roughness={0.45} metalness={0.6} />
        </mesh>
      </group>
    );
  }
  if (parts.length > 0) return <BuiltMeshes parts={parts} />;
  /* C-stand with grip arm + flag */
  return (
    <group>
      <DetailedStand height={6.4} detail={detail} sandbag={detail === "high"} />
      <FlagArm detail={detail} />
    </group>
  );
});
const FlagArm = memo(function FlagArm({ detail }: { detail: DetailTier }) {
  const parts = useBuiltParts(() => {
    const b = new PartBuilder();
    b.rod([0, 6.3, 0], [2.6, 6.7, 0.4], 0.055, "chrome");
    b.sphere(0.17, "satin", [0, 6.3, 0], [1, 1, 1], 12);
    if (detail !== "fast") addKnob(b, [0.3, 6.3, 0], "x", 0.16);
    b.plane(2.5, 3.2, "negative", [2.75, 5.6, 0.45], [0, 0.25, 0]);
    b.plane(2.5, 3.2, "bounce", [2.72, 5.6, 0.42], [0, 0.25, 0]);
    const fx = 2.75, fy = 5.6, fz = 0.45, hw = 1.25, hh = 1.6;
    const c = Math.cos(0.25), s = Math.sin(0.25);
    const corner = (dx: number, dy: number): Vec3 =>
      [fx + dx * c, fy + dy, fz - dx * s];
    b.rod(corner(-hw, -hh), corner(hw, -hh), 0.045, "blackMetal", 6);
    b.rod(corner(-hw, hh), corner(hw, hh), 0.045, "blackMetal", 6);
    b.rod(corner(-hw, -hh), corner(-hw, hh), 0.045, "blackMetal", 6);
    b.rod(corner(hw, -hh), corner(hw, hh), 0.045, "blackMetal", 6);
    return b.build();
  }, [detail]);
  return <BuiltMeshes parts={parts} />;
});

export const StudioBackdropModel = memo(function StudioBackdropModel({ it, detail }: {
  it: Item3D; detail: DetailTier;
}) {
  const H = Math.max(3, it.heightFt || 9);
  const W = Math.max(4, it.w);
  const parts = useBuiltParts(() => {
    const b = new PartBuilder();
    const label = it.label.toLowerCase();
    const sheetMat: MatKey = label.includes("green") ? "green"
      : label.includes("curtain") ? "curtain"
      : label.includes("acoustic") ? "acoustic" : "paper";
    if (label.includes("acoustic")) {
      for (let i = 0; i < 5; i++)
        for (let j = 0; j < 3; j++)
          b.box([W / 5 - 0.18, H / 3 - 0.18, 0.22], (i + j) % 2 ? "acoustic" : "satin",
                [-W / 2 + W / 10 + i * W / 5, H / 6 + j * H / 3, (i + j) % 2 ? 0.1 : -0.05]);
      return b.build();
    }
    if (label.includes("neon")) {
      b.box([W, H, 0.3], "negative", [0, H / 2, 0]);
      b.torus(Math.min(W, H) * 0.3, 0.07, "warmGlow", [0, H * 0.58, 0.3], [0, 0, 0], 40, 8);
      b.box([W * 0.55, 0.14, 0.1], "warmGlow", [0, H * 0.3, 0.3]);
      return b.build();
    }
    /* seamless paper / green / curtain: roll on two stands, sheet with a
       floor sweep, slight side curl */
    const rollY = H + 0.25;
    b.cyl(0.34, 0.34, W, sheetMat, [0, rollY, 0], [0, 0, Math.PI / 2], 20);
    b.cyl(0.09, 0.09, W + 0.7, "chrome", [0, rollY, 0], [0, 0, Math.PI / 2], 10);
    b.plane(W * 0.96, H, sheetMat, [0, H / 2, 0.3]);
    b.plane(W * 0.96, 3.4, sheetMat, [0, 0.04, 1.95], [-Math.PI / 2, 0, 0]);
    if (label.includes("curtain") && detail !== "fast") {
      for (let i = 0; i < 9; i++)
        b.cyl(0.16, 0.16, H, "curtain", [-W / 2 + 0.5 + i * (W - 1) / 8, H / 2, 0.38], [0, 0, 0], 8);
    }
    for (const sx of [-1, 1]) {
      const x = sx * (W / 2 + 0.35);
      b.cyl(0.07, 0.07, rollY, "blackMetal", [x, rollY / 2, 0], [0, 0, 0], 10);
      for (const a of [0.5, 2.6, 4.7]) {
        b.rod([x, 1.0, 0], [x + Math.cos(a) * 1.15, 0.06, Math.sin(a) * 1.15], 0.045, "blackMetal");
      }
      if (detail === "high") {
        b.sphere(0.36, "sandbag", [x + sx * 0.5, 0.26, 0.55], [1.15, 0.6, 0.8], 12);
        addKnob(b, [x + sx * 0.2, rollY - 0.5, 0], "x", 0.11);
      }
    }
    return b.build();
  }, [it.label, W, H, detail]);
  return <BuiltMeshes parts={parts} />;
});

/* ---------------- real GLB gear models (vinish.dev, CC BY 4.0) ---------------- */
type GlbKey =
  | "clapperboard" | "boomMic" | "softbox" | "fresnel" | "cStandFlag"
  | "dolly" | "jib" | "gimbal" | "ledPanel" | "teleprompter"
  | "reflector" | "ringLight";
const GLB_URLS: Record<GlbKey, string> = {
  clapperboard: clapperboardUrl, boomMic: boomMicUrl, softbox: softboxUrl,
  fresnel: fresnelUrl, cStandFlag: cStandFlagUrl, dolly: dollyUrl,
  jib: jibUrl, gimbal: gimbalUrl, ledPanel: ledPanelUrl,
  teleprompter: teleprompterUrl, reflector: reflectorUrl, ringLight: ringLightUrl,
};
/* One shared load per model; instances clone the scene graph (geometry
   and textures stay shared, materials are cloned per instance so each
   fixture's emissive can follow its own physics). */
const glbCache = new Map<GlbKey, Promise<THREE.Group | null>>();
function loadGlb(key: GlbKey): Promise<THREE.Group | null> {
  let pending = glbCache.get(key);
  if (!pending) {
    pending = new GLTFLoader().loadAsync(GLB_URLS[key])
      .then((gltf) => gltf.scene as THREE.Group)
      .catch(() => null);
    glbCache.set(key, pending);
  }
  return pending;
}
const GLOW_MATERIAL_NAMES: ReadonlySet<string> = new Set(
  ["Diffuser", "Lens_Warm", "LED_Panel", "LED_Ring"]);

interface GlbModelProps {
  model: GlbKey;
  scale?: number | Vec3;
  position?: Vec3;
  rotation?: Vec3;
  /** Physics-driven emissive for diffuser/lens/panel/ring materials. */
  glow?: { color: string; intensity: number; flash?: boolean; power?: number };
  headNode?: string;
  /** Absolute head pitch (rad, + = tilted down toward the subject). */
  headPitch?: number;
  headScale?: Vec3;
  /** Fresnel barn doors open/close with the beam angle. */
  barnBeamDeg?: number;
  nodeMotion?: { node: string; z?: number; rotX?: number; rotZ?: number };
  fallback?: ReactNode;
}
export const GlbModel = memo(function GlbModel(props: GlbModelProps) {
  const { model, scale = 3.28084, position = [0, 0, 0], rotation = [0, 0, 0],
    glow, headNode, headPitch, headScale, barnBeamDeg, nodeMotion, fallback } = props;
  const [source, setSource] = useState<THREE.Group | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadGlb(model).then((g) => {
      if (!live) return;
      if (g) setSource(g); else setFailed(true);
    });
    return () => { live = false; };
  }, [model]);
  const clone = useMemo(() => {
    if (!source) return null;
    const c = source.clone(true);
    c.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const cloned = mats.map((m) => m.clone());
        o.material = Array.isArray(o.material) ? cloned : cloned[0]!;
        const isGlow = cloned.some((m) => GLOW_MATERIAL_NAMES.has(m.name));
        o.castShadow = !isGlow;
        o.receiveShadow = true;
      }
    });
    return c;
  }, [source]);
  /* Dispose only the cloned materials; geometry/textures are cache-shared. */
  useEffect(() => () => {
    clone?.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose());
      }
    });
  }, [clone]);
  const glowMats = useMemo(() => {
    const list: THREE.MeshStandardMaterial[] = [];
    clone?.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats)
          if (m instanceof THREE.MeshStandardMaterial && GLOW_MATERIAL_NAMES.has(m.name))
            list.push(m);
      }
    });
    return list;
  }, [clone]);
  /* Head tilt / scale, barn doors, dolly/jib/clapper node motion. */
  const motionNode = nodeMotion?.node;
  const motionZ = nodeMotion?.z, motionRotX = nodeMotion?.rotX, motionRotZ = nodeMotion?.rotZ;
  useEffect(() => {
    if (!clone) return;
    if (headNode) {
      const head = clone.getObjectByName(headNode);
      if (head) {
        if (headPitch != null) head.rotation.x = headPitch;
        if (headScale) head.scale.set(headScale[0], headScale[1], headScale[2]);
      }
    }
    if (barnBeamDeg != null) {
      const open = Math.min(1, Math.max(0, (barnBeamDeg - 16) / 64));
      const d = (open - 0.5) * 0.8;
      const door = (name: string, axis: "x" | "y", sign: number) => {
        const n = clone.getObjectByName(name);
        if (!n) return;
        if (n.userData.baseRot === undefined)
          n.userData.baseRot = [n.rotation.x, n.rotation.y, n.rotation.z];
        const base = n.userData.baseRot as Vec3;
        n.rotation.set(base[0], base[1], base[2]);
        n.rotation[axis] += sign * d;
      };
      door("Barn_Door_Top", "x", -1);
      door("Barn_Door_Bottom", "x", 1);
      door("Barn_Door_Left", "y", 1);
      door("Barn_Door_Right", "y", -1);
    }
    if (motionNode) {
      const n = clone.getObjectByName(motionNode);
      if (n) {
        if (n.userData.basePos === undefined) {
          n.userData.basePos = [n.position.x, n.position.y, n.position.z];
          n.userData.baseRot = [n.rotation.x, n.rotation.y, n.rotation.z];
        }
        const bp = n.userData.basePos as Vec3;
        const br = n.userData.baseRot as Vec3;
        n.position.set(bp[0], bp[1], bp[2] + (motionZ ?? 0));
        n.rotation.set(br[0] + (motionRotX ?? 0), br[1], br[2] + (motionRotZ ?? 0));
      }
    }
  }, [clone, headNode, headPitch, headScale, barnBeamDeg,
      motionNode, motionZ, motionRotX, motionRotZ]);
  /* Emissive sync + flash pop, same curve as the procedural fixtures. */
  const pop = useRef(0);
  const prevFlash = useRef<{ flash: boolean; power: number } | null>(null);
  const glowFlash = !!glow?.flash, glowPower = glow?.power ?? 0;
  useEffect(() => {
    const prev = prevFlash.current;
    if (glowFlash && glowPower > 0 && prev &&
        (!prev.flash || Math.abs(prev.power - glowPower) > 0.001))
      pop.current = 1;
    prevFlash.current = { flash: glowFlash, power: glowPower };
  }, [glowFlash, glowPower]);
  const glowRef = useRef(glow);
  glowRef.current = glow;
  useEffect(() => {
    if (!glow) return;
    for (const m of glowMats) {
      m.emissive.set(glow.color);
      m.emissiveIntensity = glow.intensity;
    }
  }, [glowMats, glow?.color, glow?.intensity, glow]);
  useFrame((_, dt) => {
    if (!glowRef.current || glowMats.length === 0) return;
    if (pop.current > 0.001) pop.current *= Math.exp(-dt * 7.5);
    else if (pop.current !== 0) pop.current = 0;
    const v = glowRef.current.intensity * (1 + pop.current * 6);
    for (const m of glowMats) m.emissiveIntensity = v;
  });
  if (!clone) return <>{failed ? (fallback ?? null) : (fallback ?? null)}</>;
  return (
    <group position={position} rotation={rotation} scale={scale}>
      <primitive object={clone} />
    </group>
  );
});

/* ---------------- user-imported local models ----------------
   The user's own downloaded models live in this browser's IndexedDB
   (never uploaded — see localModels.ts); App hands this component
   blob URLs for the model + any side files (.mtl/.bin/textures).
   The model is centred on the item's footprint, grounded at y=0 and
   fitted to the item's width × height × depth in feet, so Plan
   footprint, gizmo scale and inspector numbers always match what
   renders. Animation: the clip picked in the inspector plays, else
   an "idle" clip if the export has one, else the first clip. */
interface ImportedSource { scene: THREE.Group; animations: THREE.AnimationClip[] }
const importedCache = new Map<string, Promise<ImportedSource | null>>();
function managerForFiles(files?: Record<string, string>): THREE.LoadingManager {
  const manager = new THREE.LoadingManager();
  if (files) manager.setURLModifier((url) => {
    const base = decodeURIComponent(url.split(/[?#]/)[0] ?? url)
      .split(/[\\/]/).pop()?.toLowerCase() ?? "";
    return files[base] ?? url;
  });
  return manager;
}
function loadImported(url: string, format: string,
  files?: Record<string, string>): Promise<ImportedSource | null> {
  const key = `${format}:${url}`;
  let pending = importedCache.get(key);
  if (!pending) {
    pending = (async (): Promise<ImportedSource | null> => {
      try {
        const manager = managerForFiles(files);
        if (format === "fbx") {
          const buf = await (await fetch(url)).arrayBuffer();
          const group = new FBXLoader(manager).parse(buf, "") as THREE.Group;
          const animations = (group as unknown as { animations?: THREE.AnimationClip[] }).animations ?? [];
          return { scene: group, animations };
        }
        if (format === "obj") {
          const loader = new OBJLoader(manager);
          const mtlUrl = files && Object.entries(files)
            .find(([name]) => name.endsWith(".mtl"))?.[1];
          if (mtlUrl) {
            const materials = new MTLLoader(manager)
              .parse(await (await fetch(mtlUrl)).text(), "");
            materials.preload();
            loader.setMaterials(materials);
          }
          const text = await (await fetch(url)).text();
          return { scene: loader.parse(text) as THREE.Group, animations: [] };
        }
        const gltf = await new GLTFLoader(manager).loadAsync(url);
        return { scene: gltf.scene as THREE.Group, animations: gltf.animations };
      } catch { return null; }
    })();
    importedCache.set(key, pending);
  }
  return pending;
}
export const ImportedModel = memo(function ImportedModel({ it }: { it: Item3D }) {
  const url = it.modelUrl ?? "";
  const format = it.modelFormat ?? "glb";
  const [source, setSource] = useState<ImportedSource | null>(null);
  const [failed, setFailed] = useState(false);
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    let live = true;
    setSource(null); setFailed(false);
    if (!url) { setFailed(true); return; }
    loadImported(url, format, it.modelFiles).then((g) => {
      if (!live) return;
      if (g) setSource(g); else setFailed(true);
    });
    return () => { live = false; };
    // modelFiles identity changes only when the local library reloads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, format]);
  const rig = useMemo(() => {
    if (!source) return null;
    const root = cloneSkinned(source.scene) as THREE.Group;
    root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const cloned = mats.map((m) => m.clone());
        o.material = Array.isArray(o.material) ? cloned : cloned[0]!;
        o.castShadow = true; o.receiveShadow = true;
      }
    });
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const mixer = source.animations.length ? new THREE.AnimationMixer(root) : null;
    return { root, size, center, minY: box.min.y, mixer };
  }, [source]);
  /* Clip selection: inspector pick → idle-like clip → first clip. */
  useEffect(() => {
    if (!rig?.mixer || !source) return;
    const clips = source.animations;
    const clip = clips.find((c) => c.name === it.modelClip)
      ?? clips.find((c) => /idle/i.test(c.name)) ?? clips[0];
    rig.mixer.stopAllAction();
    if (clip) rig.mixer.clipAction(clip).reset().play();
  }, [rig, source, it.modelClip]);
  useEffect(() => () => {
    if (!rig) return;
    rig.mixer?.stopAllAction();
    rig.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose());
      }
    });
  }, [rig]);
  /* Shadow maps are cached — a model that finishes loading after the
     set rendered must ask for one shadow re-render. */
  useEffect(() => { if (rig) gl.shadowMap.needsUpdate = true; }, [rig, gl]);
  const reduced = useMemo(() =>
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  useFrame((_, dt) => {
    if (rig?.mixer && !reduced) rig.mixer.update(Math.min(dt, 0.05));
  });
  const W = Math.max(0.1, it.w), H = Math.max(0.1, it.heightFt), D = Math.max(0.1, it.h);
  if (!rig) {
    /* Loading / not-on-this-device placeholder: footprint box so the
       blocking still reads honestly instead of vanishing. */
    return (
      <mesh position={[0, H / 2, 0]}>
        <boxGeometry args={[W, H, D]} />
        <meshStandardMaterial color={it.color} transparent
          opacity={failed ? 0.4 : 0.55} roughness={0.9} />
      </mesh>
    );
  }
  const sx = W / Math.max(0.0001, rig.size.x);
  const sy = H / Math.max(0.0001, rig.size.y);
  const sz = D / Math.max(0.0001, rig.size.z);
  return (
    <group scale={[sx, sy, sz]}>
      <group position={[-rig.center.x, -rig.minY, -rig.center.z]}>
        <primitive object={rig.root} />
      </group>
    </group>
  );
});

/* Modifier → real model mapping. refHeightM is the model-space height of
   the emitting head, so scaling puts the head exactly at the editor's
   stand height (scene units are feet, models are metres). */
interface LightGlbSpec {
  model: GlbKey; refHeightM: number; headNode?: string;
  headScale?: Vec3; offsetXM?: number; glow: boolean;
}
function lightGlbSpec(kind: FixtureKind): LightGlbSpec | null {
  switch (kind) {
    case "softbox": return { model: "softbox", refHeightM: 1.77, headNode: "Softbox", glow: true };
    case "octabox": return { model: "softbox", refHeightM: 1.77, headNode: "Softbox", headScale: [1.24, 0.8, 1], glow: true };
    case "stripbox": return { model: "softbox", refHeightM: 1.77, headNode: "Softbox", headScale: [0.48, 1.3, 1], glow: true };
    case "fresnel":
    case "grid": return { model: "fresnel", refHeightM: 1.66, headNode: "Lamp_Head", glow: true };
    case "panel": return { model: "ledPanel", refHeightM: 1.78, headNode: "Panel", glow: true };
    case "ring":
    case "beauty": return { model: "ringLight", refHeightM: 1.7, glow: true };
    case "bounce": return { model: "reflector", refHeightM: 1.475, headNode: "Reflector", headScale: [1.4, 1.4, 1], glow: false };
    case "reflector": return { model: "reflector", refHeightM: 1.475, headNode: "Reflector", glow: false };
    case "flag":
    case "negative": return { model: "cStandFlag", refHeightM: 1.65, offsetXM: -0.95, glow: false };
    default: return null; /* umbrella, snoot, tube, practical, bare, diffusion: procedural */
  }
}
export const StudioLightModel = memo(function StudioLightModel({ it, fx, detail, height }: {
  it: Item3D; fx?: LightFx3D; detail: DetailTier; height: number;
}) {
  const kind = fixtureKind(it);
  const spec = lightGlbSpec(kind);
  const fallback = <ProceduralLightModel it={it} fx={fx} detail={detail} height={height} />;
  if (!spec) return fallback;
  const scale = height / spec.refHeightM;
  const power = !fx || fx.off || fx.negative ? 0
    : Math.min(1, Math.max(0, fx.power01 ?? Math.min(1, fx.lux1mEff / 9000)));
  const intensity = power <= 0 ? 0 : 0.4 + 3.4 * Math.pow(power, 0.5);
  return (
    <GlbModel model={spec.model} scale={scale}
      position={[(spec.offsetXM ?? 0) * scale, 0, 0]}
      headNode={spec.headNode} headPitch={0.16} headScale={spec.headScale}
      barnBeamDeg={spec.model === "fresnel" ? (fx?.beamDeg ?? 40) : undefined}
      glow={spec.glow ? {
        color: fx && !fx.negative ? fx.color : "#3a342c",
        intensity, flash: !!fx?.flash, power,
      } : undefined}
      fallback={fallback} />
  );
});

export const StudioCameraModel = memo(function StudioCameraModel({ it, detail, selected, height }: {
  it: Item3D; detail: DetailTier; selected: boolean; height: number;
}) {
  const label = it.label.toLowerCase();
  const fallback = <ProceduralCameraModel it={it} detail={detail} selected={selected} height={height} />;
  if (label.includes("gimbal") || label.includes("ronin")) {
    return (
      <GlbModel model="gimbal" scale={5}
        position={[0, Math.max(0.4, height - 1.55), 0]} fallback={fallback} />
    );
  }
  return fallback;
});

export const StudioMicModel = memo(function StudioMicModel({ it, detail }: {
  it: Item3D; detail: DetailTier;
}) {
  const label = it.label.toLowerCase();
  const fallback = <ProceduralMicModel it={it} detail={detail} />;
  if (label.includes("boom") || label.includes("416")) {
    const scale = Math.max(0.8, it.heightFt || 7.5) / 2.508;
    return (
      <GlbModel model="boomMic" scale={scale}
        position={[0, 0, -0.51 * scale]} fallback={fallback} />
    );
  }
  return fallback;
});

export const StudioGripModel = memo(function StudioGripModel({ it, detail, phase = 0 }: {
  it: Item3D; detail: DetailTier; phase?: number;
}) {
  const label = it.label.toLowerCase();
  const fallback = <ProceduralGripModel it={it} detail={detail} />;
  if (label.includes("dolly")) {
    const scale = Math.max(4, it.h || 12) / 3.1;
    return (
      <GlbModel model="dolly" scale={scale}
        nodeMotion={{ node: "Dolly", z: Math.sin(phase * Math.PI * 2) * 0.72 }}
        fallback={fallback} />
    );
  }
  if (label.includes("crane") || label.includes("jib")) {
    return (
      <GlbModel model="jib" scale={3.35} position={[0, 0, -1.1]}
        nodeMotion={{ node: "Jib_Arm", rotX: Math.sin(phase * Math.PI * 2) * 0.13 }}
        fallback={fallback} />
    );
  }
  if (label.includes("c-stand") || label.includes("flag")) {
    return <GlbModel model="cStandFlag" scale={2.95} fallback={fallback} />;
  }
  return fallback;
});

/** Teleprompter / clapperboard props (real GLB, procedural fallback). */
export const StudioPropModel = memo(function StudioPropModel({ it, detail }: {
  it: Item3D; detail: DetailTier;
}) {
  const label = it.label.toLowerCase();
  if (label.includes("teleprompter") || label.includes("prompter")) {
    const fb = (
      <group>
        <DetailedStand height={4.6} detail={detail} />
        <mesh position={[0, 5.1, 0]} rotation={[-0.5, 0, 0]} material={MODEL_MATERIALS.glass}>
          <boxGeometry args={[2.2, 1.5, 0.06]} />
        </mesh>
        <mesh position={[0, 4.35, -0.35]} material={MODEL_MATERIALS.satin}>
          <boxGeometry args={[2.0, 0.5, 1.1]} />
        </mesh>
      </group>
    );
    return <GlbModel model="teleprompter" scale={3.28084} fallback={fb} />;
  }
  if (label.includes("clapper") || label.includes("slate")) {
    const fb = (
      <group position={[0, 0.75, 0]} rotation={[-0.25, 0, 0]}>
        <mesh material={MODEL_MATERIALS.satin}>
          <boxGeometry args={[1.15, 0.95, 0.06]} />
        </mesh>
        <mesh position={[0, 0.58, 0]} rotation={[0, 0, 0.14]} material={MODEL_MATERIALS.woodDark}>
          <boxGeometry args={[1.15, 0.18, 0.07]} />
        </mesh>
      </group>
    );
    return (
      <GlbModel model="clapperboard" scale={3.28084}
        nodeMotion={{ node: "Clapper_Stick", rotZ: -0.12 }} fallback={fb} />
    );
  }
  void detail;
  return null;
});

/* ---------------- studio stage dressing ----------------
   Seamless cyclorama (curved wall-to-floor sweep), paper roll on stands,
   stool, apple boxes with a clapperboard, negative-fill flags, diffusion
   frame and an overhead lighting rail — the professional studio-setup
   look, placed at the edges so it never fights the user's blocking. */
function cycloramaGeometry(width: number, wallZ: number, topY: number, floorZ: number) {
  const r = 3.1;
  const profile: [number, number][] = [[wallZ, topY], [wallZ, r]];
  const steps = 10;
  for (let i = 1; i < steps; i++) {
    const a = Math.PI + (i / steps) * (Math.PI / 2);
    profile.push([wallZ + r + r * Math.cos(a), r + r * Math.sin(a)]);
  }
  profile.push([wallZ + r, 0.03], [floorZ, 0.03]);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  profile.forEach(([z, y], i) => {
    positions.push(-width / 2, y, z, width / 2, y, z);
    uvs.push(0, i / (profile.length - 1), 1, i / (profile.length - 1));
    if (i > 0) {
      const a = (i - 1) * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
export const StudioDressing = memo(function StudioDressing({ scene, detail }: {
  scene: Scene3D; detail: DetailTier;
}) {
  const L = scene.roomL, W = scene.roomW, H = scene.roomH;
  const wallZ = -W / 2 + 1.05;
  const cycWidth = L * 0.72;
  const cycGeo = useMemo(
    () => cycloramaGeometry(cycWidth, wallZ, H * 0.94, W * 0.18),
    [cycWidth, wallZ, H, W]);
  useEffect(() => () => cycGeo.dispose(), [cycGeo]);
  const parts = useBuiltParts(() => {
    const b = new PartBuilder();
    const fast = detail === "fast";
    /* paper roll + support stands */
    const rollY = H * 0.94 + 0.3;
    b.cyl(0.34, 0.34, cycWidth, "paper", [0, rollY, wallZ + 0.28], [0, 0, Math.PI / 2], 20);
    b.cyl(0.09, 0.09, cycWidth + 1.1, "chrome", [0, rollY, wallZ + 0.28], [0, 0, Math.PI / 2], 10);
    for (const sx of [-1, 1]) {
      const x = sx * (cycWidth / 2 + 0.45);
      b.cyl(0.075, 0.075, rollY, "blackMetal", [x, rollY / 2, wallZ + 0.28], [0, 0, 0], 10);
      for (const a of [0.4, 2.5, 4.6])
        b.rod([x, 1.05, wallZ + 0.28],
              [x + Math.cos(a) * 1.2, 0.06, wallZ + 0.28 + Math.sin(a) * 1.2],
              0.045, "blackMetal");
      if (detail === "high")
        b.sphere(0.38, "sandbag", [x + sx * 0.55, 0.27, wallZ + 0.85], [1.15, 0.6, 0.8], 12);
    }
    /* stool, stage-left of the sweep */
    const stoolX = -L * 0.3, stoolZ = -W * 0.2;
    b.cyl(0.85, 0.85, 0.18, "woodDark", [stoolX, 2.45, stoolZ], [0, 0, 0], 20);
    b.cyl(0.09, 0.09, 2.3, "chrome", [stoolX, 1.25, stoolZ], [0, 0, 0], 10);
    for (const a of [0.3, 2.4, 4.5])
      b.rod([stoolX, 0.85, stoolZ],
            [stoolX + Math.cos(a) * 1.05, 0.06, stoolZ + Math.sin(a) * 1.05],
            0.05, "blackMetal");
    /* apple boxes, stage-right (clapperboard rests on top, below) */
    const boxX = L * 0.34, boxZ = -W * 0.24;
    b.box([1.9, 1.05, 1.4], "wood", [boxX, 0.53, boxZ], [0, 0.18, 0]);
    b.box([1.94, 0.14, 1.44], "woodDark", [boxX, 1.02, boxZ], [0, 0.18, 0]);
    b.box([0.95, 0.22, 0.06], "negative", [boxX - 0.12, 0.55, boxZ + 0.72], [0, 0.18, 0]);
    if (!fast) {
      b.box([1.6, 0.9, 1.2], "wood", [boxX + 0.22, 1.52, boxZ + 0.08], [0, -0.22, 0]);
      b.box([0.8, 0.2, 0.06], "negative", [boxX + 0.1, 1.52, boxZ + 0.7], [0, -0.22, 0]);
    }
    /* negative-fill flags at both edges */
    for (const sx of [-1, 1]) {
      const x = sx * L * 0.42, z = W * 0.02;
      b.cyl(0.07, 0.07, 6.2, "blackMetal", [x, 3.1, z], [0, 0, 0], 10);
      for (const a of [0.6, 2.7, 4.8])
        b.rod([x, 1.0, z], [x + Math.cos(a) * 1.25, 0.06, z + Math.sin(a) * 1.25],
              0.045, "blackMetal");
      b.rod([x, 6.1, z], [x - sx * 1.5, 6.45, z + 0.3], 0.05, "chrome");
      b.plane(2.6, 3.4, "negative", [x - sx * 1.65, 5.15, z + 0.35], [0, sx * 0.35, 0]);
      b.plane(2.6, 3.4, "bounce", [x - sx * 1.68, 5.15, z + 0.32], [0, sx * 0.35, 0]);
      if (detail === "high")
        b.sphere(0.4, "sandbag", [x + sx * 0.6, 0.28, z + 0.6], [1.15, 0.6, 0.8], 12);
    }
    /* diffusion frame, front-right */
    if (!fast) {
      const x = L * 0.38, z = W * 0.3;
      b.cyl(0.07, 0.07, 5.6, "blackMetal", [x, 2.8, z], [0, 0, 0], 10);
      for (const a of [0.5, 2.6, 4.7])
        b.rod([x, 0.95, z], [x + Math.cos(a) * 1.15, 0.06, z + Math.sin(a) * 1.15],
              0.045, "blackMetal");
      b.plane(3.4, 3.4, "diffusion", [x - 0.4, 4.6, z - 0.5], [0, -0.5, 0]);
      const c = Math.cos(-0.5), s = Math.sin(-0.5);
      const corner = (dx: number, dy: number): Vec3 =>
        [x - 0.4 + dx * c, 4.6 + dy, z - 0.5 - dx * s];
      b.rod(corner(-1.7, -1.7), corner(1.7, -1.7), 0.05, "chrome", 6);
      b.rod(corner(-1.7, 1.7), corner(1.7, 1.7), 0.05, "chrome", 6);
      b.rod(corner(-1.7, -1.7), corner(-1.7, 1.7), 0.05, "chrome", 6);
      b.rod(corner(1.7, -1.7), corner(1.7, 1.7), 0.05, "chrome", 6);
    }
    /* overhead lighting rail with three small spot heads */
    if (!fast && H >= 8) {
      const railY = H - 0.55, railZ = -W * 0.16;
      for (const dz of [-0.55, 0.55])
        b.rod([-L * 0.36, railY, railZ + dz], [L * 0.36, railY, railZ + dz], 0.055, "blackMetal");
      for (const fx of [-0.28, 0, 0.28]) {
        const x = L * fx;
        b.rod([x, railY, railZ - 0.55], [x, railY, railZ + 0.55], 0.045, "blackMetal");
        b.rod([x, railY, railZ], [x, railY - 0.55, railZ + 0.15], 0.045, "blackMetal");
        b.cyl(0.3, 0.38, 0.75, "satin", [x, railY - 0.85, railZ + 0.28], [0.65, 0, 0], 16);
        b.circle(0.26, "warmGlow", [x, railY - 1.12, railZ + 0.52], 16);
      }
      for (const sx of [-1, 1])
        b.rod([sx * L * 0.36, railY, railZ], [sx * L * 0.36, H, railZ], 0.04, "blackMetal");
    }
    return b.build();
  }, [L, W, H, cycWidth, wallZ, detail]);
  return (
    <group>
      <mesh geometry={cycGeo} material={MODEL_MATERIALS.paper} receiveShadow />
      <BuiltMeshes parts={parts} />
      {/* clapperboard resting on the apple boxes */}
      <GlbModel model="clapperboard" scale={3.1}
        position={[L * 0.34 + 0.1, detail === "fast" ? 1.12 : 2.02, -W * 0.24 + 0.15]}
        rotation={[-0.12, 0.55, 0]}
        nodeMotion={{ node: "Clapper_Stick", rotZ: -0.1 }}
        fallback={null} />
    </group>
  );
});

/* ---------------- rigged people (vinish.dev, CC BY 4.0) ----------------
   Man / woman variants with Idle (breathing), Walk and Run clips on a
   17-bone rig. Standing/walking/dancing use the clips; seated and
   talking/pair are procedural bone overrides applied after the mixer
   (the pack has no sit/talk clip — stated in Help). Skin, hair and the
   main garment are tinted from the editor's model-look colours. */
export type PersonVariant = "man" | "woman" | "man2" | "woman2";
const PEOPLE: Record<PersonVariant, { url: string; heightM: number }> = {
  man: { url: peopleManHoodieUrl, heightM: 1.8 },
  woman: { url: peopleWomanDenimUrl, heightM: 1.69 },
  man2: { url: peopleManFlannelUrl, heightM: 1.83 },
  woman2: { url: peopleWomanSweaterUrl, heightM: 1.67 },
};
interface PersonSource { scene: THREE.Group; animations: THREE.AnimationClip[] }
const personCache = new Map<string, Promise<PersonSource | null>>();
function loadPerson(url: string): Promise<PersonSource | null> {
  let pending = personCache.get(url);
  if (!pending) {
    pending = new GLTFLoader().loadAsync(url)
      .then((g) => ({ scene: g.scene as THREE.Group, animations: g.animations }))
      .catch(() => null);
    personCache.set(url, pending);
  }
  return pending;
}
/** Colour as a texture tint: hue kept, brightest channel normalised so
    the baked cloth/face texture is recoloured, not just darkened. */
function tintOf(hex: string, lift = 0.18): THREE.Color {
  const c = new THREE.Color(hex);
  const m = Math.max(c.r, c.g, c.b, 0.001);
  c.multiplyScalar(1 / m).lerp(new THREE.Color("#ffffff"), lift);
  return c;
}
const GARMENT_RE = /^(Hoodie|Jacket|Flannel|Sweater)_/;
export const StudioPersonModel = memo(function StudioPersonModel(props: {
  variant: PersonVariant; heightFt: number; pose?: string; walking: boolean;
  skinTone?: string; hairColor?: string; outfitColor?: string;
  phaseOffset?: number; fallback?: ReactNode;
}) {
  const { variant, heightFt, pose, walking, skinTone, hairColor,
    outfitColor, phaseOffset = 0, fallback } = props;
  const spec = PEOPLE[variant];
  const [source, setSource] = useState<PersonSource | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadPerson(spec.url).then((g) => {
      if (!live) return;
      if (g) setSource(g); else setFailed(true);
    });
    return () => { live = false; };
  }, [spec.url]);
  const rig = useMemo(() => {
    if (!source) return null;
    const root = cloneSkinned(source.scene) as THREE.Group;
    const bones = new Map<string, THREE.Object3D>();
    const baseQuat = new Map<string, THREE.Quaternion>();
    const basePos = new Map<string, THREE.Vector3>();
    root.traverse((o) => {
      if (o.name) {
        bones.set(o.name, o);
        baseQuat.set(o.name, o.quaternion.clone());
        basePos.set(o.name, o.position.clone());
      }
      if (o instanceof THREE.Mesh) {
        o.castShadow = true; o.receiveShadow = true;
        o.frustumCulled = false; /* skinned bounds move with the pose */
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const cloned = mats.map((m) => {
          const c = m.clone() as THREE.MeshStandardMaterial;
          if (c.name.startsWith("Skin_") && skinTone) c.color.set(skinTone);
          else if (c.name.startsWith("Face_") && skinTone) c.color.copy(tintOf(skinTone, 0.3));
          else if (c.name.startsWith("Hair_") && hairColor) c.color.copy(tintOf(hairColor, 0.05));
          else if (GARMENT_RE.test(c.name) && outfitColor) c.color.copy(tintOf(outfitColor, 0.12));
          return c;
        });
        o.material = Array.isArray(o.material) ? cloned : cloned[0]!;
      }
    });
    const mixer = new THREE.AnimationMixer(root);
    const actions = new Map<string, THREE.AnimationAction>();
    for (const clip of source.animations) {
      const a = mixer.clipAction(clip);
      a.enabled = true;
      actions.set(clip.name, a);
    }
    return { root, bones, baseQuat, basePos, mixer, actions };
    // Tint colours are part of the clone; a colour change re-clones.
  }, [source, skinTone, hairColor, outfitColor]);
  useEffect(() => () => {
    if (!rig) return;
    rig.mixer.stopAllAction();
    rig.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose());
      }
    });
  }, [rig]);
  const clipName = walking || pose === "walking" ? "Walk"
    : pose === "dancing" ? "Run" : "Idle";
  const currentClip = useRef<string | null>(null);
  useEffect(() => {
    if (!rig) return;
    const next = rig.actions.get(clipName) ?? rig.actions.get("Idle");
    if (!next) return;
    const prev = currentClip.current ? rig.actions.get(currentClip.current) : null;
    next.reset();
    next.time = phaseOffset * (next.getClip().duration || 1);
    next.timeScale = pose === "dancing" ? 0.85 : 1;
    next.play();
    if (prev && prev !== next) prev.crossFadeTo(next, 0.35, false);
    currentClip.current = clipName;
  }, [rig, clipName, pose, phaseOffset]);
  const reduced = useMemo(() =>
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  useFrame((state, dt) => {
    if (!rig) return;
    rig.mixer.update(reduced ? 0 : Math.min(dt, 0.05));
    const t = state.clock.elapsedTime + phaseOffset * 7;
    const setBone = (name: string, ex: number, ey = 0, ez = 0) => {
      const bone = rig.bones.get(name);
      const base = rig.baseQuat.get(name);
      if (!bone || !base) return;
      bone.quaternion.copy(base)
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(ex, ey, ez)));
    };
    const seated = pose === "seated";
    if (clipName === "Idle") {
      /* Legs are not keyed by Idle, so seat/reset them procedurally. */
      setBone("UpperLeg_L", seated ? -1.38 : 0);
      setBone("UpperLeg_R", seated ? -1.38 : 0);
      setBone("LowerLeg_L", seated ? 1.32 : 0);
      setBone("LowerLeg_R", seated ? 1.32 : 0);
      setBone("Foot_L", seated ? 0.06 : 0);
      setBone("Foot_R", seated ? 0.06 : 0);
      const hips = rig.bones.get("Hips");
      const hipsBase = rig.basePos.get("Hips");
      if (hips && hipsBase)
        hips.position.y = hipsBase.y - (seated ? 0.44 : 0);
    }
    if ((pose === "talking" || pose === "pair") && clipName === "Idle") {
      /* Dialogue gesture: forearm talks, head nods toward the partner. */
      setBone("UpperArm_R", -0.5 + Math.sin(t * 2.1) * 0.16, 0, -0.3);
      setBone("LowerArm_R", -0.75 + Math.sin(t * 3.3) * 0.3, 0, 0);
      setBone("Head", Math.sin(t * 1.8) * 0.07, Math.sin(t * 0.9) * 0.14, 0);
    }
  });
  if (!rig) return <>{fallback ?? null}</>;
  void failed;
  const scale = Math.max(0.6, heightFt) / spec.heightM;
  const reclining = pose === "reclining";
  return (
    <group
      position={reclining ? [0, heightFt * 0.09, heightFt * 0.42] : [0, 0, 0]}
      rotation={reclining ? [-Math.PI / 2 + 0.22, 0, 0] : [0, 0, 0]}
      scale={scale}>
      <primitive object={rig.root} />
    </group>
  );
});
