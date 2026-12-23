/* Imported 3D models: parse + measure a user's own file before it is
   stored locally (IndexedDB — see localModels.ts; nothing uploads).
   Loaded lazily (dynamic import from App) so the homepage and Plan
   view never pay for Three.js. Supported: GLB / glTF (Blender's
   File → Export → glTF 2.0 — textures, rig and animation packed),
   FBX, and OBJ with its .mtl + texture files selected together.
   A raw .blend / .rar / .zip cannot run in a browser, so those are
   rejected with the exact steps instead of a dead end. */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";

export type ImportFormat = "glb" | "gltf" | "fbx" | "obj";
/* Local storage can hold big character packs, but parsing much past
   this in a phone browser risks a frozen tab — hard stop with the
   decimate/export guidance instead. Over WARN_BYTES still imports,
   with a performance warning. */
export const MAX_MODEL_BYTES = 100 * 1024 * 1024;
export const WARN_MODEL_BYTES = 50 * 1024 * 1024;
const FT_PER_M = 3.28084;

export interface ParsedModel {
  format: ImportFormat;
  /** Real-world size in feet (glTF metres converted; FBX/OBJ units
      sanity-checked — a >30-unit model is read as centimetres). */
  widthFt: number; depthFt: number; heightFt: number;
  triangles: number;
  animations: number;
  clipNames: string[];
  /** True when the unit guess had to be corrected (cm → m). */
  assumedCm: boolean;
}

export function formatOf(fileName: string): ImportFormat | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return ext === "glb" || ext === "gltf" || ext === "fbx" || ext === "obj"
    ? ext : null;
}

/** Side files that travel with a model: .mtl, .bin and textures. */
export function isSideFile(fileName: string): boolean {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return ["mtl", "bin", "png", "jpg", "jpeg", "webp", "gif", "bmp", "tga"].includes(ext);
}

/** Friendly, specific rejection for formats we cannot run. */
export function unsupportedMessage(fileName: string): string {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "blend")
    return "A raw .blend file cannot run in a browser. Open it in Blender, then File → Export → glTF 2.0 (.glb) and import that .glb here — textures, rig and animation travel with it.";
  if (ext === "zip" || ext === "rar" || ext === "7z")
    return `“${fileName}” is an archive — extract it first, then import the model inside (.glb best; .fbx / .obj + .mtl + textures also work). If the archive only has a .blend, open that in Blender and export File → Export → glTF 2.0 (.glb).`;
  if (ext === "stl" || ext === "ply" || ext === "dae" || ext === "3ds" || ext === "max" || ext === "ma" || ext === "mb")
    return `.${ext} is not supported here. Open it in Blender and export File → Export → glTF 2.0 (.glb), then import the .glb.`;
  return "That file type is not a 3D model StudioSim can import. Use a Blender export: .glb (best), .gltf, .fbx or .obj (+ .mtl + textures).";
}

function measure(root: THREE.Object3D): { size: THREE.Vector3; triangles: number } {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  let triangles = 0;
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const geo = o.geometry as THREE.BufferGeometry;
      const count = geo.index ? geo.index.count : geo.attributes.position?.count ?? 0;
      triangles += Math.floor(count / 3);
    }
  });
  return { size, triangles };
}

/** Blob URLs for side files, keyed by lowercase basename, so loaders
    can resolve external .bin / texture / .mtl references locally. */
export function sideFileUrls(files: { name: string; blob: Blob }[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const f of files) map.set(f.name.split(/[\\/]/).pop()!.toLowerCase(), URL.createObjectURL(f.blob));
  return map;
}

export function managerFor(urls: Map<string, string>): THREE.LoadingManager {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const base = decodeURIComponent(url.split(/[?#]/)[0] ?? url)
      .split(/[\\/]/).pop()?.toLowerCase() ?? "";
    return urls.get(base) ?? url;
  });
  return manager;
}

/** Parse + measure. `sideFiles` are the .mtl/.bin/textures selected
    alongside the model. Throws an Error with a user-readable message. */
export async function parseModelFile(file: File, sideFiles: File[] = []): Promise<ParsedModel> {
  const format = formatOf(file.name);
  if (!format) throw new Error(unsupportedMessage(file.name));
  const totalBytes = file.size + sideFiles.reduce((s, f) => s + f.size, 0);
  if (totalBytes > MAX_MODEL_BYTES)
    throw new Error(`“${file.name}” is ${(totalBytes / 1024 / 1024).toFixed(0)} MB — over the 100 MB local-import limit, and it would make the 3D view crawl. In Blender, decimate heavy meshes (Decimate modifier, aim under ~500k triangles), shrink textures to 1k–2k, then export glTF 2.0 (.glb) with Draco compression and try again.`);
  if (file.size < 100)
    throw new Error(`“${file.name}” is too small to be a real model — the download or export may have failed.`);

  const urls = sideFileUrls(sideFiles.map((f) => ({ name: f.name, blob: f })));
  let root: THREE.Object3D;
  let clipNames: string[] = [];
  try {
    if (format === "glb" || format === "gltf") {
      const buf = await file.arrayBuffer();
      const gltf = await new GLTFLoader(managerFor(urls)).parseAsync(buf, "");
      root = gltf.scene;
      clipNames = gltf.animations.map((a, i) => a.name || `Clip ${i + 1}`);
    } else if (format === "fbx") {
      const buf = await file.arrayBuffer();
      const group = new FBXLoader(managerFor(urls)).parse(buf, "");
      root = group;
      const clips = (group as unknown as { animations?: THREE.AnimationClip[] }).animations ?? [];
      clipNames = clips.map((a, i) => a.name || `Clip ${i + 1}`);
    } else {
      const loader = new OBJLoader(managerFor(urls));
      const mtlFile = sideFiles.find((f) => f.name.toLowerCase().endsWith(".mtl"));
      if (mtlFile) {
        const materials = new MTLLoader(managerFor(urls)).parse(await mtlFile.text(), "");
        materials.preload();
        loader.setMaterials(materials);
      }
      root = loader.parse(await file.text());
    }
  } catch {
    throw new Error(format === "gltf"
      ? `“${file.name}” could not be read — a .gltf often points at separate .bin/texture files. Select those files together with it, or re-export from Blender as a single packed .glb.`
      : format === "obj"
        ? `“${file.name}” could not be read as an .obj model. Select the .obj together with its .mtl and texture files, or re-export from Blender as glTF 2.0 (.glb).`
        : `“${file.name}” could not be read as a .${format} model — it may be corrupt or use an unsupported feature. Re-export from Blender as glTF 2.0 (.glb) and try again.`);
  } finally {
    urls.forEach((u) => URL.revokeObjectURL(u));
  }

  const { size, triangles } = measure(root);
  if (![size.x, size.y, size.z].every(Number.isFinite) || Math.max(size.x, size.y, size.z) <= 0)
    throw new Error(`“${file.name}” has no visible geometry — check the export included the meshes (not just an armature or empty).`);
  if (triangles > 2_000_000)
    throw new Error(`“${file.name}” has ${(triangles / 1e6).toFixed(1)}M triangles — that will make the 3D view crawl, especially on a phone. Decimate it in Blender (Decimate modifier, aim under ~500k) and import again.`);

  /* glTF is metres by spec. FBX/OBJ units vary (Blender FBX is often
     centimetres): a model taller than 30 units is read as cm. */
  let metres = { x: size.x, y: size.y, z: size.z };
  let assumedCm = false;
  if (format !== "glb" && format !== "gltf" && Math.max(size.x, size.y, size.z) > 30) {
    metres = { x: size.x / 100, y: size.y / 100, z: size.z / 100 };
    assumedCm = true;
  }
  const ft = (m: number) => Math.max(0.05, Math.round(m * FT_PER_M * 100) / 100);
  return {
    format,
    widthFt: ft(metres.x), heightFt: ft(metres.y), depthFt: ft(metres.z),
    triangles, animations: clipNames.length, clipNames, assumedCm,
  };
}
