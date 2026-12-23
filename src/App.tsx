import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPE, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// Local/GitHub build: hosted SDK field metadata + safe-area scrim are no-ops;
// all data (incl. local-prototype auth) is in localStorage — see src/api.ts.
const FIELDS = { saveScene:{name:{}}, resolveShareLink:{token:{}}, addReview:{author:{},text:{}}, addUser:{name:{},email:{},password:{}}, verifyUserPassword:{email:{},password:{}}, addCatalogItem:{name:{},widthFt:{},depthFt:{}}, authLogin:{email:{},password:{}}, authRegister:{name:{},email:{},password:{}} } as any;
const SafeAreaTopScrim = (_: { backgroundColor?: string }) => null;

/* ---- Login + roles (local-prototype auth) ----
   Accounts and sessions live in this Space's database; passwords are
   salted PBKDF2 and role checks run in the server actions. Demo accounts
   are public for the class demo — production auth (bcrypt/Argon2, email
   verification, rate limiting) is future work, stated in the UI. */
type Role = "owner" | "reviewer" | "admin";
interface SessionUser { id: number; name: string; email: string; role: Role }
interface StoredSession { token: string; expires_at: string; user: SessionUser }
const ROLE_LABEL: Record<Role, string> = { owner: "Owner", reviewer: "Reviewer", admin: "Administrator" };
const DEMO_PASSWORD = "demo1234";
const DEMO_ACCOUNTS: { role: Role; name: string; email: string; blurb: string }[] = [
  { role: "owner", name: "Demo Owner", email: "owner@studiosim.demo", blurb: "Create, edit, delete, share and revoke sets · shot list, call sheet, budget, export" },
  { role: "reviewer", name: "Demo Reviewer", email: "reviewer@studiosim.demo", blurb: "View shared sets read-only · comment, approve or request changes" },
  { role: "admin", name: "Demo Administrator", email: "admin@studiosim.demo", blurb: "Manage users and roles, gear catalog — plus all Owner capabilities" },
];
/* Whitelist-validate the stored session: tampered/corrupted/expired data
   falls back to signed-out, never to a trusted role. */
function readStoredSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem("cbv-session");
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredSession>;
    const u = v.user;
    if (typeof v.token !== "string" || v.token.length < 16) return null;
    if (typeof v.expires_at !== "string" || new Date(v.expires_at).getTime() <= Date.now()) return null;
    if (!u || typeof u.id !== "number" || typeof u.name !== "string" || typeof u.email !== "string") return null;
    if (u.role !== "owner" && u.role !== "reviewer" && u.role !== "admin") return null;
    return { token: v.token, expires_at: v.expires_at, user: { id: u.id, name: u.name, email: u.email, role: u.role } };
  } catch { return null; }
}

/* CSV export hardening (both exporters share this): every field is quoted,
   embedded quotes are doubled, and a cell that a spreadsheet could read as a
   formula — starting with =, +, -, @, |, % (after leading whitespace), tab or
   carriage return — is neutralised with a leading single quote so Excel /
   Sheets show it as text instead of executing it. */
export const csvCell = (value: string): string => {
  const raw = String(value ?? "");
  const trimmed = raw.replace(/^[\s\uFEFF]+/, "");
  const safe = /^[=+\-@|%]/.test(trimmed) || /^[\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
};
const toCsv = (rows: string[][]): string =>
  rows.map((row) => row.map(csvCell).join(",")).join("\r\n");

/* ---------------- types & library ---------------- */
/** True when the viewer asked the OS for reduced motion — JS animations honour it too. */
const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
type Kind = "cast" | "camera" | "light" | "grip" | "set" | "prop" | "wall" | "road" | "mic" | "backdrop";
interface Item {
  id: string; kind: Kind; label: string; x: number; y: number; rot: number;
  w: number; h: number; color: string; focal: number; intensity: number; height: number;
  power: number; tempK: number; pattern: string; aperture: number; iso: number; shutter: number;
  price: number; rentPrice: number; ownRent: string;
  bodyId: string; lensId: string;
  bodyPrice: number; bodyRent: number; bodyOwnRent: string;
  lensPrice: number; lensRent: number; lensOwnRent: string;
  /* Model look (cast only) — optional so older saved sets still load. */
  skinTone?: string; hairStyle?: string; hairColor?: string;
  /* Real gear model (light/mic) + simulation controls. Optional for old saves. */
  gearId?: string; gain?: number; modifier?: string; lowCut?: boolean;
  outfitColor?: string; outfitStyle?: string; expression?: string; beard?: boolean;
  /* Lighting Lab (Arcross-style): gel, flash/continuous, solo/mute.
     Optional so older saved sets load unchanged. */
  gel?: string; lightMode?: "continuous" | "flash"; flashStops?: number;
  lightOff?: boolean; solo?: boolean;
  /* Cinema lighting role + motivation note (light only, optional). */
  role?: string; motivation?: string;
  /* Model pose library (cast only). "auto" = seated at furniture, else standing. */
  pose?: string;
}
interface SceneSettings {
  name: string; length: number; timeOfDay: string; houseLights: boolean;
  sunDir: number; sunHeight: number; sunIntensity: number;
  floor: string; wallColor: string; ceiling: boolean; units: "ft" | "m"; showAxis: boolean;
  roomL: number; roomW: number; roomH: number; budget: number;
  callDate: string; callLocation: string; crew: string; schedule: string;
  /* Cinematic environments extension (Next Level / Future Scope): location,
     clock time, atmosphere, frame aspect and applied look. Optional so
     older saved sets load unchanged (normalizeDoc infers the location). */
  environment?: string; todHour?: number;
  fog?: number; rain?: number; dust?: number;
  aspect?: string; lookId?: string;
  /* Pro-editor parity: ambient/studio brightness %, auto face aim and
     user-saved cinematic looks. Optional so older saves load unchanged. */
  ambient?: number; autoFaceAim?: boolean; savedLooks?: SavedLook[];
}
/** A user-saved cinematic look: full light rig + atmosphere + clock. */
interface SavedLook {
  id: string; name: string; desc: string; tint: string;
  fog: number; rain: number; dust: number;
  todHour?: number; timeOfDay?: string;
  states: LightSlotState[];
}
interface Shot { id: string; cameraId: string; name: string; notes: string; status: string }
interface Key { t: number; x: number; y: number; rot: number }
interface Doc { scene: SceneSettings; items: Item[]; shots: Shot[]; keys: Record<string, Key[]>;
  lightingSlots?: LightingSlots }
/** One light's full setup inside an A/B comparison slot. Position and aim
    are part of the setup, so A and B can be genuinely different rigs. */
interface LightSlotState {
  id: string; x: number; y: number; rot: number; height: number;
  intensity: number; tempK: number; power: number;
  gearId?: string; modifier?: string; gel?: string;
  lightMode?: "continuous" | "flash"; flashStops?: number;
  lightOff?: boolean; solo?: boolean; price: number; rentPrice: number;
  role?: string; motivation?: string;
}
interface LightingSlots {
  active: "A" | "B";
  A: LightSlotState[] | null;
  B: LightSlotState[] | null;
}
/** Snapshot every light's setup for an A/B slot. */
function captureLightStates(items: Item[]): LightSlotState[] {
  return items.filter((i) => i.kind === "light").map((i) => ({
    id: i.id, x: i.x, y: i.y, rot: i.rot, height: i.height,
    intensity: i.intensity, tempK: i.tempK, power: i.power,
    gearId: i.gearId, modifier: i.modifier, gel: i.gel,
    lightMode: i.lightMode, flashStops: i.flashStops,
    lightOff: i.lightOff, solo: i.solo, price: i.price, rentPrice: i.rentPrice,
    role: i.role, motivation: i.motivation,
  }));
}
/** Apply a slot's setups onto the current items. Lights added since the
    slot was captured keep their current setup; deleted lights stay deleted. */
function applyLightStates(items: Item[], states: LightSlotState[] | null): Item[] {
  if (!states) return items;
  const byId = new Map(states.map((st) => [st.id, st]));
  return items.map((i) => {
    const st = i.kind === "light" ? byId.get(i.id) : undefined;
    return st ? { ...i, ...st } : i;
  });
}

const KIND_COLOR: Record<Kind, string> = {
  cast: "#e0524a", camera: "#2563eb", light: "#d97706", grip: "#7d7462",
  set: "#8a765c", prop: "#9a6ad4", wall: "#3a342c", road: "#43464c", mic: "#9a6ad4", backdrop: "#4a6b8a",
};
/* ---------------- model look: skin, hair, outfit, expression ---------------- */
const SKIN_TONES = ["#f2cfae", "#eec39b", "#dfa878", "#c68863", "#a96b43", "#7d4f30", "#5d3a24"];
const HAIR_COLORS = ["#171310", "#2b1d13", "#4a2f1a", "#7a4a22", "#a97a3f", "#c9b18a", "#8a8d90", "#6e2f35"];
const OUTFIT_COLORS = ["#26303e", "#7a2e35", "#b3543f", "#c9a24b", "#5d7d4f", "#3f6b8a",
  "#7a4a6b", "#e3dcc8", "#2e3a4a", "#94424e", "#c96a2c", "#4a5d23"];
const HAIR_STYLES = [["short", "Short"], ["long", "Long"], ["bun", "Bun"], ["curly", "Curly"], ["bald", "Bald"]] as const;
const OUTFIT_STYLES = [["shirt", "Shirt"], ["blazer", "Blazer"], ["tee", "T-shirt"],
  ["sweater", "Sweater"], ["dress", "Dress"]] as const;
const EXPRESSIONS = [["neutral", "Neutral"], ["smile", "Smile"], ["serious", "Serious"]] as const;
/* Model pose library — drawn in the same editorial figure style; "auto"
   keeps the original behaviour (seated at furniture, standing otherwise). */
const POSES = [
  ["auto", "Auto", "Seated at a chair/sofa/table, standing otherwise"],
  ["standing", "Standing", "Classic standing portrait stance"],
  ["seated", "Seated", "Seated even without furniture on the plan"],
  ["reclining", "Reclining", "Lying / reclined editorial pose"],
  ["dancing", "Dancing", "Dynamic dance pose, one arm raised"],
  ["walking", "Walking", "Mid-stride walk cycle"],
  ["pair", "Pair / couple", "Arm reached toward a partner for two-shots"],
] as const;
const poseLabel = (pose?: string) => POSES.find(([v]) => v === pose)?.[1] ?? "Auto";
interface PersonLook { skin: string; hairStyle: string; hair: string; outfit: string; outfitStyle: string; expression: string; beard: boolean }
const lookHash = (s: string) => [...s].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
/* Distinct default looks so Actor A/B, host/guest and the model never match. */
const LOOK_PRESETS: PersonLook[] = [
  { skin: "#c68863", hairStyle: "short", hair: "#171310", outfit: "#3f6b8a", outfitStyle: "shirt", expression: "neutral", beard: true },
  { skin: "#eec39b", hairStyle: "long", hair: "#4a2f1a", outfit: "#7a2e35", outfitStyle: "dress", expression: "smile", beard: false },
  { skin: "#7d4f30", hairStyle: "curly", hair: "#171310", outfit: "#c9a24b", outfitStyle: "sweater", expression: "smile", beard: false },
  { skin: "#dfa878", hairStyle: "bun", hair: "#2b1d13", outfit: "#5d7d4f", outfitStyle: "tee", expression: "neutral", beard: false },
  { skin: "#a96b43", hairStyle: "bald", hair: "#2b1d13", outfit: "#26303e", outfitStyle: "blazer", expression: "serious", beard: true },
  { skin: "#f2cfae", hairStyle: "short", hair: "#7a4a22", outfit: "#b3543f", outfitStyle: "tee", expression: "smile", beard: false },
  { skin: "#5d3a24", hairStyle: "short", hair: "#171310", outfit: "#e3dcc8", outfitStyle: "shirt", expression: "neutral", beard: false },
  { skin: "#dfa878", hairStyle: "long", hair: "#171310", outfit: "#7a4a6b", outfitStyle: "dress", expression: "neutral", beard: false },
];
function defaultLook(label: string): PersonLook {
  const L = label.toLowerCase();
  if (L.includes("model")) return { skin: "#bd7f57", hairStyle: "long", hair: "#241612", outfit: "#8e3040", outfitStyle: "dress", expression: "smile", beard: false };
  if (L.includes("host") || L.includes("presenter")) return { skin: "#a96b43", hairStyle: "short", hair: "#171310", outfit: "#26303e", outfitStyle: "blazer", expression: "smile", beard: true };
  if (L.includes("guest")) return { skin: "#7d4f30", hairStyle: "curly", hair: "#171310", outfit: "#c9a24b", outfitStyle: "sweater", expression: "smile", beard: false };
  if (L.includes("actor a") || L.endsWith(" a")) return LOOK_PRESETS[0]!;
  if (L.includes("actor b") || L.endsWith(" b")) return LOOK_PRESETS[1]!;
  if (L.includes("child")) return { skin: "#eec39b", hairStyle: "short", hair: "#2b1d13", outfit: "#c96a2c", outfitStyle: "tee", expression: "smile", beard: false };
  if (L.includes("stand-in")) return { skin: "#dfa878", hairStyle: "short", hair: "#4a2f1a", outfit: "#8d929c", outfitStyle: "tee", expression: "neutral", beard: false };
  return LOOK_PRESETS[lookHash(label) % LOOK_PRESETS.length]!;
}
function personLook(it: Item): PersonLook {
  const d = defaultLook(it.label);
  return {
    skin: it.skinTone || d.skin,
    hairStyle: it.hairStyle || d.hairStyle,
    hair: it.hairColor || d.hair,
    outfit: it.outfitColor || (it.color && it.color !== KIND_COLOR.cast ? it.color : d.outfit),
    outfitStyle: it.outfitStyle || d.outfitStyle,
    expression: it.expression || d.expression,
    beard: it.beard ?? d.beard,
  };
}

/* ---------------- icons (stroke set, currentColor) ---------------- */
const ICON_PATHS: Record<string, ReactNode> = {
  templates: <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M3 9h18M9 21V9" /></>,
  folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></>,
  film: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" /></>,
  gear: <><rect x="3" y="8" width="18" height="12" rx="2" /><path d="M9 8V6a3 3 0 0 1 6 0v2M3 13h18" /></>,
  clipboard: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4a3 3 0 0 1 6 0M9 11h6M9 15h4" /></>,
  share: <><circle cx="6" cy="12" r="2.5" /><circle cx="17" cy="5.5" r="2.5" /><circle cx="17" cy="18.5" r="2.5" /><path d="m8.2 10.8 6.6-4M8.2 13.2l6.6 4" /></>,
  book: <><path d="M5 4a2 2 0 0 1 2-2h13v18H7a2 2 0 0 0-2 2Z" /><path d="M5 18a2 2 0 0 1 2-2h13" /></>,
  sliders: <><path d="M5 7h9M18 7h1M5 17h3M12 17h7" /><circle cx="16" cy="7" r="2.2" /><circle cx="10" cy="17" r="2.2" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.3A2.6 2.6 0 1 1 12 12.6V14" /><circle cx="12" cy="17.2" r="0.4" fill="currentColor" /></>,
  plan: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 12h9V3M12 21v-9h9" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  frame: <><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><circle cx="12" cy="12" r="3.2" /></>,
  details: <><path d="M4 7h16M4 12h16M4 17h10" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></>,
  camera: <><path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" /><circle cx="12" cy="14" r="3.4" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.6 4.6l1.8 1.8M17.6 17.6l1.8 1.8M19.4 4.6l-1.8 1.8M6.4 17.6l-1.8 1.8" /></>,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  download: <><path d="M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5M4 20h16" /></>,
  home: <><path d="m4 11 8-7 8 7" /><path d="M6 9.5V20h12V9.5M10 20v-5h4v5" /></>,
  present: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="m10.5 8 4.5 2.5-4.5 2.5Z" fill="currentColor" stroke="none" /><path d="M12 17v3M8.5 20h7" /></>,
  orbit: <><circle cx="12" cy="12" r="3.2" /><ellipse cx="12" cy="12" rx="10" ry="4.4" transform="rotate(-18 12 12)" /><circle cx="19.6" cy="8.6" r="1.4" fill="currentColor" stroke="none" /></>,
  spark: <><path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7Z" /><path d="M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8Z" /></>,
  chart: <><path d="M4 20V10M10 20V4M16 20v-8M22 20H2" /></>,
  wand: <><path d="m5 19 9.5-9.5M15 4l.7 1.8L17.5 6.5l-1.8.7L15 9l-.7-1.8L12.5 6.5l1.8-.7ZM20 11l.5 1.3 1.3.5-1.3.5L20 14.6l-.5-1.3-1.3-.5 1.3-.5Z" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  users: <><circle cx="9" cy="8.5" r="3.5" /><path d="M3 20c.8-3.4 3-5 6-5s5.2 1.6 6 5M16 5.6a3.5 3.5 0 0 1 0 5.9M18.4 15.4c1.4.8 2.3 2.3 2.6 4.6" /></>,
  building: <><path d="M5 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17M3 21h18M15 9h3a1 1 0 0 1 1 1v11" /><path d="M8.5 7h3M8.5 11h3M8.5 15h3" /></>,
  volume: <><path d="M4 9.5v5h3.5L13 19V5L7.5 9.5H4Z" /><path d="M16 9.5a4 4 0 0 1 0 5M18.5 7a7.5 7.5 0 0 1 0 10" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
};
function Icon({ name, size = 20, strokeWidth = 1.7 }: { name: string; size?: number; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[name]}
    </svg>
  );
}
/** Aperture-blade mark, stamped in ink like a plate number. */
function LogoMark({ size = 36 }: { size?: number }) {
  return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-[9px] bg-gradient-to-br from-[#e86a10] via-[#c2185b] to-[#0e7c86] text-[#fff7e8] shadow-[0_6px_16px_rgba(194,24,91,0.35)]"
      style={{ width: size, height: size }}>
      <svg width={size * 0.66} height={size * 0.66} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M14.5 3.6 9.8 12M20.6 8.2 12.6 12.4M19 17.4 12.2 13.4M9.5 20.4l4.7-8.4M3.4 15.8l8-4.2M5 6.6l6.8 4" />
      </svg>
    </span>
  );
}

/* Painted environment scenes — one rich gradient poster per location,
   used on the homepage cards, hero and sign-in brand panel. Pure SVG
   silhouettes + light, so every location reads at a glance. */
const ENV_ART: Record<string, { sky: [string, string, string]; sun: string; sunXY: [number, number, number]; far: string; near: string; ground: [string, string] }> = {
  studio: { sky: ["#241430", "#3d1d4e", "#5c2418"], sun: "#ffd98a", sunXY: [200, 86, 30], far: "#2c1a33", near: "#170f24", ground: ["#4a2c1a", "#241430"] },
  forest: { sky: ["#0b3d3a", "#17705e", "#a8d08a"], sun: "#fff3b0", sunXY: [292, 58, 26], far: "#14532d", near: "#052e22", ground: ["#1d5c3a", "#0a2e1e"] },
  street: { sky: ["#1d6fb8", "#5db4e8", "#cdeffd"], sun: "#fff7cc", sunXY: [330, 46, 24], far: "#3a6ea8", near: "#22344d", ground: ["#4b5563", "#23272f"] },
  room: { sky: ["#7ec3e8", "#cdeffd", "#fff3d6"], sun: "#fff3b0", sunXY: [128, 66, 22], far: "#b98a5e", near: "#5c3a22", ground: ["#8a5a34", "#5c3a22"] },
  rooftop: { sky: ["#2a1450", "#b83a6e", "#ff9a3c"], sun: "#ffd98a", sunXY: [200, 128, 40], far: "#4a2358", near: "#1c1226", ground: ["#3a2a3a", "#1c1226"] },
  beach: { sky: ["#0e7cba", "#38c8d8", "#d8f7ee"], sun: "#fff7cc", sunXY: [76, 52, 26], far: "#0e8a9e", near: "#0a5e74", ground: ["#f2d492", "#d9a968"] },
  desert: { sky: ["#c2512e", "#f08a3c", "#ffd98a"], sun: "#fff3b0", sunXY: [200, 74, 34], far: "#d97c3a", near: "#a34e22", ground: ["#e8a558", "#b57f42"] },
  neon: { sky: ["#070b26", "#1c1450", "#3d1d6e"], sun: "#f0abfc", sunXY: [338, 44, 17], far: "#1c2450", near: "#0a0e24", ground: ["#232a4a", "#0a0e24"] },
  rain: { sky: ["#101c33", "#24405e", "#3d6184"], sun: "#f5b95e", sunXY: [86, 74, 15], far: "#1c2c44", near: "#0c1424", ground: ["#2a3648", "#101826"] },
  cafe: { sky: ["#f6cf92", "#fbe3ba", "#fff3d6"], sun: "#ffb340", sunXY: [200, 60, 20], far: "#9a6a44", near: "#4a2c18", ground: ["#7d4a28", "#4a2c18"] },
};
function EnvArt({ id, className }: { id: string; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const a = ENV_ART[id] ?? ENV_ART.rooftop!;
  const [sx, sy, sr] = a.sunXY;
  const pines = [18, 58, 104, 300, 344, 380].map((x, i) => (
    <path key={x} d={`M${x} 240 L${x + 16} ${118 + (i % 3) * 18} L${x + 32} 240 Z`} fill={a.near} opacity={0.92} />
  ));
  const skyline = (fill: string, base: number, hs: number[], op = 1) => (
    <g fill={fill} opacity={op}>
      {hs.map((h, i) => <rect key={i} x={i * 46 - 6} y={base - h} width={40} height={h} rx={2} />)}
    </g>
  );
  const windows = (color: string, pts: [number, number][]) => (
    <g fill={color}>{pts.map(([x, y], i) => <rect key={i} x={x} y={y} width={7} height={9} rx={1} opacity={0.9} />)}</g>
  );
  return (
    <svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden
      className={className ?? "block h-full w-full"}>
      <defs>
        <linearGradient id={`sky${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={a.sky[0]} /><stop offset="55%" stopColor={a.sky[1]} />
          <stop offset="100%" stopColor={a.sky[2]} />
        </linearGradient>
        <linearGradient id={`gnd${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={a.ground[0]} /><stop offset="100%" stopColor={a.ground[1]} />
        </linearGradient>
        <radialGradient id={`glow${uid}`}>
          <stop offset="0%" stopColor={a.sun} stopOpacity={0.85} />
          <stop offset="55%" stopColor={a.sun} stopOpacity={0.28} />
          <stop offset="100%" stopColor={a.sun} stopOpacity={0} />
        </radialGradient>
      </defs>
      <rect width="400" height="240" fill={`url(#sky${uid})`} />
      <circle cx={sx} cy={sy} r={sr * 3.1} fill={`url(#glow${uid})`} />
      <circle cx={sx} cy={sy} r={sr} fill={a.sun} />
      {id === "forest" && (<>
        <polygon points="292,58 150,240 235,240" fill="#fff3b0" opacity={0.20} />
        <polygon points="292,58 40,240 110,240" fill="#fff3b0" opacity={0.13} />
        <polygon points="292,58 300,240 380,240" fill="#fff3b0" opacity={0.16} />
        <path d="M0 196 Q120 168 240 190 T400 184 V240 H0 Z" fill={a.far} opacity={0.75} />
        <rect y="206" width="400" height="34" fill={`url(#gnd${uid})`} />
        {pines}
        <ellipse cx="200" cy="208" rx="230" ry="14" fill="#eaffea" opacity={0.20} />
      </>)}
      {id === "rooftop" && (<>
        {skyline(a.far, 196, [70, 110, 58, 128, 84, 118, 64, 100, 76], 0.8)}
        {windows("#ffd98a", [[24, 120], [118, 96], [164, 140], [258, 104], [304, 148], [352, 116]])}
        {skyline(a.near, 214, [44, 66, 38, 78, 52, 70, 42, 60, 48])}
        <rect y="210" width="400" height="30" fill={`url(#gnd${uid})`} />
        <path d="M6 196 Q200 226 394 192" stroke="#ffd98a" strokeWidth="1.6" fill="none" opacity={0.85} />
        {[40, 100, 160, 220, 280, 340].map((x, i) => (
          <circle key={x} cx={x} cy={203 + Math.sin(i * 1.1) * 5} r={3.4} fill={i % 2 ? "#ff9a3c" : "#2dd4bf"} />))}
      </>)}
      {id === "neon" && (<>
        {skyline(a.far, 200, [96, 140, 78, 152, 104, 138, 86, 124, 98], 0.9)}
        <rect x="30" y="86" width="52" height="15" rx="3" fill="#ec4899" />
        <rect x="128" y="64" width="44" height="13" rx="3" fill="#22d3ee" />
        <rect x="238" y="96" width="58" height="15" rx="3" fill="#f59e0b" />
        <rect x="322" y="74" width="40" height="12" rx="3" fill="#a78bfa" />
        {windows("#a5f3fc", [[44, 120], [140, 110], [196, 84], [262, 132], [336, 112]])}
        {windows("#fbcfe8", [[88, 140], [216, 128], [300, 150]])}
        <rect y="198" width="400" height="42" fill={`url(#gnd${uid})`} />
        {[56, 150, 267, 342].map((x, i) => (
          <rect key={x} x={x - 4} y="202" width="9" height="34" rx="4"
            fill={["#ec4899", "#22d3ee", "#f59e0b", "#a78bfa"][i]} opacity={0.4} />))}
      </>)}
      {id === "rain" && (<>
        {skyline(a.far, 202, [110, 84, 138, 96, 126, 80, 118, 92, 108], 0.9)}
        {windows("#ffd98a", [[36, 118], [128, 96], [224, 130], [318, 104]])}
        <polygon points="86,82 44,206 132,206" fill="#f5b95e" opacity={0.22} />
        <rect x="83" y="78" width="5" height="128" fill={a.near} />
        <circle cx="86" cy="74" r="10" fill="#ffd98a" />
        <rect y="202" width="400" height="38" fill={`url(#gnd${uid})`} />
        <ellipse cx="86" cy="222" rx="52" ry="7" fill="#f5b95e" opacity={0.35} />
        <ellipse cx="292" cy="228" rx="70" ry="6" fill="#7dd3fc" opacity={0.22} />
        <g stroke="#bfe3ff" strokeWidth="1.6" opacity={0.55} strokeLinecap="round">
          {Array.from({ length: 26 }, (_, i) => {
            const x = (i * 61) % 400, y = (i * 37) % 190;
            return <line key={i} x1={x} y1={y} x2={x - 5} y2={y + 15} />;
          })}
        </g>
      </>)}
      {id === "beach" && (<>
        <rect y="118" width="400" height="62" fill="#0e9eb8" />
        <rect y="118" width="400" height="10" fill="#38d8e8" opacity={0.8} />
        {[136, 154, 170].map((y, r) => (
          <path key={y} d={`M0 ${y} Q50 ${y - 7} 100 ${y} T200 ${y} T300 ${y} T400 ${y}`}
            stroke="#e0fbff" strokeWidth="3" fill="none" opacity={0.75 - r * 0.18} />))}
        <path d="M0 178 Q140 164 400 186 V240 H0 Z" fill={`url(#gnd${uid})`} />
        <polygon points="286,196 338,196 312,164" fill="#ec4899" />
        <polygon points="286,196 312,164 312,196" fill="#f472b6" />
        <rect x="310" y="192" width="4" height="34" fill="#7c4a12" transform="rotate(8 312 210)" />
        <path d="M52 210 q14 -10 28 0 M96 222 q12 -8 24 0" stroke="#b57f42" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      </>)}
      {id === "desert" && (<>
        <path d="M0 168 Q110 118 230 156 T400 140 V240 H0 Z" fill={a.far} opacity={0.85} />
        <path d="M0 204 Q140 158 270 196 T400 188 V240 H0 Z" fill={`url(#gnd${uid})`} />
        <path d="M0 204 Q140 158 270 196" stroke="#ffd98a" strokeWidth="3" fill="none" opacity={0.8} />
        <g stroke="#14532d" strokeWidth="9" strokeLinecap="round" fill="none">
          <path d="M336 226 V168" /><path d="M336 192 h-20 v-18" /><path d="M336 182 h20 v-22" />
        </g>
        <path d="M60 92 q10 -8 20 0 M96 76 q8 -6 16 0" stroke="#7c2d12" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      </>)}
      {id === "street" && (<>
        {skyline(a.far, 158, [86, 118, 70, 104, 92, 122, 76, 98, 84], 0.85)}
        {windows("#fff7cc", [[28, 92], [120, 76], [212, 100], [304, 82], [356, 108]])}
        <polygon points="0,240 150,158 250,158 400,240" fill={`url(#gnd${uid})`} />
        <polygon points="196,240 198,166 204,166 212,240" fill="#ffd98a" opacity={0.9} />
        {[176, 196, 220].map((y, i) => (
          <rect key={y} x={118 - i * 22} y={y} width={164 + i * 44} height={7 + i * 2} fill="#f8fafc" opacity={0.55} />))}
        <g>
          <rect x="256" y="188" width="86" height="24" rx="8" fill="#c2185b" />
          <path d="M272 190 q10 -16 30 -16 h18 q14 0 20 16 Z" fill="#e84393" />
          <circle cx="278" cy="214" r="10" fill="#14100e" /><circle cx="322" cy="214" r="10" fill="#14100e" />
          <circle cx="278" cy="214" r="4" fill="#cbd5e1" /><circle cx="322" cy="214" r="4" fill="#cbd5e1" />
        </g>
      </>)}
      {id === "studio" && (<>
        <path d="M0 0 H400 V150 Q400 216 300 222 H100 Q0 216 0 150 Z" fill="#ffffff" opacity={0.07} />
        <polygon points="52,36 168,224 252,224" fill="#ffb340" opacity={0.30} />
        <polygon points="348,36 150,224 238,224" fill="#2dd4bf" opacity={0.26} />
        <polygon points="200,20 168,224 238,224" fill="#ec4899" opacity={0.20} />
        <rect y="220" width="400" height="20" fill={`url(#gnd${uid})`} />
        <circle cx="52" cy="36" r="9" fill="#ffb340" /><circle cx="348" cy="36" r="9" fill="#2dd4bf" />
        <circle cx="200" cy="22" r="8" fill="#ec4899" />
        <ellipse cx="204" cy="226" rx="66" ry="7" fill="#ffd98a" opacity={0.5} />
        <g fill="#0d0812"><circle cx="204" cy="168" r="13" />
          <path d="M190 226 q2 -46 14 -46 t14 46 Z" /></g>
      </>)}
      {id === "room" && (<>
        <rect width="400" height="240" fill="#a86f44" />
        <rect x="52" y="26" width="150" height="150" rx="6" fill={`url(#sky${uid})`} />
        <circle cx="128" cy="66" r="44" fill={`url(#glow${uid})`} />
        <circle cx="128" cy="66" r="20" fill={a.sun} />
        <path d="M52 150 Q110 118 202 142 V176 H52 Z" fill="#3d7a4a" />
        <rect x="122" y="26" width="7" height="150" fill="#5c3a22" />
        <rect x="52" y="96" width="150" height="7" fill="#5c3a22" />
        <polygon points="202,60 400,150 400,240 202,190" fill="#ffd98a" opacity={0.28} />
        <rect y="196" width="400" height="44" fill={`url(#gnd${uid})`} />
        <g fill={a.near}>
          <rect x="96" y="176" width="150" height="34" rx="10" />
          <rect x="86" y="160" width="34" height="50" rx="10" /><rect x="222" y="160" width="34" height="50" rx="10" />
        </g>
        <rect x="316" y="118" width="6" height="82" fill={a.near} />
        <polygon points="296,118 342,118 330,84 308,84" fill="#ffb340" />
        <circle cx="319" cy="106" r="30" fill={`url(#glow${uid})`} />
      </>)}
      {id === "cafe" && (<>
        <rect width="400" height="240" fill="#6e4226" />
        <path d="M36 196 V84 a58 58 0 0 1 116 0 V196 Z" fill={`url(#sky${uid})`} />
        <path d="M36 168 Q94 140 152 162 V196 H36 Z" fill="#3d7a4a" opacity={0.85} />
        <rect x="90" y="30" width="7" height="166" fill="#4a2c18" />
        {[216, 288, 352].map((x) => (
          <g key={x}>
            <rect x={x - 2} y="0" width="4" height="52" fill="#2c1a0e" />
            <polygon points={`${x - 24},84 ${x + 24},84 ${x + 12},52 ${x - 12},52`} fill="#ffb340" />
            <circle cx={x} cy="88" r="26" fill={`url(#glow${uid})`} />
            <circle cx={x} cy="86" r="6" fill="#fff3b0" />
          </g>
        ))}
        <rect y="198" width="400" height="42" fill={`url(#gnd${uid})`} />
        <g fill={a.near}>
          <ellipse cx="238" cy="196" rx="46" ry="8" /><rect x="234" y="196" width="8" height="34" />
          <ellipse cx="340" cy="202" rx="38" ry="7" /><rect x="336" y="202" width="8" height="30" />
          <rect x="176" y="182" width="12" height="42" rx="4" /><rect x="290" y="186" width="12" height="40" rx="4" />
        </g>
        <rect x="222" y="178" width="13" height="14" rx="3" fill="#fff7e8" />
        <rect x="328" y="186" width="12" height="12" rx="3" fill="#fbcfe8" />
      </>)}
    </svg>
  );
}
/** Hero backdrop: golden-hour skyline, light cones, filmstrip base. */
function HeroScene() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-0 opacity-90">
        <EnvArt id="rooftop" className="block h-full w-full" />
      </div>
      <div className="absolute inset-0 bg-gradient-to-r from-[#170f24]/92 via-[#2a1430]/78 to-[#451b2e]/35" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#170f24]/85 via-transparent to-[#170f24]/30" />
      <svg viewBox="0 0 1200 600" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full">
        <polygon points="90,40 430,600 640,600" fill="#ffb340" opacity="0.13" />
        <polygon points="1120,30 700,600 900,600" fill="#2dd4bf" opacity="0.11" />
        <polygon points="620,0 520,600 760,600" fill="#ec4899" opacity="0.08" />
        {[[180, 90], [340, 60], [520, 110], [760, 70], [940, 120], [1080, 80], [440, 160], [860, 180]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 3 : 2} fill="#ffe9c4" opacity={0.75} />))}
      </svg>
    </div>
  );
}

interface LibEntry { label: string; kind: Kind; w: number; h: number; glyph: string; bodyId?: string; gearId?: string; modifier?: string }
const LIBRARY: { cat: string; entries: LibEntry[] }[] = [
  { cat: "CAST", entries: [
    { label: "Lead Actor", kind: "cast", w: 1.6, h: 1.6, glyph: "●" },
    { label: "Supporting Actor", kind: "cast", w: 1.6, h: 1.6, glyph: "●" },
    { label: "Child Actor", kind: "cast", w: 1.2, h: 1.2, glyph: "●" },
    { label: "Extra", kind: "cast", w: 1.6, h: 1.6, glyph: "●" },
    { label: "Crowd (×5)", kind: "cast", w: 6, h: 3, glyph: "●●" },
    { label: "Stand-in", kind: "cast", w: 1.6, h: 1.6, glyph: "○" },
    { label: "Dog", kind: "cast", w: 2, h: 1, glyph: "◆" },
    { label: "Presenter / Host", kind: "cast", w: 1.6, h: 1.6, glyph: "●" },
    { label: "Podcast Guest", kind: "cast", w: 1.6, h: 1.6, glyph: "●" },
    { label: "Model", kind: "cast", w: 1.6, h: 1.6, glyph: "●" },
  ]},
  { cat: "CAMERA", entries: [
    { label: "Cinema Camera", kind: "camera", w: 2, h: 3, glyph: "▲" },
    { label: "Mirrorless Camera", kind: "camera", w: 1.6, h: 2.4, glyph: "▲" },
    { label: "Handheld Camera", kind: "camera", w: 1.4, h: 2, glyph: "▲" },
    { label: "Gimbal Camera", kind: "camera", w: 1.6, h: 2.2, glyph: "▲" },
    { label: "Drone", kind: "camera", w: 2.4, h: 2.4, glyph: "", bodyId: "dji-mavic3" },
    { label: "Canon EOS R5", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "canon-r5" },
    { label: "Canon EOS R6 Mark II", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "canon-r6ii" },
    { label: "Sony A7 IV", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "sony-a7iv" },
    { label: "Sony A7S III", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "sony-a7siii" },
    { label: "Sony FX3", kind: "camera", w: 1.8, h: 2.6, glyph: "▲", bodyId: "sony-fx3" },
    { label: "Nikon Z8", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "nikon-z8" },
    { label: "Nikon Z6 III", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "nikon-z6iii" },
    { label: "Fujifilm X-T5", kind: "camera", w: 1.5, h: 2.2, glyph: "▲", bodyId: "fuji-xt5" },
    { label: "Blackmagic Pocket 6K", kind: "camera", w: 2, h: 2.8, glyph: "▲", bodyId: "bmpcc6k" },
    { label: "ARRI ALEXA Mini LF", kind: "camera", w: 2.2, h: 3.2, glyph: "▲", bodyId: "arri-mini-lf" },
    { label: "RED KOMODO", kind: "camera", w: 2, h: 2.8, glyph: "▲", bodyId: "red-komodo" },
    { label: "Canon EOS R5 Mark II", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "canon-r5ii" },
    { label: "Canon EOS R3", kind: "camera", w: 1.7, h: 2.5, glyph: "▲", bodyId: "canon-r3" },
    { label: "Canon EOS C400", kind: "camera", w: 2, h: 3, glyph: "▲", bodyId: "canon-c400" },
    { label: "Sony A1 II", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "sony-a1ii" },
    { label: "Sony A7R V", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "sony-a7rv" },
    { label: "Sony FX6", kind: "camera", w: 2, h: 3, glyph: "▲", bodyId: "sony-fx6" },
    { label: "Sony ZV-E1", kind: "camera", w: 1.4, h: 2.1, glyph: "▲", bodyId: "sony-zve1" },
    { label: "Nikon Z9", kind: "camera", w: 1.8, h: 2.6, glyph: "▲", bodyId: "nikon-z9" },
    { label: "Nikon Zf", kind: "camera", w: 1.5, h: 2.2, glyph: "▲", bodyId: "nikon-zf" },
    { label: "Fujifilm GFX100 II", kind: "camera", w: 1.9, h: 2.7, glyph: "▲", bodyId: "fuji-gfx100ii" },
    { label: "Fujifilm X-H2S", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "fuji-xh2s" },
    { label: "Panasonic Lumix S5 IIX", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "panasonic-s5iix" },
    { label: "Panasonic Lumix GH7", kind: "camera", w: 1.6, h: 2.4, glyph: "▲", bodyId: "panasonic-gh7" },
    { label: "OM System OM-1 Mark II", kind: "camera", w: 1.5, h: 2.2, glyph: "▲", bodyId: "om-om1ii" },
    { label: "Leica SL3", kind: "camera", w: 1.7, h: 2.5, glyph: "▲", bodyId: "leica-sl3" },
    { label: "Hasselblad X2D 100C", kind: "camera", w: 1.7, h: 2.4, glyph: "▲", bodyId: "hasselblad-x2d" },
    { label: "Blackmagic PYXIS 6K", kind: "camera", w: 2.1, h: 3, glyph: "▲", bodyId: "bmpcc-pyxis6k" },
    { label: "RED V-RAPTOR [X] 8K VV", kind: "camera", w: 2.2, h: 3.1, glyph: "▲", bodyId: "red-vraptor-x" },
    { label: "ARRI ALEXA 35", kind: "camera", w: 2.3, h: 3.3, glyph: "▲", bodyId: "arri-alexa35" },
    { label: "DJI Ronin 4D 6K", kind: "camera", w: 2.4, h: 3, glyph: "▲", bodyId: "dji-ronin4d" },
  ]},
  { cat: "LIGHTING", entries: [
    { label: "Key LED Panel", kind: "light", w: 2.4, h: 1, glyph: "☀", gearId: "amaran-200xs", modifier: "softbox" },
    { label: "Fresnel Spot", kind: "light", w: 1.6, h: 1.6, glyph: "☀", gearId: "aputure-120d2", modifier: "fresnel" },
    { label: "Softbox", kind: "light", w: 3, h: 1.4, glyph: "☀", gearId: "amaran-200xs", modifier: "softbox" },
    { label: "Tube Light", kind: "light", w: 4, h: 0.6, glyph: "☀", gearId: "generic-tube", modifier: "bare" },
    { label: "Back / Rim Light", kind: "light", w: 1.6, h: 1, glyph: "☀", gearId: "nanlite-forza60b2", modifier: "reflector" },
    { label: "Fill Light", kind: "light", w: 2, h: 1, glyph: "☀", gearId: "godox-sl60w", modifier: "softbox" },
    { label: "Practical Lamp", kind: "light", w: 1.2, h: 1.2, glyph: "☀", gearId: "generic-practical", modifier: "bare" },
    { label: "Ring Light", kind: "light", w: 1.8, h: 0.8, glyph: "◎", gearId: "generic-ring", modifier: "bare" },
    { label: "HMI Daylight", kind: "light", w: 2, h: 2, glyph: "☀", gearId: "generic-hmi", modifier: "fresnel" },
    { label: "Bounce / Reflector", kind: "light", w: 3.4, h: 0.5, glyph: "▭", gearId: "generic-bounce", modifier: "bare" },
    { label: "Aputure LS 300d II", kind: "light", w: 2, h: 2, glyph: "☀", gearId: "aputure-300d2", modifier: "reflector" },
    { label: "Aputure LS 120d II", kind: "light", w: 1.8, h: 1.8, glyph: "☀", gearId: "aputure-120d2", modifier: "reflector" },
    { label: "amaran 200x S", kind: "light", w: 1.8, h: 1.8, glyph: "☀", gearId: "amaran-200xs", modifier: "reflector" },
    { label: "Godox SL60W", kind: "light", w: 1.8, h: 1.8, glyph: "☀", gearId: "godox-sl60w", modifier: "reflector" },
    { label: "Nanlite Forza 60B II", kind: "light", w: 1.6, h: 1.6, glyph: "☀", gearId: "nanlite-forza60b2", modifier: "reflector" },
  ]},
  { cat: "GRIP", entries: [
    { label: "Tripod", kind: "grip", w: 2.4, h: 2.4, glyph: "⋀" },
    { label: "Dolly + Track", kind: "grip", w: 3, h: 12, glyph: "═" },
    { label: "Slider", kind: "grip", w: 1.4, h: 6, glyph: "─" },
    { label: "Crane / Jib", kind: "grip", w: 3, h: 10, glyph: "╱" },
    { label: "C-Stand + Flag", kind: "grip", w: 2, h: 2, glyph: "⊥" },
    { label: "Apple Box", kind: "grip", w: 1.6, h: 1.2, glyph: "■" },
  ]},
  { cat: "SET", entries: [
    { label: "Wall", kind: "wall", w: 12, h: 0.6, glyph: "━" },
    { label: "Door", kind: "set", w: 3, h: 0.6, glyph: "⌐" },
    { label: "Window", kind: "set", w: 5, h: 0.6, glyph: "▦" },
    { label: "Sofa", kind: "set", w: 7, h: 3, glyph: "▭" },
    { label: "Armchair", kind: "set", w: 3, h: 3, glyph: "▭" },
    { label: "Table", kind: "set", w: 5, h: 3, glyph: "▭" },
    { label: "Desk", kind: "set", w: 5, h: 2.4, glyph: "▭" },
    { label: "Chair", kind: "set", w: 1.8, h: 1.8, glyph: "□" },
    { label: "Bed", kind: "set", w: 5, h: 7, glyph: "▭" },
    { label: "Kitchen Counter", kind: "set", w: 9, h: 2.2, glyph: "▭" },
    { label: "TV / Monitor", kind: "set", w: 5, h: 0.6, glyph: "▭" },
    { label: "Bookshelf", kind: "set", w: 6, h: 1.2, glyph: "▦" },
    { label: "Plant", kind: "set", w: 2, h: 2, glyph: "✿" },
    { label: "Car", kind: "set", w: 6, h: 15, glyph: "▭" },
    { label: "Tree", kind: "set", w: 5, h: 5, glyph: "✿" },
    { label: "Road", kind: "road", w: 14, h: 40, glyph: "║" },
    { label: "Sidewalk", kind: "road", w: 5, h: 40, glyph: "│" },
    { label: "Stage", kind: "set", w: 24, h: 12, glyph: "▭" },
    { label: "Rug", kind: "set", w: 8, h: 5, glyph: "▭" },
  ]},
  { cat: "PROPS", entries: [
    { label: "Phone", kind: "prop", w: 0.8, h: 0.8, glyph: "▯" },
    { label: "Laptop", kind: "prop", w: 1.4, h: 1, glyph: "▭" },
    { label: "Coffee Mug", kind: "prop", w: 0.7, h: 0.7, glyph: "○" },
    { label: "Book / Script", kind: "prop", w: 1, h: 1.3, glyph: "▭" },
    { label: "Bag", kind: "prop", w: 1.4, h: 1, glyph: "▭" },
    { label: "Microphone", kind: "prop", w: 0.8, h: 0.8, glyph: "●" },
    { label: "Boom Mic", kind: "prop", w: 1, h: 8, glyph: "╱" },
  ]},
  { cat: "AUDIO / MICS", entries: [
    { label: "Podcast Mic (Cardioid)", kind: "mic", w: 1, h: 1.6, glyph: "●", gearId: "shure-sm7b" },
    { label: "Boom Mic (Cardioid)", kind: "mic", w: 1, h: 7, glyph: "╱", gearId: "sennheiser-mkh416" },
    { label: "Lavalier Mic (Omni)", kind: "mic", w: 0.7, h: 0.7, glyph: "●", gearId: "dji-mic2" },
    { label: "Figure-8 Mic", kind: "mic", w: 1, h: 1.6, glyph: "8", gearId: "generic-multipattern" },
    { label: "Omni Room Mic", kind: "mic", w: 1, h: 1, glyph: "◎", gearId: "rode-wireless-go2" },
    { label: "Shure SM7B", kind: "mic", w: 1, h: 1.6, glyph: "●", gearId: "shure-sm7b" },
    { label: "Rode NT1 (5th Gen)", kind: "mic", w: 1, h: 1.6, glyph: "●", gearId: "rode-nt1" },
    { label: "Rode NT-USB+", kind: "mic", w: 1, h: 1.6, glyph: "●", gearId: "rode-ntusb-plus" },
    { label: "Sennheiser MKH 416 (boom)", kind: "mic", w: 1, h: 7, glyph: "╱", gearId: "sennheiser-mkh416" },
    { label: "Rode Wireless GO II", kind: "mic", w: 0.7, h: 0.7, glyph: "●", gearId: "rode-wireless-go2" },
    { label: "DJI Mic 2", kind: "mic", w: 0.7, h: 0.7, glyph: "●", gearId: "dji-mic2" },
    { label: "Zoom H6 Recorder", kind: "mic", w: 1.2, h: 1.8, glyph: "▦", gearId: "zoom-h6" },
    { label: "Audio Mixer / Interface", kind: "prop", w: 2.4, h: 1.8, glyph: "▦" },
  ]},
  { cat: "BACKDROPS", entries: [
    { label: "Seamless Paper Backdrop", kind: "backdrop", w: 9, h: 1, glyph: "▭" },
    { label: "Green Screen", kind: "backdrop", w: 10, h: 1, glyph: "▭" },
    { label: "Curtain Backdrop", kind: "backdrop", w: 12, h: 1.2, glyph: "≋" },
    { label: "Neon Sign Wall", kind: "backdrop", w: 8, h: 0.8, glyph: "" },
    { label: "Acoustic Panels", kind: "backdrop", w: 10, h: 0.7, glyph: "▦" },
  ]},
  { cat: "CUSTOM", entries: [
    { label: "Mark / Note", kind: "prop", w: 1.6, h: 1.6, glyph: "✕" },
  ]},
];

/* ---------------- camera bodies & lenses ----------------
   Specs (sensor, mount, video, ISO, weight, focal range, aperture) are
   manufacturer figures checked 22 Dec 2026. Prices are approximate India
   buy / rent-per-day estimates (₹) — street prices where found, otherwise
   estimates — editable per item in the Equipment list. Crop is vs full
   frame (36mm wide), so medium format is <1 and Micro Four Thirds is 2;
   a lens's `coverage` is the smallest crop it covers without vignetting,
   so APS-C / Super-35 glass on a full-frame body forces a crop mode. */
interface BodyDef {
  id: string; name: string; brand: string; mount: string;
  sensor: string; sensorW: number; crop: number; maxIso: number; note: string;
  price: number; rent: number; defaultLens: string;
}
const BODIES: BodyDef[] = [
  { id: "canon-r5", name: "Canon EOS R5", brand: "Canon", mount: "Canon RF", sensor: "Full frame 36×24mm · 45MP", sensorW: 36, crop: 1, maxIso: 51200, note: "8K RAW hybrid flagship", price: 339995, rent: 4500, defaultLens: "canon-rf24-105" },
  { id: "canon-r6ii", name: "Canon EOS R6 Mark II", brand: "Canon", mount: "Canon RF", sensor: "Full frame 36×24mm · 24.2MP", sensorW: 36, crop: 1, maxIso: 102400, note: "4K60 hybrid workhorse", price: 243995, rent: 3500, defaultLens: "canon-rf24-105" },
  { id: "sony-a7iv", name: "Sony A7 IV", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.9×23.9mm · 33MP", sensorW: 35.9, crop: 1, maxIso: 51200, note: "4K30/60 hybrid all-rounder", price: 242990, rent: 3500, defaultLens: "sony-fe24-70gm2" },
  { id: "sony-a7siii", name: "Sony A7S III", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.6×23.8mm · 12.1MP", sensorW: 35.6, crop: 1, maxIso: 409600, note: "Low-light 4K120 video specialist", price: 354990, rent: 4500, defaultLens: "sony-fe16-35gm" },
  { id: "sony-fx3", name: "Sony FX3", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.6×23.8mm · 12.1MP", sensorW: 35.6, crop: 1, maxIso: 409600, note: "Cinema Line, dual base ISO 800/12800", price: 390000, rent: 5000, defaultLens: "sony-fe24-70gm2" },
  { id: "nikon-z8", name: "Nikon Z8", brand: "Nikon", mount: "Nikon Z", sensor: "Full frame 35.9×23.9mm · 45.7MP stacked", sensorW: 35.9, crop: 1, maxIso: 25600, note: "8K60 RAW flagship hybrid", price: 343995, rent: 4500, defaultLens: "nikon-z24-70s" },
  { id: "nikon-z6iii", name: "Nikon Z6 III", brand: "Nikon", mount: "Nikon Z", sensor: "Full frame 35.9×23.9mm · 24.5MP partial-stacked", sensorW: 35.9, crop: 1, maxIso: 64000, note: "6K RAW hybrid", price: 247995, rent: 3500, defaultLens: "nikon-z24-70s" },
  { id: "fuji-xt5", name: "Fujifilm X-T5", brand: "Fujifilm", mount: "Fujifilm X", sensor: "APS-C 23.5×15.6mm · 40.2MP", sensorW: 23.5, crop: 1.5, maxIso: 12800, note: "1.5× crop, film simulations", price: 169999, rent: 2500, defaultLens: "fuji-xf16-55" },
  { id: "bmpcc6k", name: "Blackmagic Pocket Cinema Camera 6K", brand: "Blackmagic", mount: "Canon EF", sensor: "Super 35 23.1×13mm · 6K", sensorW: 23.1, crop: 1.56, maxIso: 25600, note: "BRAW cinema, dual native ISO 400/3200", price: 195000, rent: 3500, defaultLens: "sigma-18-35" },
  { id: "arri-mini-lf", name: "ARRI ALEXA Mini LF", brand: "ARRI", mount: "ARRI LPL", sensor: "Large format 36.7×25.5mm · 4.5K", sensorW: 36.7, crop: 0.98, maxIso: 3200, note: "Large-format cinema flagship, EI 160–3200", price: 6500000, rent: 35000, defaultLens: "arri-sig47" },
  { id: "red-komodo", name: "RED KOMODO", brand: "RED", mount: "Canon RF", sensor: "Super 35 27×14.3mm · 6K global shutter", sensorW: 27, crop: 1.33, maxIso: 12800, note: "Compact cinema, RF mount", price: 750000, rent: 12000, defaultLens: "canon-rf24-105" },
  { id: "dji-mavic3", name: "DJI Mavic 3 Cine (drone)", brand: "DJI", mount: "Built-in", sensor: "4/3 CMOS · built-in lens", sensorW: 17.3, crop: 1, maxIso: 6400, note: "Fixed 24mm-equivalent aerial camera", price: 385000, rent: 6000, defaultLens: "dji-builtin24" },
  { id: "canon-r5ii", name: "Canon EOS R5 Mark II", brand: "Canon", mount: "Canon RF", sensor: "Full frame 36×24mm · 45MP stacked", sensorW: 36, crop: 1, maxIso: 51200, note: "8K60 RAW flagship hybrid, eye-control AF", price: 365000, rent: 5000, defaultLens: "canon-rf24-105" },
  { id: "canon-r3", name: "Canon EOS R3", brand: "Canon", mount: "Canon RF", sensor: "Full frame 36×24mm · 24.1MP stacked", sensorW: 36, crop: 1, maxIso: 102400, note: "Pro sports body, 6K60 RAW, integrated grip", price: 355000, rent: 5000, defaultLens: "canon-rf24-105" },
  { id: "canon-c400", name: "Canon EOS C400", brand: "Canon", mount: "Canon RF", sensor: "Full frame · 6K BSI", sensorW: 36, crop: 1, maxIso: 25600, note: "Cinema EOS, triple base ISO 800/3200/12800", price: 800000, rent: 9000, defaultLens: "canon-rf24-70" },
  { id: "sony-a1ii", name: "Sony A1 II", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.9×24mm · 50.1MP stacked", sensorW: 35.9, crop: 1, maxIso: 32000, note: "8K30 flagship, AI processing unit", price: 530000, rent: 6500, defaultLens: "sony-fe24-70gm2" },
  { id: "sony-a7rv", name: "Sony A7R V", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.7×23.8mm · 61MP", sensorW: 35.7, crop: 1, maxIso: 32000, note: "High-resolution hybrid, 8K24", price: 300000, rent: 4000, defaultLens: "sony-fe24-70gm2" },
  { id: "sony-fx6", name: "Sony FX6", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.6×23.8mm · 10.2MP", sensorW: 35.6, crop: 1, maxIso: 409600, note: "Cinema Line, dual base ISO 800/12800, eND", price: 595000, rent: 7000, defaultLens: "sony-fe24-70gm2" },
  { id: "sony-zve1", name: "Sony ZV-E1", brand: "Sony", mount: "Sony E", sensor: "Full frame 35.6×23.8mm · 12.1MP", sensorW: 35.6, crop: 1, maxIso: 102400, note: "Compact vlog cinema, 4K120 via upgrade", price: 185000, rent: 2800, defaultLens: "sony-fe24-50g" },
  { id: "nikon-z9", name: "Nikon Z9", brand: "Nikon", mount: "Nikon Z", sensor: "Full frame 35.9×23.9mm · 45.7MP stacked", sensorW: 35.9, crop: 1, maxIso: 25600, note: "Flagship, 8.3K60 RAW, integrated grip", price: 430000, rent: 5500, defaultLens: "nikon-z24-70s" },
  { id: "nikon-zf", name: "Nikon Zf", brand: "Nikon", mount: "Nikon Z", sensor: "Full frame 35.9×23.9mm · 24.5MP", sensorW: 35.9, crop: 1, maxIso: 64000, note: "Retro dials, 4K30 full-frame / 4K60 crop", price: 155000, rent: 2500, defaultLens: "nikon-z26" },
  { id: "fuji-gfx100ii", name: "Fujifilm GFX100 II", brand: "Fujifilm", mount: "Fujifilm G", sensor: "Medium format 43.8×32.9mm · 102MP", sensorW: 43.8, crop: 0.82, maxIso: 12800, note: "Large-format stills + 8K30 video, 0.82× crop", price: 790000, rent: 9000, defaultLens: "fuji-gf32-64" },
  { id: "fuji-xh2s", name: "Fujifilm X-H2S", brand: "Fujifilm", mount: "Fujifilm X", sensor: "APS-C 23.5×15.6mm · 26.2MP stacked", sensorW: 23.5, crop: 1.5, maxIso: 12800, note: "6.2K open gate, 4K120, stacked sensor", price: 205000, rent: 3000, defaultLens: "fuji-xf16-55" },
  { id: "panasonic-s5iix", name: "Panasonic Lumix S5 IIX", brand: "Panasonic", mount: "L-Mount", sensor: "Full frame 35.6×23.8mm · 24.2MP", sensorW: 35.6, crop: 1, maxIso: 51200, note: "6K30, ProRes RAW to SSD, phase-detect AF", price: 178000, rent: 2800, defaultLens: "panasonic-spro24-70" },
  { id: "panasonic-gh7", name: "Panasonic Lumix GH7", brand: "Panasonic", mount: "Micro Four Thirds", sensor: "Micro Four Thirds 17.3×13mm · 25.2MP", sensorW: 17.3, crop: 2, maxIso: 25600, note: "5.7K60, 32-bit float audio, 2× crop", price: 190000, rent: 3000, defaultLens: "panasonic-leica10-25" },
  { id: "om-om1ii", name: "OM System OM-1 Mark II", brand: "OM System", mount: "Micro Four Thirds", sensor: "Micro Four Thirds 17.4×13mm · 20.4MP stacked", sensorW: 17.4, crop: 2, maxIso: 25600, note: "4K60, computational stills, 2× crop", price: 240000, rent: 3200, defaultLens: "om-12-40pro2" },
  { id: "leica-sl3", name: "Leica SL3", brand: "Leica", mount: "L-Mount", sensor: "Full frame 36×24mm · 60.3MP", sensorW: 36, crop: 1, maxIso: 100000, note: "60MP BSI, 8K30, triple-resolution stills", price: 800000, rent: 9000, defaultLens: "leica-sl24-70" },
  { id: "hasselblad-x2d", name: "Hasselblad X2D 100C", brand: "Hasselblad", mount: "Hasselblad X", sensor: "Medium format 43.8×32.9mm · 100MP", sensorW: 43.8, crop: 0.82, maxIso: 25600, note: "Stills only — no video; 0.82× crop (price est.)", price: 720000, rent: 8000, defaultLens: "hasselblad-xcd55v" },
  { id: "bmpcc-pyxis6k", name: "Blackmagic PYXIS 6K (L-Mount)", brand: "Blackmagic", mount: "L-Mount", sensor: "Full frame 36×24mm · 6K", sensorW: 36, crop: 1, maxIso: 25600, note: "Box cinema camera, dual native ISO 400/3200", price: 292400, rent: 4000, defaultLens: "sigma-24-70ii" },
  { id: "red-vraptor-x", name: "RED V-RAPTOR [X] 8K VV", brand: "RED", mount: "Canon RF", sensor: "Vista Vision 40.96×21.6mm · 8K", sensorW: 40.96, crop: 0.88, maxIso: 12800, note: "8K120 global shutter, RF-mount model (price est.)", price: 4200000, rent: 45000, defaultLens: "canon-rf24-70" },
  { id: "arri-alexa35", name: "ARRI ALEXA 35", brand: "ARRI", mount: "ARRI LPL", sensor: "Super 35 27.99×19.22mm · 4.6K", sensorW: 27.99, crop: 1.29, maxIso: 6400, note: "17-stop Super 35 cinema, EI 160–6400 (price est.)", price: 12500000, rent: 90000, defaultLens: "arri-sig47" },
  { id: "dji-ronin4d", name: "DJI Ronin 4D 6K", brand: "DJI", mount: "DJI DL", sensor: "Full frame · 6K", sensorW: 36, crop: 1, maxIso: 12800, note: "4-axis gimbal cinema, LiDAR focus, DL lenses", price: 650000, rent: 8000, defaultLens: "dji-dl35" },
];

type LensType = "zoom" | "prime" | "macro" | "telephoto" | "cinema";
interface LensDef {
  id: string; name: string; short: string; brand: string; mounts: string[];
  minF: number; maxF: number; maxAp: number; types: LensType[];
  coverage: number; price: number; rent: number;
}
const L = (id: string, name: string, short: string, brand: string, mounts: string[],
  minF: number, maxF: number, maxAp: number, types: LensType[], coverage: number,
  price: number, rent: number): LensDef =>
  ({ id, name, short, brand, mounts, minF, maxF, maxAp, types, coverage, price, rent });

const LENSES: LensDef[] = [
  /* Canon RF */
  L("canon-rf15-35", "Canon RF 15-35mm f/2.8L IS USM", "RF 15-35 f/2.8", "Canon", ["Canon RF"], 15, 35, 2.8, ["zoom"], 1, 212000, 2500),
  L("canon-rf24-70", "Canon RF 24-70mm f/2.8L IS USM", "RF 24-70 f/2.8", "Canon", ["Canon RF"], 24, 70, 2.8, ["zoom"], 1, 235000, 2500),
  L("canon-rf24-105", "Canon RF 24-105mm f/4L IS USM", "RF 24-105 f/4", "Canon", ["Canon RF"], 24, 105, 4, ["zoom"], 1, 115000, 1500),
  L("canon-rf28-70", "Canon RF 28-70mm f/2L USM", "RF 28-70 f/2", "Canon", ["Canon RF"], 28, 70, 2, ["zoom"], 1, 295000, 3500),
  L("canon-rf50-18", "Canon RF 50mm f/1.8 STM", "RF 50 f/1.8", "Canon", ["Canon RF"], 50, 50, 1.8, ["prime"], 1, 17500, 400),
  L("canon-rf50-12", "Canon RF 50mm f/1.2L USM", "RF 50 f/1.2", "Canon", ["Canon RF"], 50, 50, 1.2, ["prime"], 1, 232000, 2500),
  L("canon-rf85-12", "Canon RF 85mm f/1.2L USM", "RF 85 f/1.2", "Canon", ["Canon RF"], 85, 85, 1.2, ["prime", "telephoto"], 1, 275000, 3000),
  L("canon-rf100macro", "Canon RF 100mm f/2.8L Macro IS USM", "RF 100 macro", "Canon", ["Canon RF"], 100, 100, 2.8, ["prime", "macro", "telephoto"], 1, 118000, 1500),
  L("canon-rf100-500", "Canon RF 100-500mm f/4.5-7.1L IS USM", "RF 100-500", "Canon", ["Canon RF"], 100, 500, 4.5, ["zoom", "telephoto"], 1, 272000, 3000),
  /* Sony FE */
  L("sony-fe16-35gm", "Sony FE 16-35mm f/2.8 GM", "FE 16-35 f/2.8", "Sony", ["Sony E"], 16, 35, 2.8, ["zoom"], 1, 190000, 2200),
  L("sony-fe24-70gm2", "Sony FE 24-70mm f/2.8 GM II", "FE 24-70 f/2.8", "Sony", ["Sony E"], 24, 70, 2.8, ["zoom"], 1, 185000, 2200),
  L("sony-fe70-200gm2", "Sony FE 70-200mm f/2.8 GM OSS II", "FE 70-200 f/2.8", "Sony", ["Sony E"], 70, 200, 2.8, ["zoom", "telephoto"], 1, 242000, 2800),
  L("sony-fe35gm", "Sony FE 35mm f/1.4 GM", "FE 35 f/1.4", "Sony", ["Sony E"], 35, 35, 1.4, ["prime"], 1, 128000, 1500),
  L("sony-fe50-18", "Sony FE 50mm f/1.8", "FE 50 f/1.8", "Sony", ["Sony E"], 50, 50, 1.8, ["prime"], 1, 20500, 400),
  L("sony-fe50gm", "Sony FE 50mm f/1.2 GM", "FE 50 f/1.2", "Sony", ["Sony E"], 50, 50, 1.2, ["prime"], 1, 172000, 2000),
  L("sony-fe85gm", "Sony FE 85mm f/1.4 GM", "FE 85 f/1.4", "Sony", ["Sony E"], 85, 85, 1.4, ["prime", "telephoto"], 1, 152000, 1800),
  L("sony-fe90macro", "Sony FE 90mm f/2.8 Macro G OSS", "FE 90 macro", "Sony", ["Sony E"], 90, 90, 2.8, ["prime", "macro", "telephoto"], 1, 95000, 1200),
  L("sony-fe200-600", "Sony FE 200-600mm f/5.6-6.3 G OSS", "FE 200-600", "Sony", ["Sony E"], 200, 600, 5.6, ["zoom", "telephoto"], 1, 158000, 2000),
  /* Nikon Z */
  L("nikon-z14-24s", "Nikon Z 14-24mm f/2.8 S", "Z 14-24 f/2.8", "Nikon", ["Nikon Z"], 14, 24, 2.8, ["zoom"], 1, 222000, 2500),
  L("nikon-z24-70s", "Nikon Z 24-70mm f/2.8 S", "Z 24-70 f/2.8", "Nikon", ["Nikon Z"], 24, 70, 2.8, ["zoom"], 1, 198000, 2300),
  L("nikon-z70-200s", "Nikon Z 70-200mm f/2.8 VR S", "Z 70-200 f/2.8", "Nikon", ["Nikon Z"], 70, 200, 2.8, ["zoom", "telephoto"], 1, 248000, 2800),
  L("nikon-z35s", "Nikon Z 35mm f/1.8 S", "Z 35 f/1.8", "Nikon", ["Nikon Z"], 35, 35, 1.8, ["prime"], 1, 72500, 900),
  L("nikon-z50-12s", "Nikon Z 50mm f/1.2 S", "Z 50 f/1.2", "Nikon", ["Nikon Z"], 50, 50, 1.2, ["prime"], 1, 195000, 2200),
  L("nikon-z85-12s", "Nikon Z 85mm f/1.2 S", "Z 85 f/1.2", "Nikon", ["Nikon Z"], 85, 85, 1.2, ["prime", "telephoto"], 1, 258000, 2800),
  L("nikon-z105macro", "Nikon Z MC 105mm f/2.8 VR S Macro", "Z 105 macro", "Nikon", ["Nikon Z"], 105, 105, 2.8, ["prime", "macro", "telephoto"], 1, 96000, 1200),
  /* Fujifilm XF (APS-C) */
  L("fuji-xf16-55", "Fujifilm XF 16-55mm f/2.8 R LM WR", "XF 16-55 f/2.8", "Fujifilm", ["Fujifilm X"], 16, 55, 2.8, ["zoom"], 1.5, 96000, 1200),
  L("fuji-xf50-140", "Fujifilm XF 50-140mm f/2.8 R LM OIS WR", "XF 50-140 f/2.8", "Fujifilm", ["Fujifilm X"], 50, 140, 2.8, ["zoom", "telephoto"], 1.5, 138000, 1600),
  L("fuji-xf23", "Fujifilm XF 23mm f/1.4 R LM WR", "XF 23 f/1.4", "Fujifilm", ["Fujifilm X"], 23, 23, 1.4, ["prime"], 1.5, 76000, 1000),
  L("fuji-xf35", "Fujifilm XF 35mm f/1.4 R", "XF 35 f/1.4", "Fujifilm", ["Fujifilm X"], 35, 35, 1.4, ["prime"], 1.5, 54000, 700),
  L("fuji-xf56", "Fujifilm XF 56mm f/1.2 R WR", "XF 56 f/1.2", "Fujifilm", ["Fujifilm X"], 56, 56, 1.2, ["prime", "telephoto"], 1.5, 86000, 1100),
  /* Sigma */
  L("sigma-18-35", "Sigma 18-35mm f/1.8 DC HSM Art (APS-C)", "Sigma 18-35 f/1.8", "Sigma", ["Canon EF"], 18, 35, 1.8, ["zoom"], 1.5, 65000, 900),
  L("sigma-cine18-35", "Sigma Cine 18-35mm T2 PL (cinema zoom)", "Sigma Cine 18-35 T2", "Sigma", ["PL"], 18, 35, 2, ["zoom", "cinema"], 1.5, 320000, 5000),
  L("sigma-24-70art", "Sigma 24-70mm f/2.8 DG DN Art", "Sigma 24-70 f/2.8", "Sigma", ["Sony E"], 24, 70, 2.8, ["zoom"], 1, 105000, 1300),
  L("sigma-35art", "Sigma 35mm f/1.4 DG HSM Art", "Sigma 35 f/1.4", "Sigma", ["Sony E", "Canon EF"], 35, 35, 1.4, ["prime"], 1, 76000, 1000),
  L("sigma-50art", "Sigma 50mm f/1.4 DG HSM Art", "Sigma 50 f/1.4", "Sigma", ["Sony E", "Canon EF"], 50, 50, 1.4, ["prime"], 1, 72000, 900),
  L("sigma-85art", "Sigma 85mm f/1.4 DG DN Art", "Sigma 85 f/1.4", "Sigma", ["Sony E"], 85, 85, 1.4, ["prime", "telephoto"], 1, 96000, 1200),
  L("sigma-150-600", "Sigma 150-600mm f/5-6.3 DG DN OS Sports", "Sigma 150-600", "Sigma", ["Sony E"], 150, 600, 5, ["zoom", "telephoto"], 1, 112000, 1500),
  /* Tamron */
  L("tamron-17-28", "Tamron 17-28mm f/2.8 Di III RXD", "Tamron 17-28 f/2.8", "Tamron", ["Sony E"], 17, 28, 2.8, ["zoom"], 1, 72000, 900),
  L("tamron-28-75", "Tamron 28-75mm f/2.8 Di III VXD G2", "Tamron 28-75 f/2.8", "Tamron", ["Sony E", "Nikon Z"], 28, 75, 2.8, ["zoom"], 1, 76000, 900),
  L("tamron-70-180", "Tamron 70-180mm f/2.8 Di III VC VXD G2", "Tamron 70-180 f/2.8", "Tamron", ["Sony E"], 70, 180, 2.8, ["zoom", "telephoto"], 1, 98000, 1200),
  /* Cinema PL / LPL */
  L("zeiss-cp3-25", "Zeiss CP.3 25mm T2.1 PL", "CP.3 25 T2.1", "Zeiss", ["PL"], 25, 25, 2.1, ["prime", "cinema"], 1, 360000, 6000),
  L("zeiss-cp3-35", "Zeiss CP.3 35mm T2.1 PL", "CP.3 35 T2.1", "Zeiss", ["PL"], 35, 35, 2.1, ["prime", "cinema"], 1, 360000, 6000),
  L("zeiss-cp3-50", "Zeiss CP.3 50mm T2.1 PL", "CP.3 50 T2.1", "Zeiss", ["PL"], 50, 50, 2.1, ["prime", "cinema"], 1, 360000, 6000),
  L("zeiss-cp3-85", "Zeiss CP.3 85mm T2.1 PL", "CP.3 85 T2.1", "Zeiss", ["PL"], 85, 85, 2.1, ["prime", "cinema", "telephoto"], 1, 360000, 6000),
  L("cooke-s4-32", "Cooke S4/i 32mm T2 PL", "Cooke S4 32 T2", "Cooke", ["PL"], 32, 32, 2, ["prime", "cinema"], 1.4, 900000, 12000),
  L("cooke-s4-50", "Cooke S4/i 50mm T2 PL", "Cooke S4 50 T2", "Cooke", ["PL"], 50, 50, 2, ["prime", "cinema"], 1.4, 900000, 12000),
  L("cooke-s4-75", "Cooke S4/i 75mm T2 PL", "Cooke S4 75 T2", "Cooke", ["PL"], 75, 75, 2, ["prime", "cinema", "telephoto"], 1.4, 950000, 12000),
  L("arri-sig35", "ARRI Signature Prime 35mm T1.8 LPL", "Signature 35 T1.8", "ARRI", ["ARRI LPL"], 35, 35, 1.8, ["prime", "cinema"], 0.95, 1800000, 25000),
  L("arri-sig47", "ARRI Signature Prime 47mm T1.8 LPL", "Signature 47 T1.8", "ARRI", ["ARRI LPL"], 47, 47, 1.8, ["prime", "cinema"], 0.95, 1800000, 25000),
  L("arri-sig75", "ARRI Signature Prime 75mm T1.8 LPL", "Signature 75 T1.8", "ARRI", ["ARRI LPL"], 75, 75, 1.8, ["prime", "cinema", "telephoto"], 0.95, 1800000, 25000),
  /* Canon RF additions */
  L("canon-rf100-300", "Canon RF 100-300mm f/2.8L IS USM", "RF 100-300 f/2.8", "Canon", ["Canon RF"], 100, 300, 2.8, ["zoom", "telephoto"], 1, 850000, 9000),
  L("canon-rf10-20", "Canon RF 10-20mm f/4L IS STM", "RF 10-20 f/4", "Canon", ["Canon RF"], 10, 20, 4, ["zoom"], 1, 245000, 2800),
  L("canon-rf35-14", "Canon RF 35mm f/1.4L VCM", "RF 35 f/1.4", "Canon", ["Canon RF"], 35, 35, 1.4, ["prime"], 1, 155000, 1800),
  L("canon-rf135", "Canon RF 135mm f/1.8L IS USM", "RF 135 f/1.8", "Canon", ["Canon RF"], 135, 135, 1.8, ["prime", "telephoto"], 1, 220000, 2500),
  /* Sony FE additions */
  L("sony-fe16-35gm2", "Sony FE 16-35mm f/2.8 GM II", "FE 16-35 f/2.8 II", "Sony", ["Sony E"], 16, 35, 2.8, ["zoom"], 1, 205000, 2400),
  L("sony-fe300gm", "Sony FE 300mm f/2.8 GM OSS", "FE 300 f/2.8", "Sony", ["Sony E"], 300, 300, 2.8, ["prime", "telephoto"], 1, 520000, 6000),
  L("sony-fe85gm2", "Sony FE 85mm f/1.4 GM II", "FE 85 f/1.4 II", "Sony", ["Sony E"], 85, 85, 1.4, ["prime", "telephoto"], 1, 162000, 1900),
  L("sony-fe24-50g", "Sony FE 24-50mm f/2.8 G", "FE 24-50 f/2.8", "Sony", ["Sony E"], 24, 50, 2.8, ["zoom"], 1, 102000, 1200),
  /* Nikon Z additions */
  L("nikon-z135plena", "Nikon Z 135mm f/1.8 S Plena", "Z 135 f/1.8 Plena", "Nikon", ["Nikon Z"], 135, 135, 1.8, ["prime", "telephoto"], 1, 238000, 2700),
  L("nikon-z26", "Nikon Z 26mm f/2.8", "Z 26 f/2.8", "Nikon", ["Nikon Z"], 26, 26, 2.8, ["prime"], 1, 42000, 600),
  L("nikon-z180-600", "Nikon Z 180-600mm f/5.6-6.3 VR", "Z 180-600", "Nikon", ["Nikon Z"], 180, 600, 5.6, ["zoom", "telephoto"], 1, 145000, 1700),
  /* Fujifilm G (medium format) + XF additions */
  L("fuji-gf110", "Fujifilm GF 110mm f/2 R LM WR", "GF 110 f/2", "Fujifilm", ["Fujifilm G"], 110, 110, 2, ["prime", "telephoto"], 0.82, 235000, 2700),
  L("fuji-gf55", "Fujifilm GF 55mm f/1.7 R WR", "GF 55 f/1.7", "Fujifilm", ["Fujifilm G"], 55, 55, 1.7, ["prime"], 0.82, 205000, 2400),
  L("fuji-gf32-64", "Fujifilm GF 32-64mm f/4 R LM WR", "GF 32-64 f/4", "Fujifilm", ["Fujifilm G"], 32, 64, 4, ["zoom"], 0.82, 195000, 2300),
  L("fuji-xf33", "Fujifilm XF 33mm f/1.4 R LM WR", "XF 33 f/1.4", "Fujifilm", ["Fujifilm X"], 33, 33, 1.4, ["prime"], 1.5, 72000, 900),
  /* Sigma / Tamron / Samyang / Viltrox / Zeiss additions */
  L("sigma-35dn", "Sigma 35mm f/1.4 DG DN Art", "Sigma 35 f/1.4 DN", "Sigma", ["Sony E", "L-Mount"], 35, 35, 1.4, ["prime"], 1, 78000, 1000),
  L("sigma-24-70ii", "Sigma 24-70mm f/2.8 DG DN II Art", "Sigma 24-70 f/2.8 II", "Sigma", ["Sony E", "L-Mount"], 24, 70, 2.8, ["zoom"], 1, 108000, 1300),
  L("tamron-35-150", "Tamron 35-150mm f/2-2.8 Di III VXD", "Tamron 35-150 f/2", "Tamron", ["Sony E", "Nikon Z"], 35, 150, 2, ["zoom", "telephoto"], 1, 132000, 1600),
  L("tamron-150-500", "Tamron 150-500mm f/5-6.7 Di III VC VXD", "Tamron 150-500", "Tamron", ["Sony E", "Nikon Z", "Fujifilm X"], 150, 500, 5, ["zoom", "telephoto"], 1, 105000, 1300),
  L("samyang-85ii", "Samyang AF 85mm f/1.4 FE II", "Samyang 85 f/1.4", "Samyang", ["Sony E"], 85, 85, 1.4, ["prime", "telephoto"], 1, 58000, 800),
  L("viltrox-27pro", "Viltrox AF 27mm f/1.2 Pro (APS-C)", "Viltrox 27 f/1.2", "Viltrox", ["Fujifilm X", "Sony E", "Nikon Z"], 27, 27, 1.2, ["prime"], 1.5, 48000, 700),
  L("viltrox-75pro", "Viltrox AF 75mm f/1.2 Pro (APS-C)", "Viltrox 75 f/1.2", "Viltrox", ["Fujifilm X", "Sony E", "Nikon Z"], 75, 75, 1.2, ["prime", "telephoto"], 1.5, 52000, 700),
  L("zeiss-batis85", "Zeiss Batis 85mm f/1.8", "Batis 85 f/1.8", "Zeiss", ["Sony E"], 85, 85, 1.8, ["prime", "telephoto"], 1, 102000, 1200),
  L("zeiss-otus55", "Zeiss Otus 55mm f/1.4 (EF, manual focus)", "Otus 55 f/1.4", "Zeiss", ["Canon EF"], 55, 55, 1.4, ["prime"], 1, 360000, 4000),
  /* L-Mount: Leica + Panasonic */
  L("leica-sl50summilux", "Leica Summilux-SL 50mm f/1.4 ASPH", "Summilux-SL 50 f/1.4", "Leica", ["L-Mount"], 50, 50, 1.4, ["prime"], 1, 455000, 5000),
  L("leica-sl24-70", "Leica Vario-Elmarit-SL 24-70mm f/2.8 ASPH", "Vario-Elmarit-SL 24-70", "Leica", ["L-Mount"], 24, 70, 2.8, ["zoom"], 1, 265000, 3000),
  L("panasonic-spro24-70", "Panasonic Lumix S Pro 24-70mm f/2.8", "S Pro 24-70 f/2.8", "Panasonic", ["L-Mount"], 24, 70, 2.8, ["zoom"], 1, 185000, 2200),
  L("panasonic-s50", "Panasonic Lumix S 50mm f/1.8", "S 50 f/1.8", "Panasonic", ["L-Mount"], 50, 50, 1.8, ["prime"], 1, 42000, 600),
  L("panasonic-spro70-200", "Panasonic Lumix S Pro 70-200mm f/2.8 OIS", "S Pro 70-200 f/2.8", "Panasonic", ["L-Mount"], 70, 200, 2.8, ["zoom", "telephoto"], 1, 235000, 2700),
  /* Hasselblad X (medium format) */
  L("hasselblad-xcd38v", "Hasselblad XCD 38V f/2.5", "XCD 38V f/2.5", "Hasselblad", ["Hasselblad X"], 38, 38, 2.5, ["prime"], 0.82, 295000, 3300),
  L("hasselblad-xcd55v", "Hasselblad XCD 55V f/2.5", "XCD 55V f/2.5", "Hasselblad", ["Hasselblad X"], 55, 55, 2.5, ["prime"], 0.82, 310000, 3500),
  L("hasselblad-xcd90v", "Hasselblad XCD 90V f/2.5", "XCD 90V f/2.5", "Hasselblad", ["Hasselblad X"], 90, 90, 2.5, ["prime", "telephoto"], 0.82, 345000, 4000),
  /* Micro Four Thirds: OM System + Panasonic Leica */
  L("om-45pro", "OM System M.Zuiko 45mm f/1.2 PRO", "M.Zuiko 45 f/1.2", "OM System", ["Micro Four Thirds"], 45, 45, 1.2, ["prime", "telephoto"], 2, 105000, 1300),
  L("om-12-40pro2", "OM System M.Zuiko 12-40mm f/2.8 PRO II", "M.Zuiko 12-40 f/2.8", "OM System", ["Micro Four Thirds"], 12, 40, 2.8, ["zoom"], 2, 98000, 1200),
  L("panasonic-leica25", "Panasonic Leica DG Summilux 25mm f/1.4 II", "Leica DG 25 f/1.4", "Panasonic", ["Micro Four Thirds"], 25, 25, 1.4, ["prime"], 2, 62000, 800),
  L("panasonic-leica10-25", "Panasonic Leica DG 10-25mm f/1.7", "Leica DG 10-25 f/1.7", "Panasonic", ["Micro Four Thirds"], 10, 25, 1.7, ["zoom"], 2, 155000, 1900),
  /* DJI DL (Ronin 4D) + cinema */
  L("dji-dl24", "DJI DL 24mm f/2.8 LS ASPH", "DL 24 f/2.8", "DJI", ["DJI DL"], 24, 24, 2.8, ["prime"], 1, 45000, 600),
  L("dji-dl35", "DJI DL 35mm f/2.8 LS ASPH", "DL 35 f/2.8", "DJI", ["DJI DL"], 35, 35, 2.8, ["prime"], 1, 45000, 600),
  L("dji-dl50", "DJI DL 50mm f/2.8 LS ASPH", "DL 50 f/2.8", "DJI", ["DJI DL"], 50, 50, 2.8, ["prime"], 1, 45000, 600),
  L("dzo-vespid50", "DZO Vespid 50mm T2.1 PL (cinema)", "Vespid 50 T2.1", "DZO", ["PL"], 50, 50, 2.1, ["prime", "cinema"], 1, 135000, 2000),
  L("dji-builtin24", "DJI built-in 24mm f/2.8 (fixed)", "Built-in 24 f/2.8", "DJI", ["Built-in"], 24, 24, 2.8, ["prime"], 1, 0, 0),
];

const bodyById = (id: string): BodyDef => BODIES.find((b) => b.id === id) ?? BODIES[3]!;
const lensById = (id: string): LensDef => LENSES.find((l) => l.id === id) ?? LENSES[10]!;
/** Which body mounts a lens mount can adapt onto. */
const ADAPTER_TARGETS: Record<string, string[]> = {
  "Canon EF": ["Canon RF", "Sony E", "Nikon Z", "Fujifilm X", "Fujifilm G", "L-Mount", "Micro Four Thirds", "ARRI LPL"],
  "PL": ["ARRI LPL", "Canon RF", "Sony E", "Nikon Z", "Fujifilm X", "Fujifilm G", "L-Mount", "Micro Four Thirds"],
  "ARRI LPL": ["Canon RF"],
  "Sony E": ["Nikon Z"],
  "Nikon Z": ["Sony E"],
  /* L-Mount, Micro Four Thirds, Fujifilm G/X, Hasselblad X and DJI DL
     lenses are native-only here — no practical adapter to other bodies. */
};
type LensFit = "native" | "adapter" | null;
function lensFit(body: BodyDef, lens: LensDef): LensFit {
  if (lens.mounts.includes(body.mount)) return "native";
  if (lens.mounts.some((m) => (ADAPTER_TARGETS[m] ?? []).includes(body.mount))) return "adapter";
  return null;
}
const compatibleLenses = (body: BodyDef) =>
  LENSES.map((lens) => ({ lens, fit: lensFit(body, lens) })).filter((x) => x.fit !== null) as
    { lens: LensDef; fit: "native" | "adapter" }[];
/** Effective crop: body sensor, raised by a smaller-coverage lens (crop mode). */
const camCrop = (cam: Item) => Math.max(bodyById(cam.bodyId).crop, lensById(cam.lensId).coverage);
const effFocal = (cam: Item) => Math.round(cam.focal * camCrop(cam));
const fmtINR = (n: number) => `₹${n.toLocaleString("en-IN")}`;


/* ---------------- real lights & mics (researched Dec 2026) ----------------
   Specs from manufacturer pages/datasheets where published (see DATA-PLAN);
   India prices are approximate street/rental figures, editable per item.
   lux1m = published illuminance at 1 m, bare fixture, 100% (5600K where
   bi-colour). Reflector lux is the published figure with the standard
   reflector. Generic entries are labelled estimates, not real models. */
const GEAR_SOURCE_NOTE = "Specs: manufacturer datasheets/pages, checked 22 Dec 2026. Prices: approx. India street / rent-per-day, editable in Equipment.";
interface LightDef {
  id: string; name: string; brand: string; type: string; watts: number;
  lux1m: number; reflectorLux?: number; cri: string; tlci: string;
  cctMin: number; cctMax: number; beamBare: number; beamReflector: number;
  modifiers: string[]; price: number; rent: number; note: string;
}
const LIGHTS: LightDef[] = [
  { id: "aputure-300d2", name: "Aputure LS 300d II", brand: "Aputure", type: "COB LED monolight", watts: 350, lux1m: 11000, reflectorLux: 45000, cri: "96", tlci: "96", cctMin: 5600, cctMax: 5600, beamBare: 120, beamReflector: 55, modifiers: ["bare", "reflector", "softbox", "fresnel", "grid"], price: 68000, rent: 2500, note: "5600K fixed daylight; 80,000 lux @1m with Fresnel 2X spot (published)." },
  { id: "aputure-120d2", name: "Aputure LS 120d II", brand: "Aputure", type: "COB LED monolight", watts: 180, lux1m: 4700, reflectorLux: 7000, cri: "96+", tlci: "97+", cctMin: 5500, cctMax: 5500, beamBare: 120, beamReflector: 55, modifiers: ["bare", "reflector", "softbox", "fresnel", "grid"], price: 52000, rent: 1500, note: "5500K fixed; dims to 1%; up to 67,000 lux @1m with Fresnel 2X spot." },
  { id: "amaran-200xs", name: "amaran 200x S", brand: "amaran", type: "Bi-colour COB LED", watts: 200, lux1m: 6400, reflectorLux: 45400, cri: "95+", tlci: "98+", cctMin: 2700, cctMax: 6500, beamBare: 111, beamReflector: 26, modifiers: ["bare", "reflector", "softbox", "fresnel", "grid"], price: 43990, rent: 1000, note: "200W output (229W max draw), 17,000 lm, Bowens mount, Sidus Link app." },
  { id: "godox-sl60w", name: "Godox SL60W", brand: "Godox", type: "COB LED video light", watts: 60, lux1m: 4100, cri: ">95", tlci: ">90", cctMin: 5600, cctMax: 5600, beamBare: 120, beamReflector: 55, modifiers: ["bare", "reflector", "softbox", "grid"], price: 10414, rent: 500, note: "5600K±300K fixed, 4,500 lm, Bowens mount, dims 10–100% (sim allows 0–100)." },
  { id: "nanlite-forza60b2", name: "Nanlite Forza 60B II", brand: "Nanlite", type: "Bi-colour LED spotlight", watts: 72, lux1m: 2577, reflectorLux: 14350, cri: "96", tlci: "98", cctMin: 2700, cctMax: 6500, beamBare: 120, beamReflector: 55, modifiers: ["bare", "reflector", "softbox", "fresnel", "grid"], price: 42000, rent: 800, note: "Compact 0.7kg head; 34,700 lux @1m with FL-11 Fresnel; battery grip option." },
  { id: "generic-tube", name: "LED Tube Light (generic estimate)", brand: "Generic", type: "RGB/bi-colour tube", watts: 30, lux1m: 1800, cri: "≈95", tlci: "≈95", cctMin: 2700, cctMax: 6500, beamBare: 120, beamReflector: 120, modifiers: ["bare", "grid"], price: 12000, rent: 400, note: "Generic estimate — accent/rim tube, soft wide throw." },
  { id: "generic-practical", name: "Practical Lamp (generic estimate)", brand: "Generic", type: "In-frame practical", watts: 60, lux1m: 800, cri: "≈90", tlci: "≈90", cctMin: 2700, cctMax: 3200, beamBare: 160, beamReflector: 160, modifiers: ["bare"], price: 3000, rent: 200, note: "Generic estimate — table lamp / bulb seen in frame." },
  { id: "generic-ring", name: "Ring Light (generic estimate)", brand: "Generic", type: "LED ring", watts: 45, lux1m: 2200, cri: "≈95", tlci: "≈95", cctMin: 3200, cctMax: 5600, beamBare: 110, beamReflector: 110, modifiers: ["bare"], price: 6000, rent: 300, note: "Generic estimate — flat beauty fill around the lens." },
  { id: "generic-hmi", name: "HMI 575W Fresnel (generic estimate)", brand: "Generic", type: "HMI discharge fresnel", watts: 575, lux1m: 9000, cri: "≈90", tlci: "≈90", cctMin: 5600, cctMax: 5600, beamBare: 60, beamReflector: 40, modifiers: ["bare", "fresnel", "grid"], price: 180000, rent: 4000, note: "Generic estimate — hard daylight punch, rental-house staple." },
  { id: "generic-bounce", name: "Reflector / Bounce (generic estimate)", brand: "Generic", type: "Passive reflector", watts: 0, lux1m: 1200, cri: "—", tlci: "—", cctMin: 2700, cctMax: 7500, beamBare: 100, beamReflector: 100, modifiers: ["bare"], price: 2500, rent: 200, note: "Passive — returns a share of the key; lux here is an estimate of that return." },
];
const lightById = (id?: string): LightDef => LIGHTS.find((l) => l.id === id) ?? LIGHTS[2]!;
const MODIFIERS: Record<string, { label: string; mult: number; beam?: number; note: string }> = {
  bare: { label: "Bare fixture", mult: 1, note: "Published bare lux @1m" },
  reflector: { label: "Standard reflector", mult: 4, note: "Published reflector lux where available" },
  softbox: { label: "Softbox / diffusion", mult: 0.35, beam: 90, note: "≈65% loss, much softer (estimate)" },
  fresnel: { label: "Fresnel spot", mult: 6, beam: 25, note: "Focused spot, hard edge (estimate; published spot lux in note)" },
  grid: { label: "Grid / barn doors", mult: 0.6, beam: 40, note: "Controls spill (estimate)" },
  flag: { label: "Flag / cutter", mult: 0.45, beam: 55, note: "Cuts spill off walls & background (estimate)" },
  negative: { label: "Negative fill", mult: 0.18, beam: 70, note: "Black solid eats bounce — deeper shadow side (estimate)" },
  diffusion: { label: "Diffusion frame (216/250)", mult: 0.5, beam: 100, note: "≈1 stop loss, wraps like a window (estimate)" },
  bounce: { label: "Bounce (ultrabounce / beadboard)", mult: 0.3, beam: 110, note: "Returned key, soft and motivated (estimate)" },
  beauty: { label: "Beauty dish", mult: 0.55, beam: 70, note: "Crisp wrap with a defined shadow edge (estimate)" },
  stripbox: { label: "Stripbox", mult: 0.4, beam: 60, note: "Narrow soft source — edge/rim control (estimate)" },
  octabox: { label: "Octabox", mult: 0.32, beam: 95, note: "Round catchlight, very soft key (estimate)" },
  umbrella: { label: "Umbrella", mult: 0.45, beam: 110, note: "Broad soft spread, some spill (estimate)" },
  snoot: { label: "Snoot", mult: 0.18, beam: 18, note: "Tight spot pool, hard falloff (estimate)" },
};
/* ---- Lighting Lab: colour gels --------------------------------------
   CTO/CTB correction gels shift colour temperature by their published
   mired shift (Lee-style values) and eat light; creative gels tint the
   light's contribution and transmit only part of the output. Transmission
   figures are labelled estimates in-app, like the modifier losses. */
interface GelDef {
  id: string; label: string; short: string; color: string;
  transmission: number; mired: number; creative?: boolean;
}
const GELS: GelDef[] = [
  { id: "cto-quarter", label: "¼ CTO — gentle warm", short: "¼ CTO", color: "#ffc98a", transmission: 0.82, mired: 42 },
  { id: "cto-half", label: "½ CTO — warm", short: "½ CTO", color: "#ffab52", transmission: 0.68, mired: 81 },
  { id: "cto-full", label: "Full CTO — daylight to tungsten", short: "CTO", color: "#ff8a2a", transmission: 0.52, mired: 159 },
  { id: "ctb-quarter", label: "¼ CTB — gentle cool", short: "¼ CTB", color: "#cfe4ff", transmission: 0.8, mired: -35 },
  { id: "ctb-half", label: "½ CTB — cool", short: "½ CTB", color: "#9cc4ff", transmission: 0.64, mired: -68 },
  { id: "ctb-full", label: "Full CTB — tungsten to daylight", short: "CTB", color: "#6ea8ff", transmission: 0.45, mired: -137 },
  { id: "red", label: "Red — creative", short: "Red", color: "#e83a30", transmission: 0.35, mired: 0, creative: true },
  { id: "orange", label: "Orange — creative", short: "Orange", color: "#f2762e", transmission: 0.55, mired: 0, creative: true },
  { id: "magenta", label: "Magenta — creative", short: "Magenta", color: "#d93a8c", transmission: 0.4, mired: 0, creative: true },
  { id: "blue", label: "Blue — creative", short: "Blue", color: "#2e5fe8", transmission: 0.35, mired: 0, creative: true },
  { id: "teal", label: "Teal — creative", short: "Teal", color: "#1fa8a0", transmission: 0.45, mired: 0, creative: true },
  { id: "green", label: "Green — creative", short: "Green", color: "#3fae4a", transmission: 0.5, mired: 0, creative: true },
];
const gelById = (id?: string): GelDef | null => GELS.find((g) => g.id === id) ?? null;
/** Colour temperature after the gel (mired shift; creative gels keep K). */
function effTempK(light: Item): number {
  const gel = gelById(light.gel);
  if (!gel || gel.mired === 0) return light.tempK;
  return Math.round(1_000_000 / (1_000_000 / Math.max(1000, light.tempK) + gel.mired));
}
/** Fraction of full output this light actually emits: dimmer % in
    continuous mode, 2^-stops in flash mode, × gel transmission, 0 when
    muted. Solo is contextual (it mutes the *other* lights) and is applied
    by callers that can see the whole rig. */
function lightPower01(light: Item): number {
  if (light.lightOff) return 0;
  const base = light.lightMode === "flash"
    ? Math.pow(2, -Math.min(8, Math.max(0, light.flashStops ?? 2)))
    : Math.min(100, Math.max(0, light.intensity)) / 100;
  return base * (gelById(light.gel)?.transmission ?? 1);
}
/** Flash power readout the way strobes show it: 1/1 … 1/256, with ⅓-stop
    steps as e.g. "1/4 −0.3". */
function flashLabel(stops: number): string {
  const s = Math.min(8, Math.max(0, stops));
  const base = Math.floor(s);
  const frac = s - base;
  const denom = Math.pow(2, base);
  return frac < 0.05 ? `1/${denom}` : `1/${denom} −${frac.toFixed(1)}`;
}
/** One-line power readout used in lists and plan labels. */
function lightPowerLabel(light: Item): string {
  if (light.lightOff) return "off";
  return light.lightMode === "flash"
    ? `flash ${flashLabel(light.flashStops ?? 2)}`
    : `${light.intensity}%`;
}
/* Cinema light roles — what the source is doing in the scene, and why
   it exists (motivation). Inferred from label/gear until set explicitly. */
const LIGHT_ROLES = [
  ["key", "Key"], ["fill", "Fill"], ["rim", "Rim / back"],
  ["practical", "Practical"], ["sun-moon", "Sun / moon"],
  ["negative", "Negative fill"],
] as const;
const roleLabel = (r?: string) => LIGHT_ROLES.find(([v]) => v === r)?.[1] ?? "Key";
function inferRole(light: Item): string {
  if (light.role) return light.role;
  const l = light.label.toLowerCase();
  if (light.modifier === "negative" || l.includes("negative")) return "negative";
  if (light.gearId === "generic-practical" || l.includes("practical") || l.includes("pendant") || l.includes("lamp")) return "practical";
  if (l.includes("rim") || l.includes("back")) return "rim";
  if (l.includes("fill") || l.includes("bounce") || l.includes("reflector")) return "fill";
  if (light.gearId === "generic-hmi" || l.includes("hmi") || l.includes("sun") || l.includes("moon")) return "sun-moon";
  return "key";
}
/** Add-a-light list (Lighting tab): modifier-first, like a pro editor.
    Each entry places a real fixture with that modifier, aimed at the actor. */
const ADD_LIGHTS: { label: string; lib: string; modifier: string; gel?: string; role: string; hint: string }[] = [
  { label: "Softbox", lib: "Softbox", modifier: "softbox", role: "key", hint: "Soft key" },
  { label: "Beauty dish", lib: "Key LED Panel", modifier: "beauty", role: "key", hint: "Crisp beauty key" },
  { label: "Stripbox", lib: "Key LED Panel", modifier: "stripbox", role: "rim", hint: "Edge / rim strip" },
  { label: "Octabox", lib: "Softbox", modifier: "octabox", role: "key", hint: "Round soft key" },
  { label: "Umbrella", lib: "Fill Light", modifier: "umbrella", role: "fill", hint: "Broad soft fill" },
  { label: "Fresnel", lib: "Fresnel Spot", modifier: "fresnel", role: "key", hint: "Hard spot punch" },
  { label: "RGB tube", lib: "Tube Light", modifier: "bare", gel: "teal", role: "rim", hint: "Colour accent" },
  { label: "Snoot", lib: "Fresnel Spot", modifier: "snoot", role: "key", hint: "Tight pool of light" },
  { label: "Flag / cutter", lib: "Bounce / Reflector", modifier: "flag", role: "negative", hint: "Cuts spill" },
  { label: "Diffusion frame", lib: "Softbox", modifier: "diffusion", role: "key", hint: "Window-soft key" },
  { label: "Bounce", lib: "Bounce / Reflector", modifier: "bounce", role: "fill", hint: "Returned key" },
  { label: "Negative fill", lib: "Bounce / Reflector", modifier: "negative", role: "negative", hint: "Eats bounce" },
];
/** Actor blocking actions (Scene tab) — cinema beats mapped onto the
    figure poses the Frame / plan / 3D renderers already draw. */
const BLOCKING_ACTIONS: { label: string; pose: string; hint: string }[] = [
  { label: "Dialogue two-shot", pose: "pair", hint: "Turned to partner, arm in play" },
  { label: "Over-shoulder", pose: "standing", hint: "Foreground shoulder for OTS" },
  { label: "Entrance / walk-in", pose: "walking", hint: "Mid-stride entrance mark" },
  { label: "Seated interview", pose: "seated", hint: "Chair / sofa dialogue" },
  { label: "Hero standing", pose: "standing", hint: "Classic standing mark" },
  { label: "Performance", pose: "dancing", hint: "Dance / stage energy" },
  { label: "Reclining / bed scene", pose: "reclining", hint: "Lying / reclined beat" },
  { label: "Auto blocking", pose: "auto", hint: "Seated at furniture, else standing" },
];
/** Ambient / studio brightness as 0..1 (house lights toggle × %). */
const ambient01 = (scene: SceneSettings) =>
  scene.houseLights ? Math.min(100, Math.max(0, scene.ambient ?? 50)) / 100 : 0;
interface MicDef {
  id: string; name: string; brand: string; type: string; pattern: string;
  switchable?: boolean; freq: string; sensDb: number; sensLabel: string;
  maxSpl: string; noise: string; connector: string; price: number; rent: number;
  recGain: number; maxGain: number; idealM: [number, number]; note: string;
}
const MICS: MicDef[] = [
  { id: "shure-sm7b", name: "Shure SM7B", brand: "Shure", type: "Dynamic broadcast", pattern: "cardioid", freq: "50 Hz – 20 kHz", sensDb: -59, sensLabel: "−59 dBV/Pa (1.12 mV)", maxSpl: "Not specified (dynamic, very high)", noise: "— (passive dynamic)", connector: "XLR", price: 44300, rent: 800, recGain: 60, maxGain: 75, idealM: [0.08, 0.3], note: "Podcast standard. Low output — needs ~60 dB of clean preamp gain; work it close." },
  { id: "rode-nt1", name: "Rode NT1 (5th Gen)", brand: "Rode", type: "Large-diaphragm condenser", pattern: "cardioid", freq: "20 Hz – 20 kHz", sensDb: -32, sensLabel: "−32 dB re 1 V/Pa (25 mV)", maxSpl: "142 dB SPL", noise: "4 dBA self-noise", connector: "XLR + USB-C (32-bit float)", price: 22790, rent: 600, recGain: 34, maxGain: 65, idealM: [0.15, 0.4], note: "Very quiet condenser — detailed, but hears the room; treat the space." },
  { id: "rode-ntusb-plus", name: "Rode NT-USB+", brand: "Rode", type: "USB condenser", pattern: "cardioid", freq: "20 Hz – 20 kHz", sensDb: -38, sensLabel: "Not published (USB, internal preamp)", maxSpl: "118 dB SPL (10% THD)", noise: "Revolution Preamp (low noise)", connector: "USB-C, 24-bit/48 kHz", price: 21750, rent: 500, recGain: 40, maxGain: 65, idealM: [0.15, 0.4], note: "Plug-and-play desk mic with headphone monitoring; gain here is the USB input gain." },
  { id: "sennheiser-mkh416", name: "Sennheiser MKH 416", brand: "Sennheiser", type: "RF condenser shotgun", pattern: "supercardioid", freq: "40 Hz – 20 kHz", sensDb: -32, sensLabel: "25 mV/Pa (−32 dBV/Pa)", maxSpl: "130 dB SPL", noise: "13 dBA equivalent", connector: "XLR, 48V phantom", price: 85000, rent: 1500, recGain: 34, maxGain: 65, idealM: [0.4, 1.5], note: "Film boom standard — super-cardioid/lobar rejects sides; aim precisely at the mouth." },
  { id: "rode-wireless-go2", name: "Rode Wireless GO II", brand: "Rode", type: "Wireless lav system", pattern: "omni", freq: "50 Hz – 20 kHz", sensDb: -40, sensLabel: "Internal (20 dB preamp gain)", maxSpl: "100 dB SPL", noise: "22 dBA equivalent", connector: "Wireless → 3.5mm / USB-C", price: 28000, rent: 700, recGain: 24, maxGain: 45, idealM: [0.12, 0.3], note: "Clip-on omni TX, 200 m line-of-sight range; distance = chest to mouth." },
  { id: "dji-mic2", name: "DJI Mic 2", brand: "DJI", type: "Wireless lav system", pattern: "omni", freq: "50 Hz – 20 kHz (100 Hz low-cut on)", sensDb: -40, sensLabel: "Internal (32-bit float recording)", maxSpl: "120 dB SPL", noise: "21 dBA equivalent", connector: "Wireless → USB-C / Lightning / 3.5mm", price: 29200, rent: 700, recGain: 24, maxGain: 45, idealM: [0.12, 0.3], note: "2 TX + RX + case price; 28 g transmitters, internal recording safety net." },
  { id: "zoom-h6", name: "Zoom H6 (XY capsule)", brand: "Zoom", type: "Handy recorder, XY pair", pattern: "cardioid", freq: "Recorder 24-bit/96 kHz", sensDb: -41, sensLabel: "−41 dB @1 Pa (XYH-6 capsule)", maxSpl: "136 dB SPL", noise: "EIN −120 dBu (inputs)", connector: "4× XLR/TRS + USB interface", price: 32000, rent: 800, recGain: 42, maxGain: 55, idealM: [0.3, 1.2], note: "XY unidirectional pair + 4 XLR inputs — room/ambience and backup recorder." },
  { id: "generic-multipattern", name: "Multi-pattern condenser (generic estimate)", brand: "Generic", type: "Switchable-pattern condenser", pattern: "figure-8", switchable: true, freq: "≈20 Hz – 20 kHz", sensDb: -36, sensLabel: "≈−36 dBV/Pa (estimate)", maxSpl: "≈130 dB SPL", noise: "≈12 dBA", connector: "XLR, 48V phantom", price: 29000, rent: 600, recGain: 38, maxGain: 65, idealM: [0.2, 0.6], note: "Generic estimate — switch cardioid / omni / figure-8 to hear the pattern change." },
];
const micById = (id?: string): MicDef => MICS.find((m) => m.id === id) ?? MICS[0]!;
const patternLabel = (p: string) => p === "omni" ? "Omnidirectional" : p === "figure-8" ? "Figure-8" : p === "supercardioid" ? "Super-cardioid / lobar" : "Cardioid";
/* Extra published body/lens data (video, weight, ISO range, focus). */
const BODY_EXTRA: Record<string, { video: string; weight: string; iso: string }> = {
  "canon-r5": { video: "8K30 RAW · 4K120", weight: "738 g (with battery)", iso: "ISO 100–51,200 (exp. 102,400)" },
  "canon-r6ii": { video: "4K60 10-bit", weight: "≈670 g", iso: "ISO 100–102,400" },
  "sony-a7iv": { video: "4K30 full-frame · 4K60 crop", weight: "658 g", iso: "ISO 100–51,200" },
  "sony-a7siii": { video: "4K120 10-bit", weight: "699 g", iso: "ISO 80–102,400 (exp. 409,600)" },
  "sony-fx3": { video: "4K120 10-bit 4:2:2", weight: "715 g (with battery)", iso: "ISO 80–102,400 · dual base 800/12,800" },
  "nikon-z8": { video: "8K60 RAW · 4K120", weight: "910 g", iso: "ISO 64–25,600" },
  "nikon-z6iii": { video: "6K60 RAW · 4K120", weight: "760 g", iso: "ISO 100–64,000" },
  "fuji-xt5": { video: "6.2K30 · 4K60 crop", weight: "557 g", iso: "ISO 125–12,800" },
  "bmpcc6k": { video: "6K50 BRAW", weight: "≈1.12 kg", iso: "ISO 100–25,600 · dual native 400/3,200" },
  "arri-mini-lf": { video: "4.5K up to 40 fps ARRIRAW", weight: "≈2.6 kg body", iso: "EI 160–3,200" },
  "red-komodo": { video: "6K40 REDCODE RAW", weight: "≈950 g body", iso: "ISO 250–12,800 (base 800)" },
  "dji-mavic3": { video: "5.1K50 · 4K120", weight: "958 g", iso: "ISO 100–6,400" },
  "canon-r5ii": { video: "8K60 RAW · 4K120", weight: "746 g (with battery)", iso: "ISO 100–51,200" },
  "canon-r3": { video: "6K60 RAW · 4K120", weight: "1,015 g (with battery)", iso: "ISO 100–102,400" },
  "canon-c400": { video: "6K60 Cinema RAW Light · 4K120", weight: "≈1.55 kg body", iso: "ISO 160–25,600 · triple base 800/3,200/12,800" },
  "sony-a1ii": { video: "8K30 · 4K120", weight: "743 g (with battery)", iso: "ISO 100–32,000" },
  "sony-a7rv": { video: "8K24 · 4K60 crop", weight: "723 g (with battery)", iso: "ISO 100–32,000" },
  "sony-fx6": { video: "DCI 4K60 · UHD 4K120", weight: "890 g body", iso: "Dual base ISO 800/12,800" },
  "sony-zve1": { video: "4K60 · 4K120 (upgrade)", weight: "483 g (with battery)", iso: "ISO 80–102,400" },
  "nikon-z9": { video: "8.3K60 RAW · 4K120", weight: "1,340 g (with battery)", iso: "ISO 64–25,600" },
  "nikon-zf": { video: "4K30 FX · 4K60 DX crop", weight: "710 g (with battery)", iso: "ISO 100–64,000" },
  "fuji-gfx100ii": { video: "8K30 · 4K60", weight: "948 g (with battery)", iso: "ISO 80–12,800" },
  "fuji-xh2s": { video: "6.2K30 open gate · 4K120", weight: "660 g (with battery)", iso: "ISO 160–12,800" },
  "panasonic-s5iix": { video: "6K30 · 4K60", weight: "740 g (with battery)", iso: "ISO 100–51,200" },
  "panasonic-gh7": { video: "5.7K60 · 4K120", weight: "805 g (with battery)", iso: "ISO 100–25,600 stills · 100–12,800 video" },
  "om-om1ii": { video: "4K60", weight: "599 g (with battery)", iso: "ISO 200–25,600" },
  "leica-sl3": { video: "8K30", weight: "769 g body (no battery)", iso: "ISO 50–100,000" },
  "hasselblad-x2d": { video: "Stills only — no video", weight: "895 g (with battery)", iso: "ISO 64–25,600" },
  "bmpcc-pyxis6k": { video: "6K open gate 36fps · 6K 2.4:1 60fps", weight: "≈1.5 kg body (L-Mount)", iso: "ISO 100–25,600 · dual native 400/3,200" },
  "red-vraptor-x": { video: "8K120 REDCODE RAW", weight: "≈1.83 kg body", iso: "ISO 250–12,800 (base 800)" },
  "arri-alexa35": { video: "4.6K75 open gate ARRIRAW", weight: "2.9 kg body", iso: "EI 160–6,400 (base 800)" },
  "dji-ronin4d": { video: "6K60 · 4K120", weight: "4.67 kg combo (excl. lens)", iso: "EI 200–12,800 · dual native 800/5,000" },
};
const LENS_EXTRA: Record<string, { weight: string; minFocus: string }> = {
  "sony-fe24-70gm2": { weight: "695 g", minFocus: "0.21 m @24mm · 0.30 m @70mm" },
  "canon-rf24-70": { weight: "900 g", minFocus: "0.21 m" },
  "nikon-z24-70s": { weight: "805 g", minFocus: "0.38 m" },
  "canon-rf100-300": { weight: "2,590 g", minFocus: "1.8 m" },
  "canon-rf10-20": { weight: "570 g", minFocus: "0.25 m" },
  "canon-rf35-14": { weight: "555 g", minFocus: "0.28 m" },
  "canon-rf135": { weight: "935 g", minFocus: "0.70 m" },
  "sony-fe16-35gm2": { weight: "547 g", minFocus: "0.22 m" },
  "sony-fe300gm": { weight: "1,470 g", minFocus: "2.0 m" },
  "sony-fe85gm2": { weight: "642 g", minFocus: "0.85 m" },
  "sony-fe24-50g": { weight: "440 g", minFocus: "0.19 m @24mm" },
  "nikon-z135plena": { weight: "995 g", minFocus: "0.82 m" },
  "nikon-z26": { weight: "125 g", minFocus: "0.20 m" },
  "nikon-z180-600": { weight: "1,955 g", minFocus: "1.3 m @180mm" },
  "fuji-gf110": { weight: "1,010 g", minFocus: "0.90 m" },
  "fuji-gf55": { weight: "780 g", minFocus: "0.50 m" },
  "fuji-gf32-64": { weight: "875 g", minFocus: "0.50 m" },
  "fuji-xf33": { weight: "360 g", minFocus: "0.30 m" },
  "sigma-35dn": { weight: "640 g (E) / 645 g (L)", minFocus: "0.30 m" },
  "sigma-24-70ii": { weight: "735 g (E) / 745 g (L)", minFocus: "0.17 m @24mm" },
  "tamron-35-150": { weight: "1,165 g (E) / 1,190 g (Z)", minFocus: "0.33 m @35mm" },
  "tamron-150-500": { weight: "≈1,720 g", minFocus: "0.60 m @150mm" },
  "samyang-85ii": { weight: "509 g", minFocus: "0.85 m" },
  "viltrox-27pro": { weight: "560 g (X)", minFocus: "0.28 m" },
  "viltrox-75pro": { weight: "≈670 g (X)", minFocus: "0.88 m" },
  "zeiss-batis85": { weight: "452 g", minFocus: "0.80 m" },
  "zeiss-otus55": { weight: "1,030 g", minFocus: "0.50 m" },
  "leica-sl50summilux": { weight: "1,065 g", minFocus: "0.60 m" },
  "leica-sl24-70": { weight: "856 g", minFocus: "0.18 m" },
  "panasonic-spro24-70": { weight: "935 g", minFocus: "0.37 m" },
  "panasonic-s50": { weight: "300 g", minFocus: "0.45 m" },
  "panasonic-spro70-200": { weight: "1,570 g", minFocus: "0.95 m" },
  "hasselblad-xcd38v": { weight: "350 g", minFocus: "0.30 m" },
  "hasselblad-xcd55v": { weight: "372 g", minFocus: "0.45 m" },
  "hasselblad-xcd90v": { weight: "551 g", minFocus: "0.67 m" },
  "om-45pro": { weight: "410 g", minFocus: "0.50 m" },
  "om-12-40pro2": { weight: "382 g", minFocus: "0.20 m" },
  "panasonic-leica25": { weight: "205 g", minFocus: "0.30 m" },
  "panasonic-leica10-25": { weight: "690 g", minFocus: "0.28 m" },
  "dji-dl24": { weight: "178 g", minFocus: "0.65 m" },
  "dji-dl35": { weight: "180 g", minFocus: "0.85 m" },
  "dji-dl50": { weight: "182 g", minFocus: "0.93 m" },
  "dzo-vespid50": { weight: "732 g", minFocus: "0.37 m" },
};
/** Manual-focus-only glass that is not labelled cinema. */
const MF_ONLY_LENSES = new Set(["zeiss-otus55"]);
const lensFocusType = (l: LensDef) => l.types.includes("cinema") ? "Manual focus (cinema)"
  : MF_ONLY_LENSES.has(l.id) ? "Manual focus only" : "Autofocus + manual override";

/* ---------------- grouped gear dropdowns ----------------
   Camera bodies grouped by brand, lenses grouped by type — one tidy
   dropdown each, with search inside, instead of long flat lists. */
interface GearOption {
  id: string; label: string; secondary: string;
  badge?: string; badgeTone?: "native" | "adapter"; searchText: string;
}
interface GearGroup { heading: string; options: GearOption[] }
const focalRange = (l: LensDef) => (l.minF === l.maxF ? `${l.minF}mm prime` : `${l.minF}–${l.maxF}mm`);
const BODY_BRAND_ORDER = ["Canon", "Sony", "Nikon", "Fujifilm", "Panasonic", "OM System", "Leica", "Hasselblad", "Blackmagic", "ARRI", "RED", "DJI"];
function bodyGroups(): GearGroup[] {
  return BODY_BRAND_ORDER
    .map((brand) => ({
      heading: brand,
      options: BODIES.filter((b) => b.brand === brand).map((b) => ({
        id: b.id, label: b.name,
        secondary: `${b.sensor} · ${b.mount} · ${fmtINR(b.rent)}/day`,
        searchText: `${b.name} ${b.brand} ${b.mount} ${b.sensor} ${b.note}`.toLowerCase(),
      })),
    }))
    .filter((g) => g.options.length > 0);
}
/** Each lens sits in exactly one group: its most specific type. */
const lensGroupType = (l: LensDef): LensType =>
  l.types.includes("macro") ? "macro"
    : l.types.includes("cinema") ? "cinema"
    : l.types.includes("telephoto") ? "telephoto"
    : l.types.includes("prime") ? "prime" : "zoom";
const LENS_GROUP_ORDER: [LensType, string][] = [
  ["zoom", "Zoom lenses"], ["prime", "Prime lenses"], ["telephoto", "Telephoto lenses"],
  ["macro", "Macro lenses"], ["cinema", "Cinema lenses"],
];
function lensGroups(body: BodyDef): GearGroup[] {
  const compat = compatibleLenses(body);
  return LENS_GROUP_ORDER
    .map(([type, heading]) => ({
      heading,
      options: compat
        .filter(({ lens }) => lensGroupType(lens) === type)
        .sort((a, b) => a.lens.minF - b.lens.minF || a.lens.maxF - b.lens.maxF
          || a.lens.name.localeCompare(b.lens.name))
        .map(({ lens: l, fit }) => ({
          id: l.id, label: l.name,
          secondary: `${focalRange(l)} · f/${l.maxAp} · ${l.mounts.join(" / ")} · ${l.types.join(" · ")}`
            + (l.rent > 0 ? ` · ${fmtINR(l.rent)}/day` : " · included"),
          badge: fit === "native" ? "Native" : "Adapter",
          badgeTone: fit,
          searchText: `${l.name} ${l.short} ${l.brand} ${l.mounts.join(" ")} ${l.types.join(" ")} `
            + `${l.minF}mm ${l.maxF}mm ${l.minF}-${l.maxF} f/${l.maxAp} ${fit}`.toLowerCase(),
        })),
    }))
    .filter((g) => g.options.length > 0);
}

function lightGroups(): GearGroup[] {
  const brands = [...new Set(LIGHTS.map((l) => l.brand))];
  return brands.map((brand) => ({
    heading: brand,
    options: LIGHTS.filter((l) => l.brand === brand).map((l) => ({
      id: l.id, label: l.name,
      secondary: `${l.watts}W · ${l.lux1m.toLocaleString("en-IN")} lux @1m bare · CRI ${l.cri} · ${l.cctMin === l.cctMax ? `${l.cctMin}K` : `${l.cctMin}–${l.cctMax}K`} · ${fmtINR(l.rent)}/day`,
      searchText: `${l.name} ${l.brand} ${l.type} ${l.watts}w lux cri`.toLowerCase(),
    })),
  }));
}
function micGroups(): GearGroup[] {
  const brands = [...new Set(MICS.map((m) => m.brand))];
  return brands.map((brand) => ({
    heading: brand,
    options: MICS.filter((m) => m.brand === brand).map((m) => ({
      id: m.id, label: m.name,
      secondary: `${patternLabel(m.pattern)} · ${m.freq} · ${m.connector} · ${fmtINR(m.rent)}/day`,
      searchText: `${m.name} ${m.brand} ${m.type} ${m.pattern} ${m.connector}`.toLowerCase(),
    })),
  }));
}
function GearDropdown(props: {
  ariaLabel: string; triggerLabel: string; triggerSecondary?: string;
  triggerBadge?: string; triggerBadgeTone?: "native" | "adapter";
  groups: GearGroup[]; selectedId: string; onSelect: (id: string) => void;
  searchLabel: string; searchPlaceholder: string; emptyText: string;
  footer?: string; disabled?: boolean; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState<{ left: number; width: number; maxHeight: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shownGroups = props.groups
    .map((g) => ({
      ...g,
      options: tokens.length === 0 ? g.options
        : g.options.filter((o) => tokens.every((t) =>
          o.searchText.includes(t) || o.label.toLowerCase().includes(t)
          || g.heading.toLowerCase().includes(t))),
    }))
    .filter((g) => g.options.length > 0);
  const shownCount = shownGroups.reduce((n, g) => n + g.options.length, 0);
  const totalCount = props.groups.reduce((n, g) => n + g.options.length, 0);

  const close = (refocus = false) => {
    setOpen(false); setQuery("");
    if (refocus) triggerRef.current?.focus();
  };
  const openPanel = () => {
    const r = triggerRef.current?.getBoundingClientRect();
    if (r) {
      const width = Math.min(Math.max(r.width, 392), window.innerWidth - 16);
      const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - width - 8));
      const below = window.innerHeight - r.bottom - 14;
      const above = r.top - 14;
      setPos(below >= 300 || below >= above
        ? { left, width, top: r.bottom + 6, maxHeight: Math.max(220, Math.min(452, below)) }
        : { left, width, bottom: window.innerHeight - r.top + 6, maxHeight: Math.max(220, Math.min(452, above)) });
    }
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const openedAt = Date.now();
    if (window.matchMedia("(pointer: fine)").matches) searchRef.current?.focus({ preventScroll: true });
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !triggerRef.current?.contains(t)) close();
    };
    const onResize = () => close();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      if (Date.now() - openedAt < 350) return; // ignore the scroll that revealed the trigger
      close();
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = (id: string) => { props.onSelect(id); close(true); };
  const badgeCls = (tone?: "native" | "adapter") =>
    `shrink-0 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${tone === "adapter"
      ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300/60" : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70"}`;

  return (
    <div className="relative">
      <button type="button" ref={triggerRef} disabled={props.disabled}
        aria-label={props.ariaLabel} aria-haspopup="listbox" aria-expanded={open}
        title={props.triggerLabel}
        className={`flex w-full items-center gap-2 rounded-[4px] border bg-[var(--surface)] text-left transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-50 ${open ? "border-[var(--accent-bright)] ring-[3px] ring-[color-mix(in_srgb,var(--accent-bright)_18%,transparent)]" : "border-[var(--border)] hover:border-[var(--border-strong)]"} ${props.compact ? "px-3 py-2" : "px-3.5 py-2.5"}`}
        onClick={() => (open ? close() : openPanel())}>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={`min-w-0 font-semibold leading-snug ${props.compact ? "text-[12.5px] [overflow-wrap:anywhere]" : "truncate text-[13.5px]"}`}>
              {props.triggerLabel}
            </span>
            {props.triggerBadge && <span className={badgeCls(props.triggerBadgeTone)}>{props.triggerBadge}</span>}
          </span>
          {props.triggerSecondary && (
            <span className={`block text-[11.5px] font-normal leading-snug text-[var(--dim)] ${props.compact ? "[overflow-wrap:anywhere]" : "truncate"}`}>{props.triggerSecondary}</span>
          )}
        </span>
        <span aria-hidden className={`shrink-0 text-[12px] text-[var(--dim)] transition-transform ${open ? "rotate-180" : ""}`}>▾</span>
      </button>
      {open && pos && (
        <div ref={panelRef}
          className="ss-pop ss-gear-panel fixed z-[70] flex flex-col overflow-hidden rounded-[4px] border border-[var(--border)] bg-[var(--surface)] shadow-[7px_7px_0_rgba(29,25,18,0.14)]"
          style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.stopPropagation(); close(true); return; }
            if (e.key === "Enter" && e.target === searchRef.current) {
              const first = shownGroups[0]?.options[0];
              if (first) { e.preventDefault(); pick(first.id); }
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
            const opts = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
            if (opts.length === 0) return;
            e.preventDefault();
            const i = opts.indexOf(document.activeElement as HTMLButtonElement);
            const next = e.key === "Home" ? opts[0]
              : e.key === "End" ? opts[opts.length - 1]
              : e.key === "ArrowDown" ? opts[Math.min(opts.length - 1, i + 1)]
              : i <= 0 ? null : opts[i - 1];
            if (next) next.focus(); else searchRef.current?.focus();
          }}>
          <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface2)]/60 p-2.5">
            <input ref={searchRef} aria-label={props.searchLabel} placeholder={props.searchPlaceholder}
              className="w-full !rounded-[3px] !bg-[var(--surface)] px-4" value={query}
              onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div role="listbox" aria-label={props.ariaLabel} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1.5">
            {shownCount === 0 && <p className="px-3.5 py-4 text-[13px] text-[var(--dim)]">{props.emptyText}</p>}
            {shownGroups.map((g) => (
              <div key={g.heading}>
                <div className="sticky top-0 z-10 flex items-center gap-2 bg-[var(--surface)] px-4 pb-1.5 pt-3 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--accent)]">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[var(--accent-bright)]" />
                  {g.heading}
                  <span className="font-normal normal-case tracking-normal">· {g.options.length}</span>
                </div>
                {g.options.map((o) => {
                  const isSel = o.id === props.selectedId;
                  return (
                    <button key={o.id} type="button" role="option" aria-selected={isSel}
                      aria-label={`${o.label}${o.badge ? `, ${o.badge}` : ""} — ${o.secondary}`}
                      title={`${o.label} — ${o.secondary}`}
                      onClick={() => pick(o.id)}
                      className={`mx-1.5 flex w-[calc(100%-0.75rem)] items-center gap-2 rounded-[4px] px-3 py-2 text-left transition-colors ${isSel ? "bg-[var(--accent-soft)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_35%,transparent)]" : "hover:bg-[var(--surface2)]"}`}>
                      <span aria-hidden className={`grid h-5 w-5 shrink-0 place-items-center rounded-[3px] text-[11px] font-bold ${isSel ? "bg-[var(--accent)] text-white" : "invisible"}`}>✓</span>
                      <span className="min-w-0 flex-1">
                        <span className={`block text-[13px] leading-snug [overflow-wrap:anywhere] ${isSel ? "font-semibold" : "font-medium"}`}>{o.label}</span>
                        <span className="block text-[11px] leading-snug text-[var(--dim)] [overflow-wrap:anywhere]">{o.secondary}</span>
                      </span>
                      {o.badge && <span className={badgeCls(o.badgeTone)}>{o.badge}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          {(props.footer || tokens.length > 0) && (
            <p className="shrink-0 border-t border-[var(--border)] bg-[var(--surface2)]/60 px-4 py-2.5 text-[11.5px] leading-snug text-[var(--dim)]">
              {tokens.length > 0 ? `${shownCount} of ${totalCount} match “${query.trim()}”` : props.footer}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
/* Chapter 1 room rules: length/width 2–30 m, height 2–6 m; plan units are feet. */
const FT_PER_M = 3.28084;
const ftToM = (ft: number) => ft / FT_PER_M;
const mToFt = (m: number) => m * FT_PER_M;
const clampRoomFt = (scene: SceneSettings): SceneSettings => ({
  ...scene,
  roomL: Math.min(mToFt(30), Math.max(mToFt(2), Number.isFinite(scene.roomL) && scene.roomL ? scene.roomL : mToFt(9))),
  roomW: Math.min(mToFt(30), Math.max(mToFt(2), Number.isFinite(scene.roomW) && scene.roomW ? scene.roomW : mToFt(7))),
  roomH: Math.min(mToFt(6), Math.max(mToFt(2), Number.isFinite(scene.roomH) && scene.roomH ? scene.roomH : mToFt(3.2))),
});
/** Keep an object inside the room boundary (Chapter 1 placement rule). */
function clampInside<T extends { x: number; y: number; w: number; h: number; rot: number }>(it: T, scene: SceneSettings): T {
  const rad = Math.abs(it.rot % 180) * Math.PI / 180;
  const halfW = Math.min(scene.roomL / 2, (Math.abs(Math.cos(rad)) * it.w + Math.abs(Math.sin(rad)) * it.h) / 2);
  const halfH = Math.min(scene.roomW / 2, (Math.abs(Math.sin(rad)) * it.w + Math.abs(Math.cos(rad)) * it.h) / 2);
  return { ...it,
    x: Math.min(scene.roomL / 2 - halfW, Math.max(-scene.roomL / 2 + halfW, it.x)),
    y: Math.min(scene.roomW / 2 - halfH, Math.max(-scene.roomW / 2 + halfH, it.y)) };
}

let uid = 1;
const nid = () => `i${Date.now().toString(36)}${uid++}`;
function mkItem(e: LibEntry, x: number, y: number, rot = 0, label?: string): Item {
  const body = bodyById(e.bodyId ?? (e.label === "Cinema Camera" ? "sony-fx3"
    : e.label === "Gimbal Camera" ? "sony-a7siii"
    : e.label === "Handheld Camera" ? "canon-r6ii" : "sony-a7iv"));
  const lens = lensById(body.defaultLens);
  const lightDef = e.kind === "light" ? lightById(e.gearId) : null;
  const micDef = e.kind === "mic" ? micById(e.gearId) : null;
  const look = e.kind === "cast" && e.label !== "Dog" && !e.label.includes("Crowd")
    ? defaultLook(label ?? e.label) : null;
  return {
    id: nid(), kind: e.kind, label: label ?? e.label, x, y, rot,
    w: e.w, h: e.h, color: KIND_COLOR[e.kind],
    focal: Math.min(lens.maxF, Math.max(lens.minF, e.label.includes("Gimbal") ? 24 : 35)), intensity: 80,
    height: e.label.includes("Drone") ? 16 : e.kind === "camera" ? 5.2
      : e.label.includes("Child") ? 3.6 : e.label === "Dog" ? 1.7 : e.kind === "cast" ? 5.7
      : e.kind === "backdrop" ? 9 : e.label === "Rug" ? 0.1 : e.label === "Stage" ? 1.4
      : e.label.includes("Sofa") ? 2.9 : e.label.includes("Armchair") ? 3 : e.label === "Chair" ? 3.1
      : e.label.includes("Table") || e.label.includes("Desk") ? 2.5 : e.label.includes("Counter") ? 3
      : e.label === "Bed" ? 2.1 : e.label.includes("Bookshelf") ? 6 : e.label === "Door" ? 6.8
      : e.label === "Window" ? 5.5 : e.label.includes("TV") ? 4.6 : e.label === "Car" ? 4.8
      : e.label === "Tree" ? 13 : e.label === "Plant" ? 4.2 : e.kind === "light" ? 6.4
      : e.kind === "mic" ? 4 : 4,
    power: lightDef ? lightDef.watts : e.kind === "light" ? 200 : 0,
    tempK: lightDef ? Math.min(lightDef.cctMax, Math.max(lightDef.cctMin, 5600)) : 5600,
    pattern: micDef ? (e.label.includes("Figure-8") ? "figure-8" : micDef.pattern)
      : e.label.includes("Omni") ? "omni" : e.label.includes("Figure-8") ? "figure-8" : "cardioid",
    gearId: e.gearId, gain: micDef ? micDef.recGain : undefined,
    modifier: e.modifier ?? (e.kind === "light" ? "bare" : undefined), lowCut: false,
    aperture: Math.max(2.8, lens.maxAp), iso: 800, shutter: 50,
    bodyId: body.id, lensId: lens.id,
    bodyPrice: body.price, bodyRent: body.rent, bodyOwnRent: "rent",
    lensPrice: lens.price, lensRent: lens.rent, lensOwnRent: "rent",
    price: lightDef ? lightDef.price : micDef ? micDef.price
      : e.kind === "camera" ? 120000 : e.kind === "light" ? 18000 : e.kind === "mic" ? 12000 : e.kind === "backdrop" ? 6000 : e.kind === "grip" ? 8000 : 3000,
    rentPrice: lightDef ? lightDef.rent : micDef ? micDef.rent
      : e.kind === "camera" ? 3500 : e.kind === "light" ? 800 : e.kind === "mic" ? 600 : 400,
    ownRent: "rent",
    ...(look ? {
      skinTone: look.skin, hairStyle: look.hairStyle, hairColor: look.hair,
      outfitColor: look.outfit, outfitStyle: look.outfitStyle,
      expression: look.expression, beard: look.beard,
    } : {}),
  };
}
const findLib = (label: string): LibEntry =>
  LIBRARY.flatMap((c) => c.entries).find((e) => e.label === label) ?? LIBRARY[0]!.entries[0]!;

const DEFAULT_SCENE: SceneSettings = {
  name: "Untitled scene", length: 12, timeOfDay: "Day", houseLights: false,
  sunDir: 20, sunHeight: 35, sunIntensity: 80, floor: "Wood Planks",
  wallColor: "#8a8f96", ceiling: true, units: "ft", showAxis: true,
  roomL: 30, roomW: 22, roomH: 11, budget: 25000,
  callDate: "", callLocation: "StudioSim Studio, Karnavati University",
  crew: "Director: \nPhotographer: \nSound: \nAssistant: ",
  schedule: "09:00 Crew call & setup\n10:00 Shoot block 1\n13:00 Lunch\n14:00 Shoot block 2\n17:00 Wrap & backup",
  environment: "room", todHour: 10, fog: 0, rain: 0, dust: 0,
  aspect: "16:9", lookId: "",
  ambient: 50, autoFaceAim: false, savedLooks: [],
};

/* ================= Cinematic environments (Next Level extension) =================
   StudioSim is cinema-first: the same blocking/lighting tool, but the
   "set" can be any location — forest, street, room, rooftop, beach,
   desert, neon city, rainy alley, cafe or a studio stage. Switching
   location re-dresses the floor plan, the Frame background/ambient and
   the 3D orbit scene, and sets motivated defaults (sun/moon, window,
   practicals, atmosphere). Chapter 1 FR-01..FR-05 are unchanged; this
   layer is labelled Future Scope wherever it is presented as such. */
interface EnvDef {
  id: string; label: string; short: string; desc: string; exterior: boolean;
  floor: string; wall: string; sky: [string, string]; ground: [string, string];
  planTint: string; tod: string; hour: number;
  sunDir: number; sunHeight: number; sunIntensity: number;
  fog: number; rain: number; dust: number; motivated: string; template: string;
}
const ENVIRONMENTS: EnvDef[] = [
  { id: "studio", label: "Studio stage", short: "Studio", desc: "Cyclorama stage, full rig control — the classic soundstage.", exterior: false,
    floor: "Stage Boards", wall: "#4a4238", sky: ["#2a241c", "#171310"], ground: ["#6d5a40", "#4c3d2a"], planTint: "#efe3cc",
    tod: "Night", hour: 20, sunDir: 20, sunHeight: 35, sunIntensity: 0, fog: 12, rain: 0, dust: 18,
    motivated: "No daylight — every source is rigged: key, fill, rim, practicals.", template: "Cinema — Studio Stage" },
  { id: "forest", label: "Forest", short: "Forest", desc: "Canopy light shafts, mist between trunks, dawn chase energy.", exterior: true,
    floor: "Forest Floor", wall: "#3d5a34", sky: ["#7fae8e", "#dfe8c8"], ground: ["#4d6b3a", "#33482a"], planTint: "#dfe6cc",
    tod: "Golden Hour", hour: 6.5, sunDir: 65, sunHeight: 18, sunIntensity: 72, fog: 38, rain: 0, dust: 22,
    motivated: "Sun through canopy is the key; bounce lifts faces, haze sells the shafts.", template: "Forest — Dawn Chase" },
  { id: "street", label: "Street exterior", short: "Street", desc: "Road, sidewalk, hero car — day exterior coverage.", exterior: true,
    floor: "Asphalt / Street", wall: "#8a8f96", sky: ["#8fc0e4", "#e8f0e4"], ground: ["#55585e", "#3e4046"], planTint: "#e3e1da",
    tod: "Day", hour: 11, sunDir: 40, sunHeight: 55, sunIntensity: 88, fog: 4, rain: 0, dust: 10,
    motivated: "Hard sun key; bounce or negative fill shapes the shadow side.", template: "Street — Day Exterior" },
  { id: "room", label: "Room interior", short: "Room", desc: "Any room, any place — window key, practicals, dialogue.", exterior: false,
    floor: "Wood Planks", wall: "#8a8f96", sky: ["#a8cfe8", "#e8f0e8"], ground: ["#8a6238", "#6d4a28"], planTint: "#f3ead6",
    tod: "Day", hour: 10, sunDir: 20, sunHeight: 35, sunIntensity: 80, fog: 0, rain: 0, dust: 8,
    motivated: "Window is the motivated key; practicals justify the warm fill.", template: "Room — Window Dialogue" },
  { id: "rooftop", label: "Rooftop golden hour", short: "Rooftop", desc: "Skyline behind, last light raking across the parapet.", exterior: true,
    floor: "Concrete", wall: "#7a6a58", sky: ["#e8935c", "#f6cf92"], ground: ["#7d7468", "#5c554b"], planTint: "#f0e2cc",
    tod: "Golden Hour", hour: 17.8, sunDir: 285, sunHeight: 10, sunIntensity: 92, fog: 10, rain: 0, dust: 16,
    motivated: "Low sun = free backlight; a soft fill keeps eyes readable.", template: "Rooftop — Golden Hour" },
  { id: "beach", label: "Beach", short: "Beach", desc: "Sea horizon, wet-sand bounce, wide establishing frames.", exterior: true,
    floor: "Sand", wall: "#c9b183", sky: ["#7ec3e8", "#eaf4ee"], ground: ["#d9c08e", "#b99c66"], planTint: "#f2e8cf",
    tod: "Day", hour: 9.5, sunDir: 110, sunHeight: 42, sunIntensity: 95, fog: 8, rain: 0, dust: 6,
    motivated: "Sun + sand bounce is a giant softbox; negative fill adds modelling.", template: "Beach — Wide Establishing" },
  { id: "desert", label: "Desert", short: "Desert", desc: "Heat haze, hard shadows, endless negative space.", exterior: true,
    floor: "Sand", wall: "#c99a5e", sky: ["#e8b878", "#f6e3bc"], ground: ["#d9a968", "#b57f42"], planTint: "#f4e6c8",
    tod: "Golden Hour", hour: 16.8, sunDir: 250, sunHeight: 22, sunIntensity: 96, fog: 14, rain: 0, dust: 42,
    motivated: "Brutal sun key, dust in the air; flag the lens, bounce the faces.", template: "Desert — Heat Haze" },
  { id: "neon", label: "Night neon city", short: "Neon city", desc: "Signage as motivated colour — magenta/cyan night streets.", exterior: true,
    floor: "Asphalt / Street", wall: "#232a44", sky: ["#0b1026", "#1c2745"], ground: ["#33363e", "#22242a"], planTint: "#dcd8e2",
    tod: "Night", hour: 21.5, sunDir: 20, sunHeight: 35, sunIntensity: 0, fog: 24, rain: 0, dust: 12,
    motivated: "Neon signs and shop practicals motivate every colour in frame.", template: "Night City — Neon Alley" },
  { id: "rain", label: "Rainy alley", short: "Rain alley", desc: "Wet asphalt reflections, backlit rain, neo-noir mood.", exterior: true,
    floor: "Asphalt / Street", wall: "#2c3444", sky: ["#141c2e", "#2a3648"], ground: ["#2e3238", "#1e2126"], planTint: "#d8dce2",
    tod: "Night", hour: 22.5, sunDir: 20, sunHeight: 35, sunIntensity: 0, fog: 34, rain: 78, dust: 0,
    motivated: "One hard backlight makes rain read; practicals pool on wet ground.", template: "Rainy Alley — Neo-Noir" },
  { id: "cafe", label: "Cafe", short: "Cafe", desc: "Pendant practicals, window daylight, intimate two-shots.", exterior: false,
    floor: "Wood Planks", wall: "#9a7a5c", sky: ["#cfe0ea", "#f2e8d8"], ground: ["#7d5a38", "#5c4026"], planTint: "#f3e6d2",
    tod: "Day", hour: 15.5, sunDir: 200, sunHeight: 28, sunIntensity: 64, fog: 0, rain: 0, dust: 14,
    motivated: "Window daylight vs warm pendants — mixed colour is the look.", template: "Cafe — Practicals & Window" },
];
const envById = (id?: string): EnvDef =>
  ENVIRONMENTS.find((e) => e.id === id) ?? ENVIRONMENTS[3]!;
/** Clock hour → the Chapter 1 time-of-day buckets the renderer uses. */
const todFromHour = (h: number): string =>
  h < 5 ? "Night" : h < 7.5 ? "Golden Hour" : h < 16.5 ? "Day"
  : h < 18.8 ? "Golden Hour" : h < 20 ? "Dusk" : "Night";
const hourLabel = (h: number): string => {
  const hh = Math.floor(h) % 24, mm = Math.round((h - Math.floor(h)) * 60);
  const ap = hh >= 12 ? "PM" : "AM", h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${ap}`;
};
const ASPECTS = ["2.39:1", "1.85:1", "16:9", "4:3"] as const;
const aspectValue = (a?: string): number =>
  a === "2.39:1" ? 2.39 : a === "1.85:1" ? 1.85 : a === "4:3" ? 4 / 3 : 16 / 9;

/* Cinematic Looks — one click re-rigs lights + atmosphere + grade.
   Positions are feet relative to the subject, camera side is +y. */
interface LookLight { label: string; lib: string; dx: number; dy: number; intensity: number; tempK: number; gel?: string; modifier?: string }
interface CineLook {
  id: string; name: string; desc: string; tint: string; tintOpacity: number;
  fog: number; rain: number; dust: number; hour?: number; lights: LookLight[];
}
const CINE_LOOKS: CineLook[] = [
  { id: "neo-noir", name: "Neo-noir", desc: "Hard side key, venetian shadows, rain in the backlight.", tint: "#1c2a4a", tintOpacity: 0.16, fog: 30, rain: 55, dust: 0, hour: 22.5,
    lights: [
      { label: "Key Light", lib: "Fresnel Spot", dx: -7.5, dy: -1, intensity: 95, tempK: 4200, modifier: "flag" },
      { label: "Fill Light", lib: "Key LED Panel", dx: 7, dy: 3, intensity: 14, tempK: 5600, modifier: "negative" },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 2, dy: -8, intensity: 100, tempK: 6500 }] },
  { id: "golden-hour", name: "Golden hour", desc: "Low warm backlight, gentle bounce, long shadows.", tint: "#ff9a3c", tintOpacity: 0.13, fog: 8, rain: 0, dust: 20, hour: 17.8,
    lights: [
      { label: "Key Light", lib: "HMI Daylight", dx: -6, dy: -6, intensity: 100, tempK: 3800, gel: "cto-half" },
      { label: "Fill Light", lib: "Bounce / Reflector", dx: 5, dy: 4, intensity: 55, tempK: 4500, modifier: "bounce" },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 4, dy: -7, intensity: 80, tempK: 3600, gel: "cto-full" }] },
  { id: "moonlight", name: "Moonlight", desc: "Cool blue top-light, deep shadows, silver edges.", tint: "#2a4a8a", tintOpacity: 0.18, fog: 26, rain: 0, dust: 6, hour: 23.5,
    lights: [
      { label: "Key Light", lib: "HMI Daylight", dx: -4, dy: -5, intensity: 70, tempK: 6500, gel: "ctb-full" },
      { label: "Fill Light", lib: "Key LED Panel", dx: 6, dy: 3, intensity: 10, tempK: 6500, modifier: "negative" },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 0, dy: -8, intensity: 90, tempK: 6500, gel: "ctb-half" }] },
  { id: "teal-orange", name: "Teal & orange", desc: "Warm skin against cool backgrounds — blockbuster grade.", tint: "#0f5a5e", tintOpacity: 0.12, fog: 10, rain: 0, dust: 12,
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -6, dy: -3, intensity: 92, tempK: 4200, gel: "cto-quarter", modifier: "diffusion" },
      { label: "Fill Light", lib: "Key LED Panel", dx: 6.5, dy: 1, intensity: 34, tempK: 6500, gel: "teal" },
      { label: "Rim Light", lib: "Tube Light", dx: 3, dy: -7.5, intensity: 85, tempK: 6500, gel: "teal" }] },
  { id: "natural-window", name: "Natural window", desc: "One big soft source, honest daylight, quiet contrast.", tint: "#e8dcc2", tintOpacity: 0.06, fog: 0, rain: 0, dust: 16, hour: 10.5,
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -7, dy: -2, intensity: 88, tempK: 5600, modifier: "diffusion" },
      { label: "Fill Light", lib: "Bounce / Reflector", dx: 6, dy: 3, intensity: 40, tempK: 5600, modifier: "bounce" },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 5, dy: -6, intensity: 30, tempK: 5600 }] },
  { id: "neon-night", name: "Neon night", desc: "Magenta key, cyan rim — signage does the motivating.", tint: "#3a1450", tintOpacity: 0.14, fog: 22, rain: 0, dust: 8, hour: 21.5,
    lights: [
      { label: "Key Light", lib: "Tube Light", dx: -6.5, dy: -2, intensity: 95, tempK: 6500, gel: "magenta" },
      { label: "Fill Light", lib: "Key LED Panel", dx: 6.5, dy: 2, intensity: 26, tempK: 6500, gel: "blue" },
      { label: "Rim Light", lib: "Tube Light", dx: 4, dy: -7, intensity: 100, tempK: 6500, gel: "teal" }] },
  { id: "vintage-film", name: "Vintage film", desc: "Warm halation, lifted blacks, tungsten practicals.", tint: "#8a5a2a", tintOpacity: 0.15, fog: 6, rain: 0, dust: 34,
    lights: [
      { label: "Key Light", lib: "Fresnel Spot", dx: -5.5, dy: -4, intensity: 85, tempK: 3200, modifier: "diffusion" },
      { label: "Fill Light", lib: "Practical Lamp", dx: 6, dy: 0, intensity: 45, tempK: 2900 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 2, dy: -7.5, intensity: 65, tempK: 3200, gel: "cto-half" }] },
  { id: "horror", name: "Horror low-key", desc: "Under-lit faces, one practical, darkness does the work.", tint: "#0c1410", tintOpacity: 0.2, fog: 42, rain: 0, dust: 10, hour: 23,
    lights: [
      { label: "Key Light", lib: "Practical Lamp", dx: -3.5, dy: 2.5, intensity: 60, tempK: 2700 },
      { label: "Fill Light", lib: "Key LED Panel", dx: 7, dy: 3, intensity: 6, tempK: 5600, modifier: "negative" },
      { label: "Rim Light", lib: "Fresnel Spot", dx: 0, dy: -8.5, intensity: 75, tempK: 6500, gel: "ctb-half", modifier: "flag" }] },
  { id: "romantic", name: "Romantic soft", desc: "Diffused warm key, glowing practicals, gentle roll-off.", tint: "#ff9a7a", tintOpacity: 0.1, fog: 12, rain: 0, dust: 18, hour: 18.2,
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -5, dy: -3.5, intensity: 80, tempK: 3800, gel: "cto-quarter", modifier: "diffusion" },
      { label: "Fill Light", lib: "Practical Lamp", dx: 6, dy: -1, intensity: 50, tempK: 2900 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 3, dy: -7, intensity: 70, tempK: 3600, gel: "orange" }] },
  { id: "documentary", name: "Documentary", desc: "Available light, honest colour, nothing faked.", tint: "#5a6a5a", tintOpacity: 0.05, fog: 2, rain: 0, dust: 8, hour: 11,
    lights: [
      { label: "Key Light", lib: "Key LED Panel", dx: -6, dy: -2.5, intensity: 65, tempK: 5600, modifier: "bounce" },
      { label: "Fill Light", lib: "Bounce / Reflector", dx: 6, dy: 3.5, intensity: 38, tempK: 5600, modifier: "bounce" },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 4, dy: -6.5, intensity: 28, tempK: 5600 }] },
];
const lookById = (id?: string): CineLook | null => CINE_LOOKS.find((l) => l.id === id) ?? null;
const SHOT_SIZES = [
  ["ECU", "Extreme close-up", 2.6, 85, 5.4], ["CU", "Close-up", 1.7, 85, 5.4],
  ["MS", "Medium shot", 1.05, 50, 5.2], ["WS", "Wide shot", 0.62, 35, 6],
  ["EWS", "Extreme wide", 0.34, 24, 9],
] as const;

/* ---- Import validation (attack-test fix) ----
   An imported scene file is untrusted input: validate the WHOLE document
   before loadDoc, and reject anything malformed with a clear reason —
   never a blank screen, never a partial load, current set untouched.
   (The old check only confirmed items was a list, so {"items":[null]}
   crashed the editor.) Core fields are required; optional fields, when
   present, must have sane types and ranges. Caps keep a hostile file
   from freezing the tab. */
const ITEM_KINDS = new Set<string>(["cast", "camera", "light", "grip", "set", "prop", "wall", "road", "mic", "backdrop"]);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function badFile(reason: string): never { throw new Error(`bad file: ${reason}`); }
const finiteIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
function checkOptNums(obj: Record<string, unknown>, ranges: Record<string, [number, number]>, where: string) {
  for (const [field, [lo, hi]] of Object.entries(ranges)) {
    const v = obj[field];
    if (v !== undefined && !finiteIn(v, lo, hi))
      badFile(`${where}.${field} must be a number between ${lo} and ${hi}`);
  }
}
function checkOptStrings(obj: Record<string, unknown>, fields: string[], where: string, cap = 2000) {
  for (const field of fields) {
    const v = obj[field];
    if (v !== undefined && (typeof v !== "string" || v.length > cap))
      badFile(`${where}.${field} must be text (max ${cap} characters)`);
  }
}
function checkOptBools(obj: Record<string, unknown>, fields: string[], where: string) {
  for (const field of fields) {
    const v = obj[field];
    if (v !== undefined && typeof v !== "boolean") badFile(`${where}.${field} must be true or false`);
  }
}
const LIGHT_STATE_NUMS: Record<string, [number, number]> = {
  x: [-1000, 1000], y: [-1000, 1000], rot: [-3600, 3600], height: [-10, 200],
  intensity: [0, 1000], tempK: [0, 30000], power: [0, 1_000_000],
  flashStops: [-20, 20], price: [0, 1e10], rentPrice: [0, 1e10],
};
function checkLightStates(v: unknown, where: string) {
  if (v === null || v === undefined) return;
  if (!Array.isArray(v) || v.length > 64) badFile(`${where} must be a list of at most 64 light setups`);
  v.forEach((st, idx) => {
    if (!isRecord(st)) badFile(`${where}[${idx}] is not an object`);
    checkOptNums(st, LIGHT_STATE_NUMS, `${where}[${idx}]`);
    checkOptStrings(st, ["id", "gearId", "modifier", "gel", "lightMode", "role", "motivation"], `${where}[${idx}]`);
    checkOptBools(st, ["lightOff", "solo"], `${where}[${idx}]`);
  });
}
export function validateSceneDoc(input: unknown): Doc {
  if (!isRecord(input)) badFile("the file does not contain a scene object");
  const scene = input.scene;
  if (!isRecord(scene)) badFile("scene is missing or is not an object");
  if (typeof scene.name !== "string" || scene.name.length > 200)
    badFile("scene.name must be text (max 200 characters)");
  /* Room dims are feet on the plan; Chapter 1 range is 2–30 m (height 2–6 m). */
  if (!finiteIn(scene.roomL, 6, 99)) badFile("scene.roomL must be a number in the 2–30 m room range");
  if (!finiteIn(scene.roomW, 6, 99)) badFile("scene.roomW must be a number in the 2–30 m room range");
  if (!finiteIn(scene.roomH, 6, 20)) badFile("scene.roomH must be a number in the 2–6 m height range");
  checkOptNums(scene, {
    length: [0, 10000], sunDir: [-720, 720], sunHeight: [-90, 180], sunIntensity: [0, 1000],
    budget: [0, 1e9], todHour: [0, 24], fog: [0, 1000], rain: [0, 1000], dust: [0, 1000], ambient: [0, 1000],
  }, "scene");
  checkOptStrings(scene, ["timeOfDay", "floor", "wallColor", "callDate", "callLocation",
    "crew", "schedule", "environment", "aspect", "lookId"], "scene", 10000);
  checkOptBools(scene, ["houseLights", "ceiling", "showAxis", "autoFaceAim"], "scene");
  if (scene.units !== undefined && scene.units !== "ft" && scene.units !== "m")
    badFile('scene.units must be "ft" or "m"');
  if (scene.savedLooks !== undefined) {
    if (!Array.isArray(scene.savedLooks) || scene.savedLooks.length > 50)
      badFile("scene.savedLooks must be a list of at most 50 looks");
    scene.savedLooks.forEach((look, idx) => {
      if (!isRecord(look)) badFile(`scene.savedLooks[${idx}] is not an object`);
      checkOptStrings(look, ["id", "name", "desc", "tint", "timeOfDay"], `scene.savedLooks[${idx}]`);
      checkOptNums(look, { fog: [0, 1000], rain: [0, 1000], dust: [0, 1000], todHour: [0, 24] },
        `scene.savedLooks[${idx}]`);
      checkLightStates(look.states, `scene.savedLooks[${idx}].states`);
    });
  }
  const items = input.items;
  if (!Array.isArray(items)) badFile("items is missing or is not a list");
  if (items.length > 500) badFile("items has more than 500 objects — too large to import safely");
  const seenIds = new Set<string>();
  items.forEach((item, idx) => {
    const where = `items[${idx}]`;
    if (!isRecord(item)) badFile(`${where} is not an object`);
    if (typeof item.kind !== "string" || !ITEM_KINDS.has(item.kind))
      badFile(`${where}.kind "${String(item.kind)}" is not a known object kind`);
    if (typeof item.label !== "string" || item.label.length > 200)
      badFile(`${where}.label must be text (max 200 characters)`);
    if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 100)
      badFile(`${where}.id must be a non-empty text id`);
    if (seenIds.has(item.id)) badFile(`${where}.id "${item.id}" is duplicated`);
    seenIds.add(item.id);
    if (!finiteIn(item.x, -1000, 1000)) badFile(`${where}.x must be a finite number`);
    if (!finiteIn(item.y, -1000, 1000)) badFile(`${where}.y must be a finite number`);
    if (!finiteIn(item.rot, -3600, 3600)) badFile(`${where}.rot must be a finite number`);
    if (!finiteIn(item.w, 0.01, 500)) badFile(`${where}.w must be a positive size`);
    if (!finiteIn(item.h, 0.01, 500)) badFile(`${where}.h must be a positive size`);
    checkOptNums(item, {
      focal: [1, 2000], intensity: [0, 1000], height: [-10, 200], power: [0, 1_000_000],
      tempK: [0, 30000], aperture: [0.1, 128], iso: [1, 1e7], shutter: [0, 100000],
      price: [0, 1e10], rentPrice: [0, 1e10], bodyPrice: [0, 1e10], bodyRent: [0, 1e10],
      lensPrice: [0, 1e10], lensRent: [0, 1e10], gain: [-100, 200], flashStops: [-20, 20],
    }, where);
    checkOptStrings(item, ["color", "pattern", "ownRent", "bodyId", "lensId", "bodyOwnRent",
      "lensOwnRent", "skinTone", "hairStyle", "hairColor", "outfitColor", "outfitStyle",
      "expression", "gearId", "modifier", "gel", "lightMode", "role", "motivation", "pose"], where);
    checkOptBools(item, ["lowCut", "beard", "lightOff", "solo"], where);
    if (item.lightMode !== undefined && item.lightMode !== "continuous" && item.lightMode !== "flash")
      badFile(`${where}.lightMode must be "continuous" or "flash"`);
  });
  const shots = input.shots;
  if (shots !== undefined) {
    if (!Array.isArray(shots) || shots.length > 500) badFile("shots must be a list of at most 500 shots");
    shots.forEach((shot, idx) => {
      if (!isRecord(shot)) badFile(`shots[${idx}] is not an object`);
      for (const field of ["id", "cameraId", "name"] as const) {
        if (typeof shot[field] !== "string" || (shot[field] as string).length > 500)
          badFile(`shots[${idx}].${field} must be text`);
      }
      checkOptStrings(shot, ["notes", "status"], `shots[${idx}]`, 5000);
    });
  }
  const keys = input.keys;
  if (keys !== undefined) {
    if (!isRecord(keys)) badFile("keys must be an object of keyframe lists");
    const entries = Object.entries(keys);
    if (entries.length > 500) badFile("keys has too many animated objects");
    for (const [id, list] of entries) {
      if (!Array.isArray(list) || list.length > 200) badFile(`keys.${id} must be a list of at most 200 keyframes`);
      list.forEach((k, idx) => {
        if (!isRecord(k)) badFile(`keys.${id}[${idx}] is not an object`);
        for (const field of ["t", "x", "y", "rot"] as const) {
          if (!finiteIn(k[field], -100000, 100000)) badFile(`keys.${id}[${idx}].${field} must be a finite number`);
        }
      });
    }
  }
  const slots = input.lightingSlots;
  if (slots !== undefined) {
    if (!isRecord(slots) || (slots.active !== "A" && slots.active !== "B"))
      badFile('lightingSlots.active must be "A" or "B"');
    checkLightStates(slots.A, "lightingSlots.A");
    checkLightStates(slots.B, "lightingSlots.B");
  }
  const doc = input as unknown as Doc;
  return { ...doc, shots: doc.shots ?? [], keys: doc.keys ?? {} };
}

export function normalizeDoc(d: Doc): Doc {
  /* Defense in depth for non-import paths (recovery draft, saved sets):
     a corrupted doc degrades to defaults instead of crashing the editor.
     Imported files are stricter — validateSceneDoc rejects them outright. */
  const rawScene: Record<string, unknown> = isRecord(d?.scene) ? d.scene : {};
  const scene = clampRoomFt({ ...DEFAULT_SCENE, ...rawScene });
  if (typeof scene.name !== "string") scene.name = DEFAULT_SCENE.name;
  if (typeof scene.floor !== "string") scene.floor = DEFAULT_SCENE.floor;
  scene.savedLooks = (Array.isArray(scene.savedLooks)
    ? scene.savedLooks.filter(isRecord).map((l) => ({ ...l, states: Array.isArray(l.states) ? l.states.filter(isRecord) : [] }))
    : []) as unknown as SavedLook[];
  /* Older saves predate cinematic environments — infer the location from
     the floor they were built on so their Frame keeps its background. */
  if (!rawScene.environment) {
    scene.environment = scene.floor.includes("Asphalt") ? "street"
      : scene.floor.includes("Grass") ? "forest"
      : scene.floor.includes("Stage") ? "studio" : "room";
  }
  const rawItems = (Array.isArray(d?.items) ? d.items : [])
    .filter((i) => isRecord(i) && typeof i.kind === "string" && typeof i.label === "string");
  const mappedItems = rawItems.map((i) => {
      const base: Partial<Item> = {
        power: 200, tempK: 5600, pattern: "cardioid", aperture: 2.8, iso: 800, shutter: 50,
        price: 3000, rentPrice: 400, ownRent: "rent",
      };
      const merged = { ...base, ...i } as Item;
      if (typeof merged.id !== "string" || !merged.id) merged.id = nid();
      if (!Number.isFinite(merged.x)) merged.x = 0;
      if (!Number.isFinite(merged.y)) merged.y = 0;
      if (!Number.isFinite(merged.rot)) merged.rot = 0;
      if (!Number.isFinite(merged.w) || merged.w <= 0) merged.w = 1.6;
      if (!Number.isFinite(merged.h) || merged.h <= 0) merged.h = 1.6;
      if (merged.kind === "camera" && (!merged.bodyId || !merged.lensId)) {
        const body = bodyById(merged.label.toLowerCase().includes("drone") ? "dji-mavic3" : "sony-a7iv");
        const lens = lensById(body.defaultLens);
        merged.bodyId = body.id; merged.lensId = lens.id;
        merged.bodyPrice = body.price; merged.bodyRent = body.rent; merged.bodyOwnRent = "rent";
        merged.lensPrice = lens.price; merged.lensRent = lens.rent; merged.lensOwnRent = "rent";
        merged.focal = Math.min(lens.maxF, Math.max(lens.minF, merged.focal || 35));
        merged.aperture = Math.max(merged.aperture || 2.8, lens.maxAp);
      }
      if (merged.kind === "light" && !merged.gearId) {
        const guess = merged.label.toLowerCase().includes("tube") ? "generic-tube"
          : merged.label.toLowerCase().includes("practical") ? "generic-practical"
          : merged.label.toLowerCase().includes("ring") ? "generic-ring"
          : merged.label.toLowerCase().includes("hmi") ? "generic-hmi"
          : merged.label.toLowerCase().includes("bounce") || merged.label.toLowerCase().includes("reflector") ? "generic-bounce"
          : "amaran-200xs";
        merged.gearId = guess;
        merged.modifier = merged.modifier ?? (merged.label.toLowerCase().includes("softbox") ? "softbox" : "bare");
        const ld = lightById(guess);
        merged.tempK = Math.min(ld.cctMax, Math.max(ld.cctMin, merged.tempK || 5600));
      }
      if (merged.kind === "mic" && !merged.gearId) {
        merged.gearId = merged.pattern === "figure-8" ? "generic-multipattern"
          : merged.pattern === "omni" ? "dji-mic2"
          : merged.label.toLowerCase().includes("boom") ? "sennheiser-mkh416" : "shure-sm7b";
        if (merged.pattern === "cardioid" && merged.gearId === "sennheiser-mkh416") merged.pattern = "supercardioid";
      }
      if (merged.kind === "mic" && merged.gain == null) merged.gain = micById(merged.gearId).recGain;
      return clampInside(merged, scene);
    });
  /* A/B lighting slots: the items on the plan are always the active slot,
     so refresh that slot from them; the other slot is kept as saved. */
  let lightingSlots: LightingSlots | undefined;
  const rawSlots = d?.lightingSlots;
  if (isRecord(rawSlots) && (rawSlots.active === "A" || rawSlots.active === "B")) {
    lightingSlots = {
      active: rawSlots.active,
      A: Array.isArray(rawSlots.A) ? rawSlots.A.filter(isRecord) as LightSlotState[] : null,
      B: Array.isArray(rawSlots.B) ? rawSlots.B.filter(isRecord) as LightSlotState[] : null,
    };
    lightingSlots[lightingSlots.active] = captureLightStates(mappedItems);
  }
  const rawKeys = isRecord(d?.keys) ? d.keys : {};
  const keys: Record<string, Key[]> = {};
  for (const [id, list] of Object.entries(rawKeys)) {
    if (Array.isArray(list)) {
      keys[id] = list.filter((k) => isRecord(k)
        && Number.isFinite(k.t) && Number.isFinite(k.x)
        && Number.isFinite(k.y) && Number.isFinite(k.rot)) as Key[];
    }
  }
  return {
    scene,
    items: mappedItems,
    shots: (Array.isArray(d?.shots) ? d.shots : []).filter(isRecord)
      .map((sh) => ({ ...( { status: "planned" } as Partial<Shot>), ...sh }) as Shot),
    keys,
    ...(lightingSlots ? { lightingSlots } : {}),
  };
}

function templateDoc(name: string): Doc {
  const scene = { ...DEFAULT_SCENE, name };
  if (name === "Empty Floor Plan") return { scene, items: [], shots: [], keys: {} };
  const envTpl = ENVIRONMENTS.find((e) => e.template === name);
  if (envTpl) {
    const e = envTpl;
    const items: Item[] = [
      mkItem(findLib("Lead Actor"), -1.8, -3, 140, "Actor A"),
      mkItem(findLib("Supporting Actor"), 2.2, -3.2, 225, "Actor B"),
      { ...mkItem(findLib("Cinema Camera"), 0, 8.5, 0, "Cam A — Master"), focal: 35 },
      { ...mkItem(findLib("Mirrorless Camera"), -6.5, 1.5, 55, "Cam B — Close"), focal: 50 },
      mkItem(findLib(e.exterior ? "HMI Daylight" : "Softbox"), -7.5, -1.5, 105, "Key Light"),
      mkItem(findLib("Bounce / Reflector"), 6.5, 2.5, 300, "Bounce"),
      mkItem(findLib("Back / Rim Light"), 4.5, -7.5, 205, "Rim Light"),
    ];
    const add = (label: string, x: number, y: number, rot = 0, as?: string) =>
      items.push(mkItem(findLib(label), x, y, rot, as));
    if (e.id === "studio") { add("Seamless Paper Backdrop", 0, -8.5); add("Stage", 0, -5); add("Tube Light", -9, -7, 40, "Accent Tube"); }
    if (e.id === "forest") { add("Tree", -11, -8); add("Tree", 10.5, -8.5); add("Tree", -12.5, 1); add("Tree", 12, 0.5); add("Tree", 6, -9.5); add("Plant", -5, -7); add("Plant", 8, 5); }
    if (e.id === "street" || e.id === "neon" || e.id === "rain") {
      add("Road", 0, 0, 90); add("Sidewalk", 0, -9.5, 90); add("Car", -9.5, -3, 90, "Hero Car");
      add("Tree", 12.5, -8); if (e.id !== "street") add("Neon Sign Wall", 7, -9.8, 0, "Neon Sign");
      if (e.id === "rain") add("Practical Lamp", -6, -8.5, 0, "Alley Practical");
    }
    if (e.id === "room") { add("Wall", 0, -10); items[items.length - 1]!.w = 26; add("Window", -5, -10); add("Sofa", 0.2, -5.2); add("Table", 0.2, -0.8); add("Rug", 0.2, -2.2); add("Practical Lamp", 7.5, -8, 0, "Practical"); add("Bookshelf", 10, -8.8); }
    if (e.id === "rooftop") { add("Wall", 0, -10); items[items.length - 1]!.w = 28; add("Plant", -10, -8); add("Plant", 10.5, -8); add("Chair", -4.5, -6); add("Table", 6, -6.5); add("Practical Lamp", 9, -4, 0, "String Practical"); }
    if (e.id === "beach") { add("Tree", -11.5, -7.5); add("Tree", 11, -8); add("Rug", 0, -2.5); add("Bag", 4.5, -5.5); add("Chair", -5.5, -6); }
    if (e.id === "desert") { add("Tree", -11, -8); add("Plant", 9, -7); add("Car", 10, 3.5, 65, "Desert Car"); add("Bag", -4.5, -6); }
    if (e.id === "cafe") { add("Wall", 0, -10); items[items.length - 1]!.w = 26; add("Window", -6, -10); add("Table", 0.2, -2.6, 0, "Cafe Table"); add("Chair", -1.8, -4.4); add("Chair", 2.2, -4.4); add("Table", -8.5, -5); add("Table", 8.5, -5.5); add("Practical Lamp", 0, -7.5, 0, "Pendant Practical"); add("Bookshelf", 11, -8.8); }
    const camA = items.find((i) => i.label.startsWith("Cam A"))!;
    return {
      scene: { ...scene, environment: e.id, floor: e.floor, wallColor: e.wall,
        timeOfDay: e.tod, todHour: e.hour, sunDir: e.sunDir, sunHeight: e.sunHeight,
        sunIntensity: e.sunIntensity, fog: e.fog, rain: e.rain, dust: e.dust,
        ceiling: !e.exterior, aspect: "2.39:1",
        lookId: e.id === "rain" ? "neo-noir" : e.id === "neon" ? "neon-night"
          : e.id === "rooftop" || e.id === "desert" ? "golden-hour"
          : e.id === "cafe" ? "romantic" : e.id === "forest" ? "documentary" : "",
        callLocation: e.label },
      items, keys: {},
      shots: [{ id: nid(), cameraId: camA.id, name: `1. ${e.label} master`, notes: e.motivated, status: "planned" }],
    };
  }
  if (name === "Interior — Living Room") {
    const items = [
      mkItem(findLib("Wall"), 0, -11, 0), mkItem(findLib("Wall"), 0, 11, 0),
      mkItem(findLib("Wall"), -12, 0, 90), mkItem(findLib("Wall"), 12, 0, 90),
      mkItem(findLib("Window"), -4, -11, 0), mkItem(findLib("Door"), 8, 11, 0),
      mkItem(findLib("Sofa"), 0, -6, 0), mkItem(findLib("Table"), 0, -1.5, 0),
      mkItem(findLib("TV / Monitor"), 0, 8, 0), mkItem(findLib("Plant"), -9, -8, 0),
      mkItem(findLib("Lead Actor"), -2, -5.75, 180, "Actor A"),
      mkItem(findLib("Supporting Actor"), 2.4, -5.75, 200, "Actor B"),
      mkItem(findLib("Cinema Camera"), -6, 5, 145, "Cam A — Wide"),
      { ...mkItem(findLib("Mirrorless Camera"), 6.5, 3.5, 215, "Cam B — Close"), focal: 50 },
      mkItem(findLib("Key LED Panel"), -8, -2, 110, "Key Light"),
      mkItem(findLib("Practical Lamp"), 9, -8, 0, "Practical"),
      mkItem(findLib("Rug"), 0, -2.5, 0),
    ];
    items[0]!.w = 24; items[1]!.w = 24; items[2]!.w = 22; items[3]!.w = 22;
    return { scene, items, shots: [], keys: {} };
  }
  if (name === "Exterior — Street") {
    const items = [
      mkItem(findLib("Road"), 0, 0, 90), mkItem(findLib("Sidewalk"), 0, -10, 90),
      mkItem(findLib("Sidewalk"), 0, 10, 90),
      mkItem(findLib("Car"), -10, -3.5, 90, "Hero Car"),
      mkItem(findLib("Tree"), -16, -12, 0), mkItem(findLib("Tree"), 14, -12, 0),
      mkItem(findLib("Tree"), 18, 12, 0),
      mkItem(findLib("Lead Actor"), 2, -8, 90, "Actor A"),
      mkItem(findLib("Supporting Actor"), 6, -8, 270, "Actor B"),
      mkItem(findLib("Cinema Camera"), 4, 6, 0, "Cam A — Two Shot"),
      mkItem(findLib("Gimbal Camera"), -4, -8, 90, "Cam B — Tracking"),
      mkItem(findLib("Bounce / Reflector"), 10, -4, 300, "Bounce"),
    ];
    return { scene: { ...scene, floor: "Asphalt / Street" }, items, shots: [], keys: {} };
  }
  if (name === "Stage Performance") {
    const items = [
      mkItem(findLib("Stage"), 0, -9, 0),
      mkItem(findLib("Lead Actor"), 0, -9, 180, "Performer"),
      mkItem(findLib("Supporting Actor"), -6, -10, 180, "Dancer 1"),
      mkItem(findLib("Supporting Actor"), 6, -10, 180, "Dancer 2"),
      mkItem(findLib("Crowd (×5)"), 0, 8, 0, "Audience"),
      mkItem(findLib("Cinema Camera"), 0, 3, 0, "Cam A — Front"),
      mkItem(findLib("Mirrorless Camera"), -11, 0, 40, "Cam B — Side"),
      mkItem(findLib("Drone"), 11, -2, 320, "Drone"),
      mkItem(findLib("Fresnel Spot"), -9, -15, 160, "Spot L"),
      mkItem(findLib("Fresnel Spot"), 9, -15, 200, "Spot R"),
      mkItem(findLib("Tube Light"), 0, -15.5, 0, "Backlight Bar"),
    ];
    return { scene: { ...scene, timeOfDay: "Night", floor: "Stage Boards" }, items, shots: [], keys: {} };
  }
  if (name.startsWith("Portrait") || name.startsWith("Product") || name.startsWith("Fashion")) {
    const fashion = name.startsWith("Fashion"), product = name.startsWith("Product");
    const items = [
      mkItem(findLib(fashion ? "Curtain Backdrop" : "Seamless Paper Backdrop"), 0, -8, 0),
      product ? mkItem(findLib("Table"), 0, -4, 0, "Product Table")
        : mkItem(findLib(fashion ? "Model" : "Lead Actor"), 0, -4.5, 180, fashion ? "Model" : "Subject"),
      mkItem(findLib("Cinema Camera"), 0, 7, 0, "Cam A — Hero"),
      mkItem(findLib("Tripod"), 0, 8.6, 0),
      mkItem(findLib("Softbox"), -7, -1, 65, "Key Light"),
      mkItem(findLib("Key LED Panel"), 7, -1, 295, "Fill Light"),
      mkItem(findLib("Back / Rim Light"), fashion ? -5 : 4, -7, 200, "Rim Light"),
      mkItem(findLib("Bounce / Reflector"), 3.1, 2.4, 325, "Reflector"),
    ];
    if (product) { items[1]!.w = 4; }
    return { scene: { ...scene, roomL: 24, roomW: 20, roomH: 10 }, items, shots: [], keys: {} };
  }
  if (name.includes("Podcast")) {
    const two = name.includes("Two-Guest");
    const items = [
      mkItem(findLib("Acoustic Panels"), 0, -9, 0),
      mkItem(findLib("Neon Sign Wall"), 0, -8.2, 0),
      mkItem(findLib("Table"), 0, -1, 0, "Podcast Table"),
      mkItem(findLib("Presenter / Host"), two ? -3.4 : 0, -3.85, 180, "Host"),
      mkItem(findLib("Podcast Mic (Cardioid)"), two ? -3.4 : 0, -2.7, 180, "Host Mic"),
      { ...mkItem(findLib("Cinema Camera"), 0, 8, 0, "Cam A — Wide"), focal: 24 },
      { ...mkItem(findLib("Mirrorless Camera"), -8, 2, 40, "Cam B — Host Close"), focal: 50 },
      mkItem(findLib("Chair"), two ? -3.4 : 0, -4.1, 0, "Host Chair"),
      mkItem(findLib("Key LED Panel"), -7, -5, 110, "Key Light"),
      mkItem(findLib("Tube Light"), 7, -6, 250, "Accent Tube"),
      mkItem(findLib("Audio Mixer / Interface"), 5.5, 0.5, 270, "Mixer"),
    ];
    if (two) {
      items.push(
        mkItem(findLib("Podcast Guest"), 3.4, -3.85, 180, "Guest"),
        mkItem(findLib("Podcast Mic (Cardioid)"), 3.4, -2.7, 180, "Guest Mic"),
        { ...mkItem(findLib("Mirrorless Camera"), 8, 2, 320, "Cam C — Guest Close"), focal: 50 },
        mkItem(findLib("Chair"), 3.4, -4.1, 0, "Guest Chair"),
      );
    }
    return { scene: { ...scene, roomL: 26, roomW: 20, roomH: 10, timeOfDay: "Night" }, items, shots: [], keys: {} };
  }
  // Two-shot dialogue (default)
  const items = [
    mkItem(findLib("Wall"), 0, -10, 0), mkItem(findLib("Window"), -5, -10, 0),
    mkItem(findLib("Sofa"), 0, -4, 0), mkItem(findLib("Table"), 0, 0.5, 0),
    mkItem(findLib("Plant"), -9, -7, 0), mkItem(findLib("Bookshelf"), 9, -9, 0),
    mkItem(findLib("Lead Actor"), -2.2, -3.72, 130, "Actor A"),
    mkItem(findLib("Supporting Actor"), 2.2, -3.72, 230, "Actor B"),
    mkItem(findLib("Cinema Camera"), 0, 9, 0, "Cam A — Master"),
    { ...mkItem(findLib("Mirrorless Camera"), -5.3, -0.1, 63, "Cam B — OTS A"), focal: 50, height: 4.4 },
    { ...mkItem(findLib("Mirrorless Camera"), 5.3, -0.1, 297, "Cam C — OTS B"), focal: 50, height: 4.4 },
    mkItem(findLib("Key LED Panel"), -8, -6, 120, "Key Light"),
    mkItem(findLib("Softbox"), 8, -6, 240, "Fill"),
    mkItem(findLib("Practical Lamp"), 6, -8.5, 0, "Practical"),
    mkItem(findLib("Rug"), 0, -1.5, 0),
  ];
  items[0]!.w = 26;
  const cams = items.filter((i) => i.kind === "camera");
  return {
    scene: { ...scene, name: "Two-Shot Dialogue" }, items, keys: {},
    shots: cams.map((c, i) => ({ id: nid(), cameraId: c.id, name: `${i + 1}. ${c.label}`, notes: "", status: "planned" })),
  };
}

const TEMPLATES = [
  { name: "Empty Floor Plan", desc: "Start with the shot: add cast, cameras and lights, then build the space around them — or skip walls and roads altogether." },
  { name: "Interior — Living Room", desc: "Build a set or a room with walls, a window, sofa and practicals." },
  { name: "Exterior — Street", desc: "Choose the location. Roads, sidewalks, a hero car and trees." },
  { name: "Two-Shot Dialogue", desc: "Master plus two over-the-shoulders, key and fill — the classic coverage triangle." },
  { name: "Stage Performance", desc: "Performer, dancers, audience and three cameras for a live show." },
  { name: "Portrait Shoot", desc: "Seamless backdrop, key/fill/rim lighting and a reflector for headshots." },
  { name: "Product Shoot", desc: "Product table with softbox key, fill and rim for clean catalogue shots." },
  { name: "Fashion Shoot", desc: "Curtain backdrop and dramatic three-light setup for a model." },
  { name: "Solo Podcast", desc: "Host, cardioid mic, acoustic panels, neon wall and two cameras." },
  { name: "Two-Guest Podcast", desc: "Host + guest, two mics, wide and close-up cameras, mixer." },
  ...ENVIRONMENTS.map((e) => ({ name: e.template, desc: `${e.label} — ${e.desc} ${e.motivated}` })),
];

const TEMPLATE_PREVIEWS = TEMPLATES.map((t) => ({ ...t, doc: templateDoc(t.name) }));

/* ---------------- lighting recipes library ----------------
   One-click named looks. Positions are feet relative to the subject,
   camera side is +y: key/fill sit between camera and subject, rim and
   accent sit behind. Applying a recipe reuses/replaces lights by label,
   exactly like the classic presets, and is one undo step. */
interface RecipeLight { label: string; lib: string; dx: number; dy: number; power: number; tempK: number; intensity: number }
interface LightRecipe { name: string; mood: string; desc: string; ratio: string; lights: RecipeLight[] }
const LIGHT_RECIPES: LightRecipe[] = [
  { name: "Rembrandt Portrait", mood: "Painterly · dramatic",
    desc: "Key high at 45° so a triangle of light sits on the shadow cheek. The classic portrait look for a serious frame.",
    ratio: "Key : fill ≈ 4:1",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -5.2, dy: 4.6, power: 300, tempK: 4800, intensity: 92 },
      { label: "Fill Light", lib: "Bounce / Reflector", dx: 5.6, dy: 3.4, power: 70, tempK: 5600, intensity: 70 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 3.6, dy: -6.4, power: 190, tempK: 5600, intensity: 90 },
    ] },
  { name: "Butterfly / Paramount", mood: "Glamour · beauty",
    desc: "Key dead-centre and high, fill under the lens axis. Symmetrical shadow under the nose — beauty and fashion standard.",
    ratio: "Key : fill ≈ 2:1",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: 0, dy: 5.4, power: 280, tempK: 5200, intensity: 92 },
      { label: "Fill Light", lib: "Ring Light", dx: 0, dy: 7.6, power: 130, tempK: 5600, intensity: 80 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: -4.6, dy: -6.2, power: 160, tempK: 5600, intensity: 88 },
    ] },
  { name: "Split / Noir", mood: "Hard · cinematic",
    desc: "Key at a full 90° to the side, almost no fill. Half the face falls to black — interrogation scenes and album covers.",
    ratio: "Key : fill ≈ 8:1",
    lights: [
      { label: "Key Light", lib: "Fresnel Spot", dx: -7.4, dy: 0.4, power: 330, tempK: 4500, intensity: 95 },
      { label: "Fill Light", lib: "Key LED Panel", dx: 7.6, dy: 3.2, power: 28, tempK: 5600, intensity: 55 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 5.2, dy: -6.6, power: 220, tempK: 6200, intensity: 92 },
    ] },
  { name: "Loop / Interview", mood: "Natural · corporate",
    desc: "Key just off-axis at 30–40°, gentle fill. The safe, flattering interview look that works on every face.",
    ratio: "Key : fill ≈ 2.5:1",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -4.4, dy: 5.2, power: 260, tempK: 5000, intensity: 90 },
      { label: "Fill Light", lib: "Key LED Panel", dx: 6.2, dy: 3.6, power: 115, tempK: 5600, intensity: 82 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 4.2, dy: -6.4, power: 165, tempK: 5600, intensity: 88 },
    ] },
  { name: "Three-Point Classic", mood: "Broadcast · textbook",
    desc: "Key, fill and back light in the textbook triangle. Even, dimensional, zero surprises — start here, then bend it.",
    ratio: "Key : fill ≈ 2:1",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -5.8, dy: 4.2, power: 300, tempK: 5000, intensity: 90 },
      { label: "Fill Light", lib: "Key LED Panel", dx: 6.4, dy: 3.2, power: 150, tempK: 5600, intensity: 85 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 0, dy: -7.6, power: 230, tempK: 5600, intensity: 92 },
    ] },
  { name: "Podcast Two-Shot", mood: "Warm faces · cool edge",
    desc: "Matched warm keys either side so host and guest expose evenly, cool rim behind for depth on the wide shot.",
    ratio: "Host key = guest key",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -7.4, dy: 4.4, power: 270, tempK: 4500, intensity: 90 },
      { label: "Fill Light", lib: "Softbox", dx: 7.4, dy: 4.4, power: 270, tempK: 4500, intensity: 90 },
      { label: "Rim Light", lib: "Tube Light", dx: 0, dy: -7.8, power: 200, tempK: 6500, intensity: 90 },
    ] },
  { name: "Product Hero", mood: "Clean · catalogue",
    desc: "One big soft key for a long highlight roll-off, weak fill to keep edges, strong rim to carve the product off the backdrop.",
    ratio: "Everything 5600K — true colour",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -4.8, dy: 4.8, power: 320, tempK: 5600, intensity: 94 },
      { label: "Fill Light", lib: "Bounce / Reflector", dx: 6.6, dy: 3.0, power: 80, tempK: 5600, intensity: 75 },
      { label: "Rim Light", lib: "Back / Rim Light", dx: 0, dy: -7.2, power: 250, tempK: 5600, intensity: 94 },
    ] },
  { name: "Neon Night", mood: "Music video · bold colour",
    desc: "Dim warm key on the face, saturated-feel cool accent behind. The podcast-set look that reads instantly on a thumbnail.",
    ratio: "Warm key vs cool accent",
    lights: [
      { label: "Key Light", lib: "Key LED Panel", dx: -5.4, dy: 4.8, power: 190, tempK: 3800, intensity: 88 },
      { label: "Fill Light", lib: "Key LED Panel", dx: 6.4, dy: 3.4, power: 55, tempK: 5600, intensity: 65 },
      { label: "Accent Tube", lib: "Tube Light", dx: 5.8, dy: -6.8, power: 260, tempK: 8000, intensity: 96 },
    ] },
  { name: "Window Daylight", mood: "Soft · honest",
    desc: "One large source from the window side, reflector bounce opposite, no rim. Documentary and testimonial honesty.",
    ratio: "Single source + bounce",
    lights: [
      { label: "Key Light", lib: "Softbox", dx: -7.8, dy: 2.6, power: 300, tempK: 6500, intensity: 90 },
      { label: "Fill Light", lib: "Bounce / Reflector", dx: 6.8, dy: 2.8, power: 85, tempK: 6000, intensity: 72 },
    ] },
];

/* ---------------- one-click class Demo Set ----------------
   The perfect demo in one click: a two-guest podcast that also shows
   portrait lighting, three real camera/lens combos, mics, acoustic
   treatment, a shot list and a dolly move already keyframed. */
function demoDoc(): Doc {
  const scene: SceneSettings = {
    ...DEFAULT_SCENE, name: "Class Demo — Podcast + Portrait",
    roomL: 30, roomW: 22, roomH: 11, timeOfDay: "Night", budget: 60000,
    callLocation: "StudioSim Studio, Karnavati University",
    crew: "Director: Dhyey V. Seta\nPhotographer: Dhyey V. Seta\nSound: Class demo\nAssistant: —",
  };
  const cam = (lib: string, x: number, y: number, rot: number, label: string,
    bodyId: string, lensId: string, focal: number, aperture: number, iso: number) => {
    const body = bodyById(bodyId), lens = lensById(lensId);
    return { ...mkItem(findLib(lib), x, y, rot, label),
      bodyId, lensId, focal, aperture, iso,
      bodyPrice: body.price, bodyRent: body.rent, lensPrice: lens.price, lensRent: lens.rent };
  };
  const light = (lib: string, x: number, y: number, label: string, power: number, tempK: number) => {
    const rot = Math.round(bearing(x, y, 0, -3.4));
    return { ...mkItem(findLib(lib), x, y, rot, label), power, tempK, intensity: 52 };
  };
  const wide = cam("Cinema Camera", 0, 9.5, 0, "Cam A — Wide Two-Shot", "sony-fx3", "sony-fe24-70gm2", 28, 2.8, 400);
  const hostCam = cam("Canon EOS R5", -7.6, 2.6, 52, "Cam B — Host Close", "canon-r5", "canon-rf24-105", 50, 4, 800);
  const guestCam = cam("Sony A7 IV", 7.6, 2.6, 308, "Cam C — Guest Close", "sony-a7iv", "sony-fe85gm", 85, 1.8, 640);
  const items: Item[] = [
    mkItem(findLib("Acoustic Panels"), 0, -9.4, 0),
    mkItem(findLib("Neon Sign Wall"), 0, -8.6, 0),
    mkItem(findLib("Bookshelf"), -10.5, -8.6, 0),
    mkItem(findLib("Plant"), 10.8, -8.2, 0),
    mkItem(findLib("Table"), 0, -1.2, 0, "Podcast Table"),
    mkItem(findLib("Presenter / Host"), -3.4, -4.05, 168, "Host"),
    mkItem(findLib("Podcast Guest"), 3.4, -4.05, 192, "Guest"),
    mkItem(findLib("Chair"), -3.4, -4.5, 0, "Host Chair"),
    mkItem(findLib("Chair"), 3.4, -4.5, 0, "Guest Chair"),
    mkItem(findLib("Podcast Mic (Cardioid)"), -3.4, -2.9, 180, "Host Mic"),
    mkItem(findLib("Podcast Mic (Cardioid)"), 3.4, -2.9, 180, "Guest Mic"),
    mkItem(findLib("Audio Mixer / Interface"), 6.2, -0.4, 270, "Mixer"),
    mkItem(findLib("Rug"), 0, -2.2, 0),
    wide, hostCam, guestCam,
    mkItem(findLib("Tripod"), 0, 11, 0),
    light("Softbox", -7.6, 0.6, "Key Light", 280, 4500),
    light("Softbox", 7.6, 0.6, "Fill Light", 270, 4500),
    light("Tube Light", 0, -7.4, "Rim Light", 210, 6500),
    light("Practical Lamp", -11, -5.5, "Practical", 60, 3200),
  ];
  const shots: Shot[] = [
    { id: nid(), cameraId: wide.id, name: "1. Wide two-shot — establish", notes: "FX3 at 28mm, both hosts + neon wall", status: "planned" },
    { id: nid(), cameraId: hostCam.id, name: "2. Host close — intro", notes: "Canon R5, 50mm, Rembrandt side", status: "planned" },
    { id: nid(), cameraId: guestCam.id, name: "3. Guest close — answers", notes: "Sony A7 IV + 85mm f/1.8, shallow depth", status: "planned" },
    { id: nid(), cameraId: wide.id, name: "4. Dolly-in — closing line", notes: "Press Play: keyframed move on Cam A", status: "planned" },
  ];
  const keys: Record<string, Key[]> = {
    [wide.id]: [
      { t: 0, x: 0, y: 9.5, rot: 0 },
      { t: 6, x: 0, y: 6.4, rot: 0 },
      { t: 12, x: 0, y: 4.2, rot: 0 },
    ],
  };
  return { scene, items, shots, keys };
}

/* FR traceability shared by the report export and the Project panel. */
const FR_TRACE: [string, string, string][] = [
  ["FR-01", "2D set builder — room, cast, cameras, lights, mics on a floor plan", "Editor plan canvas + Library"],
  ["FR-02", "Drag, move, rotate, duplicate, delete, with undo/redo", "Canvas drag + rotate handle, history list, Ctrl/⌘+Z"],
  ["FR-03", "Lighting simulator — presets, recipes, inverse-square estimate", "Lighting panel, recipe library, score"],
  ["FR-04", "Camera simulator — real bodies/lenses, FOV, crop, exposure", "Grouped body/lens dropdowns + viewfinder"],
  ["FR-05", "Shot list, storyboard, call sheet PDF, budget", "Shot List tab, storyboard, equipment & budget chart"],
  ["NFR-01", "Usable by a new user in under 10 minutes", "Templates, Demo Set, Help/FAQ, shortcuts panel"],
  ["NFR-02", "Responsive — laptop-first, works on phone", "Resizable panels, mobile panel tabs"],
  ["NFR-03", "Autosave every 30 seconds, recovery copy", "Browser draft + server save, restore banner"],
  ["NFR-04", "Login + Owner/Reviewer/Admin roles, revocable share codes (local prototype)", "Login page with demo accounts, PBKDF2 + sessions, role checks in actions; production auth = future work"],
];

const SHORTCUTS: [string, string][] = [
  ["Ctrl/⌘ + K", "Global search — sets, templates, gear, bodies, lenses"],
  ["?", "Help & shortcuts panel"],
  ["Ctrl/⌘ + Z / Shift+Z", "Undo / redo (full history list in Help)"],
  ["Ctrl/⌘ + D", "Duplicate selected item"],
  ["Delete / Backspace", "Remove selected item"],
  ["Arrow keys (Shift = bigger)", "Nudge selected item"],
  ["R / Shift+R", "Rotate selected item 15°"],
  ["V / H", "Select tool / pan tool"],
  ["+ / − / 0", "Zoom in / out / fit plan"],
  ["[ / ]", "Show / hide side panels"],
  ["G", "Toggle snap + alignment guides"],
  ["Esc", "Deselect, close dialog or search"],
  ["Presentation: ← → Space", "Previous / next slide"],
  ["Presentation: N / F", "Speaker notes / fullscreen"],
];
/** Light colour from colour temperature — warm tungsten to cool daylight. */
const tempColor = (k: number) => k < 3500 ? "#ffb35c" : k < 4500 ? "#ffcf87"
  : k < 5800 ? "#ffe9b8" : k < 6800 ? "#fff3d6" : "#dceaff";
const tempCone = (k: number) => k < 4500 ? "url(#cone-warm)" : k > 6200 ? "url(#cone-cool)" : "url(#cone-light)";

/* ---------------- geometry helpers ---------------- */
const D2R = Math.PI / 180;
/** Effective sensor width: body sensor, narrowed by a smaller-coverage lens (crop mode). */
const sensorWidthMm = (cam: Item) =>
  Math.min(bodyById(cam.bodyId).sensorW, 36 / Math.max(0.5, lensById(cam.lensId).coverage));
/** Chapter 1: horizontal angle = 2 × arctan(sensor width / (2 × focal length)). */
const fovDeg = (cam: Item) => 2 * Math.atan(sensorWidthMm(cam) / (2 * Math.max(8, cam.focal))) / D2R;
/* The frame is 16:9 video, so the recorded sensor height is width × 9/16. */
const vfovRad = (cam: Item) => 2 * Math.atan((sensorWidthMm(cam) * 9 / 16) / (2 * Math.max(8, cam.focal)));
const coneLen = (focal: number, crop = 1) => Math.min(34, Math.max(9, 900 / Math.max(8, focal * crop)));
function angleDiff(a: number, b: number) {
  let d = (a - b) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return d;
}
/** bearing from item a to b, degrees, 0 = facing up (-y), clockwise */
const bearing = (ax: number, ay: number, bx: number, by: number) =>
  (Math.atan2(bx - ax, -(by - ay)) / D2R + 360) % 360;
const dist = (a: Item, b: Item) => Math.hypot(a.x - b.x, a.y - b.y);
/** Chapter 1 lighting estimate: inverse-square falloff, adjusted for aim angle.
 *  lux = published lux @1m × output fraction (dimmer % or flash 2^-stops,
 *  × gel transmission, 0 when muted) × beam factor / distance(m)². */
const modifierOf = (light: Item) => MODIFIERS[light.modifier ?? "bare"] ?? MODIFIERS.bare!;
const lightBeamDeg = (light: Item) => {
  const def = lightById(light.gearId); const mod = light.modifier ?? "bare";
  return mod === "reflector" ? def.beamReflector : (modifierOf(light).beam ?? def.beamBare);
};
/** Lux at 1 m at 100% with the chosen modifier (published reflector figure wins). */
function lightLux1m(light: Item): number {
  const def = lightById(light.gearId); const mod = light.modifier ?? "bare";
  if (mod === "reflector" && def.reflectorLux) return def.reflectorLux;
  const base = light.gearId ? def.lux1m : Math.max(200, light.power * 32);
  return base * (modifierOf(light).mult);
}
/** Real illuminance at the subject: inverse-square from published lux @1m,
    dimmer %, 3D distance (plan + height difference) and beam falloff —
    full output inside the beam, cosine roll-off to the edge, spill beyond. */
function lightLux(light: Item, subject: Item): number {
  const planFt = dist(light, subject);
  const dzFt = (light.height || 6.4) - Math.min(subject.height || 5.7, 5.7);
  const dM = Math.max(0.3, ftToM(Math.hypot(planFt, dzFt)));
  const aim = Math.abs(angleDiff(bearing(light.x, light.y, subject.x, subject.y), light.rot));
  const halfBeam = Math.max(6, lightBeamDeg(light) / 2);
  const beamFactor = aim <= halfBeam
    ? 1 - 0.35 * (aim / halfBeam) ** 2
    : Math.max(0, 0.65 * Math.cos(Math.min(90, (aim - halfBeam) * 1.6) * D2R));
  return lightLux1m(light) * lightPower01(light) * beamFactor / (dM * dM);
}
/** Scene brightness units for preview/score/exposure: lux ÷ 100. */
function lightContribution(light: Item, subject: Item): number {
  return lightLux(light, subject) / 100;
}
/* ---- microphone pickup simulation ----
   Conversational voice ≈ 70 dB SPL at 1 m (stated assumption). Pattern
   attenuation from the polar shape, distance by inverse-square in dB,
   record level from sensitivity + preamp gain vs the recommended gain. */
function patternAttenDb(pattern: string, offAxisDeg: number): number {
  const c = Math.cos(offAxisDeg * D2R);
  if (pattern === "omni") return 0;
  if (pattern === "figure-8") return Math.max(-30, 20 * Math.log10(Math.max(0.03, Math.abs(c))));
  if (pattern === "supercardioid") return Math.max(-28, 20 * Math.log10(Math.max(0.04, Math.abs(0.37 + 0.63 * c))));
  return Math.max(-25, 20 * Math.log10(Math.max(0.06, (1 + c) / 2))); // cardioid
}
interface MicPickup {
  speaker: Item | null; distM: number; offAxis: number; attenDb: number;
  splAtMic: number; levelDbfs: number; roomDb: number; directToRoomDb: number;
  quality: number; verdict: string;
}
function micPickup(mic: Item, cast: Item[], rt60: number): MicPickup {
  const def = micById(mic.gearId);
  const speaker = cast.length
    ? cast.reduce((a, b) => (dist(mic, a) <= dist(mic, b) ? a : b)) : null;
  const distM = speaker ? Math.max(0.05, ftToM(dist(mic, speaker))) : 1;
  const offAxis = speaker
    ? Math.abs(angleDiff(bearing(mic.x, mic.y, speaker.x, speaker.y), mic.rot)) : 0;
  const attenDb = patternAttenDb(mic.pattern, mic.pattern === "omni" ? 0 : offAxis);
  const splAtMic = 70 - 20 * Math.log10(distM) + attenDb;
  const gain = mic.gain ?? def.recGain;
  // Sensitivity is baked into each model's recommended gain: at recGain and
  // 70 dB SPL at the capsule the meter sits at a healthy −18 dBFS.
  const levelDbfs = -18 + (splAtMic - 70) + (gain - def.recGain);
  const roomDb = 34 + rt60 * 10 - (mic.lowCut ? 3 : 0)
    + (mic.pattern === "omni" ? 4 : mic.pattern === "supercardioid" ? -5 : mic.pattern === "figure-8" ? 1 : -2);
  const directToRoomDb = splAtMic - roomDb;
  const ideal = distM >= def.idealM[0] && distM <= def.idealM[1];
  let quality = 100
    - Math.max(0, Math.abs(levelDbfs + 18) - 6) * 2.2
    - Math.max(0, 18 - directToRoomDb) * 1.6
    - (ideal ? 0 : 12)
    - Math.max(0, offAxis - 35) * (mic.pattern === "omni" ? 0 : 0.35);
  quality = Math.max(4, Math.min(99, Math.round(quality)));
  const verdict = !speaker ? "Add a speaker (cast) to simulate pickup."
    : levelDbfs > -3 ? "Clipping risk — turn the gain down or move back."
    : levelDbfs < -32 ? "Too quiet — raise gain or move the mic closer."
    : directToRoomDb < 10 ? "Room echo dominates — get closer, aim on-axis, or treat the room."
    : !ideal ? `Outside the ideal ${def.idealM[0]}–${def.idealM[1]} m working distance for this mic.`
    : "Healthy level with the voice well above the room.";
  return { speaker, distM, offAxis, attenDb, splAtMic, levelDbfs, roomDb, directToRoomDb, quality, verdict };
}

function shotSize(cam: Item, subject: Item): string {
  /* ratio = subject height ÷ frame height at the subject's forward depth.
     1.0 = head-to-toe exactly fills the frame height. */
  const rel = angleDiff(bearing(cam.x, cam.y, subject.x, subject.y), cam.rot) * D2R;
  const depth = Math.max(1, dist(cam, subject) * Math.cos(rel));
  const poseH = subject.pose === "reclining" ? subject.height * 0.3
    : subject.pose === "seated" ? subject.height * 0.66 : subject.height;
  const ratio = poseH / (2 * depth * Math.tan(vfovRad(cam) / 2));
  if (ratio > 4.5) return "Extreme Close-Up";
  if (ratio > 2.9) return "Close-Up";
  if (ratio > 2.0) return "Medium Close-Up";
  if (ratio > 1.55) return "Medium Shot";
  if (ratio > 1.15) return "Medium Wide";
  if (ratio > 0.55) return "Wide Shot";
  return "Extreme Wide";
}
function inFrame(cam: Item, it: Item): boolean {
  const rel = angleDiff(bearing(cam.x, cam.y, it.x, it.y), cam.rot);
  const d = dist(cam, it);
  if (d * Math.cos(rel * D2R) < 0.4) return false; // behind the camera
  const halfExtent = Math.atan2(Math.max(it.w, it.h) / 2, Math.max(1, d)) / D2R;
  return Math.abs(rel) <= fovDeg(cam) / 2 + halfExtent;
}
function interpKeys(keys: Key[] | undefined, t: number): { x: number; y: number; rot: number } | null {
  if (!keys || keys.length === 0) return null;
  const ks = [...keys].sort((a, b) => a.t - b.t);
  if (t <= ks[0]!.t) return ks[0]!;
  const last = ks[ks.length - 1]!;
  if (t >= last.t) return last;
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i]!, b = ks[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      const ease = f * f * (3 - 2 * f);
      return { x: a.x + (b.x - a.x) * ease, y: a.y + (b.y - a.y) * ease, rot: a.rot + angleDiff(b.rot, a.rot) * ease };
    }
  }
  return last;
}
const fmtLen = (ft: number, units: "ft" | "m") =>
  units === "ft" ? `${ft.toFixed(1)} ft` : `${(ft * 0.3048).toFixed(2)} m`;

/* ---------------- viewfinder: true pinhole projection ----------------
   Every preview (Cam A/B/C, storyboard, podcast angles) is projected from
   that camera's real plan position, height, rotation, focal length and
   sensor: sx = cx + f·(right/depth), sy = cy − f·(up/depth), with pitch
   derived from camera height aimed at the subject — so low / eye-level /
   high / top-down angles, wide-to-telephoto framing (14–200mm), occlusion
   and depth-of-field all agree with the floor plan. */
const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function hexRgb(hex: string): [number, number, number] {
  if (!hex) return [140, 130, 115]; // a saved item may lack a colour
  const rgb = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(hex.trim());
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [140, 130, 115];
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgbCss = (r: number, g: number, b: number) =>
  `rgb(${Math.round(clampN(r, 0, 255))},${Math.round(clampN(g, 0, 255))},${Math.round(clampN(b, 0, 255))})`;
/** Multiply a hex colour's brightness (f<1 darker, f>1 lighter). */
function shade(hex: string, f: number): string {
  const [r, g, b] = hexRgb(hex);
  return rgbCss(r * f, g * f, b * f);
}
/** Blend two hex colours, t=0 → a, t=1 → b. */
function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexRgb(a), [r2, g2, b2] = hexRgb(b);
  return rgbCss(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}
const hashOf = (s: string) => [...s].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);

/** Real-world height (ft) of an item. A user-edited height wins; the old
    generic 4 ft default is replaced by the object's actual height. */
function effHeight(it: Item): number {
  const L = it.label;
  if (it.kind === "cast") {
    if (L.includes("Child")) return 3.6;
    if (L === "Dog") return 1.7;
    if (L.includes("Crowd")) return 5.6;
    if (L.includes("Model")) return 5.9;
    return it.height > 2 ? it.height : 5.7;
  }
  if (it.kind === "camera") return Math.max(0.8, it.height || 5.2);
  if (it.kind === "backdrop") return it.height > 4 ? it.height : 9;
  if (it.kind === "wall") return 0; // drawn to the room ceiling
  if (it.height && it.height !== 4) return it.height;
  if (L === "Rug" || it.kind === "road") return 0.05;
  if (L === "Stage") return 1.4;
  if (L.includes("Sofa")) return 2.9;
  if (L.includes("Armchair")) return 3;
  if (L.includes("Chair") && !L.includes("Armchair")) return 3.1;
  if (L.includes("Table") || L.includes("Desk")) return 2.5;
  if (L.includes("Counter")) return 3;
  if (L === "Bed") return 2.1;
  if (L.includes("Bookshelf")) return 6;
  if (L === "Door") return 6.8;
  if (L === "Window") return 5.5;
  if (L.includes("TV") || L.includes("Monitor")) return 4.6;
  if (L === "Car") return 4.8;
  if (L === "Tree") return 13;
  if (L === "Plant") return 4.2;
  if (it.kind === "light") {
    if (L.includes("Practical")) return 4.6;
    if (L.includes("Ring")) return 5.6;
    if (L.includes("Bounce")) return 5;
    return 6.4;
  }
  if (it.kind === "mic") return L.includes("Boom") ? 7.5 : L.includes("Lavalier") ? 4.8 : 4;
  if (L.includes("Crane")) return 9;
  if (L.includes("C-Stand")) return 6.5;
  if (L.includes("Tripod")) return 4.6;
  if (L.includes("Apple")) return 1.3;
  if (L.includes("Dolly")) return 2;
  if (L.includes("Slider")) return 3;
  return 3.2;
}
/** Items resting on a stage / table / desk start at that surface. */
function baseZ(it: Item, items: Item[]): number {
  const near = (label: string, r: number) =>
    items.some((o) => o.id !== it.id && o.label.includes(label) && dist(it, o) < r);
  const inside = (label: string) => items.some((o) => {
    if (o.id === it.id || !o.label.includes(label)) return false;
    const dx = it.x - o.x, dy = it.y - o.y, a = -o.rot * D2R;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    return Math.abs(lx) <= o.w / 2 && Math.abs(ly) <= o.h / 2;
  });
  if ((it.kind === "cast" || it.kind === "camera" || it.kind === "mic") && inside("Stage")) return 1.4;
  if (it.kind === "mic" && !it.label.includes("Boom") && near("Table", 3.2)) return 2.5;
  if (it.kind === "prop" && (near("Table", 3) || near("Desk", 3) || near("Counter", 3))) return 2.5;
  return 0;
}
/* ---- seating: where the hips actually land ----
   A seated model is anchored to the furniture, not to wherever the plan
   dot happens to sit: hips settle onto the seat cushion with the back
   against the backrest, thighs run forward to knees past the seat edge,
   shins drop vertically and feet plant flat. The anchor is pulled most
   of the way to the ideal hip point on the seat (capped, so a model
   perched on an arm or dragged clear still reads where the user put it),
   and the arm support is resolved from the set: forearms on a table in
   reach, hands on armrests in an armchair, relaxed hands on thighs on
   a sofa. Seat-top heights match the drawn furniture (chair 1.62 ft,
   sofa/armchair cushion 1.58 ft). */
interface SeatContext {
  kind: "chair" | "sofa" | "armchair" | "podcast";
  seat: Item | null;
  seatTop: number;                 // ft, top of the cushion
  anchorX: number; anchorY: number; // plan point under the hips
  support: "table" | "armrest" | "lap";
  table: Item | null;
  relaxed: boolean;                // sofa / armchair recline
}
function seatContext(it: Item, items: Item[]): SeatContext | null {
  if (it.kind !== "cast" || it.label === "Dog" || it.label.includes("Crowd")) return null;
  let best: { seat: Item; lx: number; ly: number; d: number } | null = null;
  for (const o of items) {
    if (!/Sofa|Armchair|Chair/.test(o.label)) continue;
    const dx = it.x - o.x, dy = it.y - o.y, a = -o.rot * D2R;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(lx) <= o.w / 2 + 0.4 && Math.abs(ly) <= o.h / 2 + 0.7) {
      const d = Math.hypot(dx, dy);
      if (!best || d < best.d) best = { seat: o, lx, ly, d };
    }
  }
  /* A table/desk in front, within forearm reach of the hips. */
  const fwd = { x: Math.sin(it.rot * D2R), y: -Math.cos(it.rot * D2R) };
  const tableInReach = (ax: number, ay: number): Item | null => {
    let found: Item | null = null; let bestEdge = 2.15;
    for (const o of items) {
      if (!/Table|Desk/.test(o.label)) continue;
      const dx = o.x - ax, dy = o.y - ay;
      const ahead = dx * fwd.x + dy * fwd.y;
      const lateral = Math.abs(dx * fwd.y - dy * fwd.x);
      const edge = ahead - o.h / 2; // hip → nearest table edge, ft
      if (ahead > 0.3 && edge > -0.4 && edge < bestEdge && lateral < o.w / 2 + 0.7) {
        found = o; bestEdge = edge;
      }
    }
    return found;
  };
  if (best) {
    const { seat, lx } = best;
    const kind = seat.label.includes("Sofa") ? "sofa"
      : seat.label.includes("Armchair") ? "armchair" : "chair";
    /* Ideal hip point in seat-local coords: back near the backrest,
       lateral spot kept (so two people share a sofa), clear of armrests. */
    const idealLy = kind === "chair" ? 0.1 : kind === "sofa" ? -0.16 : -0.1;
    const latRoom = kind === "sofa" ? Math.max(0.4, seat.w / 2 - 1.45) : 0.38;
    const idealLx = clampN(lx, -latRoom, latRoom);
    const a = seat.rot * D2R, c = Math.cos(a), s = Math.sin(a);
    const idealX = seat.x + idealLx * c - idealLy * s;
    const idealY = seat.y + idealLx * s + idealLy * c;
    let shiftX = (idealX - it.x) * 0.78, shiftY = (idealY - it.y) * 0.78;
    const shiftLen = Math.hypot(shiftX, shiftY);
    if (shiftLen > 0.9) { shiftX *= 0.9 / shiftLen; shiftY *= 0.9 / shiftLen; }
    const anchorX = it.x + shiftX, anchorY = it.y + shiftY;
    const table = tableInReach(anchorX, anchorY);
    return {
      kind, seat, seatTop: kind === "chair" ? 1.62 : 1.58,
      anchorX, anchorY,
      support: table ? "table" : kind === "armchair" ? "armrest" : "lap",
      table, relaxed: kind !== "chair",
    };
  }
  /* Podcast host/guest at the table sit even without a chair on the plan. */
  if (/Host|Guest|Presenter/.test(it.label)) {
    const table = items.find((o) => o.label.includes("Table") && dist(it, o) < 4.2) ?? null;
    if (table) return {
      kind: "podcast", seat: null, seatTop: 1.58,
      anchorX: it.x, anchorY: it.y, support: "table", table, relaxed: false,
    };
  }
  return null;
}
/** Crown height (ft) when seated: cushion + sitting height (~51% of stature). */
const seatedCrownFt = (it: Item, seat: SeatContext): number =>
  seat.seatTop + effHeight(it) * 0.51;
const angleName = (camH: number, pitchDeg: number, cam: Item | null): string =>
  cam?.bodyId === "dji-mavic3" || pitchDeg > 48 ? "Top-down / aerial"
    : camH < 3.2 ? "Low angle" : camH > 7 ? "High angle" : "Eye-level";

interface Pt { x: number; y: number }
interface P3 { r: number; u: number; d: number } // camera space: right, up, depth (ft)

function Viewfinder({ cam, items, scene, dof, guides, exposure, grain = true, movingIds }: {
  cam: Item | null; items: Item[]; scene: SceneSettings; dof: boolean; guides: boolean;
  exposure?: number; grain?: boolean;
  /** Cast currently walking during movement playback (walk-cycle pose). */
  movingIds?: ReadonlySet<string>;
}) {
  /* Idle life (breathing, blinking, gaze, gestures) runs on SMIL inside
     the SVG — no React re-renders — and stops entirely for reduced motion. */
  const reducedMotion = prefersReducedMotion();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const W = 640, H = 360, NEAR = 0.35;
  const tod = scene.timeOfDay;
  const night = tod === "Night", dusk = tod === "Dusk", golden = tod === "Golden Hour";
  const env = envById(scene.environment);
  const cineLook = lookById(scene.lookId);
  const exterior = scene.environment ? env.exterior
    : /Asphalt|Grass/.test(scene.floor) || items.some((i) => i.kind === "road");
  const stageSet = scene.floor.includes("Stage") || env.id === "studio";

  /* ---- camera model ---- */
  const camH = cam ? effHeight(cam) : 5.2;
  const hfov = cam ? fovDeg(cam) * D2R : 1;
  const fPx = (W / 2) / Math.tan(hfov / 2); // focal length in pixels
  const rot = (cam?.rot ?? 0) * D2R;
  const fwd = { x: Math.sin(rot), y: -Math.cos(rot) };   // plan forward
  const right = { x: Math.cos(rot), y: Math.sin(rot) };  // plan right
  const relOf = (x: number, y: number) => {
    const dx = x - (cam?.x ?? 0), dy = y - (cam?.y ?? 0);
    return { depth: dx * fwd.x + dy * fwd.y, right: dx * right.x + dy * right.y, dist: Math.hypot(dx, dy) };
  };
  /* Focus subject: nearest cast member inside (or near) the frame. */
  const castIn = cam ? items.filter((i) => i.kind === "cast" && i.label !== "Dog")
    .map((it) => ({ it, ...relOf(it.x, it.y) }))
    .filter((c) => c.depth > 0.5 && Math.abs(Math.atan2(c.right, c.depth)) < hfov / 2 + 0.2)
    .sort((a, b) => Math.abs(Math.atan2(a.right, a.depth)) + a.depth * 0.004
      - Math.abs(Math.atan2(b.right, b.depth)) - b.depth * 0.004) : [];
  const focus = castIn[0] ?? null;
  const focusD = focus?.depth ?? 14;
  /* Pitch: the operator tilts to frame the subject from this height —
     low cameras look up, high / drone cameras look down. */
  let pitch = 0.03;
  if (cam && focus) {
    const seat = focus.it.pose && focus.it.pose !== "auto" && focus.it.pose !== "seated"
      ? null : seatContext(focus.it, items);
    const subjH = focus.it.pose === "reclining" ? 1.7
      : seat ? seatedCrownFt(focus.it, seat)
      : focus.it.pose === "seated" ? effHeight(focus.it) * 0.66 : effHeight(focus.it);
    const frameH = 2 * focus.depth * Math.tan(vfovRad(cam) / 2);
    const ratio = subjH / Math.max(0.5, frameH);
    const aimH = seat ? subjH * 0.8 : subjH * (ratio > 2.4 ? 0.84 : ratio > 1.5 ? 0.74 : ratio > 1.05 ? 0.64 : 0.54);
    pitch = clampN(Math.atan2(camH - aimH, Math.max(1.5, focus.depth)), -0.55, 1.35);
  } else if (cam) {
    pitch = camH > 10 ? Math.atan2(camH - 3, 18) : camH < 3.2 ? -0.07 : 0.03;
  }
  const pitchDeg = pitch / D2R;
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);

  const toCam = (x: number, y: number, z: number): P3 => {
    const { depth, right: r } = relOf(x, y);
    const up = z - camH;
    return { r, u: depth * sinP + up * cosP, d: depth * cosP - up * sinP };
  };
  const proj = (p: P3): Pt => ({
    x: W / 2 + fPx * (p.r / Math.max(NEAR, p.d)),
    y: H / 2 - fPx * (p.u / Math.max(NEAR, p.d)),
  });
  const P = (x: number, y: number, z: number): Pt => proj(toCam(x, y, z));
  const pxPerFt = (depth: number) => fPx / Math.max(0.6, depth);
  /** Clip a camera-space polygon against the near plane, then project. */
  const clipProj = (pts: P3[]): Pt[] => {
    const out: P3[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const aIn = a.d >= NEAR, bIn = b.d >= NEAR;
      if (aIn) out.push(a);
      if (aIn !== bIn) {
        const t = (NEAR - a.d) / (b.d - a.d);
        out.push({ r: a.r + (b.r - a.r) * t, u: a.u + (b.u - a.u) * t, d: NEAR });
      }
    }
    return out.map(proj);
  };
  const ptsStr = (pts: Pt[]) => pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  /** Filled quad from world corners [x,y,z]×4 (near-plane clipped). */
  const quadW = (corners: [number, number, number][], fill: string,
    opts?: { opacity?: number; stroke?: string; strokeWidth?: number }): ReactNode => {
    const pts = clipProj(corners.map(([x, y, z]) => toCam(x, y, z)));
    if (pts.length < 3) return null;
    return <polygon points={ptsStr(pts)} fill={fill} opacity={opts?.opacity}
      stroke={opts?.stroke ?? "rgba(20,14,6,0.16)"} strokeWidth={opts?.strokeWidth ?? 1}
      strokeLinejoin="round" />;
  };
  const lineW = (a: [number, number, number], b: [number, number, number],
    stroke: string, width: number, opacity = 1, dash?: string): ReactNode => {
    const pa = toCam(...a), pb = toCam(...b);
    if (pa.d < NEAR && pb.d < NEAR) return null;
    const clip = (p: P3, q: P3): P3 => {
      if (p.d >= NEAR) return p;
      const t = (NEAR - p.d) / (q.d - p.d);
      return { r: p.r + (q.r - p.r) * t, u: p.u + (q.u - p.u) * t, d: NEAR };
    };
    const A = proj(clip(pa, pb)), B = proj(clip(pb, pa));
    return <line x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke={stroke}
      strokeWidth={width} strokeLinecap="round" opacity={opacity} strokeDasharray={dash} />;
  };
  /** Rotate a local (lx,ly) offset by an item's plan rotation → world XY. */
  const local = (it: { x: number; y: number; rot: number }, lx: number, ly: number): [number, number] => {
    const a = it.rot * D2R, c = Math.cos(a), s = Math.sin(a);
    return [it.x + lx * c - ly * s, it.y + lx * s + ly * c];
  };
  const localDir = (rotDeg: number, lx: number, ly: number): [number, number] => {
    const a = rotDeg * D2R, c = Math.cos(a), s = Math.sin(a);
    return [lx * c - ly * s, lx * s + ly * c];
  };

  /* ---- lighting model (matches the plan) ---- */
  const ambient = (night ? 0.2 : dusk ? 0.38 : golden ? 0.5 : 0.62)
    + ambient01(scene) * 0.44
    + (!night ? scene.sunIntensity / 100 * 0.18 : 0);
  const allLights = items.filter((i) => i.kind === "light");
  /* Solo: when any light is soloed, only soloed lights contribute. */
  const anySolo = allLights.some((l) => l.solo);
  const lights = anySolo ? allLights.filter((l) => l.solo) : allLights;
  /** Light falling on a plan point: total, camera-space side, backlight
      share, dominant temperature and world direction toward the lights. */
  const lightAt = (x: number, y: number) => {
    let total = 0, side = 0, back = 0, tempW = 0, dirX = 0, dirY = 0;
    let tintR = 0, tintG = 0, tintB = 0, tintW = 0;
    const probe = { x, y } as Item;
    for (const l of lights) {
      const c = lightContribution(l, probe);
      if (c <= 0.01) continue;
      total += c;
      const lr = relOf(l.x, l.y), pr = relOf(x, y);
      const d = Math.max(1, dist(l, probe));
      side += c * clampN((lr.right - pr.right) / d, -1, 1);
      if (lr.depth > pr.depth + 1) back += c;
      tempW += c * effTempK(l);
      const gel = gelById(l.gel);
      if (gel) {
        const w = c * (gel.creative ? 0.9 : 0.4);
        const [gr, gg, gb] = hexRgb(gel.color);
        tintR += w * gr; tintG += w * gg; tintB += w * gb; tintW += w;
      }
      dirX += c * (l.x - x) / d; dirY += c * (l.y - y) / d;
    }
    if (!night && scene.sunIntensity > 0) {
      const sun = scene.sunIntensity / 100 * (exterior ? 2.6 : 0.9);
      const [sx, sy] = localDir(scene.sunDir, 0, -1); // toward the sun
      total += sun; tempW += sun * (golden ? 3800 : 5600);
      dirX += sun * sx; dirY += sun * sy;
      side += sun * clampN((sx * right.x + sy * right.y), -1, 1);
      if (sx * fwd.x + sy * fwd.y > 0.3) back += sun * 0.8;
    }
    const dirLen = Math.hypot(dirX, dirY) || 1;
    return {
      total, side: total > 0 ? side / total : 0,
      backShare: total > 0 ? back / total : 0,
      tempK: total > 0 ? tempW / total : 5600,
      tint: tintW > 0 ? rgbCss(tintR / tintW, tintG / tintW, tintB / tintW) : null,
      tintShare: total > 0 ? clampN(tintW / total, 0, 1) : 0,
      dirX: dirX / dirLen, dirY: dirY / dirLen,
      bright: clampN(ambient + total * 0.14, 0.3, 1.3),
    };
  };
  const keyLight = focus ? lightAt(focus.it.x, focus.it.y)
    : lightAt(cam?.x ?? 0, (cam?.y ?? 0) - 8);
  /** Shade a surface colour by its world normal under the key light. */
  const faceShade = (hex: string, nx: number, ny: number, nz: number, at?: { x: number; y: number }) => {
    const li = at ? lightAt(at.x, at.y) : keyLight;
    const diffuse = Math.max(0, nx * li.dirX + ny * li.dirY) * (nz === 0 ? 1 : 0)
      + (nz > 0 ? 0.55 : 0);
    const f = clampN(ambient * 0.72 + diffuse * clampN(li.total * 0.16, 0, 0.85)
      + (nz > 0 ? 0.12 : 0), 0.22, 1.35);
    const tinted = li.tint
      ? mixHex(hex, li.tint, clampN(li.tintShare * clampN(li.total * 0.14, 0.08, 0.55), 0, 0.55))
      : mixHex(hex, li.tempK < 4200 ? "#ffb35c" : "#cfe2ff",
        li.tempK > 4200 && li.tempK < 6400 ? 0 : clampN(li.total * 0.05, 0, 0.2));
    return shade(tinted, f);
  };
  const fogColor = night ? "#141b30" : golden ? "#e8b07a" : dusk ? "#6b5a86" : "#e9dfca";
  const fogMix = (hex: string, depth: number) =>
    depth > 18 ? mixHex(hex, fogColor, clampN((depth - 18) / 90, 0, 0.4)) : hex;

  /* ---- projected box with per-face shading + front-face detail ---- */
  type FaceName = "top" | "front" | "back" | "left" | "right";
  const box = (o: {
    cx: number; cy: number; w: number; d: number; rot: number; z0: number; z1: number;
    color: string; topColor?: string; frontColor?: string;
    detail?: (face: FaceName, map: (u: number, v: number) => Pt) => ReactNode;
  }): ReactNode => {
    const it = { x: o.cx, y: o.cy, rot: o.rot };
    const hw = o.w / 2, hd = o.d / 2;
    const A = local(it, -hw, -hd), B = local(it, hw, -hd), C = local(it, hw, hd), D = local(it, -hw, hd);
    const faces: {
      name: FaceName; corners: [number, number, number][]; n: [number, number, number];
      bl: [number, number, number]; br: [number, number, number];
      tr: [number, number, number]; tl: [number, number, number];
    }[] = [
      { name: "back", corners: [[...B, o.z0], [...A, o.z0], [...A, o.z1], [...B, o.z1]],
        n: [...localDir(o.rot, 0, -1), 0], bl: [...B, o.z0], br: [...A, o.z0], tr: [...A, o.z1], tl: [...B, o.z1] },
      { name: "front", corners: [[...D, o.z0], [...C, o.z0], [...C, o.z1], [...D, o.z1]],
        n: [...localDir(o.rot, 0, 1), 0], bl: [...D, o.z0], br: [...C, o.z0], tr: [...C, o.z1], tl: [...D, o.z1] },
      { name: "right", corners: [[...B, o.z0], [...C, o.z0], [...C, o.z1], [...B, o.z1]],
        n: [...localDir(o.rot, 1, 0), 0], bl: [...B, o.z0], br: [...C, o.z0], tr: [...C, o.z1], tl: [...B, o.z1] },
      { name: "left", corners: [[...A, o.z0], [...D, o.z0], [...D, o.z1], [...A, o.z1]],
        n: [...localDir(o.rot, -1, 0), 0], bl: [...A, o.z0], br: [...D, o.z0], tr: [...D, o.z1], tl: [...A, o.z1] },
      { name: "top", corners: [[...A, o.z1], [...B, o.z1], [...C, o.z1], [...D, o.z1]],
        n: [0, 0, 1], bl: [...D, o.z1], br: [...C, o.z1], tr: [...B, o.z1], tl: [...A, o.z1] },
    ];
    const camX = cam?.x ?? 0, camY = cam?.y ?? 0;
    const visible = faces.filter((f) => {
      if (f.name === "top") return camH > o.z1 - 0.01;
      const cx = (f.corners[0]![0] + f.corners[2]![0]) / 2;
      const cy = (f.corners[0]![1] + f.corners[2]![1]) / 2;
      return f.n[0] * (camX - cx) + f.n[1] * (camY - cy) > 0.02;
    }).map((f) => ({
      ...f,
      depth: f.corners.reduce((s, c) => s + toCam(c[0], c[1], c[2]).d, 0) / 4,
    })).sort((a, b) => b.depth - a.depth);
    return (
      <g>
        {visible.map((f) => {
          const base = f.name === "top" ? (o.topColor ?? shade(o.color, 1.12))
            : f.name === "front" ? (o.frontColor ?? o.color) : o.color;
          const fill = base.startsWith("#")
            ? fogMix(faceShade(base, f.n[0], f.n[1], f.n[2], { x: o.cx, y: o.cy }), f.depth)
            : base;
          const map = (u: number, v: number): Pt => {
            const t = (u + 1) / 2;
            const bot: [number, number, number] = [
              f.bl[0] + (f.br[0] - f.bl[0]) * t, f.bl[1] + (f.br[1] - f.bl[1]) * t,
              f.bl[2] + (f.br[2] - f.bl[2]) * t];
            const top: [number, number, number] = [
              f.tl[0] + (f.tr[0] - f.tl[0]) * t, f.tl[1] + (f.tr[1] - f.tl[1]) * t,
              f.tl[2] + (f.tr[2] - f.tl[2]) * t];
            return P(bot[0] + (top[0] - bot[0]) * v, bot[1] + (top[1] - bot[1]) * v,
              bot[2] + (top[2] - bot[2]) * v);
          };
          const detailOk = f.corners.every((c) => toCam(c[0], c[1], c[2]).d > NEAR + 0.05);
          return (
            <g key={f.name}>
              {quadW(f.corners, fill)}
              {o.detail && detailOk ? o.detail(f.name, map) : null}
            </g>
          );
        })}
      </g>
    );
  };
  /** Detail quad in face-local coords: u −1..1 across, v 0..1 bottom→top. */
  const faceQuad = (map: (u: number, v: number) => Pt,
    u0: number, v0: number, u1: number, v1: number, fill: string, opacity = 1): ReactNode => {
    const pts = [map(u0, v0), map(u1, v0), map(u1, v1), map(u0, v1)];
    return <polygon points={ptsStr(pts)} fill={fill} opacity={opacity}
      stroke="rgba(20,14,6,0.14)" strokeWidth="0.8" strokeLinejoin="round" />;
  };
  const faceLine = (map: (u: number, v: number) => Pt,
    u0: number, v0: number, u1: number, v1: number, stroke: string, width = 1.4, opacity = 1): ReactNode => {
    const a = map(u0, v0), b = map(u1, v1);
    return <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={stroke}
      strokeWidth={width} strokeLinecap="round" opacity={opacity} />;
  };

  /* ---- human figure: detailed illustrated model -------------------------
     Face (eyes with catchlights, brows, nose, lips, ears, jaw/cheek
     shading), hair styles, neck/shoulders, clothing with folds, arms and
     hands — front, three-quarter, profile and back all follow the plan
     rotation, lit by the same key/fill model as the rest of the frame. */
  const renderPerson = (it: Item, ox = 0, oy = 0, scaleH = 1,
    layer: "full" | "forearms" = "full"): ReactNode => {
    /* A walking model stands and strides even if the walk starts at a
       chair or table — never a seated slide across the floor.
       Pose library: an explicit pose wins over furniture; "auto" keeps
       the original seated-at-furniture behaviour. */
    const pose = it.pose ?? "auto";
    const walking = (movingIds?.has(it.id) ?? false) || pose === "walking";
    const seat0 = walking || pose === "standing" || pose === "dancing"
      || pose === "reclining" || pose === "pair" ? null : seatContext(it, items);
    /* Seated pose with no chair on the plan: sit at chair height,
       hands relaxed on thighs. */
    const seat: SeatContext | null = pose === "seated" && !seat0
      ? { kind: "chair", seat: null, seatTop: 1.58, anchorX: it.x, anchorY: it.y,
          support: "lap", table: null, relaxed: false }
      : seat0;
    const seated = seat !== null;
    const speaking = seated && seat.support === "table"
      && /Host|Guest|Presenter/.test(it.label);
    const standH = effHeight(it) * scaleH;
    /* The sprite is always scaled by standing height, so shoulder width,
       head size and torso length stay true when seated — only the joint
       heights change (hips on the cushion, crown at sitting height). */
    const figH = standH;
    const z0 = baseZ(it, items);
    const anchorX = (seat ? seat.anchorX : it.x) + ox;
    const anchorY = (seat ? seat.anchorY : it.y) + oy;
    const base = P(anchorX, anchorY, z0);
    const top = P(anchorX, anchorY, z0 + figH);
    const size = Math.max(6, Math.hypot(top.x - base.x, top.y - base.y));
    /* Facing: 0° = looking into the lens, ±90° profile, 180° back to camera. */
    const turn = angleDiff(bearing(it.x, it.y, cam?.x ?? 0, cam?.y ?? 0), it.rot);
    const front = Math.cos(turn * D2R), side = Math.sin(turn * D2R);
    const profile = Math.abs(side), facing = front > 0.25, back = front < -0.3;
    const mir = side < 0 ? -1 : 1; // profile nose direction on screen
    const hash = hashOf(it.label);
    const look = personLook(it);
    const skin = look.skin, hairC = look.hair, shirt = look.outfit;
    const hairStyle = look.hairStyle, outfitStyle = look.outfitStyle;
    const expression = look.expression;
    const longHair = hairStyle === "long";
    const beard = look.beard && hairStyle !== "long";
    const dress = outfitStyle === "dress" && !seated;
    const pants = ["#2e2a33", "#3a4250", "#5a4632", "#23262b", "#4c4438"][(hash >> 3) % 5]!;
    const iris = ["#3a2415", "#241610", "#4a2f1a", "#2e3a2a"][(hash >> 6) % 4]!;
    const lipC = mixHex(skin, "#a83e3a", 0.78);
    const li = lightAt(it.x, it.y);
    const lit = (hex: string, extra = 1) => shade(
      li.tint
        ? mixHex(hex, li.tint, clampN(li.tintShare * clampN(li.total * 0.16, 0.1, 0.6), 0, 0.6))
        : mixHex(hex, li.tempK < 4200 ? "#ffb35c" : "#cfe2ff",
          li.tempK > 4200 && li.tempK < 6400 ? 0 : clampN(li.total * 0.06, 0, 0.24)),
      clampN(li.bright * extra * (1 - li.backShare * 0.38), 0.24, 1.16));
    const shadowSide = li.side >= 0 ? -1 : 1; // key from camera-right → left in shade
    const keySide = -shadowSide;
    /* Editorial proportions: ~7.5-head figure, oval face, visible neck —
       a smaller, well-proportioned head reads elegant, never doll-like. */
    const shW = 0.112 * Math.abs(front) + 0.054 * profile + 0.01;
    /* Joint heights in sprite units (1 = standing height, 0 = floor).
       Seated: hip joint just above the cushion, shoulders a torso-length
       above the hips, crown at cushion + sitting height. */
    const seatTop = seat ? seat.seatTop * scaleH : 0;
    const hipFt = seated ? seatTop + 0.27 * scaleH : standH * 0.52;
    const hipY = -hipFt / standH;
    const shoY = seated ? -(hipFt + standH * 0.305) / standH : -0.822;
    const headCY = seated
      ? -(seatedCrownFt(it, seat) * scaleH - standH * 0.072) / standH : -0.928;
    /* ---- idle-life motion (SMIL, desynced per person) ---- */
    const phase = ((hash >> 4) % 100) / 100;
    const beginFor = (dur: number, salt = 0) =>
      `-${(((phase + salt * 0.37) % 1) * dur).toFixed(2)}s`;
    const spline = (n: number) => Array.from({ length: n - 1 }, () => "0.42 0 0.58 1").join(";");
    /** Smooth looping transform animation in sprite-local units. */
    const animT = (type: "rotate" | "translate" | "scale", values: string,
      dur: number, salt = 0): ReactNode => reducedMotion ? null : (
      <animateTransform attributeName="transform" type={type} values={values}
        keyTimes={values.split(";").map((_, i, a) => (i / (a.length - 1)).toFixed(3)).join(";")}
        calcMode="spline" keySplines={spline(values.split(";").length)}
        dur={`${dur}s`} begin={beginFor(dur, salt)} repeatCount="indefinite" />
    );
    const breathDur = 3.6 + (hash % 5) * 0.22;
    const gestureSide = (hash >> 5) % 2 === 0 ? 1 : -1;
    const child = it.label.includes("Child");
    const headRX = (child ? 0.056 : 0.05) * (0.72 + 0.28 * Math.abs(front));
    const headRY = child ? 0.078 : 0.072;
    const axisDeg = Math.atan2(top.y - base.y, top.x - base.x) / D2R + 90;
    const detail = size > 52, fine = size > 110;
    const rim = li.backShare > 0.25 || li.total > 1.6;
    const rimColor = li.tint ?? (li.tempK < 4500 ? "#ffd9a0" : "#d8e8ff");
    const skinLit = lit(skin), skinShadow = lit(skin, 0.8), skinDeep = lit(skin, 0.64);
    const hairLit = lit(hairC, 1.04), hairShadow = lit(hairC, 0.66), hairHi = lit(mixHex(hairC, "#8a6844", 0.45), 1.25);
    /* Beauty-light gradients, unique per person per frame. Soft radial skin
       falloff from the key side, glossy hair sheen, full-lip and blush
       gradients — no flat fills or hard outlines on the face. */
    const gid = `${uid}p${String(it.id).replace(/[^a-zA-Z0-9]/g, "")}`;
    const blushC = mixHex(skin, "#d96a5f", 0.55);
    const personDefs = (
      <defs>
        <radialGradient id={`${gid}-skin`} gradientUnits="userSpaceOnUse"
          cx={keySide * headRX * 0.42} cy={headCY - headRY * 0.34} r={headRY * 1.55}>
          <stop offset="0%" stopColor={lit(skin, 1.1)} />
          <stop offset="42%" stopColor={skinLit} />
          <stop offset="76%" stopColor={skinShadow} />
          <stop offset="100%" stopColor={skinDeep} />
        </radialGradient>
        <linearGradient id={`${gid}-neck`} gradientUnits="userSpaceOnUse"
          x1={-0.03} y1={headCY + headRY * 0.55} x2={0.03} y2={shoY + 0.02}>
          <stop offset="0%" stopColor={skinDeep} />
          <stop offset="45%" stopColor={skinShadow} />
          <stop offset="100%" stopColor={skinLit} />
        </linearGradient>
        <linearGradient id={`${gid}-hair`} gradientUnits="userSpaceOnUse"
          x1={-headRX * 1.3} y1={headCY - headRY} x2={headRX * 1.3} y2={shoY + 0.26}>
          <stop offset="0%" stopColor={hairShadow} />
          <stop offset="34%" stopColor={hairLit} />
          <stop offset="52%" stopColor={hairHi} />
          <stop offset="68%" stopColor={hairLit} />
          <stop offset="100%" stopColor={hairShadow} />
        </linearGradient>
        <linearGradient id={`${gid}-lip`} gradientUnits="userSpaceOnUse"
          x1="0" y1={headCY + headRY * 0.52} x2="0" y2={headCY + headRY * 0.82}>
          <stop offset="0%" stopColor={lit(lipC, 1.08)} />
          <stop offset="48%" stopColor={lit(lipC, 0.96)} />
          <stop offset="100%" stopColor={lit(lipC, 0.74)} />
        </linearGradient>
        <radialGradient id={`${gid}-blush`}>
          <stop offset="0%" stopColor={blushC} stopOpacity="0.62" />
          <stop offset="62%" stopColor={blushC} stopOpacity="0.28" />
          <stop offset="100%" stopColor={blushC} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${gid}-glow`}>
          <stop offset="0%" stopColor="#fff6e8" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#fff6e8" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${gid}-shade`}>
          <stop offset="0%" stopColor="#2a160e" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#2a160e" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${gid}-shirt`} gradientUnits="userSpaceOnUse"
          x1={keySide * -shW} y1={shoY} x2={keySide * shW} y2={hipY + 0.16}>
          <stop offset="0%" stopColor={lit(shirt, 1.14)} />
          <stop offset="46%" stopColor={lit(shirt)} />
          <stop offset="100%" stopColor={lit(shirt, 0.66)} />
        </linearGradient>
        <filter id={`${gid}-soft`} x="-90%" y="-90%" width="280%" height="280%">
          <feGaussianBlur stdDeviation="0.0032" />
        </filter>
        <filter id={`${gid}-softer`} x="-120%" y="-120%" width="340%" height="340%">
          <feGaussianBlur stdDeviation="0.006" />
        </filter>
      </defs>
    );

    /* High / top-down: head and shoulders dominate, body foreshortens. */
    if (pitchDeg > 40 && !seated && pose !== "reclining") {
      const c = P(it.x + ox, it.y + oy, z0 + standH * 0.55);
      const rPx = fPx / Math.max(1, toCam(it.x + ox, it.y + oy, z0 + standH * 0.55).d);
      const [fx, fy] = localDir(it.rot, 0, -1);
      const a = P(it.x + fx, it.y + fy, z0), b = P(it.x, it.y, z0);
      const faceAng = Math.atan2(a.y - b.y, a.x - b.x) / D2R;
      const fore = clampN(1 - (pitchDeg - 40) / 55, 0.25, 1);
      const foot = P(it.x + ox, it.y + oy, z0);
      return (
        <g>
          <path d={`M ${c.x - rPx * 0.62} ${c.y + rPx * 0.3}
            L ${foot.x - rPx * 0.34} ${foot.y} L ${foot.x + rPx * 0.34} ${foot.y}
            L ${c.x + rPx * 0.62} ${c.y + rPx * 0.3} Z`}
            fill={lit(pants, 0.85)} opacity={0.35 + fore * 0.65} />
          <g transform={`translate(${c.x} ${c.y}) rotate(${faceAng + 90})`}>
            <ellipse cx="0" cy={rPx * 0.3} rx={rPx * 0.74} ry={rPx * (0.34 + fore * 0.3)} fill={lit(shirt, 0.92)} />
            <ellipse cx={-rPx * 0.8} cy={rPx * 0.12} rx={rPx * 0.2} ry={rPx * (0.24 + fore * 0.3)} fill={lit(shirt, 0.8)} />
            <ellipse cx={rPx * 0.8} cy={rPx * 0.12} rx={rPx * 0.2} ry={rPx * (0.24 + fore * 0.3)} fill={lit(shirt, 0.8)} />
            {longHair && <ellipse cx="0" cy={rPx * 0.34} rx={rPx * 0.52} ry={rPx * 0.55} fill={hairShadow} />}
            <circle cx="0" cy={-rPx * 0.1} r={rPx * 0.44}
              fill={hairStyle === "bald" ? skinLit : hairLit} />
            {hairStyle === "bun" && <circle cx="0" cy={rPx * 0.34} r={rPx * 0.2} fill={hairShadow} />}
            {hairStyle === "curly" && [-0.3, -0.1, 0.12, 0.3].map((o) => (
              <circle key={o} cx={rPx * o} cy={-rPx * (0.42 - Math.abs(o) * 0.4)} r={rPx * 0.17} fill={hairLit} />
            ))}
            <ellipse cx="0" cy={-rPx * 0.34} rx={rPx * 0.28} ry={rPx * 0.15} fill={skinLit} opacity="0.92" />
            <ellipse cx={-rPx * 0.46} cy={-rPx * 0.08} rx={rPx * 0.09} ry={rPx * 0.14} fill={skinShadow} />
            <ellipse cx={rPx * 0.46} cy={-rPx * 0.08} rx={rPx * 0.09} ry={rPx * 0.14} fill={skinShadow} />
          </g>
        </g>
      );
    }

    /* ---------- limbs ---------- */
    /* Foot flat on the floor: long profile shoe pointing where the model
       faces, foreshortened toe-toward-camera shoe from the front. */
    const shoe = (x: number, dir: number): ReactNode => {
      if (profile > 0.55) return (
        <g>
          <path d={`M ${x - dir * 0.03} -0.042 Q ${x - dir * 0.038} -0.006 ${x - dir * 0.02} -0.002
            L ${x + dir * 0.1} -0.002 Q ${x + dir * 0.122} -0.01 ${x + dir * 0.098} -0.026
            Q ${x + dir * 0.04} -0.042 ${x - dir * 0.005} -0.05
            Q ${x - dir * 0.024} -0.05 ${x - dir * 0.03} -0.042 Z`} fill="#2a211a" />
          <path d={`M ${x - dir * 0.018} -0.046 Q ${x + dir * 0.045} -0.052 ${x + dir * 0.1} -0.028`}
            fill="none" stroke="rgba(255,240,220,0.35)" strokeWidth="0.006" strokeLinecap="round" />
          <path d={`M ${x - dir * 0.032} -0.002 L ${x + dir * 0.112} -0.002`}
            stroke="rgba(0,0,0,0.55)" strokeWidth="0.007" strokeLinecap="round" />
        </g>
      );
      return (
        <g>
          <path d={`M ${x - 0.03} -0.04 Q ${x - 0.042} -0.014 ${x - 0.034} -0.002
            Q ${x} 0.006 ${x + 0.034} -0.002 Q ${x + 0.042} -0.014 ${x + 0.03} -0.04
            Q ${x} -0.052 ${x - 0.03} -0.04 Z`} fill="#2a211a" />
          <path d={`M ${x - 0.026} -0.036 Q ${x} -0.046 ${x + 0.026} -0.036`}
            fill="none" stroke="rgba(255,240,220,0.35)" strokeWidth="0.006" strokeLinecap="round" />
          {dress && <path d={`M ${x - 0.02} -0.002 L ${x - 0.024} 0.012 L ${x - 0.01} 0.012 L ${x - 0.006} -0.002 Z`} fill="#2a211a" />}
        </g>
      );
    };
    const leg = (s: number): ReactNode => {
      const legFill = lit(dress ? skin : pants, s === shadowSide ? 0.72 : 0.96);
      const legDark = lit(dress ? skin : pants, s === shadowSide ? 0.55 : 0.78);
      if (seated) {
        /* Thigh horizontal on the cushion, knee bent ~90° past the seat
           edge, shin vertical, foot flat under the knee. In profile the
           far leg staggers slightly behind the near leg. */
        const near = s === mir;
        const stagger = profile > 0.55 && !near ? -mir * 0.045 : 0;
        const hipX = s * 0.048 * (1 - profile) + mir * 0.012 * profile + stagger * 0.4;
        const kneeX = s * 0.088 * (1 - profile) + mir * 0.262 * profile + stagger;
        const kneeY = -(seatTop + 0.16 * scaleH) / standH;
        const ankX = kneeX - mir * 0.038 * profile - s * 0.008 * (1 - profile);
        const ankY = -0.048;
        const thighW = 0.046, shinW = 0.031;
        return (
          <g key={s}>
            {/* thigh: rounded top line from hip to knee cap */}
            <path d={`M ${hipX - thighW} ${hipY - 0.012}
              Q ${(hipX + kneeX) / 2} ${hipY - 0.052} ${kneeX - thighW * 0.55} ${kneeY - 0.038}
              Q ${kneeX + thighW * 0.72} ${kneeY - 0.02} ${kneeX + thighW * 0.62} ${kneeY + 0.026}
              Q ${(hipX + kneeX) / 2} ${hipY + 0.052} ${hipX + thighW} ${hipY + 0.04}
              Q ${hipX} ${hipY + 0.062} ${hipX - thighW} ${hipY - 0.012} Z`} fill={legFill} />
            {/* shin: calf curve tapering to the ankle */}
            <path d={`M ${kneeX - shinW - 0.006} ${kneeY + 0.012}
              Q ${kneeX - shinW - 0.012} ${(kneeY + ankY) / 2} ${ankX - shinW * 0.78} ${ankY}
              L ${ankX + shinW * 0.78} ${ankY}
              Q ${kneeX + shinW + 0.004} ${(kneeY + ankY) / 2} ${kneeX + shinW + 0.006} ${kneeY + 0.012}
              Q ${kneeX} ${kneeY + 0.038} ${kneeX - shinW - 0.006} ${kneeY + 0.012} Z`} fill={legFill} />
            {/* knee cap + crease shading */}
            <ellipse cx={kneeX + mir * 0.012 * profile} cy={kneeY + 0.004} rx="0.03" ry="0.026"
              fill={lit(dress ? skin : pants, s === shadowSide ? 0.82 : 1.05)} opacity="0.85" />
            <path d={`M ${hipX + s * 0.01} ${hipY + 0.03} Q ${(hipX + kneeX) / 2} ${kneeY + 0.045} ${kneeX - s * 0.012} ${kneeY + 0.032}`}
              fill="none" stroke={legDark} strokeWidth="0.007" strokeLinecap="round" opacity="0.55" />
            <path d={`M ${kneeX + (s === shadowSide ? -0.024 : 0.024)} ${kneeY + 0.05}
              L ${ankX + (s === shadowSide ? -0.018 : 0.018)} -0.055`}
              stroke={legDark} strokeWidth="0.009" strokeLinecap="round" opacity="0.65" />
            {shoe(ankX, mir)}
          </g>
        );
      }
      const hipX = s * 0.05;
      const ankX = pose === "dancing"
        ? (s > 0 ? 0.175 : -0.055) * (1 - profile * 0.4) + mir * 0.05 * profile
        : pose === "pair"
          ? s * 0.016 * (1 - profile) + mir * (s > 0 ? 0.05 : -0.04) * profile
          : profile > 0.6 ? mir * (s > 0 ? 0.058 : -0.046) : s * 0.068;
      const topY = dress ? hipY + 0.14 : hipY + 0.03;
      const wTop = dress ? 0.03 : 0.046, wBot = dress ? 0.02 : 0.032;
      const swing = walking
        ? animT("rotate",
            `${s * 17} ${hipX} ${hipY};${-s * 15} ${hipX} ${hipY};${s * 17} ${hipX} ${hipY}`,
            0.74, s > 0 ? 0 : 0.5)
        : null;
      return (
        <g key={s}>
          {swing}
          <path d={`M ${hipX - wTop} ${topY} L ${ankX - wBot} -0.04 L ${ankX + wBot} -0.04
            L ${hipX + wTop} ${topY} Q ${hipX} ${topY - 0.03} ${hipX - wTop} ${topY} Z`} fill={legFill} />
          {!dress && <path d={`M ${hipX + s * 0.012} ${topY + 0.04} L ${ankX + s * 0.008} -0.05`}
            stroke={legDark} strokeWidth="0.007" strokeLinecap="round" opacity="0.65" />}
          {dress && <path d={`M ${hipX + s * 0.02} ${topY + 0.05} Q ${ankX + s * 0.016} -0.2 ${ankX + s * 0.014} -0.05`}
            fill="none" stroke={skinShadow} strokeWidth="0.008" strokeLinecap="round" opacity="0.6" />}
          {shoe(ankX, mir)}
        </g>
      );
    };
    const hand = (hx: number, hy: number, s: number, rot = s * 10, flat = false): ReactNode => (
      <g transform={`translate(${hx} ${hy}) rotate(${rot})${flat ? " scale(1 0.72)" : ""}`}>
        {/* elongated, tapered hand with separated fingers */}
        <path d="M -0.011 -0.008 Q -0.013 0.012 -0.008 0.026 Q 0 0.034 0.008 0.026
          Q 0.013 0.01 0.011 -0.008 Q 0 -0.015 -0.011 -0.008 Z"
          fill={lit(skin, s === shadowSide ? 0.82 : 1.02)} />
        <ellipse cx={-s * 0.014} cy="0.006" rx="0.006" ry="0.015"
          transform={`rotate(${-s * 32})`} fill={lit(skin, s === shadowSide ? 0.76 : 0.96)} />
        {detail && [-0.0075, -0.0025, 0.0025, 0.0075].map((o, i) => (
          <path key={o} d={`M ${o} 0.02 L ${o * 1.2} ${0.038 - Math.abs(i - 1.5) * 0.003}`}
            stroke={skinDeep} strokeWidth="0.0026" strokeLinecap="round" opacity="0.5" />
        ))}
        <ellipse cx={keySide * 0.004} cy="0.008" rx="0.006" ry="0.012"
          fill="#fff6e8" opacity="0.18" filter={`url(#${gid}-soft)`} />
      </g>
    );
    /* Arm in two parts so forearms resting on a table can be re-drawn
       over the tabletop (correct occlusion) while the upper arm and
       torso stay behind it. Joint heights are real feet: tabletop
       2.5 ft, armrest 2.15 ft, thigh top ~1.95 ft. */
    const armParts = (s: number): { upper: ReactNode; fore: ReactNode } => {
      const shX = s * shW * (1 - profile * 0.72) + mir * 0.012 * profile;
      let elX: number, elY: number, handX: number, handY: number, handRot: number, flat = false;
      const ftY = (ft: number) => -(ft * scaleH) / standH;
      if (seated && seat.support === "table") {
        elX = s * (shW + 0.03) * (1 - profile) + mir * 0.02 * profile;
        elY = ftY(2.36);
        handX = s * 0.074 * (1 - profile) + mir * 0.238 * profile;
        handY = ftY(2.57);
        handRot = profile > 0.55 ? mir * 76 : s * 16;
        flat = true;
      } else if (seated && seat.support === "armrest") {
        elX = s * (shW + 0.052) * (1 - profile) + mir * 0.03 * profile;
        elY = ftY(2.2);
        handX = s * (shW + 0.06) * (1 - profile) + mir * 0.17 * profile;
        handY = ftY(2.26);
        handRot = profile > 0.55 ? mir * 70 : s * 24;
        flat = true;
      } else if (seated) {
        /* relaxed: elbows out, hands resting on the thighs */
        elX = s * (shW + (seat.relaxed ? 0.05 : 0.034)) * (1 - profile) + mir * 0.015 * profile;
        elY = ftY(seat.relaxed ? 2.12 : 2.2);
        handX = s * 0.084 * (1 - profile) + mir * 0.205 * profile;
        handY = ftY(2.0);
        handRot = profile > 0.55 ? mir * 62 : s * 30;
        flat = true;
      } else if (pose === "dancing") {
        /* One arm thrown up, the other swept out and bent — mid-move. */
        if (s > 0) {
          elX = (shW + 0.085) * (1 - profile * 0.5) + mir * 0.04 * profile;
          elY = shoY - 0.115;
          handX = (shW + 0.135) * (1 - profile * 0.5) + mir * 0.07 * profile;
          handY = shoY - 0.275;
          handRot = 24;
        } else {
          elX = -(shW + 0.105) * (1 - profile * 0.5) + mir * 0.02 * profile;
          elY = shoY + 0.085;
          handX = -(shW + 0.045) * (1 - profile * 0.5) + mir * 0.06 * profile;
          handY = shoY + 0.225;
          handRot = -28;
        }
      } else if (pose === "pair" && s > 0) {
        /* Reach toward the partner: elbow soft, hand at hip height,
           ready to hold hands / rest on a waist in a two-shot. */
        elX = (shW + 0.095) * (1 - profile * 0.45) + mir * 0.05 * profile;
        elY = -0.605;
        handX = (shW + 0.195) * (1 - profile * 0.45) + mir * 0.09 * profile;
        handY = -0.475;
        handRot = 52;
        flat = true;
      } else if (pose === "reclining") {
        /* Arms settle along the body, elbows gently bent. */
        elX = s * (shW + 0.045) * (1 - profile * 0.6) + mir * 0.05 * profile;
        elY = -0.66;
        handX = s * (shW + 0.02) * (1 - profile * 0.6) + mir * 0.07 * profile;
        handY = -0.52;
        handRot = s * 18;
      } else {
        elX = s * (shW + 0.04) * (1 - profile) + mir * 0.078 * profile;
        elY = -0.618;
        handX = s * (shW + 0.012) * (1 - profile) + mir * 0.095 * profile;
        handY = -0.448;
        handRot = s * 10;
      }
      const sleeveless = outfitStyle === "dress";
      const shortSleeve = outfitStyle === "tee";
      const upperFill = lit(sleeveless ? skin : shirt, s === shadowSide ? 0.7 : 0.96);
      const foreFill = lit(shortSleeve || sleeveless ? skin : shirt, s === shadowSide ? 0.74 : 0.98);
      const seg = (x1: number, y1: number, x2: number, y2: number, w1: number, w2: number, fill: string) => {
        const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        return <path d={`M ${x1 + nx * w1} ${y1 + ny * w1} L ${x2 + nx * w2} ${y2 + ny * w2}
          Q ${x2} ${y2 + w2 * 0.7} ${x2 - nx * w2} ${y2 - ny * w2}
          L ${x1 - nx * w1} ${y1 - ny * w1} Q ${x1} ${y1 - w1 * 0.6} ${x1 + nx * w1} ${y1 + ny * w1} Z`} fill={fill} />;
      };
      const upper = (
        <g key={`u${s}`}>
          {seg(shX, shoY + 0.012, elX, elY, 0.0235, 0.0175, upperFill)}
          {shortSleeve && seg(shX, shoY + 0.012,
            shX + (elX - shX) * 0.45, shoY + 0.012 + (elY - shoY - 0.012) * 0.45,
            0.026, 0.0225, lit(shirt, s === shadowSide ? 0.72 : 0.98))}
          {rim && <path d={`M ${shX + keySide * 0.03} ${shoY + 0.02} L ${elX + keySide * 0.026} ${elY}`}
            fill="none" stroke={rimColor} strokeWidth="0.007" strokeLinecap="round" opacity="0.55" />}
        </g>
      );
      /* Speaking gesture: the lead hand lifts and turns off the table,
         the other hand answers smaller; both settle back to rest. */
      const gesture = speaking
        ? animT("rotate", s === gestureSide
            ? `0 ${elX} ${elY};${-s * 11} ${elX} ${elY};${s * 4} ${elX} ${elY};${-s * 8} ${elX} ${elY};0 ${elX} ${elY}`
            : `0 ${elX} ${elY};${-s * 4} ${elX} ${elY};0 ${elX} ${elY};${-s * 3} ${elX} ${elY};0 ${elX} ${elY}`,
            s === gestureSide ? 2.7 : 3.6, s > 0 ? 0.13 : 0.57)
        : null;
      const fore = (
        <g key={`f${s}`}>
          {gesture}
          {seg(elX, elY, handX, handY, 0.0165, 0.0115, foreFill)}
          {(outfitStyle === "sweater" || outfitStyle === "shirt" || outfitStyle === "blazer") &&
            seg(elX + (handX - elX) * 0.82, elY + (handY - elY) * 0.82, handX, handY,
              0.016, 0.0145, lit(shirt, s === shadowSide ? 0.6 : 0.84))}
          {hand(handX, handY, s, handRot, flat)}
        </g>
      );
      return { upper, fore };
    };
    const arm = (s: number): ReactNode => {
      const parts = armParts(s);
      const shX = s * shW * (1 - profile * 0.72) + mir * 0.012 * profile;
      /* Walk: arms counter-swing against the legs. Idle: a barely-there
         sway so a standing model never reads as a statue. */
      const swing = walking
        ? animT("rotate",
            `${-s * (5 + 11 * profile)} ${shX} ${shoY};${s * (5 + 11 * profile)} ${shX} ${shoY};${-s * (5 + 11 * profile)} ${shX} ${shoY}`,
            0.74, s > 0 ? 0 : 0.5)
        : !seated
          ? animT("rotate", `${-s * 0.9} ${shX} ${shoY};${s * 0.9} ${shX} ${shoY};${-s * 0.9} ${shX} ${shoY}`,
              5.4 + (hash % 3) * 0.7, s > 0 ? 0.2 : 0.65)
          : null;
      return <g key={s}>{swing}{parts.upper}{parts.fore}</g>;
    };

    /* ---------- torso & clothing ---------- */
    const waistW = (dress ? 0.066 : 0.082) * Math.abs(front) + 0.044 * profile;
    const hemY = dress ? hipY + 0.175 : hipY + 0.02;
    const hemW = dress ? waistW + 0.058 : waistW;
    /* Shaped silhouette: sloping shoulders, bust, pinched waist, flared hem. */
    const bustW = dress ? waistW + 0.026 : waistW + 0.012;
    const torsoPath = `M ${-shW} ${shoY + 0.012}
      C ${-shW - 0.004} ${shoY + 0.07}, ${-bustW - 0.004} ${shoY + 0.12}, ${-bustW} ${shoY + 0.17}
      C ${-bustW + 0.006} ${hipY - 0.16}, ${-waistW} ${hipY - 0.09}, ${-waistW - 0.002} ${hipY - 0.03}
      C ${-waistW - 0.01} ${hipY + 0.05}, ${-hemW} ${hemY - 0.05}, ${-hemW} ${hemY}
      Q 0 ${hemY + 0.024} ${hemW} ${hemY}
      C ${hemW} ${hemY - 0.05}, ${waistW + 0.01} ${hipY + 0.05}, ${waistW + 0.002} ${hipY - 0.03}
      C ${waistW} ${hipY - 0.09}, ${bustW - 0.006} ${hipY - 0.16}, ${bustW} ${shoY + 0.17}
      C ${bustW + 0.004} ${shoY + 0.12}, ${shW + 0.004} ${shoY + 0.07}, ${shW} ${shoY + 0.012}
      Q ${shW * 0.55} ${shoY - 0.026} 0 ${shoY - 0.028}
      Q ${-shW * 0.55} ${shoY - 0.026} ${-shW} ${shoY + 0.012} Z`;
    const folds = detail && (
      <g fill="none" strokeLinecap="round">
        {animT("translate", "-0.0016 0;0.0016 0;-0.0016 0", 6.4, 0.52)}
        {[-0.55, -0.2, 0.25, 0.6].map((f, i) => (
          <path key={f} d={`M ${f * waistW} ${shoY + 0.14 + (i % 2) * 0.05}
            Q ${f * waistW * 1.15} ${(shoY + hemY) / 2} ${f * hemW * 0.92} ${hemY - 0.03}`}
            stroke={lit(shirt, 0.72)} strokeWidth="0.007" opacity="0.45" />
        ))}
        <path d={`M ${keySide * waistW * 0.4} ${shoY + 0.1} Q ${keySide * waistW * 0.55} ${(shoY + hemY) / 2} ${keySide * hemW * 0.45} ${hemY - 0.04}`}
          stroke={lit(shirt, 1.22)} strokeWidth="0.009" opacity="0.5" />
      </g>
    );
    const clothingDetail = (() => {
      if (back) return detail ? (
        <g fill="none" strokeLinecap="round">
          <path d={`M 0 ${shoY + 0.02} L 0 ${hemY - 0.02}`} stroke={lit(shirt, 0.74)} strokeWidth="0.006" opacity="0.5" />
          <path d={`M ${-shW * 0.8} ${shoY + 0.07} Q 0 ${shoY + 0.13} ${shW * 0.8} ${shoY + 0.07}`}
            stroke={lit(shirt, 0.78)} strokeWidth="0.007" opacity="0.55" />
        </g>
      ) : null;
      if (!facing && profile <= 0.62) return null;
      const fx = side * 0.014;
      if (outfitStyle === "blazer") return (
        <g>
          <path d={`M ${fx - 0.034} ${shoY - 0.02} L ${fx} ${shoY + 0.17} L ${fx + 0.034} ${shoY - 0.02}
            Q ${fx} ${shoY - 0.042} ${fx - 0.034} ${shoY - 0.02} Z`} fill={lit("#ece5d4", 0.98)} />
          <path d={`M ${fx - 0.05} ${shoY - 0.015} L ${fx - 0.008} ${shoY + 0.19} L ${fx - 0.055} ${shoY + 0.1} Z`} fill={lit(shirt, 0.8)} />
          <path d={`M ${fx + 0.05} ${shoY - 0.015} L ${fx + 0.008} ${shoY + 0.19} L ${fx + 0.055} ${shoY + 0.1} Z`} fill={lit(shirt, 0.88)} />
          <circle cx={fx} cy={shoY + 0.21} r="0.007" fill={lit(shirt, 0.55)} />
          {detail && <path d={`M ${-waistW * 0.72} ${hipY - 0.055} L ${-waistW * 0.34} ${hipY - 0.055}`}
            stroke={lit(shirt, 0.7)} strokeWidth="0.007" strokeLinecap="round" />}
        </g>
      );
      if (outfitStyle === "shirt") return (
        <g>
          <path d={`M ${fx - 0.036} ${shoY - 0.022} L ${fx} ${shoY + 0.045} L ${fx + 0.036} ${shoY - 0.022}
            L ${fx + 0.02} ${shoY - 0.04} Q ${fx} ${shoY - 0.028} ${fx - 0.02} ${shoY - 0.04} Z`}
            fill={lit(shirt, 0.82)} />
          <path d={`M ${fx - 0.02} ${shoY - 0.032} L ${fx} ${shoY + 0.02} L ${fx + 0.02} ${shoY - 0.032}
            Q ${fx} ${shoY - 0.045} ${fx - 0.02} ${shoY - 0.032} Z`} fill={skinShadow} />
          <line x1={fx} y1={shoY + 0.05} x2={fx} y2={hemY - 0.015}
            stroke={lit(shirt, 0.7)} strokeWidth="0.006" opacity="0.7" />
          {detail && [0.1, 0.17, 0.24].map((o) => (
            <circle key={o} cx={fx} cy={shoY + o} r="0.0055" fill={lit(shirt, 0.55)} />
          ))}
          {detail && <rect x={fx + 0.028} y={shoY + 0.09} width="0.036" height="0.042" rx="0.006"
            fill="none" stroke={lit(shirt, 0.72)} strokeWidth="0.005" opacity="0.8" />}
        </g>
      );
      if (outfitStyle === "sweater") return (
        <g>
          <path d={`M ${fx - 0.034} ${shoY - 0.028} Q ${fx} ${shoY + 0.012} ${fx + 0.034} ${shoY - 0.028}
            L ${fx + 0.034} ${shoY - 0.005} Q ${fx} ${shoY + 0.032} ${fx - 0.034} ${shoY - 0.005} Z`}
            fill={lit(shirt, 0.8)} />
          {detail && [0.09, 0.15, 0.21, 0.27].map((o) => (
            <path key={o} d={`M ${-waistW * 0.92} ${shoY + o} Q 0 ${shoY + o + 0.018} ${waistW * 0.92} ${shoY + o}`}
              fill="none" stroke={lit(shirt, 0.8)} strokeWidth="0.005" opacity="0.45" />
          ))}
        </g>
      );
      if (outfitStyle === "dress") return (
        <g>
          {/* elegant scoop neckline with slim straps */}
          <path d={`M ${fx - 0.046} ${shoY - 0.018} Q ${fx} ${shoY + 0.075} ${fx + 0.046} ${shoY - 0.018}
            Q ${fx} ${shoY - 0.042} ${fx - 0.046} ${shoY - 0.018} Z`} fill={`url(#${gid}-skin)`} />
          <path d={`M ${fx - 0.046} ${shoY - 0.018} Q ${fx} ${shoY + 0.075} ${fx + 0.046} ${shoY - 0.018}`}
            fill="none" stroke={lit(shirt, 0.72)} strokeWidth="0.004" strokeLinecap="round" />
          {[-1, 1].map((s) => (
            <path key={s} d={`M ${fx + s * 0.044} ${shoY - 0.016} L ${s * shW * 0.78} ${shoY - 0.004}`}
              stroke={lit(shirt, 0.9)} strokeWidth="0.009" strokeLinecap="round" />
          ))}
          <path d={`M ${-waistW} ${hipY - 0.045} Q 0 ${hipY - 0.028} ${waistW} ${hipY - 0.045}
            L ${waistW} ${hipY - 0.022} Q 0 ${hipY - 0.006} ${-waistW} ${hipY - 0.022} Z`}
            fill={lit(shirt, 0.74)} />
          {detail && [-0.6, -0.25, 0.15, 0.55].map((f) => (
            <path key={f} d={`M ${f * waistW} ${hipY - 0.02} Q ${f * hemW * 1.05} ${hipY + 0.07} ${f * hemW} ${hemY - 0.012}`}
              fill="none" stroke={lit(shirt, 0.7)} strokeWidth="0.007" opacity="0.5" />
          ))}
        </g>
      );
      return (
        <g>
          <path d={`M ${fx - 0.032} ${shoY - 0.026} Q ${fx} ${shoY + 0.018} ${fx + 0.032} ${shoY - 0.026}
            Q ${fx} ${shoY - 0.04} ${fx - 0.032} ${shoY - 0.026} Z`} fill={skinShadow} />
          <path d={`M ${fx - 0.036} ${shoY - 0.022} Q ${fx} ${shoY + 0.028} ${fx + 0.036} ${shoY - 0.022}`}
            fill="none" stroke={lit(shirt, 0.76)} strokeWidth="0.009" strokeLinecap="round" />
        </g>
      );
    })();
    const torso = (
      <g>
        <path d={torsoPath} fill={`url(#${gid}-shirt)`} />
        {/* soft form shading: key-side sheen, shadow-side falloff */}
        <ellipse cx={keySide * waistW * 0.42} cy={(shoY + hemY) / 2}
          rx={waistW * 0.62} ry={(hemY - shoY) * 0.42}
          fill="#fff6e8" opacity="0.14" filter={`url(#${gid}-softer)`} />
        <ellipse cx={shadowSide * waistW * 0.78} cy={(shoY + hemY) / 2}
          rx={waistW * 0.55} ry={(hemY - shoY) * 0.46}
          fill="#140f1c" opacity={clampN(0.16 + Math.abs(li.side) * 0.22 + li.backShare * 0.18, 0, 0.46)}
          filter={`url(#${gid}-softer)`} />
        {folds}
        {clothingDetail}
        {/* collarbones + throat hollow where skin shows at the neckline */}
        {facing && (outfitStyle === "dress" || outfitStyle === "tee") && detail && (
          <g fill="none" strokeLinecap="round">
            {[-1, 1].map((s) => (
              <path key={s} d={`M ${s * 0.008} ${shoY + 0.004}
                Q ${s * 0.038} ${shoY - 0.004} ${s * shW * 0.72} ${shoY + 0.012}`}
                stroke={skinDeep} strokeWidth="0.0032" opacity="0.5" />
            ))}
            {[-1, 1].map((s) => (
              <path key={`h${s}`} d={`M ${s * 0.01} ${shoY + 0.009}
                Q ${s * 0.038} ${shoY + 0.001} ${s * shW * 0.7} ${shoY + 0.017}`}
                stroke="#fff6e8" strokeWidth="0.003" opacity="0.55" />
            ))}
          </g>
        )}
        {rim && <path d={`M ${keySide * shW} ${shoY + 0.015}
            C ${keySide * (shW + 0.008)} ${shoY + 0.1}, ${keySide * waistW} ${hipY - 0.08},
              ${keySide * hemW * 0.96} ${hemY - 0.01}`}
          fill="none" stroke={rimColor} strokeWidth="0.008" strokeLinecap="round" opacity="0.6" />}
      </g>
    );
    const longHairBack = longHair && (
      <g>
        {animT("rotate",
          `${-0.75} 0 ${headCY};${0.75} 0 ${headCY};${-0.75} 0 ${headCY}`, 5.6, 0.18)}
        {/* glossy sheet of hair behind the shoulders, wavy tapered ends */}
        <path d={`M ${-headRX - 0.018} ${headCY - 0.015}
          C ${-headRX - 0.034} ${shoY + 0.03}, ${-shW * 0.9} ${shoY + 0.13}, ${-shW * 0.8} ${shoY + 0.205}
          Q ${-shW * 0.55} ${shoY + 0.238} ${-shW * 0.28} ${shoY + 0.215}
          Q 0 ${shoY + 0.255} ${shW * 0.28} ${shoY + 0.215}
          Q ${shW * 0.55} ${shoY + 0.238} ${shW * 0.8} ${shoY + 0.205}
          C ${shW * 0.9} ${shoY + 0.13}, ${headRX + 0.034} ${shoY + 0.03}, ${headRX + 0.018} ${headCY - 0.015}
          Q 0 ${headCY - headRY - 0.032} ${-headRX - 0.018} ${headCY - 0.015} Z`}
          fill={`url(#${gid}-hair)`} />
        {detail && [-0.78, -0.52, -0.26, 0.02, 0.3, 0.56, 0.8].map((f, i) => (
          <path key={f} d={`M ${f * headRX * 1.15} ${headCY - headRY * 0.55}
            C ${f * shW * 1.02} ${shoY + 0.05}, ${f * shW * 0.96} ${shoY + 0.16},
              ${f * shW * 0.88} ${shoY + 0.245}`}
            fill="none" stroke={i % 2 ? hairHi : hairShadow}
            strokeWidth="0.0038" strokeLinecap="round" opacity={i % 2 ? 0.5 : 0.45} />
        ))}
        <ellipse cx={keySide * shW * 0.45} cy={shoY + 0.1} rx={shW * 0.4} ry="0.085"
          fill="#fff1dc" opacity="0.16" filter={`url(#${gid}-softer)`} />
      </g>
    );

    /* ---------- head & face ---------- */
    const neck = (
      <g>
        {/* long elegant neck: jaw shadow melts into a lit throat */}
        <path d={`M -0.019 ${headCY + headRY - 0.034}
          C -0.02 ${shoY - 0.018}, -0.026 ${shoY - 0.004}, -0.034 ${shoY + 0.006}
          Q 0 ${shoY + 0.02} 0.034 ${shoY + 0.006}
          C 0.026 ${shoY - 0.004}, 0.02 ${shoY - 0.018}, 0.019 ${headCY + headRY - 0.034}
          Q 0 ${headCY + headRY - 0.012} -0.019 ${headCY + headRY - 0.034} Z`}
          fill={`url(#${gid}-neck)`} />
        <ellipse cx="0" cy={headCY + headRY - 0.016} rx="0.02" ry="0.011"
          fill={`url(#${gid}-shade)`} opacity="0.75" />
        <path d={`M ${keySide * 0.009} ${headCY + headRY - 0.008}
          Q ${keySide * 0.013} ${shoY - 0.012} ${keySide * 0.02} ${shoY + 0.004}`}
          fill="none" stroke="#fff6e8" strokeWidth="0.006" strokeLinecap="round"
          opacity="0.4" filter={`url(#${gid}-soft)`} />
        {detail && [-1, 1].map((s) => (
          <path key={s} d={`M ${s * 0.016} ${headCY + headRY - 0.02}
            Q ${s * 0.012} ${shoY - 0.01} ${s * 0.026} ${shoY + 0.008}`}
            fill="none" stroke={skinDeep} strokeWidth="0.0028" strokeLinecap="round" opacity="0.38" />
        ))}
      </g>
    );
    const ear = (s: number, cx: number) => (
      <g key={s}>
        <path d={`M ${cx} ${headCY - 0.014}
          Q ${cx + s * 0.009} ${headCY - 0.01} ${cx + s * 0.008} ${headCY + 0.002}
          Q ${cx + s * 0.007} ${headCY + 0.014} ${cx - s * 0.001} ${headCY + 0.016}
          Q ${cx - s * 0.005} ${headCY + 0.002} ${cx} ${headCY - 0.014} Z`}
          fill={s === shadowSide ? skinShadow : skinLit} />
        <path d={`M ${cx + s * 0.001} ${headCY - 0.007}
          Q ${cx + s * 0.005} ${headCY + 0.001} ${cx} ${headCY + 0.009}`}
          fill="none" stroke={skinDeep} strokeWidth="0.0028" strokeLinecap="round" opacity="0.55" />
        <ellipse cx={cx + s * 0.002} cy={headCY + 0.012} rx="0.0035" ry="0.0045"
          fill={blushC} opacity="0.35" />
      </g>
    );
    /* Fine strand lines swept from a side part — the gloss that makes
       hair read as hair, not a helmet. */
    const hairStrands = detail && (
      <g fill="none" strokeLinecap="round">
        {[-0.82, -0.6, -0.36, -0.12, 0.14, 0.4, 0.64, 0.84].map((f, i) => (
          <path key={f} d={`M ${f * headRX * 0.92} ${headCY - headRY * (0.98 - Math.abs(f) * 0.22)}
            Q ${f * headRX * 1.08} ${headCY - headRY * 0.72} ${f * headRX * 1.0} ${headCY - headRY * 0.42}`}
            stroke={i % 2 ? hairHi : hairShadow} strokeWidth="0.0028"
            opacity={i % 2 ? 0.55 : 0.4} />
        ))}
        <path d={`M ${-headRX * 0.72} ${headCY - headRY * 0.66}
          Q ${-headRX * 0.1} ${headCY - headRY * 0.94} ${headRX * 0.68} ${headCY - headRY * 0.6}`}
          stroke="#fff1dc" strokeWidth="0.007" opacity="0.28" filter={`url(#${gid}-soft)`} />
      </g>
    );
    const hairFront = (): ReactNode => {
      if (hairStyle === "bald") return (
        <g>
          <ellipse cx={keySide * headRX * 0.34} cy={headCY - headRY * 0.52}
            rx={headRX * 0.44} ry={headRY * 0.32} fill={`url(#${gid}-glow)`} opacity="0.5" />
        </g>
      );
      if (hairStyle === "curly") {
        const puffs: [number, number, number][] = [
          [-0.88, -0.3, 0.36], [-0.66, -0.68, 0.42], [-0.3, -0.9, 0.46], [0.08, -0.97, 0.48],
          [0.46, -0.88, 0.44], [0.78, -0.58, 0.4], [0.94, -0.18, 0.34], [-0.98, 0.06, 0.3], [1.0, 0.18, 0.28],
          [-0.55, -0.42, 0.34], [0.55, -0.4, 0.34], [0, -0.62, 0.4],
        ];
        return (
          <g>
            {puffs.map(([fx, fy, r], i) => (
              <circle key={i} cx={fx * headRX} cy={headCY + fy * headRY} r={r * headRX}
                fill={i % 3 === 0 ? hairShadow : `url(#${gid}-hair)`} />
            ))}
            {detail && puffs.slice(0, 9).map(([fx, fy], i) => (
              <path key={i} d={`M ${fx * headRX - 0.007} ${headCY + fy * headRY - 0.004}
                Q ${fx * headRX} ${headCY + fy * headRY - 0.012} ${fx * headRX + 0.008} ${headCY + fy * headRY - 0.003}`}
                fill="none" stroke={hairHi} strokeWidth="0.0032" strokeLinecap="round" opacity="0.75" />
            ))}
            <ellipse cx={keySide * headRX * 0.3} cy={headCY - headRY * 0.78}
              rx={headRX * 0.55} ry={headRY * 0.3} fill="#fff1dc" opacity="0.18"
              filter={`url(#${gid}-softer)`} />
          </g>
        );
      }
      if (hairStyle === "bun") return (
        <g>
          <circle cx={side * 0.01} cy={headCY - headRY - 0.018} r="0.024" fill={`url(#${gid}-hair)`} />
          <path d={`M ${side * 0.01 - 0.016} ${headCY - headRY - 0.03}
            Q ${side * 0.01} ${headCY - headRY - 0.042} ${side * 0.01 + 0.016} ${headCY - headRY - 0.028}`}
            fill="none" stroke={hairHi} strokeWidth="0.004" strokeLinecap="round" opacity="0.85" />
          {/* sleek pulled-back cap with a natural, higher hairline */}
          <path d={`M ${-headRX * 1.03} ${headCY + headRY * 0.1}
            C ${-headRX * 1.05} ${headCY - headRY * 0.72}, ${-headRX * 0.52} ${headCY - headRY * 1.12},
              0 ${headCY - headRY * 1.12}
            C ${headRX * 0.52} ${headCY - headRY * 1.12}, ${headRX * 1.05} ${headCY - headRY * 0.72},
              ${headRX * 1.03} ${headCY + headRY * 0.1}
            Q ${headRX * 0.88} ${headCY - headRY * 0.52} ${headRX * 0.42} ${headCY - headRY * 0.72}
            Q 0 ${headCY - headRY * 0.8} ${-headRX * 0.42} ${headCY - headRY * 0.72}
            Q ${-headRX * 0.88} ${headCY - headRY * 0.52} ${-headRX * 1.03} ${headCY + headRY * 0.1} Z`}
            fill={`url(#${gid}-hair)`} />
          {hairStrands}
        </g>
      );
      /* short & long: voluminous swept cap, side part, wispy hairline;
         long adds glossy front strands framing the face. */
      return (
        <g>
          <path d={`M ${-headRX * 1.06} ${headCY + headRY * 0.16}
            C ${-headRX * 1.1} ${headCY - headRY * 0.66}, ${-headRX * 0.58} ${headCY - headRY * 1.14},
              ${headRX * 0.06} ${headCY - headRY * 1.14}
            C ${headRX * 0.62} ${headCY - headRY * 1.12}, ${headRX * 1.08} ${headCY - headRY * 0.7},
              ${headRX * 1.05} ${headCY + headRY * 0.14}
            Q ${headRX * 0.96} ${headCY - headRY * 0.34} ${headRX * 0.62} ${headCY - headRY * 0.58}
            Q ${headRX * 0.18} ${headCY - headRY * 0.8} ${-headRX * 0.3} ${headCY - headRY * 0.72}
            Q ${-headRX * 0.78} ${headCY - headRY * 0.62} ${-headRX * 0.94} ${headCY - headRY * 0.22}
            Q ${-headRX * 1.0} ${headCY - headRY * 0.02} ${-headRX * 1.06} ${headCY + headRY * 0.16} Z`}
            fill={`url(#${gid}-hair)`} />
          {hairStrands}
          {detail && [-0.5, -0.18, 0.2, 0.52].map((f) => (
            <path key={f} d={`M ${f * headRX} ${headCY - headRY * 0.7}
              q ${headRX * 0.06} ${headRY * 0.07} ${headRX * 0.02} ${headRY * 0.13}`}
              fill="none" stroke={hairShadow} strokeWidth="0.0022" strokeLinecap="round" opacity="0.5" />
          ))}
          {longHair && [-1, 1].map((s) => (
            <g key={s}>
              {animT("rotate",
                `${-s * 0.9} ${s * headRX} ${headCY - headRY * 0.3};${s * 0.9} ${s * headRX} ${headCY - headRY * 0.3};${-s * 0.9} ${s * headRX} ${headCY - headRY * 0.3}`,
                5.6, s > 0 ? 0.18 : 0.68)}
              {/* wide wavy front strands framing the face, ending at the chest */}
              <path d={`M ${s * (headRX - 0.001)} ${headCY - headRY * 0.36}
                C ${s * (headRX + 0.024)} ${headCY + 0.015}, ${s * (headRX + 0.006)} ${shoY + 0.045},
                  ${s * (headRX + 0.012)} ${shoY + 0.1}
                Q ${s * (headRX + 0.014)} ${shoY + 0.13} ${s * (headRX + 0.004)} ${shoY + 0.145}
                Q ${s * (headRX - 0.008)} ${shoY + 0.165} ${s * (headRX - 0.02)} ${shoY + 0.135}
                Q ${s * (headRX - 0.03)} ${shoY + 0.16} ${s * (headRX - 0.032)} ${shoY + 0.09}
                C ${s * (headRX - 0.02)} ${shoY + 0.04}, ${s * (headRX - 0.026)} ${headCY + 0.01},
                  ${s * (headRX - 0.016)} ${headCY - headRY * 0.16}
                Q ${s * (headRX - 0.006)} ${headCY - headRY * 0.28}
                  ${s * (headRX - 0.001)} ${headCY - headRY * 0.36} Z`}
                fill={`url(#${gid}-hair)`} opacity={s === shadowSide ? 0.94 : 1} />
              {detail && [0.002, 0.01, 0.018].map((o) => (
                <path key={o} d={`M ${s * (headRX - o)} ${headCY - headRY * 0.22}
                  C ${s * (headRX - o + 0.012)} ${headCY + 0.04},
                    ${s * (headRX - o + 0.008)} ${shoY + 0.08}, ${s * (headRX - o - 0.004)} ${shoY + 0.135}`}
                  fill="none" stroke={hairHi} strokeWidth="0.0026" strokeLinecap="round" opacity="0.55" />
              ))}
            </g>
          ))}
        </g>
      );
    };
    /* Full natural lips: cupid's bow, plump lower lip with a gloss
       highlight, soft corners — a gentle closed smile, never a grin band. */
    const mouth = (fx: number, wScale = 1): ReactNode => {
      const my = headCY + headRY * 0.64;
      const mw = (expression === "smile" ? 0.019 : expression === "serious" ? 0.0145 : 0.0168) * wScale;
      const lift = expression === "smile" ? 0.0045 : expression === "serious" ? -0.002 : 0.001;
      const upper = expression === "serious" ? 0.0042 : 0.0052;
      const lower = expression === "smile" ? 0.0085 : 0.0095;
      return (
        <g>
          <ellipse cx={fx} cy={my + lower + 0.004} rx={mw * 0.72} ry="0.0035"
            fill={`url(#${gid}-shade)`} opacity="0.5" />
          <path d={`M ${fx - mw} ${my - lift}
            Q ${fx - mw * 0.52} ${my - upper - 0.0028} ${fx - mw * 0.16} ${my - upper + 0.0012}
            Q ${fx} ${my - upper - 0.0016} ${fx + mw * 0.16} ${my - upper + 0.0012}
            Q ${fx + mw * 0.52} ${my - upper - 0.0028} ${fx + mw} ${my - lift}
            Q ${fx + mw * 0.45} ${my + 0.0018} ${fx} ${my + 0.0012}
            Q ${fx - mw * 0.45} ${my + 0.0018} ${fx - mw} ${my - lift} Z`}
            fill={lit(lipC, 0.9)} />
          <path d={`M ${fx - mw} ${my - lift}
            Q ${fx - mw * 0.55} ${my + lower * 0.92} ${fx} ${my + lower}
            Q ${fx + mw * 0.55} ${my + lower * 0.92} ${fx + mw} ${my - lift}
            Q ${fx + mw * 0.45} ${my + 0.0022} ${fx} ${my + 0.0016}
            Q ${fx - mw * 0.45} ${my + 0.0022} ${fx - mw} ${my - lift} Z`}
            fill={`url(#${gid}-lip)`} />
          <path d={`M ${fx - mw} ${my - lift} Q ${fx} ${my + 0.0024} ${fx + mw} ${my - lift}`}
            fill="none" stroke={lit(lipC, 0.55)} strokeWidth="0.0026" strokeLinecap="round" opacity="0.85" />
          {/* speaking: lips part and close in an uneven rhythm */}
          {speaking && !reducedMotion && (
            <ellipse cx={fx} cy={my + 0.0018} rx={mw * 0.52} ry="0.0032" fill="#4a1f1c" opacity="0">
              <animate attributeName="opacity" values="0;0.85;0.25;0.9;0.1;0.7;0"
                keyTimes="0;0.16;0.34;0.52;0.7;0.86;1" dur="1.7s"
                begin={beginFor(1.7, 0.43)} repeatCount="indefinite" />
              <animate attributeName="ry" values="0.0012;0.0038;0.002;0.0042;0.0014;0.0034;0.0012"
                keyTimes="0;0.16;0.34;0.52;0.7;0.86;1" dur="1.7s"
                begin={beginFor(1.7, 0.43)} repeatCount="indefinite" />
            </ellipse>
          )}
          {detail && (
            <ellipse cx={fx + keySide * mw * 0.22} cy={my + lower * 0.52}
              rx={mw * 0.34} ry="0.0026" fill="#fff1e6" opacity="0.5"
              filter={`url(#${gid}-soft)`} />
          )}
          {detail && [-1, 1].map((s) => (
            <circle key={s} cx={fx + s * (mw + 0.0012)} cy={my - lift - 0.0008} r="0.0016"
              fill={lit(lipC, 0.6)} opacity="0.7" />
          ))}
        </g>
      );
    };
    /* Almond eye: tapered corners, iris ring + pupil, upper-lash line with
       flicked lashes, eyelid crease, soft under-eye, shaped brow. */
    const eye = (s: number, fx: number): ReactNode => {
      const far = s !== mir && profile > 0.18;
      const ex = fx + s * 0.0195 * (far ? 0.86 : 1);
      const ey = headCY + 0.0015;
      const ew = 0.0116 * (far ? 0.82 : 1);
      const eh = expression === "smile" ? 0.0042 : 0.005;
      const browY = ey - 0.0135 - (expression === "smile" ? 0.0018 : 0);
      const browInner = expression === "serious" ? 0.0035 : 0;
      const gaze = side * 0.0016;
      return (
        <g key={s}>
          {/* socket shading + lid crease */}
          <ellipse cx={ex} cy={ey - eh * 0.9} rx={ew * 1.12} ry={eh * 1.5}
            fill={`url(#${gid}-shade)`} opacity="0.42" />
          {detail && (
            <path d={`M ${ex - ew * 0.92} ${ey - eh * 1.85}
              Q ${ex} ${ey - eh * 2.6} ${ex + ew * 0.92} ${ey - eh * 1.85}`}
              fill="none" stroke={skinDeep} strokeWidth="0.0019" strokeLinecap="round" opacity="0.5" />
          )}
          {/* almond white, warm not stark */}
          <path d={`M ${ex - ew} ${ey + eh * 0.12}
            Q ${ex - ew * 0.3} ${ey - eh * 1.55} ${ex + ew * 0.55} ${ey - eh * 1.25}
            Q ${ex + ew * 0.92} ${ey - eh * 0.8} ${ex + ew} ${ey - eh * 0.1}
            Q ${ex + ew * 0.4} ${ey + eh * 1.05} ${ex - ew * 0.35} ${ey + eh * 0.95}
            Q ${ex - ew * 0.85} ${ey + eh * 0.7} ${ex - ew} ${ey + eh * 0.12} Z`}
            fill="#f8f1e6" />
          {/* iris + pupil drift as the gaze wanders and returns */}
          <g>
            {animT("translate",
              "0 0;0.0017 0.0004;0.0017 0.0004;-0.0015 -0.0003;-0.0015 -0.0003;0 0",
              7.3, s > 0 ? 0.31 : 0.31)}
            <circle cx={ex + gaze} cy={ey - eh * 0.18} r={eh * 1.02} fill={iris} />
            <circle cx={ex + gaze} cy={ey - eh * 0.18} r={eh * 1.02} fill="none"
              stroke="#160d07" strokeWidth="0.0016" opacity="0.8" />
            <circle cx={ex + gaze} cy={ey - eh * 0.18} r={eh * 0.52} fill="#0f0906" />
            <circle cx={ex + gaze + keySide * eh * 0.34} cy={ey - eh * 0.55} r={eh * 0.3} fill="#ffffff" />
            {fine && <circle cx={ex + gaze - keySide * eh * 0.4} cy={ey + eh * 0.28}
              r={eh * 0.17} fill="#ffffff" opacity="0.8" />}
          </g>
          {/* blink: skin lid sweeps down and back, a few times a minute */}
          {!reducedMotion && (
            <g transform={`translate(${ex} ${ey - eh * 0.25})`}>
              <g opacity="0">
                <animate attributeName="opacity" values="0;0;1;1;0;0"
                  keyTimes="0;0.9;0.925;0.955;0.985;1"
                  dur={`${4.3 + (hash % 4) * 0.55}s`} begin={beginFor(4.3 + (hash % 4) * 0.55, 0.71)}
                  repeatCount="indefinite" />
                <animateTransform attributeName="transform" type="scale"
                  values="1 0.12;1 0.12;1 1.05;1 1.05;1 0.12;1 0.12"
                  keyTimes="0;0.9;0.925;0.955;0.985;1"
                  dur={`${4.3 + (hash % 4) * 0.55}s`} begin={beginFor(4.3 + (hash % 4) * 0.55, 0.71)}
                  repeatCount="indefinite" />
                <path d={`M ${-ew * 1.06} 0 Q 0 ${-eh * 1.9} ${ew * 1.06} 0
                  Q 0 ${eh * 1.5} ${-ew * 1.06} 0 Z`} fill={lit(skin, 0.94)} />
                <path d={`M ${-ew * 1.02} ${eh * 0.28} Q 0 ${eh * 1.35} ${ew * 1.02} ${eh * 0.28}`}
                  fill="none" stroke="#1d110a" strokeWidth="0.0028" strokeLinecap="round" />
              </g>
            </g>
          )}
          {/* upper lash line, thicker toward the outer corner */}
          <path d={`M ${ex - ew * 1.02} ${ey + eh * 0.05}
            Q ${ex - ew * 0.25} ${ey - eh * 1.78} ${ex + ew * 0.62} ${ey - eh * 1.42}
            Q ${ex + ew * 0.95} ${ey - eh * 1.0} ${ex + ew * 1.06} ${ey - eh * 0.32}`}
            fill="none" stroke="#1d110a" strokeWidth="0.0034" strokeLinecap="round" />
          {detail && [0.55, 0.78, 0.98].map((f, i) => (
            <path key={f} d={`M ${ex + s * ew * f} ${ey - eh * (1.35 - i * 0.34)}
              l ${s * 0.0032} ${-0.0038 + i * 0.0009}`}
              stroke="#1d110a" strokeWidth="0.0017" strokeLinecap="round" opacity="0.9" />
          ))}
          {/* lower lid + waterline warmth */}
          <path d={`M ${ex - ew * 0.82} ${ey + eh * 0.72}
            Q ${ex} ${ey + eh * 1.28} ${ex + ew * 0.85} ${ey + eh * 0.55}`}
            fill="none" stroke={skinDeep} strokeWidth="0.0017" strokeLinecap="round" opacity="0.55" />
          <ellipse cx={ex} cy={ey + eh * 1.75} rx={ew * 0.8} ry={eh * 0.62}
            fill={`url(#${gid}-blush)`} opacity="0.4" />
          {/* shaped brow: full inner head, arch, tapered tail */}
          <path d={`M ${ex - s * ew * 1.08} ${browY + 0.0022 + browInner}
            Q ${ex - s * ew * 0.35} ${browY - 0.0042} ${ex + s * ew * 0.38} ${browY - 0.0034}
            Q ${ex + s * ew * 0.95} ${browY - 0.0012} ${ex + s * ew * 1.22} ${browY + 0.0026}
            Q ${ex + s * ew * 0.6} ${browY + 0.0016} ${ex} ${browY + 0.002}
            Q ${ex - s * ew * 0.7} ${browY + 0.0028} ${ex - s * ew * 1.08} ${browY + 0.0022 + browInner} Z`}
            fill={lit(hairC, 0.82)} opacity="0.94" />
          {fine && [0.2, 0.5, 0.8].map((f) => (
            <path key={f} d={`M ${ex + s * ew * (f - 0.55)} ${browY + 0.0018}
              l ${s * 0.003} -0.0026`}
              stroke={hairHi} strokeWidth="0.0013" strokeLinecap="round" opacity="0.6" />
          ))}
        </g>
      );
    };
    const faceFront = (): ReactNode => {
      const fx = side * 0.013;
      /* Oval face: soft forehead, cheekbones widest, tapered jaw, rounded
         chin — filled with the radial beauty-light skin gradient. */
      const facePath = `M ${-headRX * 0.94} ${headCY - headRY * 0.42}
        C ${-headRX * 1.0} ${headCY - headRY * 0.05}, ${-headRX * 0.97} ${headCY + headRY * 0.3},
          ${-headRX * 0.8} ${headCY + headRY * 0.58}
        C ${-headRX * 0.62} ${headCY + headRY * 0.84}, ${-headRX * 0.34} ${headCY + headRY * 0.99},
          0 ${headCY + headRY * 1.02}
        C ${headRX * 0.34} ${headCY + headRY * 0.99}, ${headRX * 0.62} ${headCY + headRY * 0.84},
          ${headRX * 0.8} ${headCY + headRY * 0.58}
        C ${headRX * 0.97} ${headCY + headRY * 0.3}, ${headRX * 1.0} ${headCY - headRY * 0.05},
          ${headRX * 0.94} ${headCY - headRY * 0.42}
        C ${headRX * 0.86} ${headCY - headRY * 0.84}, ${headRX * 0.48} ${headCY - headRY * 1.03},
          0 ${headCY - headRY * 1.03}
        C ${-headRX * 0.48} ${headCY - headRY * 1.03}, ${-headRX * 0.86} ${headCY - headRY * 0.84},
          ${-headRX * 0.94} ${headCY - headRY * 0.42} Z`;
      return (
        <g>
          {profile < 0.5 && ear(-1, -headRX * 0.99)}
          {ear(1, headRX * 0.99)}
          <path d={facePath} fill={`url(#${gid}-skin)`} />
          {/* contour: temple + cheek hollow + jaw falloff, all feathered */}
          <ellipse cx={shadowSide * headRX * 0.82} cy={headCY + headRY * 0.18}
            rx={headRX * 0.42} ry={headRY * 0.62} fill={`url(#${gid}-shade)`}
            opacity={clampN(0.5 + Math.abs(li.side) * 0.5 + li.backShare * 0.4, 0, 1)} />
          <ellipse cx={keySide * headRX * 0.86} cy={headCY + headRY * 0.34}
            rx={headRX * 0.3} ry={headRY * 0.44} fill={`url(#${gid}-shade)`} opacity="0.34" />
          {detail && [-1, 1].map((s) => (
            <ellipse key={`hollow${s}`} cx={fx + s * headRX * 0.66} cy={headCY + headRY * 0.5}
              rx={headRX * 0.34} ry={headRY * 0.2} fill={`url(#${gid}-shade)`}
              opacity={s === shadowSide ? 0.5 : 0.3} />
          ))}
          {/* blush on the cheek apples, melting into the skin */}
          {[-1, 1].map((s) => (
            <ellipse key={`blush${s}`} cx={fx + s * headRX * 0.56} cy={headCY + headRY * 0.36}
              rx={headRX * 0.44} ry={headRY * 0.26} fill={`url(#${gid}-blush)`}
              opacity={s === shadowSide ? 0.72 : 1} />
          ))}
          {/* beauty highlights: forehead, cheekbone, chin */}
          <ellipse cx={fx + keySide * headRX * 0.16} cy={headCY - headRY * 0.52}
            rx={headRX * 0.52} ry={headRY * 0.3} fill={`url(#${gid}-glow)`} opacity="0.34" />
          <ellipse cx={fx + keySide * headRX * 0.5} cy={headCY + headRY * 0.2}
            rx={headRX * 0.36} ry={headRY * 0.2} fill={`url(#${gid}-glow)`} opacity="0.4" />
          <ellipse cx={fx} cy={headCY + headRY * 0.9}
            rx={headRX * 0.3} ry={headRY * 0.13} fill={`url(#${gid}-glow)`} opacity="0.42" />
          {/* soft jaw definition */}
          <path d={`M ${-headRX * 0.66} ${headCY + headRY * 0.62}
            Q 0 ${headCY + headRY * 1.03} ${headRX * 0.66} ${headCY + headRY * 0.62}`}
            fill="none" stroke={skinDeep} strokeWidth="0.0035" strokeLinecap="round"
            opacity="0.34" filter={`url(#${gid}-soft)`} />
          {beard && (
            <g>
              <path d={`M ${-headRX * 0.92} ${headCY + headRY * 0.08}
                C ${-headRX * 0.9} ${headCY + headRY * 0.66}, ${-headRX * 0.52} ${headCY + headRY * 1.06},
                  0 ${headCY + headRY * 1.09}
                C ${headRX * 0.52} ${headCY + headRY * 1.06}, ${headRX * 0.9} ${headCY + headRY * 0.66},
                  ${headRX * 0.92} ${headCY + headRY * 0.08}
                C ${headRX * 0.68} ${headCY + headRY * 0.42}, ${headRX * 0.36} ${headCY + headRY * 0.4},
                  ${fx + 0.018} ${headCY + headRY * 0.5}
                Q ${fx} ${headCY + headRY * 0.56} ${fx - 0.018} ${headCY + headRY * 0.5}
                C ${-headRX * 0.36} ${headCY + headRY * 0.4}, ${-headRX * 0.68} ${headCY + headRY * 0.42},
                  ${-headRX * 0.92} ${headCY + headRY * 0.08} Z`}
                fill={`url(#${gid}-hair)`} opacity="0.96" />
              {fine && [-0.55, -0.3, 0, 0.3, 0.55].map((f) => (
                <path key={f} d={`M ${f * headRX} ${headCY + headRY * 0.68}
                  Q ${f * headRX * 1.04} ${headCY + headRY * 0.9} ${f * headRX * 0.78} ${headCY + headRY * 1.02}`}
                  fill="none" stroke={hairHi} strokeWidth="0.0026" strokeLinecap="round" opacity="0.5" />
              ))}
              <path d={`M ${fx - 0.019} ${headCY + headRY * 0.53}
                Q ${fx} ${headCY + headRY * 0.45} ${fx + 0.019} ${headCY + headRY * 0.53}
                Q ${fx} ${headCY + headRY * 0.585} ${fx - 0.019} ${headCY + headRY * 0.53} Z`}
                fill={lit(hairC, 0.8)} />
            </g>
          )}
          {size > 30 && eye(-1, fx)}
          {size > 30 && eye(1, fx)}
          {/* refined nose: slim bridge highlight, soft tip, delicate wings */}
          {size > 30 && (
            <g>
              <path d={`M ${fx - 0.0022} ${headCY + headRY * 0.1}
                Q ${fx - 0.0032} ${headCY + headRY * 0.3} ${fx - 0.0026} ${headCY + headRY * 0.42}`}
                fill="none" stroke="#fff6e8" strokeWidth="0.0042" strokeLinecap="round"
                opacity="0.62" filter={`url(#${gid}-soft)`} />
              <path d={`M ${fx + shadowSide * 0.005} ${headCY + headRY * 0.14}
                Q ${fx + shadowSide * 0.0075} ${headCY + headRY * 0.32} ${fx + shadowSide * 0.006} ${headCY + headRY * 0.44}`}
                fill="none" stroke={skinDeep} strokeWidth="0.0034" strokeLinecap="round"
                opacity="0.42" filter={`url(#${gid}-soft)`} />
              <ellipse cx={fx} cy={headCY + headRY * 0.45} rx="0.0062" ry="0.004"
                fill={`url(#${gid}-glow)`} opacity="0.45" />
              <path d={`M ${fx - 0.0095} ${headCY + headRY * 0.46}
                Q ${fx - 0.0105} ${headCY + headRY * 0.52} ${fx - 0.005} ${headCY + headRY * 0.53}
                M ${fx + 0.0095} ${headCY + headRY * 0.46}
                Q ${fx + 0.0105} ${headCY + headRY * 0.52} ${fx + 0.005} ${headCY + headRY * 0.53}`}
                fill="none" stroke={skinDeep} strokeWidth="0.0026" strokeLinecap="round" opacity="0.6" />
              <ellipse cx={fx - 0.0048} cy={headCY + headRY * 0.5} rx="0.0021" ry="0.0014"
                fill={skinDeep} opacity="0.85" />
              <ellipse cx={fx + 0.0048} cy={headCY + headRY * 0.5} rx="0.0021" ry="0.0014"
                fill={skinDeep} opacity="0.85" />
              <ellipse cx={fx} cy={headCY + headRY * 0.555} rx="0.007" ry="0.0026"
                fill={`url(#${gid}-shade)`} opacity="0.55" />
            </g>
          )}
          {size > 30 && mouth(fx)}
          {hairFront()}
        </g>
      );
    };
    const faceProfile = (): ReactNode => {
      const noseX = mir * (headRX + 0.017);
      return (
        <g>
          {/* elegant profile line: forehead → slim nose → lips → chin → jaw */}
          <path d={`M ${-mir * headRX * 0.9} ${headCY + headRY * 0.55}
            C ${-mir * headRX * 1.02} ${headCY - headRY * 0.3}, ${-mir * headRX * 0.48} ${headCY - headRY * 1.02},
              ${mir * headRX * 0.3} ${headCY - headRY * 0.98}
            C ${mir * headRX * 0.72} ${headCY - headRY * 0.74}, ${mir * headRX * 0.8} ${headCY - headRY * 0.4},
              ${mir * headRX * 0.74} ${headCY - headRY * 0.14}
            Q ${mir * headRX * 0.82} ${headCY + headRY * 0.08} ${noseX} ${headCY + headRY * 0.32}
            Q ${mir * headRX * 0.92} ${headCY + headRY * 0.44} ${mir * headRX * 0.76} ${headCY + headRY * 0.47}
            Q ${mir * headRX * 0.86} ${headCY + headRY * 0.55} ${mir * headRX * 0.8} ${headCY + headRY * 0.62}
            Q ${mir * headRX * 0.72} ${headCY + headRY * 0.68} ${mir * headRX * 0.8} ${headCY + headRY * 0.74}
            Q ${mir * headRX * 0.72} ${headCY + headRY * 0.9} ${mir * headRX * 0.42} ${headCY + headRY * 0.98}
            Q ${-mir * headRX * 0.1} ${headCY + headRY * 1.04} ${-mir * headRX * 0.42} ${headCY + headRY * 0.9}
            Q ${-mir * headRX * 0.84} ${headCY + headRY * 0.78} ${-mir * headRX * 0.9} ${headCY + headRY * 0.55} Z`}
            fill={`url(#${gid}-skin)`} />
          <ellipse cx={mir * headRX * 0.34} cy={headCY + headRY * 0.34}
            rx={headRX * 0.44} ry={headRY * 0.26} fill={`url(#${gid}-blush)`} opacity="0.85" />
          <ellipse cx={mir * headRX * 0.52} cy={headCY - headRY * 0.34}
            rx={headRX * 0.34} ry={headRY * 0.3} fill={`url(#${gid}-glow)`} opacity="0.5" />
          <path d={`M ${-mir * headRX * 0.3} ${headCY + headRY * 0.8}
            Q ${mir * headRX * 0.28} ${headCY + headRY * 1.0} ${mir * headRX * 0.52} ${headCY + headRY * 0.9}`}
            fill="none" stroke={skinDeep} strokeWidth="0.0032" strokeLinecap="round"
            opacity="0.4" filter={`url(#${gid}-soft)`} />
          {beard && (
            <path d={`M ${mir * headRX * 0.8} ${headCY + headRY * 0.42}
              Q ${mir * headRX * 0.96} ${headCY + headRY * 0.78} ${mir * headRX * 0.5} ${headCY + headRY * 1.08}
              Q ${-mir * headRX * 0.28} ${headCY + headRY * 1.06} ${-mir * headRX * 0.44} ${headCY + headRY * 0.7}
              Q ${mir * headRX * 0.12} ${headCY + headRY * 0.66} ${mir * headRX * 0.52} ${headCY + headRY * 0.58}
              Q ${mir * headRX * 0.76} ${headCY + headRY * 0.54} ${mir * headRX * 0.8} ${headCY + headRY * 0.42} Z`}
              fill={`url(#${gid}-hair)`} opacity="0.96" />
          )}
          {size > 30 && (
            <g>
              {/* almond eye in profile with lashes + shaped brow */}
              <path d={`M ${mir * headRX * 0.3} ${headCY + 0.002}
                Q ${mir * headRX * 0.52} ${headCY - 0.006} ${mir * headRX * 0.72} ${headCY + 0.001}
                Q ${mir * headRX * 0.5} ${headCY + 0.007} ${mir * headRX * 0.3} ${headCY + 0.002} Z`}
                fill="#f8f1e6" />
              <g>
                {animT("translate", "0 0;0.0012 0.0003;0.0012 0.0003;-0.001 -0.0002;0 0", 7.3, 0.31)}
                <circle cx={mir * headRX * 0.58} cy={headCY - 0.0005} r="0.0042" fill={iris} />
                <circle cx={mir * headRX * 0.585} cy={headCY - 0.0005} r="0.0021" fill="#0f0906" />
                <circle cx={mir * headRX * 0.6} cy={headCY - 0.0028} r="0.0014" fill="#ffffff" />
              </g>
              {!reducedMotion && (
                <path d={`M ${mir * headRX * 0.28} ${headCY + 0.001}
                  Q ${mir * headRX * 0.52} ${headCY - 0.0075} ${mir * headRX * 0.74} ${headCY + 0.0005}
                  Q ${mir * headRX * 0.5} ${headCY + 0.0065} ${mir * headRX * 0.28} ${headCY + 0.001} Z`}
                  fill={lit(skin, 0.94)} opacity="0">
                  <animate attributeName="opacity" values="0;0;1;1;0;0"
                    keyTimes="0;0.9;0.925;0.955;0.985;1"
                    dur={`${4.3 + (hash % 4) * 0.55}s`} begin={beginFor(4.3 + (hash % 4) * 0.55, 0.71)}
                    repeatCount="indefinite" />
                </path>
              )}
              <path d={`M ${mir * headRX * 0.27} ${headCY + 0.001}
                Q ${mir * headRX * 0.52} ${headCY - 0.0085} ${mir * headRX * 0.76} ${headCY - 0.0005}
                l ${mir * 0.004} -0.0028`}
                fill="none" stroke="#1d110a" strokeWidth="0.003" strokeLinecap="round" />
              <path d={`M ${mir * headRX * 0.22} ${headCY - 0.011}
                Q ${mir * headRX * 0.52} ${headCY - 0.017} ${mir * headRX * 0.8} ${headCY - 0.0105}
                Q ${mir * headRX * 0.5} ${headCY - 0.008} ${mir * headRX * 0.22} ${headCY - 0.011} Z`}
                fill={lit(hairC, 0.82)} />
              <ellipse cx={noseX - mir * 0.007} cy={headCY + headRY * 0.42} rx="0.002" ry="0.0014"
                fill={skinDeep} opacity="0.85" />
              {/* full lips in profile */}
              <path d={`M ${mir * headRX * 0.78} ${headCY + headRY * 0.57}
                Q ${mir * headRX * 0.9} ${headCY + headRY * 0.62} ${mir * headRX * 0.79} ${headCY + headRY * 0.67}
                Q ${mir * headRX * 0.88} ${headCY + headRY * 0.72} ${mir * headRX * 0.76} ${headCY + headRY * 0.77}
                Q ${mir * headRX * 0.7} ${headCY + headRY * 0.67} ${mir * headRX * 0.78} ${headCY + headRY * 0.57} Z`}
                fill={`url(#${gid}-lip)`} />
            </g>
          )}
          {ear(mir, -mir * headRX * 0.3)}
          {/* glossy hair from the side */}
          {hairStyle === "bald" ? (
            <ellipse cx={-mir * headRX * 0.15} cy={headCY - headRY * 0.55}
              rx={headRX * 0.5} ry={headRY * 0.32} fill={`url(#${gid}-glow)`} opacity="0.5" />
          ) : hairStyle === "curly" ? (
            <g>{([[-0.75, -0.45], [-0.45, -0.85], [-0.05, -1.0], [0.38, -0.88], [0.68, -0.55], [-0.92, 0.0], [-0.85, 0.45]] as [number, number][])
              .map(([fx, fy], i) => (
                <circle key={i} cx={mir * fx * headRX} cy={headCY + fy * headRY} r={headRX * 0.4}
                  fill={i % 3 === 0 ? hairShadow : `url(#${gid}-hair)`} />
              ))}</g>
          ) : (
            <g>
              {hairStyle === "bun" && <circle cx={-mir * headRX * 0.95} cy={headCY - headRY * 0.72}
                r="0.023" fill={`url(#${gid}-hair)`} />}
              <path d={`M ${-mir * headRX * 1.02} ${headCY + headRY * (longHair ? 0.95 : 0.5)}
                C ${-mir * headRX * 1.12} ${headCY - headRY * 0.4}, ${-mir * headRX * 0.45} ${headCY - headRY * 1.1},
                  ${mir * headRX * 0.32} ${headCY - headRY * 1.02}
                C ${mir * headRX * 0.7} ${headCY - headRY * 0.82}, ${mir * headRX * 0.82} ${headCY - headRY * 0.46},
                  ${mir * headRX * 0.64} ${headCY - headRY * 0.34}
                Q ${mir * headRX * 0.08} ${headCY - headRY * 0.66} ${-mir * headRX * 0.44} ${headCY - headRY * 0.44}
                Q ${-mir * headRX * 0.64} ${headCY + headRY * 0.1} ${-mir * headRX * 0.56} ${headCY + headRY * (longHair ? 0.95 : 0.45)}
                Z`} fill={`url(#${gid}-hair)`} />
              {detail && [-0.5, -0.18, 0.16].map((f) => (
                <path key={f} d={`M ${mir * f * headRX} ${headCY - headRY * 0.92}
                  Q ${mir * (f - 0.18) * headRX} ${headCY - headRY * 0.4} ${-mir * headRX * 0.52} ${headCY + headRY * 0.3}`}
                  fill="none" stroke={hairHi} strokeWidth="0.0028" strokeLinecap="round" opacity="0.55" />
              ))}
            </g>
          )}
        </g>
      );
    };
    const headBack = (): ReactNode => (
      <g>
        {ear(-1, -headRX - 0.002)}{ear(1, headRX + 0.002)}
        <ellipse cx="0" cy={headCY} rx={headRX} ry={headRY} fill={`url(#${gid}-skin)`} />
        {hairStyle === "bald" ? (
          <g>
            <ellipse cx={keySide * headRX * 0.3} cy={headCY - headRY * 0.4}
              rx={headRX * 0.45} ry={headRY * 0.38} fill="#ffffff" opacity="0.15" />
            <path d={`M ${-headRX * 0.9} ${headCY + headRY * 0.55}
              Q 0 ${headCY + headRY * 0.95} ${headRX * 0.9} ${headCY + headRY * 0.55}`}
              fill="none" stroke={skinDeep} strokeWidth="0.006" opacity="0.4" />
          </g>
        ) : hairStyle === "curly" ? (
          <g>{([[-0.8, -0.4], [-0.45, -0.8], [0, -0.95], [0.45, -0.8], [0.8, -0.4], [-0.9, 0.15], [0.9, 0.15], [-0.55, 0.45], [0.55, 0.45], [0, 0.55]] as [number, number][])
            .map(([fx, fy], i) => (
              <circle key={i} cx={fx * headRX} cy={headCY + fy * headRY} r={headRX * 0.42}
                fill={i % 3 === 0 ? hairShadow : `url(#${gid}-hair)`} />
            ))}</g>
        ) : (
          <g>
            {hairStyle === "bun" && <circle cx="0" cy={headCY - headRY * 0.55} r="0.03" fill={hairShadow} />}
            <path d={`M ${-headRX * 1.04} ${headCY + headRY * (longHair ? 0.4 : 0.62)}
              C ${-headRX * 1.06} ${headCY - headRY * 0.75}, ${-headRX * 0.5} ${headCY - headRY * 1.12},
                0 ${headCY - headRY * 1.12}
              C ${headRX * 0.5} ${headCY - headRY * 1.12}, ${headRX * 1.06} ${headCY - headRY * 0.75},
                ${headRX * 1.04} ${headCY + headRY * (longHair ? 0.4 : 0.62)}
              Q 0 ${headCY + headRY * (longHair ? 0.72 : 0.95)} ${-headRX * 1.04} ${headCY + headRY * (longHair ? 0.4 : 0.62)} Z`}
              fill={`url(#${gid}-hair)`} />
            {detail && [-0.55, -0.25, 0.05, 0.35, 0.62].map((f) => (
              <path key={f} d={`M ${f * headRX} ${headCY - headRY * 0.85}
                Q ${f * headRX * 1.1} ${headCY} ${f * headRX * 0.9} ${headCY + headRY * 0.6}`}
                fill="none" stroke={hairHi} strokeWidth="0.0045" strokeLinecap="round" opacity="0.5" />
            ))}
          </g>
        )}
      </g>
    );
    const head = (
      <g>
        {/* head life: slow turns and nods; brisker while speaking */}
        {speaking
          ? animT("rotate",
              `${-1.5} 0 ${shoY + 0.02};${1.3} 0 ${shoY + 0.02};${-0.5} 0 ${shoY + 0.02};${1.1} 0 ${shoY + 0.02};${-1.5} 0 ${shoY + 0.02}`,
              3.1, 0.26)
          : animT("rotate",
              `${-1.15} 0 ${shoY + 0.02};${0.85} 0 ${shoY + 0.02};${0.15} 0 ${shoY + 0.02};${-1.15} 0 ${shoY + 0.02}`,
              7.6 + (hash % 3) * 0.9, 0.26)}
        {neck}
        {back ? headBack() : profile > 0.62 ? faceProfile() : faceFront()}
        {rim && <path d={`M ${keySide * headRX * 0.94} ${headCY - headRY * 0.55}
            A ${headRX} ${headRY} 0 0 ${keySide > 0 ? 1 : 0}
            ${keySide * headRX * 0.94} ${headCY + headRY * 0.55}`}
          fill="none" stroke={rimColor} strokeWidth="0.007" strokeLinecap="round" opacity="0.6" />}
      </g>
    );
    /* Posture lean: reclined into a sofa/armchair, leaning in toward a
       podcast table, upright otherwise. Visible in profile/three-quarter;
       from the front the breathing and sway carry the life. */
    const leanDeg = seated
      ? (seat.relaxed ? -4.2 : seat.support === "table" ? 3.1 : 1.4) * profile * mir
      : walking ? 2.6 * profile * mir
      : pose === "dancing" ? -3.2
      : pose === "pair" ? 2.4
      : 0;
    const upperBody = (
      <g>
        {/* breathing: chest and shoulders rise and settle */}
        {animT("translate", "0 0;0 -0.0038;0 0", breathDur, 0.05)}
        <g>
          {/* weight shift: standing sway, seated micro-shift */}
          {walking
            ? animT("translate", "0 0;0 -0.011;0 0;0 -0.011;0 0", 0.74, 0)
            : pose === "dancing"
              ? animT("translate", "0 0;0 -0.014;0 0;0 -0.009;0 0", 1.15, 0.3)
              : pose === "reclining"
                ? null
                : animT("rotate",
                    `${seated ? -0.28 : -0.55} 0 ${hipY};${seated ? 0.28 : 0.55} 0 ${hipY};${seated ? -0.28 : -0.55} 0 ${hipY}`,
                    seated ? 9.2 : 7.4, 0.83)}
          <g transform={leanDeg ? `rotate(${leanDeg} 0 ${hipY})` : undefined}>
            {longHairBack}
            {arm(shadowSide)}
            {torso}
            {arm(-shadowSide)}
            {head}
          </g>
        </g>
      </g>
    );
    if (layer === "forearms") {
      /* Forearms + hands only, re-drawn over the tabletop. Same lean and
         breathing phase as the full figure, so the two passes align. */
      return (
        <g transform={`translate(${base.x} ${base.y}) rotate(${axisDeg}) scale(${size})`}>
          <g>
            {animT("translate", "0 0;0 -0.0038;0 0", breathDur, 0.05)}
            <g>
              {animT("rotate",
                `${seated ? -0.28 : -0.55} 0 ${hipY};${seated ? 0.28 : 0.55} 0 ${hipY};${seated ? -0.28 : -0.55} 0 ${hipY}`,
                seated ? 9.2 : 7.4, 0.83)}
              <g transform={leanDeg ? `rotate(${leanDeg} 0 ${hipY})` : undefined}>
                {armParts(-1).fore}
                {armParts(1).fore}
              </g>
            </g>
          </g>
        </g>
      );
    }
    if (pose === "reclining") {
      /* Lying / reclined: the upright figure rotated to horizontal,
         head propped slightly, centred on the plan point so the body
         length reads across the frame. Look, hair and outfit unchanged. */
      return (
        <g transform={`translate(${base.x} ${base.y}) rotate(${axisDeg}) scale(${size})`}>
          {personDefs}
          <g transform="translate(-0.47 0.02) rotate(78)">
            {leg(-1)}{leg(1)}
            {upperBody}
          </g>
        </g>
      );
    }
    return (
      <g transform={`translate(${base.x} ${base.y}) rotate(${axisDeg}) scale(${size})`}>
        {personDefs}
        {leg(-1)}{leg(1)}
        {upperBody}
      </g>
    );
  };

  const renderDog = (it: Item): ReactNode => {
    const z0 = baseZ(it, items);
    const base = P(it.x, it.y, z0), top = P(it.x, it.y, z0 + 1.7);
    const size = Math.max(8, Math.hypot(top.x - base.x, top.y - base.y));
    const turn = angleDiff(bearing(it.x, it.y, cam?.x ?? 0, cam?.y ?? 0), it.rot);
    const mir = Math.sin(turn * D2R) < 0 ? -1 : 1;
    const li = lightAt(it.x, it.y);
    const coat = shade("#8a6a48", clampN(li.bright, 0.3, 1.25));
    const axisDeg = Math.atan2(top.y - base.y, top.x - base.x) / D2R + 90;
    return (
      <g transform={`translate(${base.x} ${base.y}) rotate(${axisDeg}) scale(${size})`}>
        {[-0.3, -0.18, 0.24, 0.36].map((x) => (
          <line key={x} x1={mir * x} y1="-0.42" x2={mir * x} y2="-0.02"
            stroke={shade(coat, 0.8)} strokeWidth="0.09" strokeLinecap="round" />
        ))}
        <ellipse cx="0" cy="-0.58" rx="0.52" ry="0.24" fill={coat} />
        <path d={`M ${mir * -0.48} -0.72 Q ${mir * -0.78} -0.95 ${mir * -0.7} -0.62`}
          fill="none" stroke={coat} strokeWidth="0.09" strokeLinecap="round" />
        <circle cx={mir * 0.58} cy="-0.78" r="0.21" fill={coat} />
        <ellipse cx={mir * 0.78} cy="-0.7" rx="0.15" ry="0.1" fill={shade(coat, 1.12)} />
        <path d={`M ${mir * 0.46} -0.95 L ${mir * 0.56} -0.72 L ${mir * 0.36} -0.74 Z`}
          fill={shade(coat, 0.72)} />
        <circle cx={mir * 0.64} cy="-0.82" r="0.035" fill="#1c1410" />
        <circle cx={mir * 0.9} cy="-0.72" r="0.045" fill="#1c1410" />
      </g>
    );
  };

  /* ---- set pieces & gear, projected as real boxes / stands ---- */
  const renderItem = (it: Item): ReactNode => {
    const L = it.label;
    const z0 = baseZ(it, items);
    const hgt = it.kind === "wall" ? scene.roomH : effHeight(it);
    const depth = Math.max(0.6, relOf(it.x, it.y).depth);
    const li = lightAt(it.x, it.y);
    const hash = hashOf(L + it.id.slice(0, 4));
    const B = (o: Partial<Parameters<typeof box>[0]> & { color: string }) => box({
      cx: it.x, cy: it.y, w: it.w, d: it.h, rot: it.rot, z0, z1: z0 + hgt, ...o,
    });
    const sub = (lx: number, ly: number, w: number, d: number, za: number, zb: number,
      color: string, detail?: Parameters<typeof box>[0]["detail"], topColor?: string) => {
      const [cx, cy] = local(it, lx, ly);
      return box({ cx, cy, w, d, rot: it.rot, z0: za, z1: zb, color, detail, topColor });
    };
    const legs = (w: number, d: number, top: number, color = "#4a3a28") => (
      <g>{([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) => {
        const [x, y] = local(it, sx * (w / 2 - 0.18), sy * (d / 2 - 0.18));
        return <g key={i}>{lineW([x, y, top], [x, y, z0], color, Math.max(1.6, pxPerFt(depth) * 0.09))}</g>;
      })}</g>
    );

    if (it.kind === "cast") {
      if (L === "Dog") return renderDog(it);
      if (L.includes("Crowd")) {
        const offs: [number, number, number][] = [[-2, 0.4, 0.97], [-1, -0.5, 1], [0, 0.3, 0.94],
          [1, -0.5, 1.02], [2, 0.4, 0.96]];
        return <g>{offs.map(([ox, oy, s], i) => {
          const [wx, wy] = local(it, ox, oy);
          return <g key={i}>{renderPerson({ ...it, id: `${it.id}c${i}`, label: `Extra ${i + 1}`, x: wx, y: wy }, 0, 0, s)}</g>;
        })}</g>;
      }
      return renderPerson(it);
    }

    if (it.kind === "backdrop") {
      const fill = L.includes("Green") ? "#2e9e4f" : L.includes("Neon") ? "#241a33"
        : L.includes("Acoustic") ? "#4c3e5e" : L.includes("Curtain") ? "#6e3442" : "#e6dcc4";
      const detail = (face: FaceName, map: (u: number, v: number) => Pt): ReactNode => {
        if (face !== "front") return null;
        if (L.includes("Curtain")) return <g>{Array.from({ length: 13 }, (_, i) => {
          const u = -1 + (i + 0.5) * (2 / 13);
          return <g key={i}>{faceQuad(map, u - 0.055, 0, u + 0.055, 1,
            i % 2 ? "rgba(0,0,0,0.28)" : "rgba(255,220,200,0.13)")}</g>;
        })}{faceQuad(map, -1, 0.9, 1, 1, "rgba(0,0,0,0.35)")}</g>;
        if (L.includes("Acoustic")) return <g>{Array.from({ length: 4 }, (_, c) =>
          Array.from({ length: 3 }, (_, r) => (
            <g key={`${c}-${r}`}>{faceQuad(map, -0.94 + c * 0.47, 0.06 + r * 0.31,
              -0.94 + c * 0.47 + 0.4, 0.06 + r * 0.31 + 0.26,
              ["#5d4a72", "#6b5636", "#4a5a72", "#715a7a"][(c + r) % 4]!)}</g>
          )))}</g>;
        if (L.includes("Neon")) {
          const c = map(0, 0.58), rPx = Math.abs(map(0.34, 0.58).x - c.x);
          return (
            <g>
              <circle cx={c.x} cy={c.y} r={rPx * 1.7} fill="url(#vf-neon-glow)" opacity={night ? 0.85 : 0.4} />
              <circle cx={c.x} cy={c.y} r={rPx} fill="none" stroke="#ff6ec7"
                strokeWidth={Math.max(2, rPx * 0.07)} opacity="0.95" />
              <circle cx={c.x} cy={c.y} r={rPx} fill="none" stroke="#ffd3ee"
                strokeWidth={Math.max(1, rPx * 0.025)} opacity="0.9" />
              {faceLine(map, 0, 0.58, 0, 0.34, "#ff6ec7", Math.max(2, rPx * 0.06), 0.95)}
              {faceLine(map, -0.16, 0.3, 0.16, 0.3, "#7cc4ff", Math.max(2, rPx * 0.05), 0.9)}
            </g>
          );
        }
        if (L.includes("Green")) return <g>
          {faceQuad(map, -1, 0, -0.86, 1, "rgba(0,60,20,0.35)")}
          {faceQuad(map, 0.86, 0, 1, 1, "rgba(0,60,20,0.35)")}
          {faceQuad(map, -1, 0.92, 1, 1, "rgba(255,255,255,0.14)")}
        </g>;
        return <g>{faceQuad(map, -1, 0.94, 1, 1, "rgba(120,95,55,0.25)")}</g>;
      };
      const [fx, fy] = localDir(it.rot, 0, 1);
      return (
        <g>
          {L.includes("Seamless") && quadW([
            [it.x - fx * 0 + localDir(it.rot, -it.w / 2, 0)[0], it.y + localDir(it.rot, -it.w / 2, 0)[1], 0.02],
            [it.x + localDir(it.rot, it.w / 2, 0)[0], it.y + localDir(it.rot, it.w / 2, 0)[1], 0.02],
            [it.x + localDir(it.rot, it.w / 2, 0)[0] + fx * 4.5, it.y + localDir(it.rot, it.w / 2, 0)[1] + fy * 4.5, 0.02],
            [it.x + localDir(it.rot, -it.w / 2, 0)[0] + fx * 4.5, it.y + localDir(it.rot, -it.w / 2, 0)[1] + fy * 4.5, 0.02],
          ], shade(fill, 0.94), { stroke: "none" })}
          {B({ color: fill, d: Math.max(0.35, it.h), detail })}
          {[-1, 1].map((s) => {
            const [x, y] = local(it, s * it.w / 2, 0);
            const [x1, y1] = local(it, s * it.w / 2 - 0.8, 1.1);
            const [x2, y2] = local(it, s * it.w / 2 + 0.8, 1.1);
            return <g key={s}>
              {lineW([x, y, hgt * 0.55], [x1, y1, 0], "#3a342c", 2.2)}
              {lineW([x, y, hgt * 0.55], [x2, y2, 0], "#3a342c", 2.2)}
            </g>;
          })}
        </g>
      );
    }

    if (it.kind === "wall") {
      const wc = mixHex(scene.wallColor, night ? "#2a3049" : "#e9dfca", night ? 0.45 : 0.55);
      return B({
        color: wc, d: 0.55,
        detail: (face, map) => face === "front" || face === "back" ? (
          <g>{faceQuad(map, -1, 0, 1, 0.045, "rgba(40,30,18,0.4)")}
            {faceQuad(map, -1, 0.86, 1, 0.875, "rgba(40,30,18,0.22)")}</g>
        ) : null,
      });
    }

    if (it.kind === "light") {
      const gel = gelById(it.gel);
      const warm = gel ? gel.color : tempColor(effTempK(it));
      const eff01 = (anySolo && !it.solo) ? 0 : lightPower01(it);
      const effPct = eff01 * 100;
      const headZ = z0 + hgt;
      const c = P(it.x, it.y, headZ - 0.55);
      const glowR = pxPerFt(depth) * (L.includes("Practical") ? 1.7 : 2.6);
      const facingCam = Math.abs(angleDiff(bearing(it.x, it.y, cam?.x ?? 0, cam?.y ?? 0), it.rot)) < 75;
      const [ax, ay] = localDir(it.rot, 0, -1);
      const beam = facingCam || true ? (() => {
        const tx = it.x + ax * 11, ty = it.y + ay * 11;
        const [px, py] = localDir(it.rot, 1, 0);
        return quadW([[it.x, it.y, headZ - 0.55],
          [tx + px * 3.2, ty + py * 3.2, 0.4], [tx - px * 3.2, ty - py * 3.2, 0.4]],
          warm, { opacity: eff01 <= 0 ? 0 : (night ? 0.1 : 0.05) * clampN(eff01 * 1.6, 0.15, 1)
            + (gel?.creative ? 0.05 * eff01 : 0), stroke: "none" });
      })() : null;
      const stand = L.includes("Practical") ? null : (
        <g>
          {([[-1.05, 0.8], [1.05, 0.8], [0, -1.15]] as const).map(([lx, ly], i) => {
            const [x, y] = local(it, lx, ly);
            return <g key={i}>{lineW([it.x, it.y, headZ - 1.5], [x, y, 0], "#26221c",
              Math.max(1.8, pxPerFt(depth) * 0.07))}</g>;
          })}
          {lineW([it.x, it.y, 0.4], [it.x, it.y, headZ - 0.7], "#332e26",
            Math.max(2, pxPerFt(depth) * 0.08))}
        </g>
      );
      let head: ReactNode = null;
      if (L.includes("Ring")) {
        const turn = Math.abs(angleDiff(bearing(it.x, it.y, cam?.x ?? 0, cam?.y ?? 0), it.rot));
        const rx = pxPerFt(depth) * 0.95, ry = rx * (0.35 + 0.65 * Math.abs(Math.cos(turn * D2R)));
        head = (
          <g>
            <ellipse cx={c.x} cy={c.y} rx={rx} ry={Math.max(rx * 0.92, ry)} fill="none"
              stroke="#2b2620" strokeWidth={Math.max(3, rx * 0.16)} />
            <ellipse cx={c.x} cy={c.y} rx={rx} ry={Math.max(rx * 0.92, ry)} fill="none"
              stroke={warm} strokeWidth={Math.max(2, rx * 0.1)}
              opacity={0.1 + effPct / 130} />
            <circle cx={c.x} cy={c.y} r={Math.max(2.5, rx * 0.16)} fill="#1d1a16" />
          </g>
        );
      } else if (L.includes("Tube")) {
        const [x1, y1] = local(it, -it.w / 2, 0), [x2, y2] = local(it, it.w / 2, 0);
        const a = P(x1, y1, headZ - 0.4), b = P(x2, y2, headZ - 0.4);
        head = (
          <g>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#2b2620"
              strokeWidth={Math.max(4, pxPerFt(depth) * 0.22)} strokeLinecap="round" />
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={warm}
              strokeWidth={Math.max(2.5, pxPerFt(depth) * 0.14)} strokeLinecap="round"
              opacity={0.12 + effPct / 160} />
          </g>
        );
      } else if (L.includes("Practical")) {
        head = (
          <g>
            {lineW([it.x, it.y, 0], [it.x, it.y, headZ - 0.9], "#4a3a28", Math.max(2, pxPerFt(depth) * 0.08))}
            {sub(0, 0, 1.25, 1.25, headZ - 1.05, headZ - 0.15, "#e8c98f", undefined, "#f4dcab")}
            {B({ color: "#6d5638", w: 0.9, d: 0.9, z0: 0, z1: 0.18 })}
          </g>
        );
      } else if (L.includes("Bounce")) {
        head = B({
          color: "#e8e0cc", w: it.w, d: 0.18, z0: Math.max(0.5, headZ - 4.1), z1: headZ - 1.7,
          detail: (face, map) => face === "front" ? (
            <g>{faceQuad(map, -0.92, 0.06, 0.92, 0.94, gel ? gel.color : effTempK(it) < 4500 ? "#f0d9a8" : "#f4f1e8")}</g>
          ) : null,
        });
      } else if (L.includes("Fresnel") || L.includes("Spot") || L.includes("HMI")) {
        const r = pxPerFt(depth) * 0.62;
        head = (
          <g>
            {sub(0, 0.25, 1.35, 1.7, headZ - 1.25, headZ - 0.05, "#211d18")}
            <circle cx={c.x} cy={c.y} r={r} fill="#14110d" stroke="#3a342c" strokeWidth="2" />
            <circle cx={c.x} cy={c.y} r={r * 0.78} fill={warm}
              opacity={facingCam ? 0.1 + effPct / 150 : 0.08} />
            <circle cx={c.x - r * 0.25} cy={c.y - r * 0.25} r={r * 0.2} fill="#fff7e8" opacity="0.85" />
          </g>
        );
      } else {
        /* Softbox / LED panel / key / fill / rim: glowing front face */
        const soft = L.includes("Softbox");
        head = B({
          color: "#211d18", w: Math.max(1.6, it.w), d: soft ? 1.5 : 0.55,
          z0: headZ - (soft ? 2.5 : 1.9), z1: headZ - 0.15,
          detail: (face, map) => {
            if (face !== "back") return null; // light faces its aim (−y local)
            return (
              <g>
                {faceQuad(map, -0.9, 0.08, 0.9, 0.92, warm, facingCam ? 0.12 + effPct / 140 : 0.08)}
                {soft && [-0.45, 0, 0.45].map((u) => (
                  <g key={u}>{faceLine(map, u, 0.08, u, 0.92, "rgba(60,40,15,0.4)", 1.2)}</g>
                ))}
                {!soft && [0.3, 0.55, 0.8].map((v) => (
                  <g key={v}>{faceLine(map, -0.9, v, 0.9, v, "rgba(60,40,15,0.35)", 1)}</g>
                ))}
              </g>
            );
          },
        });
      }
      return (
        <g>
          {beam}
          <circle cx={c.x} cy={c.y} r={glowR} fill={`url(#vf-glow-${uid})`}
            opacity={eff01 <= 0 ? 0 : (0.1 + effPct / 130) * (night ? 1 : 0.55)} />
          {gel && eff01 > 0 && (
            <circle cx={c.x} cy={c.y} r={glowR * 0.92} fill={gel.color}
              opacity={clampN(eff01, 0, 1) * (gel.creative ? 0.34 : 0.16)} pointerEvents="none" />)}
          {stand}{head}
          {facingCam && effPct > 45 && depth > 3 && (
            <line x1={c.x - glowR * 1.5} y1={c.y} x2={c.x + glowR * 1.5} y2={c.y}
              stroke={warm} strokeWidth="1.6" opacity="0.28" strokeLinecap="round" />
          )}
        </g>
      );
    }

    if (it.kind === "camera") {
      const drone = L.includes("Drone") || it.bodyId === "dji-mavic3";
      const cinema = L.includes("Cinema") || /ARRI|RED|Blackmagic/.test(bodyById(it.bodyId).name);
      const bodyW = cinema ? 1.7 : 1.25, bodyD = cinema ? 2.5 : 1.7;
      const bodyZ = z0 + hgt;
      if (drone) {
        const c = P(it.x, it.y, bodyZ);
        const rPx = pxPerFt(depth);
        return (
          <g>
            {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) => {
              const [x, y] = local(it, sx * 1.15, sy * 1.15);
              const p = P(x, y, bodyZ + 0.15);
              return (
                <g key={i}>
                  <line x1={c.x} y1={c.y} x2={p.x} y2={p.y} stroke="#2c3038"
                    strokeWidth={Math.max(2, rPx * 0.1)} strokeLinecap="round" />
                  <ellipse cx={p.x} cy={p.y} rx={rPx * 0.62} ry={rPx * 0.16}
                    fill="#9aa4b2" opacity="0.4" />
                  <circle cx={p.x} cy={p.y} r={Math.max(1.8, rPx * 0.09)}
                    fill={sx < 0 ? "#ff3b30" : "#34d399"} className="ss-rec" />
                </g>
              );
            })}
            {B({ color: "#333a44", w: 1.5, d: 1.9, z0: bodyZ - 0.35, z1: bodyZ + 0.25 })}
            <circle cx={c.x} cy={c.y + rPx * 0.32} r={Math.max(3, rPx * 0.3)} fill="#14181f" />
            <circle cx={c.x} cy={c.y + rPx * 0.32} r={Math.max(1.6, rPx * 0.15)} fill="#2a4a7a" />
          </g>
        );
      }
      const handheld = L.includes("Handheld") || L.includes("Gimbal");
      const lensDetail = (face: FaceName, map: (u: number, v: number) => Pt): ReactNode => {
        if (face === "back") { // lens faces −y local
          const c = map(0, 0.52), r = Math.abs(map(0.42, 0.52).x - c.x);
          return (
            <g>
              {cinema && faceQuad(map, -0.78, 0.18, 0.78, 0.88, "#101216")}
              <circle cx={c.x} cy={c.y} r={r} fill="#0a1220" stroke="#3d4b63" strokeWidth="2" />
              <circle cx={c.x} cy={c.y} r={r * 0.62} fill="#12283f" />
              <circle cx={c.x - r * 0.3} cy={c.y - r * 0.3} r={r * 0.22} fill="#9fd0ff" opacity="0.9" />
              <circle cx={map(0.78, 0.86).x} cy={map(0.78, 0.86).y} r={Math.max(1.8, r * 0.16)}
                fill="#ff3b30" className="ss-rec" />
            </g>
          );
        }
        if (face === "front") { // rear LCD showing the shot
          return (
            <g>
              {faceQuad(map, -0.72, 0.22, 0.72, 0.84, "#0e1622")}
              {faceQuad(map, -0.62, 0.3, 0.62, 0.76, night ? "#2a3a5e" : "#7fb2d9", 0.9)}
              {faceLine(map, -0.21, 0.3, -0.21, 0.76, "rgba(255,255,255,0.5)", 0.8)}
              {faceLine(map, 0.21, 0.3, 0.21, 0.76, "rgba(255,255,255,0.5)", 0.8)}
              <circle cx={map(0.8, 0.88).x} cy={map(0.8, 0.88).y} r="2.4" fill="#ff3b30" className="ss-rec" />
            </g>
          );
        }
        return null;
      };
      return (
        <g>
          {!handheld && ([[-1.25, 1], [1.25, 1], [0, -1.45]] as const).map(([lx, ly], i) => {
            const [x, y] = local(it, lx, ly);
            return <g key={i}>{lineW([it.x, it.y, bodyZ - 0.85], [x, y, z0], "#23262b",
              Math.max(2, pxPerFt(depth) * 0.085))}</g>;
          })}
          {handheld && lineW([it.x, it.y, bodyZ - 0.7], [it.x, it.y, bodyZ - 2.1], "#23262b",
            Math.max(2.4, pxPerFt(depth) * 0.11))}
          {B({
            color: "#1b1e24", w: bodyW, d: bodyD, z0: bodyZ - 0.75, z1: bodyZ + 0.35,
            detail: lensDetail,
          })}
          {sub(0, 0.15, bodyW * 0.62, bodyD * 0.5, bodyZ + 0.35, bodyZ + 0.72, "#23262e")}
          {cinema && sub(0, -bodyD / 2 - 0.28, bodyW * 1.06, 0.5, bodyZ - 0.62, bodyZ + 0.3, "#101216")}
        </g>
      );
    }

    if (it.kind === "mic") {
      const topZ = z0 + hgt;
      if (L.includes("Boom")) {
        const [bx, by] = local(it, 0, it.h / 2);
        const tip = P(it.x, it.y, topZ);
        return (
          <g>
            {lineW([bx, by, 0], [bx, by, 5.2], "#332e3e", Math.max(2, pxPerFt(depth) * 0.08))}
            {lineW([bx, by, 5.2], [it.x, it.y, topZ], "#443c55", Math.max(1.8, pxPerFt(depth) * 0.06))}
            <rect x={tip.x - pxPerFt(depth) * 0.14} y={tip.y - pxPerFt(depth) * 0.1}
              width={pxPerFt(depth) * 0.28} height={pxPerFt(depth) * 0.85}
              rx={pxPerFt(depth) * 0.14} fill="#2b2338" stroke="#8b6cc9" strokeWidth="1.2"
              transform={`rotate(24 ${tip.x} ${tip.y})`} />
          </g>
        );
      }
      if (L.includes("Lavalier")) {
        const c = P(it.x, it.y, topZ);
        return <circle cx={c.x} cy={c.y} r={Math.max(2.5, pxPerFt(depth) * 0.09)} fill="#2b2338" />;
      }
      const onTable = z0 > 1;
      const micTop = onTable ? z0 + 1.5 : topZ;
      const c = P(it.x, it.y, micTop - 0.35);
      const rPx = pxPerFt(depth);
      return (
        <g>
          {onTable
            ? lineW([it.x, it.y + 0.9, z0], [it.x, it.y, micTop - 0.75], "#332e3e",
              Math.max(2, rPx * 0.07))
            : <g>
              {lineW([it.x, it.y, 0], [it.x, it.y, topZ - 0.8], "#332e3e", Math.max(2, rPx * 0.07))}
              {([[-0.8, 0.6], [0.8, 0.6], [0, -0.9]] as const).map(([lx, ly], i) => {
                const [x, y] = local(it, lx, ly);
                return <g key={i}>{lineW([it.x, it.y, 1.2], [x, y, 0], "#332e3e",
                  Math.max(1.6, rPx * 0.06))}</g>;
              })}
            </g>}
          <ellipse cx={c.x} cy={c.y} rx={rPx * 0.2} ry={rPx * 0.27} fill="none"
            stroke="#8b6cc9" strokeWidth={Math.max(1.2, rPx * 0.03)} opacity="0.8" />
          <rect x={c.x - rPx * 0.1} y={c.y - rPx * 0.32} width={rPx * 0.2} height={rPx * 0.64}
            rx={rPx * 0.1} fill="#2b2338" stroke="#6b549e" strokeWidth="1.2"
            transform={`rotate(-14 ${c.x} ${c.y})`} />
          {[-0.18, -0.04, 0.1].map((f) => (
            <line key={f} x1={c.x - rPx * 0.095} y1={c.y + rPx * f} x2={c.x + rPx * 0.095}
              y2={c.y + rPx * f} stroke="#8b6cc9" strokeWidth="1" opacity="0.65"
              transform={`rotate(-14 ${c.x} ${c.y})`} />
          ))}
        </g>
      );
    }

    /* ---- furniture & set ---- */
    if (L.includes("Sofa") || L.includes("Armchair")) {
      const fabric = L.includes("Armchair") ? ["#7d8471", "#94424e", "#5d718c"][hash % 3]!
        : ["#8a765c", "#7a6a58", "#6b7d74"][hash % 3]!;
      const cushions = L.includes("Sofa") ? 3 : 1;
      return (
        <g>
          {legs(it.w - 0.5, it.h - 0.5, 0.42, "#3a2c1c")}
          {/* base front recessed to the cushion edge, so shins and feet
              clear it instead of clipping through a full-depth block */}
          {sub(0, -0.18, it.w, it.h - 0.36, 0.35, 1.3, shade(fabric, 0.88))}
          {sub(0, -it.h / 2 + 0.42, it.w, 0.85, 0.35, hgt, fabric)}
          {[-1, 1].map((s) => (
            <g key={s}>{sub(s * (it.w / 2 - 0.42), 0, 0.85, it.h, 0.35, 2.15, shade(fabric, 0.94))}</g>
          ))}
          {Array.from({ length: cushions }, (_, i) => {
            const cw = (it.w - 1.9) / cushions;
            const lx = -((it.w - 1.9) / 2) + cw * (i + 0.5);
            return (
              <g key={i}>
                {sub(lx, 0.32, cw - 0.14, it.h - 1.35, 1.3, 1.58, shade(fabric, 1.1))}
                {sub(lx, -it.h / 2 + 0.95, cw - 0.14, 0.42, 1.55, hgt - 0.18, shade(fabric, 1.05))}
              </g>
            );
          })}
          {sub(-it.w / 4, -it.h / 2 + 1.25, 1.15, 0.4, 1.6, 2.55,
            ["#c9a24b", "#b3543f", "#3f6b8a"][hash % 3]!)}
        </g>
      );
    }
    if (L.includes("Table") || L.includes("Desk")) {
      const wood = L.includes("Desk") ? "#7c5a36" : "#8a6a44";
      return (
        <g>
          {legs(it.w, it.h, 2.32)}
          {B({ color: wood, z0: 2.32, z1: 2.5, topColor: shade(wood, 1.22) })}
          {L.includes("Desk") && <g>
            {sub(0, -it.h / 2 + 0.42, 2.35, 0.16, 2.5, 3.95, "#14161a",
              (face, map) => face === "front"
                ? <g>{faceQuad(map, -0.92, 0.1, 0.92, 0.9, night ? "#2a4a7a" : "#8fc0e4")}
                    {faceQuad(map, -0.8, 0.62, 0.1, 0.8, "rgba(255,255,255,0.75)")}
                    {faceQuad(map, -0.8, 0.34, 0.55, 0.5, "rgba(255,255,255,0.5)")}</g>
                : null)}
            {sub(0, 0.25, 1.9, 0.65, 2.5, 2.58, "#e8e2d2")}
            {sub(1.55, 0.35, 0.42, 0.42, 2.5, 2.92, "#f2ead8")}
          </g>}
          {L.includes("Podcast") && sub(0, it.h / 2 - 0.25, it.w - 0.6, 0.3, 0.5, 2.32, shade(wood, 0.8))}
        </g>
      );
    }
    if (L.includes("Chair")) {
      return (
        <g>
          {legs(it.w, it.h, 1.42)}
          {B({ color: "#9a7d5c", z0: 1.42, z1: 1.62, topColor: "#b08d64" })}
          {sub(0, -it.h / 2 + 0.24, it.w - 0.25, 0.3, 1.62, hgt, "#8a6d4e",
            (face, map) => face === "front"
              ? <g>{faceQuad(map, -0.78, 0.14, 0.78, 0.86, "#a8875e")}</g> : null)}
        </g>
      );
    }
    if (L === "Bed") {
      return (
        <g>
          {B({ color: "#6d5638", z0: 0.25, z1: 1.15 })}
          {sub(0, -it.h / 2 + 0.3, it.w, 0.5, 0.25, 3.6, "#5d4630")}
          {B({ color: "#e8e0cc", w: it.w - 0.25, d: it.h - 0.4, z0: 1.15, z1: 1.62, topColor: "#f4eedd" })}
          {sub(0, 0.75, it.w - 0.2, it.h - 2.3, 1.5, 1.82, "#7a8aa0", undefined, "#8a9ab2")}
          {[-1, 1].map((s) => (
            <g key={s}>{sub(s * it.w / 4, -it.h / 2 + 1.05, it.w / 2 - 0.7, 1.15, 1.62, 2.0, "#fffaf0")}</g>
          ))}
        </g>
      );
    }
    if (L.includes("Bookshelf")) {
      const cols = ["#b3543f", "#3f6b8a", "#c9a24b", "#5d7d4f", "#7a4a6b", "#a86a3a", "#4a6b8a"];
      return B({
        color: "#5d4630", d: Math.max(0.9, it.h),
        detail: (face, map) => face !== "front" ? null : (
          <g>
            {faceQuad(map, -0.94, 0.04, 0.94, 0.96, "#3e2f20")}
            {[0.06, 0.38, 0.7].map((v, r) => (
              <g key={v}>
                {Array.from({ length: 9 }, (_, i) => (
                  <g key={i}>{faceQuad(map, -0.9 + i * 0.2, v + 0.02,
                    -0.9 + i * 0.2 + 0.15, v + 0.24 - ((i + r) % 3) * 0.025,
                    cols[(i + r * 3 + hash) % cols.length]!)}</g>
                ))}
                {faceQuad(map, -0.94, v, 0.94, v + 0.025, "#6d5638")}
              </g>
            ))}
          </g>
        ),
      });
    }
    if (L.includes("Window")) {
      const glass = night ? "#16203c" : golden ? "#ffc98a" : dusk ? "#8a7ab0" : "#cfe6f7";
      return B({
        color: "#4a4238", d: 0.4, z0: 1.7, z1: 1.7 + hgt,
        detail: (face, map) => face !== "front" && face !== "back" ? null : (
          <g>
            {faceQuad(map, -0.9, 0.06, 0.9, 0.94, glass)}
            {faceLine(map, 0, 0.06, 0, 0.94, "#4a4238", 3)}
            {faceLine(map, -0.9, 0.5, 0.9, 0.5, "#4a4238", 3)}
            {!night && faceQuad(map, -0.9, 0.06, -0.25, 0.94, "rgba(255,255,255,0.35)")}
            {night && [0.3, 0.62].map((v, i) => {
              const p = map(-0.4 + i * 0.7, v);
              return <circle key={v} cx={p.x} cy={p.y} r="2" fill="#ffe9b8" opacity="0.9" />;
            })}
          </g>
        ),
      });
    }
    if (L === "Door") {
      return B({
        color: "#7a5c38", d: 0.32, z0: 0, z1: hgt,
        detail: (face, map) => face !== "front" ? null : (
          <g>
            {faceQuad(map, -0.72, 0.55, 0.72, 0.92, "#6d5130")}
            {faceQuad(map, -0.72, 0.1, 0.72, 0.45, "#6d5130")}
            <circle cx={map(0.78, 0.48).x} cy={map(0.78, 0.48).y}
              r={Math.max(2, pxPerFt(depth) * 0.07)} fill="#c9a24b" />
          </g>
        ),
      });
    }
    if (L.includes("TV") || L.includes("Monitor")) {
      return (
        <g>
          {sub(0, 0, 1.6, 1.1, 0, 0.22, "#23262b")}
          {lineW([it.x, it.y, 0.2], [it.x, it.y, 1.7], "#23262b", Math.max(2.4, pxPerFt(depth) * 0.12))}
          {B({
            color: "#14161a", d: 0.32, z0: 1.7, z1: 1.7 + (hgt - 1.7),
            detail: (face, map) => face !== "back" ? null : (
              <g>
                {faceQuad(map, -0.94, 0.08, 0.94, 0.92, night ? "#2a4a7a" : "#7fb2d9")}
                {faceQuad(map, -0.94, 0.08, 0.94, 0.3, "rgba(10,20,40,0.55)")}
                {faceQuad(map, -0.8, 0.14, 0.2, 0.24, "rgba(255,255,255,0.85)")}
                <polygon points={ptsStr([map(-0.94, 0.08), map(-0.2, 0.92), map(0.25, 0.92), map(-0.5, 0.08)])}
                  fill="#ffffff" opacity="0.14" />
              </g>
            ),
          })}
        </g>
      );
    }
    if (L.includes("Plant") || L.includes("Tree")) {
      const tree = L.includes("Tree");
      const trunkTop = z0 + hgt * (tree ? 0.52 : 0.42);
      const greens = ["#55703f", "#64824c", "#4c683a", "#75945a"];
      const clusters: [number, number, number, number][] = tree
        ? [[0, 0, 0.82, 0.3], [-0.24, 0.1, 0.68, 0.22], [0.24, -0.08, 0.7, 0.23], [0.05, 0.16, 0.95, 0.2]]
        : [[0, 0, 0.78, 0.3], [-0.3, 0.12, 0.62, 0.21], [0.3, -0.1, 0.64, 0.22], [-0.08, -0.2, 0.9, 0.19]];
      return (
        <g>
          {!tree && sub(0, 0, 1.25, 1.25, 0, 1.15, "#9a5a3c", undefined, "#6d4630")}
          {lineW([it.x, it.y, tree ? 0 : 1], [it.x, it.y, trunkTop], "#5a4630",
            Math.max(2.4, pxPerFt(depth) * (tree ? 0.34 : 0.1)))}
          {clusters.map(([fx, fy, fz, fr], i) => {
            const [x, y] = local(it, fx * it.w * 0.7, fy * it.h);
            const c = P(x, y, z0 + hgt * fz);
            const r = pxPerFt(depth) * it.w * fr;
            return (
              <g key={i}>
                <circle cx={c.x} cy={c.y} r={r}
                  fill={shade(greens[i % 4]!, clampN(li.bright, 0.35, 1.2))} />
                <circle cx={c.x - r * 0.32} cy={c.y - r * 0.34} r={r * 0.42}
                  fill={shade(greens[(i + 1) % 4]!, clampN(li.bright * 1.18, 0.4, 1.35))} opacity="0.85" />
              </g>
            );
          })}
        </g>
      );
    }
    if (L === "Car") {
      const paint = ["#8a3b34", "#3f5a72", "#c8cdd4", "#2e3a4a"][hash % 4]!;
      return (
        <g>
          {B({ color: paint, w: it.w, d: it.h, z0: 0.75, z1: 2.65, topColor: shade(paint, 1.14),
            detail: (face, map) => face === "back" ? (
              <g>
                {faceQuad(map, -0.82, 0.52, -0.42, 0.78, "#ffe9b8")}
                {faceQuad(map, 0.42, 0.52, 0.82, 0.78, "#ffe9b8")}
                {faceQuad(map, -0.4, 0.3, 0.4, 0.62, "#1c1e22")}
              </g>
            ) : face === "front" ? (
              <g>{faceQuad(map, -0.82, 0.55, -0.42, 0.8, "#ff5a4e")}
                {faceQuad(map, 0.42, 0.55, 0.82, 0.8, "#ff5a4e")}</g>
            ) : null })}
          {sub(0, 0.4, it.w - 1.15, it.h * 0.46, 2.65, 4.35, "#22303e",
            (face, map) => face === "left" || face === "right" ? (
              <g>{faceQuad(map, -0.88, 0.16, -0.08, 0.84, "#b8d2e2")}
                {faceQuad(map, 0.08, 0.16, 0.88, 0.84, "#a8c4d8")}</g>
            ) : face === "back" || face === "front" ? (
              <g>{faceQuad(map, -0.86, 0.14, 0.86, 0.86, "#b8d2e2")}</g>
            ) : null, shade(paint, 1.05))}
          {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) => {
            const [x, y] = local(it, sx * it.w / 2, sy * it.h / 3.15);
            const c = P(x, y, 0.95);
            const r = pxPerFt(depth) * 0.95;
            return (
              <g key={i}>
                <circle cx={c.x} cy={c.y} r={r} fill="#17181c" />
                <circle cx={c.x} cy={c.y} r={r * 0.48} fill="#9aa0a6" />
                <circle cx={c.x} cy={c.y} r={r * 0.18} fill="#565c64" />
              </g>
            );
          })}
        </g>
      );
    }
    if (L.includes("Counter")) {
      return (
        <g>
          {B({ color: "#8f96a0", z0: 0, z1: 2.82,
            detail: (face, map) => face !== "front" ? null : (
              <g>{[-0.66, 0, 0.66].map((u) => (
                <g key={u}>{faceQuad(map, u - 0.27, 0.1, u + 0.27, 0.82, "#7d848e")}
                  {faceLine(map, u - 0.14, 0.74, u + 0.14, 0.74, "#3c4046", 2)}</g>
              ))}</g>
            ) })}
          {B({ color: "#c3c9d1", w: it.w + 0.25, d: it.h + 0.25, z0: 2.82, z1: 3, topColor: "#dde2e8" })}
        </g>
      );
    }
    if (L === "Stage") {
      return B({ color: "#5a4630", z0: 0, z1: hgt, topColor: "#8a6a44",
        detail: (face, map) => face !== "top" ? null : (
          <g>{Array.from({ length: 7 }, (_, i) => (
            <g key={i}>{faceLine(map, -0.86 + i * 0.29, 0.02, -0.86 + i * 0.29, 0.98,
              "rgba(50,35,18,0.4)", 1.2)}</g>
          ))}</g>
        ) });
    }
    if (it.kind === "grip") {
      if (L.includes("Tripod")) return (
        <g>
          {([[-1.1, 0.9], [1.1, 0.9], [0, -1.3]] as const).map(([lx, ly], i) => {
            const [x, y] = local(it, lx, ly);
            return <g key={i}>{lineW([it.x, it.y, hgt - 0.4], [x, y, 0], "#33383f",
              Math.max(2, pxPerFt(depth) * 0.08))}</g>;
          })}
          {B({ color: "#23262b", w: 0.85, d: 0.85, z0: hgt - 0.55, z1: hgt })}
        </g>
      );
      if (L.includes("Dolly") || L.includes("Slider")) return (
        <g>
          {[-0.8, 0.8].map((lx) => {
            const [x1, y1] = local(it, lx, -it.h / 2), [x2, y2] = local(it, lx, it.h / 2);
            return <g key={lx}>{lineW([x1, y1, 0.55], [x2, y2, 0.55], "#3c4046",
              Math.max(2, pxPerFt(depth) * 0.09))}</g>;
          })}
          {Array.from({ length: Math.max(2, Math.floor(it.h / 2.4)) }, (_, i) => {
            const ly = -it.h / 2 + 1 + i * 2.4;
            const [x1, y1] = local(it, -1.05, ly), [x2, y2] = local(it, 1.05, ly);
            return <g key={i}>{lineW([x1, y1, 0.42], [x2, y2, 0.42], "#6d5638",
              Math.max(1.6, pxPerFt(depth) * 0.12))}</g>;
          })}
          {B({ color: "#2c3038", w: 2.1, d: 1.9, z0: 0.55, z1: 1.25 })}
        </g>
      );
      if (L.includes("Crane")) {
        const [tx, ty] = local(it, 0, -it.h / 2);
        const [bx, by] = local(it, 0, it.h / 2);
        return (
          <g>
            {lineW([it.x, it.y, 0], [it.x, it.y, 4.6], "#33383f", Math.max(2.6, pxPerFt(depth) * 0.14))}
            {lineW([bx, by, 3.4], [tx, ty, hgt], "#454b54", Math.max(2.2, pxPerFt(depth) * 0.1))}
            {lineW([it.x, it.y, 4.6], [tx, ty, hgt - 1.6], "#565c64", 1.4, 0.8)}
            {sub(0, -it.h / 2, 1.15, 1.5, hgt - 1.5, hgt - 0.55, "#1b1e24")}
            {sub(0, it.h / 2, 1.5, 1.2, 2.6, 3.9, "#23262b")}
          </g>
        );
      }
      if (L.includes("C-Stand")) return (
        <g>
          {lineW([it.x, it.y, 0], [it.x, it.y, hgt], "#3c4046", Math.max(2, pxPerFt(depth) * 0.08))}
          {sub(0.75, 0, 1.7, 0.14, hgt - 1.9, hgt - 0.35, "#17181c")}
        </g>
      );
      return B({ color: "#a87f52", z0: 0, z1: hgt, topColor: "#c09a68" }); // apple box
    }
    if (it.kind === "prop") {
      if (L.includes("Laptop")) return (
        <g>
          {B({ color: "#3c4046", z0, z1: z0 + 0.12 })}
          {sub(0, -it.h / 2 + 0.1, it.w, 0.12, z0 + 0.1, z0 + 1.05, "#14161a",
            (face, map) => face === "front"
              ? <g>{faceQuad(map, -0.9, 0.1, 0.9, 0.9, night ? "#2a4a7a" : "#a8cfe8")}</g> : null)}
        </g>
      );
      if (L.includes("Boom")) {
        const tip = P(it.x, it.y, z0 + 7.2);
        const [bx, by] = local(it, 0, it.h / 2);
        return (
          <g>
            {lineW([bx, by, 0], [bx, by, 5], "#332e3e", Math.max(2, pxPerFt(depth) * 0.08))}
            {lineW([bx, by, 5], [it.x, it.y, 7.2], "#443c55", Math.max(1.8, pxPerFt(depth) * 0.06))}
            <rect x={tip.x - pxPerFt(depth) * 0.13} y={tip.y}
              width={pxPerFt(depth) * 0.26} height={pxPerFt(depth) * 0.8}
              rx={pxPerFt(depth) * 0.13} fill="#2b2338" stroke="#8b6cc9" strokeWidth="1.1"
              transform={`rotate(20 ${tip.x} ${tip.y})`} />
          </g>
        );
      }
      if (L.includes("Mixer")) return B({
        color: "#2c3038", z0, z1: z0 + 0.55,
        detail: (face, map) => face !== "top" ? null : (
          <g>{Array.from({ length: 4 }, (_, i) => (
            <g key={i}>{faceLine(map, -0.66 + i * 0.44, 0.18, -0.66 + i * 0.44, 0.82,
              "#8b6cc9", 2.2, 0.85)}</g>
          ))}</g>
        ),
      });
      if (L.includes("Mug")) return sub(0, 0, 0.42, 0.42, z0, z0 + 0.48, "#b3543f");
      if (L.includes("Book")) return B({ color: "#7a4a6b", z0, z1: z0 + 0.22, topColor: "#e8e2d2" });
      if (L.includes("Bag")) return B({ color: "#5a4632", z0, z1: z0 + 1.25 });
      if (L.includes("Phone")) return B({ color: "#14161a", z0, z1: z0 + 0.09, topColor: "#7fb2d9" });
      if (L.includes("Microphone")) {
        const c = P(it.x, it.y, z0 + 0.75);
        return <g>{lineW([it.x, it.y, z0], [it.x, it.y, z0 + 0.55], "#332e3e", 2)}
          <circle cx={c.x} cy={c.y} r={Math.max(3, pxPerFt(depth) * 0.16)} fill="#2b2338" /></g>;
      }
      return B({ color: it.color, z0, z1: z0 + Math.max(0.6, hgt * 0.5) });
    }
    return B({ color: it.color, z0, z1: z0 + hgt });
  };

  /* ---- environment: room / exterior, floor, walls, ceiling ---- */
  const wallBase = mixHex(scene.wallColor, night ? "#232a44" : golden ? "#e0aa72" : dusk ? "#6b5a86" : "#e9dfca",
    night ? 0.5 : 0.62);
  const floorCols: [string, string] = scene.environment ? env.ground
    : scene.floor.includes("Wood") || stageSet
    ? ["#8a6238", "#6d4a28"] : scene.floor.includes("Asphalt") ? ["#4c4f55", "#3a3d42"]
    : scene.floor.includes("Grass") ? ["#5d7d4a", "#49663a"] : ["#8f8b82", "#716d64"];
  const skyTop = night && env.id !== "neon" && env.id !== "rain" ? "#0d1428"
    : golden && env.exterior && env.id !== "forest" ? mixHex(env.sky[0], "#e8935c", 0.45)
    : dusk ? mixHex(env.sky[0], "#5d4a7a", 0.5) : env.sky[0];
  const skyBot = night && env.id !== "neon" && env.id !== "rain" ? "#1c2745"
    : golden && env.exterior && env.id !== "forest" ? mixHex(env.sky[1], "#f4c98a", 0.45)
    : dusk ? mixHex(env.sky[1], "#a87a8a", 0.5) : env.sky[1];
  const horizonY = H / 2 - fPx * Math.tan(pitch);
  const room = { l: scene.roomL / 2, w: scene.roomW / 2, h: scene.roomH };
  const environment = (): ReactNode => {
    if (!cam) {
      return (
        <g>
          <rect width={W} height={H * 0.62} fill={`url(#vf-wall-${uid})`} />
          <polygon points={`0,${H * 0.62} ${W},${H * 0.62} ${W},${H} 0,${H}`}
            fill={`url(#vf-floor-${uid})`} />
        </g>
      );
    }
    const parts: ReactNode[] = [];
    if (exterior) {
      parts.push(<rect key="sky" width={W} height={H} fill={`url(#vf-sky-${uid})`} />);
      if (!night && scene.sunIntensity > 0) {
        const sunRel = angleDiff(scene.sunDir, cam.rot) * D2R;
        const sx = W / 2 + fPx * Math.tan(clampN(sunRel, -1.2, 1.2));
        const sy = horizonY - fPx * Math.tan(scene.sunHeight * D2R) * 0.55;
        parts.push(<circle key="sun" cx={sx} cy={sy} r={26 + scene.sunIntensity / 2.6}
          fill={`url(#vf-glow-${uid})`} opacity={scene.sunIntensity / 110} />);
        parts.push(<circle key="sundisc" cx={sx} cy={sy} r={11 + scene.sunIntensity / 14}
          fill={golden ? "#ffb35c" : "#fff3cf"} opacity="0.95" />);
      }
      if (night) parts.push(<g key="stars">{Array.from({ length: 34 }, (_, i) => (
        <circle key={i} cx={(i * 173) % W} cy={(i * 61) % Math.max(40, horizonY * 0.85)}
          r={i % 5 === 0 ? 1.7 : 1} fill="#dfe8ff" opacity={0.3 + (i % 4) * 0.15} />
      ))}</g>);
      /* location dressing on the horizon — each environment reads instantly */
      if (env.id === "forest") {
        parts.push(<g key="treeline">{Array.from({ length: 15 }, (_, i) => {
          const tx = (i / 14) * W + ((i * 41) % 23) - 12, th = 62 + ((i * 57) % 74);
          return <g key={i} opacity={0.5 + (i % 3) * 0.16}>
            <rect x={tx - 2.5} y={horizonY - th * 0.42} width={5} height={th * 0.42} fill="#2c3d24" />
            <polygon points={`${tx - 24 - (i % 3) * 6},${horizonY - th * 0.3} ${tx},${horizonY - th} ${tx + 24 + (i % 3) * 6},${horizonY - th * 0.3}`}
              fill={night ? "#14231a" : "#33512e"} />
            <circle cx={tx} cy={horizonY - th * 0.72} r={17 + (i % 4) * 5} fill={night ? "#182b1e" : "#3f6338"} opacity="0.85" />
          </g>;
        })}</g>);
        /* canopy light shafts */
        if (!night) parts.push(<g key="shafts" opacity={0.1 + scene.sunIntensity / 500}>
          {[0.18, 0.42, 0.66, 0.86].map((f, i) => (
            <polygon key={i} points={`${W * f},0 ${W * f + 34},0 ${W * f - 52},${horizonY + 30} ${W * f - 96},${horizonY + 30}`} fill="#fff3cf" />
          ))}</g>);
      } else if (env.id === "beach") {
        parts.push(<g key="sea">
          <rect x="0" y={horizonY - 26} width={W} height={30} fill={night ? "#16324a" : "#4a9ac4"} opacity="0.92" />
          {Array.from({ length: 9 }, (_, i) => (
            <line key={i} x1={(i * 83) % W} y1={horizonY - 20 + (i % 4) * 6} x2={(i * 83) % W + 42} y2={horizonY - 20 + (i % 4) * 6}
              stroke="#eaf6ff" strokeWidth="2" opacity="0.55" />))}
        </g>);
      } else if (env.id === "desert") {
        parts.push(<g key="dunes">
          <ellipse cx={W * 0.16} cy={horizonY + 8} rx={W * 0.34} ry={44} fill={night ? "#4a3a28" : "#c98f4e"} opacity="0.8" />
          <ellipse cx={W * 0.82} cy={horizonY + 12} rx={W * 0.4} ry={54} fill={night ? "#3d3020" : "#b57f42"} opacity="0.85" />
        </g>);
      } else {
        parts.push(<g key="skyline" opacity={night ? 0.92 : 0.4}>
          {Array.from({ length: 11 }, (_, i) => {
            const bx = (i / 11) * W + ((i * 37) % 19) - 10;
            const bh = (env.id === "rooftop" ? 26 : 16) + ((i * 53) % (env.id === "rooftop" ? 58 : 36));
            return <g key={i}>
              <rect x={bx} y={horizonY - bh} width={34 + (i % 3) * 14} height={bh}
                fill={night ? "#10182c" : "#8a9a8d"} />
              {night && Array.from({ length: 4 }, (_, j) => (
                <rect key={j} x={bx + 5 + ((i * 13 + j * 17) % 26)} y={horizonY - bh + 6 + j * 9}
                  width={4} height={5} fill={j % 3 === 0 ? "#ffd98a" : "#cfe4ff"} opacity="0.9" />))}
            </g>;
          })}
        </g>);
        if (env.id === "neon" || env.id === "rain") {
          const signs: [number, string][] = [[0.1, "#ff3d9a"], [0.3, "#22d3ee"], [0.55, "#ff7847"], [0.74, "#a78bfa"], [0.9, "#34d399"]];
          parts.push(<g key="neonsigns">{signs.map(([f, c], i) => (
            <g key={i}>
              <circle cx={W * f} cy={horizonY - 44 - (i % 3) * 16} r={34} fill={c} opacity="0.2" />
              <rect x={W * f - 17} y={horizonY - 58 - (i % 3) * 16} width={34} height={11} rx={3}
                fill="none" stroke={c} strokeWidth="2.6" opacity="0.95" />
              <line x1={W * f - 11} y1={horizonY - 52.5 - (i % 3) * 16} x2={W * f + 11} y2={horizonY - 52.5 - (i % 3) * 16}
                stroke={c} strokeWidth="2" opacity="0.8" />
            </g>))}</g>);
        }
        if (env.id === "rooftop") parts.push(
          <rect key="parapet" x="0" y={horizonY + 34} width={W} height={7} fill="#4c4234" opacity="0.75" />);
      }
      const G = 90;
      parts.push(<g key="ground">{quadW(
        [[-G, -G, 0], [G, -G, 0], [G, G, 0], [-G, G, 0]],
        shade(floorCols[0], clampN(ambient + 0.18, 0.3, 1.1)), { stroke: "none" })}</g>);
    } else {
      parts.push(<rect key="bg" width={W} height={H} fill={shade(wallBase, 0.82)} />);
      const walls: { corners: [number, number, number][]; n: [number, number] }[] = [
        { corners: [[-room.l, -room.w, 0], [room.l, -room.w, 0], [room.l, -room.w, room.h], [-room.l, -room.w, room.h]], n: [0, 1] },
        { corners: [[room.l, room.w, 0], [-room.l, room.w, 0], [-room.l, room.w, room.h], [room.l, room.w, room.h]], n: [0, -1] },
        { corners: [[-room.l, room.w, 0], [-room.l, -room.w, 0], [-room.l, -room.w, room.h], [-room.l, room.w, room.h]], n: [1, 0] },
        { corners: [[room.l, -room.w, 0], [room.l, room.w, 0], [room.l, room.w, room.h], [room.l, -room.w, room.h]], n: [-1, 0] },
      ];
      const sortedWalls = walls
        .map((w) => ({ ...w, depth: w.corners.reduce((s, c) => s + toCam(c[0], c[1], c[2]).d, 0) / 4 }))
        .filter((w) => w.depth > -room.l)
        .sort((a, b) => b.depth - a.depth);
      for (const w of sortedWalls) {
        parts.push(<g key={`wall${w.n.join(",")}`}>
          {quadW(w.corners, faceShade(stageSet ? "#241c2e" : wallBase, w.n[0], w.n[1], 0),
            { stroke: "rgba(30,22,12,0.22)" })}
        </g>);
        /* skirting board along the floor junction */
        const [a, b] = [w.corners[0]!, w.corners[1]!];
        parts.push(<g key={`skirt${w.n.join(",")}`}>
          {quadW([[a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], 0.38], [a[0], a[1], 0.38]],
            "rgba(38,28,16,0.4)", { stroke: "none" })}
        </g>);
      }
      if (scene.ceiling) {
        parts.push(<g key="ceiling">{quadW(
          [[-room.l, -room.w, room.h], [room.l, -room.w, room.h],
           [room.l, room.w, room.h], [-room.l, room.w, room.h]],
          shade(wallBase, night ? 0.5 : 1.04), { stroke: "rgba(30,22,12,0.2)" })}</g>);
        if (scene.houseLights) {
          for (const lx of [-room.l / 2, room.l / 2]) {
            const c = P(lx, 0, room.h - 0.15);
            const d = Math.max(1, relOf(lx, 0).depth);
            if (d > 0) parts.push(<g key={`lamp${lx}`}>
              <circle cx={c.x} cy={c.y} r={pxPerFt(d) * 1.5} fill={`url(#vf-glow-${uid})`} opacity={0.25 + ambient01(scene) * 1.0} />
              <ellipse cx={c.x} cy={c.y} rx={pxPerFt(d) * 0.55} ry={pxPerFt(d) * 0.16}
                fill="#fff3cf" />
            </g>);
          }
        }
      }
      parts.push(<g key="floor">{quadW(
        [[-room.l, -room.w, 0], [room.l, -room.w, 0], [room.l, room.w, 0], [-room.l, room.w, 0]],
        shade(floorCols[0], clampN(ambient + 0.22, 0.32, 1.12)), { stroke: "none" })}</g>);
      /* floorboards / tiles in world space — they converge like real ones */
      const boardLines: ReactNode[] = [];
      const step = scene.floor.includes("Tile") || scene.floor.includes("Concrete") ? 2 : 1.35;
      for (let x = -room.l; x <= room.l; x += step) {
        boardLines.push(<g key={`bx${x.toFixed(1)}`}>
          {lineW([x, -room.w, 0.01], [x, room.w, 0.01], "rgba(42,28,12,0.34)",
            1.1, 0.75)}</g>);
      }
      for (let y = -room.w; y <= room.w; y += step * 3.2) {
        boardLines.push(<g key={`by${y.toFixed(1)}`}>
          {lineW([-room.l, y, 0.01], [room.l, y, 0.01], "rgba(42,28,12,0.22)", 1, 0.6)}</g>);
      }
      parts.push(<g key="boards">{boardLines}</g>);
      if (env.id === "cafe") {
        parts.push(<g key="pendants">{[-0.55, 0, 0.55].map((f, i) => {
          const c = P(room.l * f, -room.w * 0.35, room.h * 0.78);
          const d = Math.max(1, relOf(room.l * f, -room.w * 0.35).depth);
          return d > 0 ? <g key={i}>
            <line x1={c.x} y1={c.y - pxPerFt(d) * 1.7} x2={c.x} y2={c.y} stroke="#3a2c1c" strokeWidth="2" />
            <circle cx={c.x} cy={c.y} r={pxPerFt(d) * 1.35} fill={`url(#vf-glow-${uid})`} opacity="0.85" />
            <path d={`M ${c.x - pxPerFt(d) * 0.42} ${c.y} L ${c.x} ${c.y - pxPerFt(d) * 0.5} L ${c.x + pxPerFt(d) * 0.42} ${c.y} Z`} fill="#2c2118" />
            <circle cx={c.x} cy={c.y + 2} r={Math.max(2.5, pxPerFt(d) * 0.13)} fill="#ffe2a0" />
          </g> : null;
        })}</g>);
      }
      if (env.id === "studio") {
        parts.push(<g key="cyc">
          <ellipse cx={W / 2} cy={horizonY + 6} rx={W * 0.42} ry={H * 0.34} fill="#fff3d6" opacity={0.07 + ambient01(scene) * 0.18} />
        </g>);
      }
    }
    /* window light patches spilling across the floor */
    if (!night && scene.sunIntensity > 8) {
      for (const win of items.filter((i) => i.label.includes("Window"))) {
        const [fx, fy] = localDir(win.rot, 0, 1);
        const [lx, ly] = localDir(win.rot, 1, 0);
        const len = 6 + scene.sunIntensity / 9;
        parts.push(<g key={`patch${win.id}`}>{quadW([
          [win.x - lx * win.w * 0.42, win.y - ly * win.w * 0.42, 0.03],
          [win.x + lx * win.w * 0.42, win.y + ly * win.w * 0.42, 0.03],
          [win.x + lx * win.w * 0.3 + fx * len, win.y + ly * win.w * 0.3 + fy * len, 0.03],
          [win.x - lx * win.w * 0.3 + fx * len, win.y - ly * win.w * 0.3 + fy * len, 0.03],
        ], golden ? "#ffb35c" : "#ffe9b8",
        { opacity: 0.1 + scene.sunIntensity / 420, stroke: "none" })}</g>);
      }
    }
    return <g>{parts}</g>;
  };

  /* ---- assemble: flats, shadows, upright items far→near (occlusion) ---- */
  const exp = exposure ?? 0;
  const expTone = Math.abs(exp) <= 1 ? "#34d399" : Math.abs(exp) <= 2 ? "#fbbf24" : "#f87171";
  const expText = `${exp > 0 ? "+" : ""}${exp.toFixed(1)} stops ${Math.abs(exp) <= 1 ? "· balanced" : exp > 0 ? "· over" : "· under"}`;
  const tc = `TC 00:00:${String(Math.floor(scene.length)).padStart(2, "0")}:00`;
  const corner = (x: number, y: number, dx: number, dy: number) =>
    `M ${x + dx * 26} ${y} L ${x} ${y} L ${x} ${y + dy * 26}`;

  let flats: ReactNode = null, shadows: ReactNode = null, upright: ReactNode = null;
  let subjectInfo = "";
  if (cam) {
    const placed = items.filter((i) => i.id !== cam.id).map((it) => {
      const rel = relOf(it.x, it.y);
      const extent = Math.atan2(Math.max(it.w, it.h, effHeight(it)) * 0.72, Math.max(1, rel.depth));
      return { it, ...rel, extent };
    }).filter((p) => p.depth > -1.5
      && Math.abs(Math.atan2(p.right, Math.max(0.4, p.depth))) < hfov / 2 + p.extent + 0.12
      && p.depth < 110);
    const flatItems = placed.filter((p) => p.it.kind === "road" || p.it.label === "Rug")
      .sort((a, b) => b.depth - a.depth);
    flats = (
      <g>
        {flatItems.map(({ it }) => {
          const corners: [number, number, number][] = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const)
            .map(([sx, sy]) => { const [x, y] = local(it, sx * it.w / 2, sy * it.h / 2); return [x, y, 0.04]; });
          if (it.label === "Rug") {
            const inset = (f: number): [number, number, number][] =>
              ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sy]) => {
                const [x, y] = local(it, sx * it.w / 2 * f, sy * it.h / 2 * f); return [x, y, 0.05];
              });
            return (
              <g key={it.id}>
                {quadW(corners, shade("#a87a52", clampN(ambient + 0.25, 0.4, 1.1)))}
                {quadW(inset(0.86), shade("#c09a72", clampN(ambient + 0.28, 0.4, 1.12)), { stroke: "none" })}
                {quadW(inset(0.68), shade("#b3865c", clampN(ambient + 0.25, 0.4, 1.1)), { stroke: "none" })}
              </g>
            );
          }
          const road = it.label === "Road";
          return (
            <g key={it.id}>
              {quadW(corners, shade(road ? "#43464c" : "#c9bda0", clampN(ambient + 0.22, 0.35, 1.08)))}
              {road && Array.from({ length: Math.floor(it.h / 5) }, (_, i) => {
                const ly = -it.h / 2 + 2 + i * 5;
                const [x1, y1] = local(it, 0, ly), [x2, y2] = local(it, 0, ly + 2.4);
                return <g key={i}>{lineW([x1, y1, 0.06], [x2, y2, 0.06], "#f2c94c",
                  Math.max(1.6, pxPerFt(Math.max(2, relOf(x1, y1).depth)) * 0.22), 0.9)}</g>;
              })}
              {!road && Array.from({ length: Math.floor(it.h / 4) }, (_, i) => {
                const ly = -it.h / 2 + (i + 1) * 4;
                const [x1, y1] = local(it, -it.w / 2, ly), [x2, y2] = local(it, it.w / 2, ly);
                return <g key={i}>{lineW([x1, y1, 0.06], [x2, y2, 0.06], "rgba(90,75,50,0.5)", 1.2)}</g>;
              })}
            </g>
          );
        })}
      </g>
    );
    const kindRank = (k: Kind) => k === "wall" ? 0 : k === "backdrop" ? 1 : k === "set" ? 2
      : k === "grip" ? 3 : k === "cast" ? 5 : 4;
    const uprightItems = placed.filter((p) => p.it.kind !== "road" && p.it.label !== "Rug")
      .sort((a, b) => Math.abs(a.depth - b.depth) > 0.4 ? b.depth - a.depth
        : kindRank(a.it.kind) - kindRank(b.it.kind));
    shadows = (
      <g>
        {uprightItems.map(({ it, depth }) => {
          if (it.kind === "wall" || it.kind === "backdrop") return null;
          const li = lightAt(it.x, it.y);
          const hgt = effHeight(it);
          const shLen = clampN(hgt * (night ? 0.32 : 0.5), 0.4, 5);
          const sx = it.x - li.dirX * shLen, sy = it.y - li.dirY * shLen;
          const c = P(sx, sy, 0.03);
          const rPx = pxPerFt(Math.max(1, depth));
          const rx = Math.max(6, rPx * Math.max(it.w, 1.3) * 0.52);
          const ry = Math.max(2.5, rx * 0.24 * Math.abs(Math.cos(pitch)) + 1.5);
          return (
            <g key={`sh${it.id}`}>
              <ellipse cx={c.x} cy={c.y} rx={rx} ry={ry} fill="#140e04"
                opacity={clampN(0.16 + li.total * 0.05, 0.14, 0.4)} />
              <ellipse cx={P(it.x, it.y, 0.03).x} cy={P(it.x, it.y, 0.03).y}
                rx={rx * 0.72} ry={ry * 0.8} fill="#140e04" opacity="0.3" />
            </g>
          );
        })}
      </g>
    );
    upright = (
      <g>
        {uprightItems.map(({ it, depth }) => {
          const ap = Math.max(1.2, cam.aperture);
          const blur = dof
            ? clampN((cam.focal ** 2 / (ap * Math.max(900, focusD * 304.8)))
              * Math.abs(1 - focusD / Math.max(0.8, depth)) * 10, 0, 5.5)
            : 0;
          const haze = clampN((depth - 20) / 110, 0, 0.34);
          const c = P(it.x, it.y, baseZ(it, items) + effHeight(it) / 2);
          const rPx = pxPerFt(Math.max(1, depth));
          /* Forearms resting on this table re-draw over its top, so hands
             sit on the surface instead of clipping behind the edge. */
          const tableArms = /Table|Desk/.test(it.label)
            ? items.filter((o) => {
                if (o.pose && o.pose !== "auto" && o.pose !== "seated") return false;
                if (movingIds?.has(o.id)) return false;
                const sc = seatContext(o, items);
                return sc?.support === "table" && sc.table?.id === it.id;
              })
            : [];
          return (
            <g key={it.id} style={blur > 0.35 ? { filter: `blur(${blur.toFixed(1)}px)` } : undefined}>
              {renderItem(it)}
              {tableArms.map((o) => (
                <g key={`arms-${o.id}`}>{renderPerson(o, 0, 0, 1, "forearms")}</g>
              ))}
              {haze > 0.03 && (
                <ellipse cx={c.x} cy={c.y} rx={rPx * Math.max(it.w, 2) * 0.75}
                  ry={rPx * Math.max(effHeight(it), 2) * 0.62}
                  fill={fogColor} opacity={haze * 0.55} pointerEvents="none" />
              )}
            </g>
          );
        })}
      </g>
    );
    if (focus) {
      subjectInfo = `${shotSize(cam, focus.it)} · ${focus.it.label}`;
    }
  }
  const focusSeat = focus && (!focus.it.pose || focus.it.pose === "auto" || focus.it.pose === "seated")
    ? seatContext(focus.it, items) : null;
  const afPoint = cam && focus
    ? P(focus.it.x, focus.it.y, baseZ(focus.it, items)
      + (focus.it.pose === "reclining" ? 1.45
        : focusSeat ? seatedCrownFt(focus.it, focusSeat) * 0.92
        : focus.it.pose === "seated" ? effHeight(focus.it) * 0.6
        : effHeight(focus.it) * 0.9))
    : { x: W / 2, y: H / 2 };
  const afX = clampN(afPoint.x, 60, W - 60), afY = clampN(afPoint.y, 56, H - 64);
  const grainOpacity = !grain || !cam ? 0
    : cam.iso <= 200 ? 0.008 : cam.iso <= 800 ? 0.02 : cam.iso <= 3200 ? 0.045
    : cam.iso <= 12800 ? 0.085 : 0.12;
  const vigOpacity = 0.34 + (cam && cam.focal < 24 ? 0.16 : 0) + (cam && cam.aperture < 2 ? 0.1 : 0);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img"
      aria-label={cam ? `Viewfinder frame for ${cam.label}` : "Viewfinder, no camera selected"}>
      <defs>
        <linearGradient id={`vf-wall-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={shade(wallBase, 1.06)} />
          <stop offset="100%" stopColor={shade(wallBase, 0.84)} />
        </linearGradient>
        <linearGradient id={`vf-floor-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={floorCols[0]} /><stop offset="100%" stopColor={floorCols[1]} />
        </linearGradient>
        <linearGradient id={`vf-sky-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={skyTop} /><stop offset="100%" stopColor={skyBot} />
        </linearGradient>
        <radialGradient id={`vf-glow-${uid}`}>
          <stop offset="0%" stopColor="#ffe2a0" stopOpacity="0.95" />
          <stop offset="55%" stopColor="#eec27a" stopOpacity="0.38" />
          <stop offset="100%" stopColor="#eec27a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="vf-neon-glow">
          <stop offset="0%" stopColor="#ff6ec7" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#ff6ec7" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`vf-vig-${uid}`} cx="0.5" cy="0.46" r="0.78">
          <stop offset="58%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#120c04" stopOpacity={vigOpacity} />
        </radialGradient>
        <linearGradient id={`vf-hud-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#000" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#000" stopOpacity="0" />
        </linearGradient>
        {grainOpacity > 0 && (
          <filter id={`vf-grain-${uid}`}>
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch" />
            <feColorMatrix type="saturate" values="0" />
          </filter>
        )}
      </defs>
      {environment()}
      {flats}
      {shadows}
      {upright}
      {/* exposure + white-balance grade, from aperture / ISO / shutter */}
      {cam && exp > 0.15 && <rect width={W} height={H} fill="#fff8ec"
        opacity={clampN(exp * 0.05, 0, 0.22)} pointerEvents="none" />}
      {cam && exp < -0.15 && <rect width={W} height={H} fill="#060a18"
        opacity={clampN(-exp * 0.08, 0, 0.34)} pointerEvents="none" />}
      {cam && keyLight.total > 0.4 && keyLight.tempK < 4000 && (
        <rect width={W} height={H} fill="#ff9a3c" opacity="0.07" pointerEvents="none" />)}
      {cam && keyLight.total > 0.4 && keyLight.tempK > 6600 && (
        <rect width={W} height={H} fill="#7ab2ff" opacity="0.06" pointerEvents="none" />)}
      {cam && keyLight.tint && keyLight.total > 0.25 && (
        <rect width={W} height={H} fill={keyLight.tint}
          opacity={clampN(keyLight.tintShare * 0.16, 0.02, 0.16)} pointerEvents="none" />)}
      {scene.houseLights && <rect width={W} height={H} fill="#fff3d6" opacity={ambient01(scene) * 0.16} pointerEvents="none" />}
      {/* cinematic look grade */}
      {cam && cineLook && <rect width={W} height={H} fill={cineLook.tint}
        opacity={cineLook.tintOpacity} pointerEvents="none" />}
      {/* atmosphere: fog / haze, rain, dust — driven by the Studio tab */}
      {cam && (scene.fog ?? 0) > 2 && (<g pointerEvents="none">
        <rect width={W} height={H} fill={night ? "#aebfd8" : "#f2ead8"}
          opacity={(scene.fog ?? 0) / 100 * 0.34} />
        <ellipse cx={W / 2} cy={H * 0.62} rx={W * 0.62} ry={H * 0.3}
          fill={night ? "#c4d2e8" : "#fff6e2"} opacity={(scene.fog ?? 0) / 100 * 0.3} />
      </g>)}
      {cam && (scene.rain ?? 0) > 2 && (
        <g pointerEvents="none" stroke="#d6e6ff" strokeLinecap="round"
          opacity={0.25 + (scene.rain ?? 0) / 100 * 0.55}>
          {Array.from({ length: Math.round((scene.rain ?? 0) * 1.1) }, (_, i) => {
            const x = (i * 67) % (W + 40) - 20, y = (i * 43) % H;
            return <line key={i} x1={x} y1={y} x2={x - 5} y2={y + 15 + (i % 4) * 4} strokeWidth={i % 5 === 0 ? 1.8 : 1.1} />;
          })}
        </g>)}
      {cam && (scene.dust ?? 0) > 2 && (
        <g pointerEvents="none" fill="#ffe9b8" opacity={0.2 + (scene.dust ?? 0) / 100 * 0.5}>
          {Array.from({ length: Math.round((scene.dust ?? 0) * 0.9) }, (_, i) => (
            <circle key={i} cx={(i * 89) % W} cy={(i * 53) % H} r={i % 6 === 0 ? 2.2 : 1.2} />
          ))}
        </g>)}
      {grainOpacity > 0 && (
        <rect width={W} height={H} filter={`url(#vf-grain-${uid})`}
          opacity={grainOpacity} pointerEvents="none" />
      )}
      {!cam && (
        <g>
          <circle cx={W / 2} cy={H / 2 - 26} r="30" fill="none" stroke="#fff7e8" strokeOpacity="0.8" strokeWidth="2.5" />
          <path d={`M ${W / 2 + 8} ${H / 2 - 52} L ${W / 2 - 6} ${H / 2 - 28} M ${W / 2 + 27} ${H / 2 - 38} L ${W / 2 + 2} ${H / 2 - 25}
            M ${W / 2 + 22} ${H / 2 - 8} L ${W / 2} ${H / 2 - 22} M ${W / 2 - 8} ${H / 2} L ${W / 2 + 6} ${H / 2 - 24}
            M ${W / 2 - 27} ${H / 2 - 14} L ${W / 2 - 2} ${H / 2 - 27} M ${W / 2 - 22} ${H / 2 - 44} L ${W / 2} ${H / 2 - 30}`}
            stroke="#fff7e8" strokeOpacity="0.8" strokeWidth="2.5" strokeLinecap="round" />
          <text x={W / 2} y={H / 2 + 34} textAnchor="middle" fill="#fff7e8" fontSize="16" fontWeight="600"
            style={{ paintOrder: "stroke", stroke: "#0009", strokeWidth: 4 }}>
            Add a camera to see its frame.</text>
        </g>
      )}
      {cam && !focus && (
        <text x={W / 2} y={H - 66} textAnchor="middle" fill="#fff7e8" fontSize="14.5" fontWeight="600"
          style={{ paintOrder: "stroke", stroke: "#0009", strokeWidth: 4 }}>
          No cast in frame — aim the camera at the action.</text>
      )}
      {guides && cam && (
        <g data-export-hide="1" stroke="#ffffff" strokeOpacity="0.32" strokeDasharray="4 6" strokeWidth="1">
          <line x1={W / 3} y1="0" x2={W / 3} y2={H} /><line x1={(2 * W) / 3} y1="0" x2={(2 * W) / 3} y2={H} />
          <line x1="0" y1={H / 3} x2={W} y2={H / 3} /><line x1="0" y1={(2 * H) / 3} x2={W} y2={(2 * H) / 3} />
        </g>
      )}
      {/* aspect-ratio frame guides — letterbox / pillarbox for cinema formats */}
      {cam && scene.aspect && scene.aspect !== "16:9" && (() => {
        const ar = aspectValue(scene.aspect);
        const barH = Math.max(0, (H - W / ar) / 2);
        const barW = Math.max(0, (W - H * ar) / 2);
        return (
          <g pointerEvents="none">
            {barH > 1 && (<>
              <rect width={W} height={barH} fill="#060504" opacity="0.94" />
              <rect y={H - barH} width={W} height={barH} fill="#060504" opacity="0.94" />
              <line x1="0" y1={barH} x2={W} y2={barH} stroke="#f5b95e" strokeOpacity="0.65" strokeWidth="1.4" />
              <line x1="0" y1={H - barH} x2={W} y2={H - barH} stroke="#f5b95e" strokeOpacity="0.65" strokeWidth="1.4" />
            </>)}
            {barW > 1 && (<>
              <rect width={barW} height={H} fill="#060504" opacity="0.94" />
              <rect x={W - barW} width={barW} height={H} fill="#060504" opacity="0.94" />
              <line x1={barW} y1="0" x2={barW} y2={H} stroke="#f5b95e" strokeOpacity="0.65" strokeWidth="1.4" />
              <line x1={W - barW} y1="0" x2={W - barW} y2={H} stroke="#f5b95e" strokeOpacity="0.65" strokeWidth="1.4" />
            </>)}
            <text x={W - 14} y={barH > 22 ? barH - 9 : 24} textAnchor="end" fontSize="13" fontWeight="700"
              fill="#f5b95e" fontFamily="var(--font-mono)">{scene.aspect}</text>
          </g>
        );
      })()}
      <rect width={W} height={H} fill={`url(#vf-vig-${uid})`} pointerEvents="none" />
      {cam && (
        <g pointerEvents="none" data-export-hide="1">
          <rect width={W} height={54} fill={`url(#vf-hud-${uid})`} />
          <rect y={H - 54} width={W} height={54} fill={`url(#vf-hud-${uid})`}
            transform={`rotate(180 ${W / 2} ${H - 27})`} />
          <g fill="none" stroke="#fff7e8" strokeOpacity="0.9" strokeWidth="2.4" strokeLinecap="round">
            <path d={corner(16, 16, 1, 1)} /><path d={corner(W - 16, 16, -1, 1)} />
            <path d={corner(16, H - 16, 1, -1)} /><path d={corner(W - 16, H - 16, -1, -1)} />
          </g>
          {/* AF box locked on the subject's face */}
          <g fill="none" stroke="#eec27a" strokeOpacity="0.95" strokeWidth="2" strokeLinecap="round">
            <path d={`M ${afX - 30} ${afY - 20} v-11 h11 M ${afX + 30} ${afY - 20} v-11 h-11
              M ${afX - 30} ${afY + 20} v11 h11 M ${afX + 30} ${afY + 20} v11 h-11`} />
          </g>
          <circle cx={afX} cy={afY} r="2.2" fill="#eec27a" />
          {focus && (
            <text x={afX} y={afY + 46} textAnchor="middle" fontSize="12.5" fontWeight="600"
              fill="#eec27a" fontFamily="var(--font-mono)"
              style={{ paintOrder: "stroke", stroke: "#000a", strokeWidth: 3 }}>
              {ftToM(focus.depth).toFixed(1)} m</text>
          )}
          <g fontFamily="var(--font-mono)" fill="#fff7e8"
            style={{ paintOrder: "stroke", stroke: "#000a", strokeWidth: 3 }}>
            <circle className="ss-rec" cx="38" cy="35" r="8.5" fill="#ff3b30" stroke="none" />
            <text x="56" y="42" fontSize="21" fontWeight="700" letterSpacing="1.5">REC</text>
            <text x={W - 30} y="42" textAnchor="end" fontSize="18" fontWeight="600">
              {cam.focal}mm · f/{cam.aperture} · ISO {cam.iso} · 1/{cam.shutter}</text>
            <text x="30" y={H - 32} fontSize="16.5" fontWeight="600">
              {bodyById(cam.bodyId).name} + {lensById(cam.lensId).short}</text>
            <text x="30" y={H - 11} fontSize="13.5" opacity="0.9">
              {subjectInfo ? `${subjectInfo} · ` : ""}{angleName(camH, pitchDeg, cam)}
              {` · ${camH.toFixed(1)} ft · ${tc}`}</text>
          </g>
          <g>
            <rect x={W - 30 - (expText.length * 8.6 + 42)} y={H - 52}
              width={expText.length * 8.6 + 42} height={34} rx={17} fill="#14100a" opacity="0.72" />
            <circle cx={W - 30 - (expText.length * 8.6 + 42) + 18} cy={H - 35} r="5.5" fill={expTone} />
            <text x={W - 46} y={H - 29} textAnchor="end" fontSize="14.5" fontWeight="600"
              fill="#fff7e8" fontFamily="var(--font-mono)">{expText}</text>
          </g>
        </g>
      )}
    </svg>
  );
}


/* ---------------- plan item shapes ---------------- */
function ItemShape({ it, selected, showCones, dimmed = false }:
  { it: Item; selected: boolean; showCones: boolean; dimmed?: boolean }) {
  const ink = "#38312a";
  const hw = Math.max(it.w, 1.8) / 2, hh = Math.max(it.h, 1.8) / 2;
  return (
    <g transform={`translate(${it.x} ${it.y}) rotate(${it.rot})`}>
      {/* generous invisible touch target so small gear is tappable on a phone */}
      <rect x={-Math.max(it.w, 3.4) / 2} y={-Math.max(it.h, 3.4) / 2}
        width={Math.max(it.w, 3.4)} height={Math.max(it.h, 3.4)} fill="transparent" />
      {showCones && it.kind === "camera" && (() => {
        const len = coneLen(it.focal, camCrop(it)), half = fovDeg(it) / 2 * D2R;
        const ex = Math.sin(half) * len, ey = -Math.cos(half) * len;
        return (
          <g pointerEvents="none">
            <path d={`M 0 0 L ${-ex} ${ey} Q 0 ${-len * 1.05} ${ex} ${ey} Z`}
              fill="url(#cone-cam)" opacity={selected ? 1 : 0.72} />
            <line x1="0" y1="0" x2={-ex} y2={ey} stroke="#2563eb" strokeOpacity="0.5" strokeWidth="0.07" />
            <line x1="0" y1="0" x2={ex} y2={ey} stroke="#2563eb" strokeOpacity="0.5" strokeWidth="0.07" />
            <path d={`M ${-ex} ${ey} Q 0 ${-len * 1.05} ${ex} ${ey}`} fill="none"
              stroke="#2563eb" strokeOpacity="0.35" strokeWidth="0.07" strokeDasharray="0.5 0.4" />
          </g>
        );
      })()}
      {showCones && it.kind === "light" && (() => {
        const gel = gelById(it.gel);
        const eff01 = dimmed ? 0 : lightPower01(it);
        const half = Math.min(80, lightBeamDeg(it) / 2) * D2R;
        const len = 7 + Math.min(9, Math.sqrt(lightLux1m(it)) / 22) * (0.35 + eff01 * 0.77);
        const ex = Math.sin(half) * len, ey = -Math.cos(half) * len;
        return (
        <g pointerEvents="none" opacity={eff01 <= 0 ? 0.07 : 0.3 + eff01 * 0.7}>
          <path d={`M 0 0 L ${-ex} ${ey} Q 0 ${-len * 1.06} ${ex} ${ey} Z`}
            fill={gel ? gel.color : tempCone(effTempK(it))}
            opacity={gel ? (gel.creative ? 0.34 : 0.22) : 1} />
          <circle r={1.6 + eff01 * 2.2}
            fill={gel ? gel.color : effTempK(it) > 6200 ? "url(#glow-cool)" : "url(#glow-warm)"}
            opacity={eff01 <= 0 ? 0.05 : gel ? 0.3 : 0.2 + eff01 * 0.55} />
          <line x1="0" y1="0" x2={-ex} y2={ey} stroke={gel ? gel.color : "#d97706"} strokeOpacity="0.45" strokeWidth="0.06" />
          <line x1="0" y1="0" x2={ex} y2={ey} stroke={gel ? gel.color : "#d97706"} strokeOpacity="0.45" strokeWidth="0.06" />
        </g>
        );
      })()}
      {/* soft ground shadow */}
      {it.kind !== "road" && it.kind !== "wall" && it.kind !== "backdrop" && (
        <ellipse cx="0.22" cy={it.h / 2 + 0.18} rx={Math.max(it.w, 1.6) / 2} ry={Math.max(0.34, it.h / 5)}
          fill="#4a3714" opacity="0.16" pointerEvents="none" />
      )}
      {it.kind === "road" && (
        <g>
          <rect x={-it.w / 2} y={-it.h / 2} width={it.w} height={it.h} rx="0.3"
            fill={it.label === "Sidewalk" ? "#d8cfba" : "#43464c"} stroke={it.label === "Sidewalk" ? "#b8ab8d" : "#2e3036"} strokeWidth="0.1" />
          {it.label === "Sidewalk" && Array.from({ length: Math.floor(it.h / 4) }, (_, i) => (
            <line key={i} x1={-it.w / 2} y1={-it.h / 2 + (i + 1) * 4} x2={it.w / 2} y2={-it.h / 2 + (i + 1) * 4}
              stroke="#b8ab8d" strokeWidth="0.09" />
          ))}
          {it.label === "Road" && <>
            <line x1="0" y1={-it.h / 2} x2="0" y2={it.h / 2} stroke="#f2c94c" strokeWidth="0.3" strokeDasharray="2.4 1.7" />
            <line x1={-it.w / 2 + 0.55} y1={-it.h / 2} x2={-it.w / 2 + 0.55} y2={it.h / 2} stroke="#f5f1e6" strokeWidth="0.22" />
            <line x1={it.w / 2 - 0.55} y1={-it.h / 2} x2={it.w / 2 - 0.55} y2={it.h / 2} stroke="#f5f1e6" strokeWidth="0.22" />
          </>}
        </g>
      )}
      {it.kind === "wall" && (
        <g>
          <rect x={-it.w / 2} y={-0.34} width={it.w} height={0.68} rx="0.16" fill="#3a342c" />
          <rect x={-it.w / 2 + 0.12} y={-0.16} width={it.w - 0.24} height={0.32} rx="0.1" fill="#5a5142" />
        </g>
      )}
      {(it.kind === "set" || it.kind === "grip" || it.kind === "prop") && (() => {
        const L = it.label;
        const base = L.includes("Tree") || L.includes("Plant") ? "#93a97e"
          : L === "Stage" ? "#a98a64" : L.includes("Sofa") || L.includes("Armchair") ? "#a08a6e"
          : L.includes("Table") || L.includes("Desk") || L.includes("Counter") || L.includes("Bed") ? "#c2a173"
          : L.includes("Bookshelf") ? "#8a6a48" : L.includes("Car") ? "#9c4a40"
          : L === "Rug" ? "#c09a72" : L === "Chair" ? "#9a7d5c" : L.includes("Counter") ? "#b0a696"
          : it.kind === "grip" ? "#8d929c" : it.kind === "prop" ? "#c9b8dd" : "#b3a88f";
        return (
          <g>
            <rect x={-it.w / 2} y={-it.h / 2} width={it.w} height={it.h} rx={Math.min(0.55, it.w / 4)}
              fill={base} stroke={ink} strokeOpacity="0.55" strokeWidth="0.1" />
            <rect x={-it.w / 2 + 0.14} y={-it.h / 2 + 0.14} width={Math.max(0.2, it.w - 0.28)} height={Math.max(0.2, it.h - 0.28)}
              rx={Math.min(0.42, it.w / 5)} fill="none" stroke="#fffaf0" strokeOpacity="0.35" strokeWidth="0.09" />
            {(L === "Sofa" || L === "Armchair") && <>
              <rect x={-it.w / 2 + 0.35} y={-it.h / 2 + 0.3} width={it.w - 0.7} height={0.85} rx="0.3" fill="#7d6a52" />
              {L === "Sofa" && <line x1="0" y1={-it.h / 2 + 0.35} x2="0" y2={it.h / 2 - 0.35} stroke="#7d6a52" strokeWidth="0.12" />}
              <rect x={-it.w / 2 + 0.18} y={-it.h / 2 + 0.18} width={0.62} height={it.h - 0.36} rx="0.26" fill="#8a765c" />
              <rect x={it.w / 2 - 0.8} y={-it.h / 2 + 0.18} width={0.62} height={it.h - 0.36} rx="0.26" fill="#8a765c" />
            </>}
            {(L === "Table" || L === "Desk") && <>
              <rect x={-it.w / 2 + 0.45} y={-it.h / 2 + 0.4} width={it.w - 0.9} height={it.h - 0.8} rx="0.3" fill="#a8825a" />
              <circle cx="0" cy="0" r={Math.min(it.w, it.h) / 5} fill="none" stroke="#8a6a44" strokeWidth="0.1" />
            </>}
            {L === "Bookshelf" && Array.from({ length: Math.max(3, Math.floor(it.w / 0.9)) }, (_, i) => (
              <rect key={i} x={-it.w / 2 + 0.3 + i * 0.85} y={-it.h / 2 + 0.22} width={0.58} height={it.h - 0.44} rx="0.08"
                fill={["#b3543f", "#3f6b8a", "#c9a24b", "#5d7d4f", "#7a4a6b"][i % 5]} opacity="0.9" />
            ))}
            {L === "Bed" && <>
              <rect x={-it.w / 2 + 0.4} y={-it.h / 2 + 0.4} width={it.w - 0.8} height={1.5} rx="0.4" fill="#f2ead8" />
              <rect x={-it.w / 2 + 0.4} y={-it.h / 2 + 2.1} width={it.w - 0.8} height={it.h - 2.6} rx="0.4" fill="#7a8aa0" />
            </>}
            {L === "Car" && <>
              <rect x={-it.w / 2 + 0.65} y={-it.h / 4.4} width={it.w - 1.3} height={it.h / 2.3} rx="0.9" fill="#6e332c" />
              <rect x={-it.w / 2 + 0.9} y={-it.h / 2 + 1.7} width={it.w - 1.8} height={1.5} rx="0.45" fill="#b8d2e2" />
              <rect x={-it.w / 2 + 0.9} y={it.h / 2 - 2.6} width={it.w - 1.8} height={1.1} rx="0.4" fill="#9fc0d4" />
              {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) => (
                <rect key={i} x={sx * it.w / 2 - 0.28} y={sy * it.h / 3.1 - 0.75} width={0.56} height={1.5} rx="0.24" fill="#22242a" />
              ))}
            </>}
            {L === "Window" && <>
              <rect x={-it.w / 2 + 0.2} y={-0.2} width={it.w - 0.4} height={0.4} rx="0.12" fill="#bfe0f2" />
              {[-0.25, 0, 0.25].map((f) => (
                <line key={f} x1={it.w * f} y1={-it.h / 2} x2={it.w * f} y2={it.h / 2} stroke={ink} strokeOpacity="0.6" strokeWidth="0.12" />
              ))}
            </>}
            {L === "Door" && <>
              <rect x={-it.w / 2} y={-0.16} width={it.w} height={0.32} rx="0.1" fill="#6d5638" />
              <path d={`M ${-it.w / 2} 0 A ${it.w} ${it.w} 0 0 1 ${it.w / 2} ${-it.w}`} fill="none"
                stroke={ink} strokeOpacity="0.55" strokeWidth="0.1" strokeDasharray="0.45 0.32" />
            </>}
            {(L.includes("Dolly") || L.includes("Slider")) && <>
              <line x1={-0.8} y1={-it.h / 2 + 0.3} x2={-0.8} y2={it.h / 2 - 0.3} stroke="#33383f" strokeWidth="0.18" />
              <line x1={0.8} y1={-it.h / 2 + 0.3} x2={0.8} y2={it.h / 2 - 0.3} stroke="#33383f" strokeWidth="0.18" />
              {Array.from({ length: Math.max(2, Math.floor(it.h / 2)) }, (_, i) => (
                <line key={i} x1={-1.05} y1={-it.h / 2 + 1 + i * 2} x2={1.05} y2={-it.h / 2 + 1 + i * 2} stroke="#5a5142" strokeWidth="0.22" />
              ))}
              <rect x={-1.05} y={-0.85} width={2.1} height={1.7} rx="0.3" fill="#3c4046" />
            </>}
            {L.includes("Tripod") && <>
              <line x1="0" y1="0" x2={-it.w / 2 + 0.2} y2={it.h / 2 - 0.2} stroke="#33383f" strokeWidth="0.2" strokeLinecap="round" />
              <line x1="0" y1="0" x2={it.w / 2 - 0.2} y2={it.h / 2 - 0.2} stroke="#33383f" strokeWidth="0.2" strokeLinecap="round" />
              <line x1="0" y1="0" x2="0" y2={-it.h / 2 + 0.2} stroke="#33383f" strokeWidth="0.2" strokeLinecap="round" />
              <circle r="0.42" fill="#23262b" />
            </>}
            {L === "Stage" && Array.from({ length: Math.floor(it.w / 3) }, (_, i) => (
              <line key={i} x1={-it.w / 2 + (i + 1) * 3} y1={-it.h / 2 + 0.3} x2={-it.w / 2 + (i + 1) * 3} y2={it.h / 2 - 0.3}
                stroke="#8a6f4c" strokeWidth="0.12" />
            ))}
            {(L.includes("Tree") || L.includes("Plant")) && <>
              <circle cx={-it.w / 5} cy={-it.h / 6} r={it.w / 3.4} fill="#5d7d4f" />
              <circle cx={it.w / 5} cy={it.h / 7} r={it.w / 3.8} fill="#4c683a" />
              <circle cx={it.w / 8} cy={-it.h / 4} r={it.w / 5} fill="#75945a" />
              <circle r={it.w / 9} fill="#6d4f2e" />
            </>}
            {L === "Chair" && <>
              <rect x={-it.w / 2 + 0.22} y={-it.h / 2 + 0.12} width={it.w - 0.44} height={0.55} rx="0.22" fill="#6d5638" />
              <rect x={-it.w / 2 + 0.34} y={-it.h / 2 + 0.78} width={it.w - 0.68} height={it.h - 1.05} rx="0.3" fill="#c2a173" />
              <rect x={-it.w / 2 + 0.5} y={-it.h / 2 + 0.94} width={it.w - 1} height={it.h - 1.37} rx="0.24" fill="none" stroke="#8a6a44" strokeWidth="0.09" />
            </>}
            {L === "Desk" && <>
              <rect x={-1.15} y={-it.h / 2 + 0.28} width={2.3} height={0.34} rx="0.1" fill="#23262b" />
              <rect x={-1.02} y={-it.h / 2 + 0.34} width={2.04} height={0.22} rx="0.06" fill="#7fb2d9" />
              <rect x={-0.95} y={0.12} width={1.9} height={0.62} rx="0.12" fill="#e8e2d2" stroke="#b8ab8d" strokeWidth="0.07" />
              {[0, 1, 2].map((r) => <line key={r} x1="-0.8" y1={0.28 + r * 0.17} x2="0.8" y2={0.28 + r * 0.17} stroke="#c9bda0" strokeWidth="0.06" />)}
              <circle cx="1.55" cy="0.42" r="0.3" fill="#f2ead8" stroke="#b8ab8d" strokeWidth="0.07" />
              <circle cx="1.55" cy="0.42" r="0.19" fill="#6d4f2e" />
            </>}
            {L.includes("Counter") && <>
              <rect x={-it.w / 2 + 0.5} y={-it.h / 2 + 0.35} width={2.6} height={it.h - 0.7} rx="0.3" fill="#8f96a0" />
              <rect x={-it.w / 2 + 0.72} y={-it.h / 2 + 0.55} width={2.16} height={it.h - 1.1} rx="0.24" fill="#c3c9d1" />
              {[0, 1].map((r) => [0, 1].map((c) => (
                <circle key={`${r}${c}`} cx={1.4 + c * 1.5} cy={-0.48 + r * 0.96} r={0.4 - r * 0.07} fill="#2c2f34" stroke="#5a5e64" strokeWidth="0.08" />
              )))}
              <rect x={it.w / 2 - 1.5} y={-it.h / 2 + 0.35} width={1} height={it.h - 0.7} rx="0.2" fill="#d8cfba" />
            </>}
            {L === "Rug" && <>
              <rect x={-it.w / 2 + 0.45} y={-it.h / 2 + 0.45} width={it.w - 0.9} height={it.h - 0.9} rx="0.35"
                fill="none" stroke="#8a5f43" strokeWidth="0.16" />
              <rect x={-it.w / 2 + 0.95} y={-it.h / 2 + 0.95} width={it.w - 1.9} height={it.h - 1.9} rx="0.3"
                fill="#cfa87e" stroke="#a87a52" strokeWidth="0.1" strokeDasharray="0.55 0.35" />
              <polygon points={`0,${-it.h / 4.6} ${it.w / 5.2},0 0,${it.h / 4.6} ${-it.w / 5.2},0`}
                fill="none" stroke="#8a5f43" strokeWidth="0.13" />
              {[-1, 1].map((sx) => Array.from({ length: 7 }, (_, i) => (
                <line key={`${sx}-${i}`} x1={sx * it.w / 2} y1={-it.h / 2 + 0.4 + i * (it.h - 0.8) / 6}
                  x2={sx * (it.w / 2 + 0.42)} y2={-it.h / 2 + 0.4 + i * (it.h - 0.8) / 6}
                  stroke="#a87a52" strokeWidth="0.09" />
              )))}
            </>}
            {L === "Armchair" && <rect x={-it.w / 2 + 0.95} y={-it.h / 2 + 1.05} width={it.w - 1.9} height={it.h - 1.5}
              rx="0.4" fill="#b39a78" stroke="#8a765c" strokeWidth="0.09" />}
            {L === "Bed" && <>
              <rect x={-it.w / 2 + 0.62} y={-it.h / 2 + 0.62} width={it.w / 2 - 0.85} height={1.05} rx="0.35" fill="#fffaf0" stroke="#d5c8a9" strokeWidth="0.08" />
              <rect x={0.23} y={-it.h / 2 + 0.62} width={it.w / 2 - 0.85} height={1.05} rx="0.35" fill="#fffaf0" stroke="#d5c8a9" strokeWidth="0.08" />
              <rect x={-it.w / 2 + 0.4} y={it.h / 2 - 1.15} width={it.w - 0.8} height={0.55} rx="0.24" fill="#5d718c" />
            </>}
            {L.includes("TV") && <rect x={-it.w / 2 + 0.25} y={-0.18} width={it.w - 0.5} height={0.36} rx="0.1" fill="#7fb2d9" />}
          </g>
        );
      })()}
      {it.kind === "cast" && (() => {
        const look = it.label === "Dog" || it.label.includes("Crowd") ? null : personLook(it);
        const skin = look?.skin ?? "#eec39b", hair = look?.hair ?? "#33241a";
        const outfit = look?.outfit ?? it.color;
        const head = (cx: number, cy: number) => (
          <g>
            <circle cx={cx} cy={cy} r={it.w / 3.3} fill={skin} stroke="#8a6a4a" strokeWidth="0.08" />
            <path d={`M ${cx - it.w / 3.3} ${cy - 0.02} A ${it.w / 3.3} ${it.w / 3.3} 0 0 1 ${cx + it.w / 3.3} ${cy - 0.02}
              Q ${cx} ${cy - 0.34} ${cx - it.w / 3.3} ${cy - 0.02} Z`} fill={hair} />
          </g>
        );
        if (it.pose === "reclining") return (
          <g>
            {/* lying body: long footprint along the facing axis, head at front */}
            <ellipse cx="0" cy="0.55" rx={it.w / 2.6} ry={2.55} fill={outfit} stroke="#7a241d" strokeWidth="0.1" />
            <ellipse cx="0" cy="0.9" rx={it.w / 3.6} ry={1.7} fill="#000" opacity="0.12" />
            {head(0, -1.85)}
            <circle cx={-0.42} cy={2.95} r="0.2" fill="#2a211a" />
            <circle cx={0.42} cy={2.95} r="0.2" fill="#2a211a" />
          </g>
        );
        return (
          <g>
            <polygon points={`0,${-it.h / 2 - 0.95} -0.36,${-it.h / 2 - 0.12} 0.36,${-it.h / 2 - 0.12}`} fill={it.color} />
            {it.pose === "seated" && (
              <path d={`M ${-it.w / 2 - 0.25} ${it.h / 2 + 0.15} Q 0 ${it.h / 2 + 0.75} ${it.w / 2 + 0.25} ${it.h / 2 + 0.15}`}
                fill="none" stroke="#6d5638" strokeWidth="0.34" strokeLinecap="round" />)}
            {it.pose === "dancing" && (<>
              <line x1={it.w / 2.4} y1="0.1" x2={it.w / 2 + 0.95} y2="-0.95" stroke={outfit} strokeWidth="0.34" strokeLinecap="round" />
              <line x1={-it.w / 2.4} y1="0.1" x2={-it.w / 2 - 0.85} y2="0.75" stroke={outfit} strokeWidth="0.34" strokeLinecap="round" />
              <circle cx={it.w / 2 + 1.05} cy="-1.05" r="0.2" fill={skin} />
              <circle cx={-it.w / 2 - 0.95} cy="0.85" r="0.2" fill={skin} />
            </>)}
            {it.pose === "pair" && (<>
              <line x1={it.w / 2.4} y1="0.15" x2={it.w / 2 + 1.15} y2="0.35" stroke={outfit} strokeWidth="0.34" strokeLinecap="round" />
              <circle cx={it.w / 2 + 1.28} cy="0.38" r="0.21" fill={skin} />
            </>)}
            {it.pose === "walking" && (<>
              <ellipse cx="-0.38" cy={it.h / 2 + 0.85} rx="0.2" ry="0.42" fill="#2a211a" opacity="0.75" />
              <ellipse cx="0.38" cy={it.h / 2 + 1.55} rx="0.2" ry="0.42" fill="#2a211a" opacity="0.45" />
            </>)}
            <ellipse cx="0" cy="0.28" rx={it.w / 2} ry={it.h / 2.55} fill={outfit} stroke="#7a241d" strokeWidth="0.1" />
            <ellipse cx="0" cy="0.28" rx={it.w / 2.7} ry={it.h / 3.6} fill="#000" opacity="0.14" />
            {head(0, -0.18)}
            <circle cx="0" cy="-0.18" r={it.w / 3.3 + 0.16} fill="none" stroke="#fffaf0" strokeOpacity="0.65" strokeWidth="0.09" />
          </g>
        );
      })()}
      {it.kind === "camera" && (
        <g>
          <line x1="0" y1={it.h / 3} x2={-it.w / 2 - 0.55} y2={it.h / 2 + 1.05} stroke="#33383f" strokeWidth="0.19" strokeLinecap="round" />
          <line x1="0" y1={it.h / 3} x2={it.w / 2 + 0.55} y2={it.h / 2 + 1.05} stroke="#33383f" strokeWidth="0.19" strokeLinecap="round" />
          <line x1="0" y1={it.h / 3} x2="0" y2={it.h / 2 + 1.25} stroke="#454b54" strokeWidth="0.17" strokeLinecap="round" />
          <polygon points={`0,${-it.h / 2 - 1.05} ${-it.w / 2.7},${-it.h / 4.2} ${it.w / 2.7},${-it.h / 4.2}`}
            fill="#2b3542" stroke="#2563eb" strokeWidth="0.1" strokeLinejoin="round" />
          <circle cx="0" cy={-it.h / 2 - 0.42} r="0.3" fill="#0e1a2c" stroke="#7cc4ff" strokeWidth="0.09" />
          <circle cx="-0.1" cy={-it.h / 2 - 0.52} r="0.1" fill="#bfe0ff" />
          <rect x={-it.w / 2} y={-it.h / 4.2} width={it.w} height={it.h * 0.74} rx="0.34"
            fill="#20242c" stroke="#3d4654" strokeWidth="0.1" />
          <rect x={-it.w / 2 + 0.16} y={-it.h / 4.2 + 0.16} width={it.w - 0.32} height={0.34} rx="0.14" fill="#313a47" />
          <circle cx="0" cy={it.h / 7} r={it.w / 4.6} fill="#10151d" stroke="#5b8fd6" strokeWidth="0.1" />
          <circle cx="0" cy={it.h / 7} r={it.w / 8.5} fill="#1d3a5f" />
          <circle cx={it.w / 2 - 0.32} cy={-it.h / 4.2 + 0.34} r="0.17" fill="#ff3b30" />
          <rect x={-it.w / 3} y={it.h / 2 - 0.12} width={it.w * 0.66} height={0.44} rx="0.14" fill="#39424e" />
        </g>
      )}
      {it.kind === "light" && (
        <g>
          <polygon points={`0,${-it.h / 2 - 0.95} -0.34,${-it.h / 2 - 0.1} 0.34,${-it.h / 2 - 0.1}`} fill="#d97706" />
          <rect x={-it.w / 2} y={-it.h / 2} width={it.w} height={it.h} rx="0.26"
            fill="#2b2620" stroke="#8a5a14" strokeWidth="0.11" />
          <rect x={-it.w / 2 + 0.24} y={-it.h / 2 + 0.2} width={it.w - 0.48} height={Math.max(0.22, it.h - 0.4)} rx="0.16"
            fill={gelById(it.gel)?.color ?? tempColor(effTempK(it))}
            opacity={dimmed || it.lightOff ? 0.14 : 0.35 + lightPower01(it) * 0.6} />
          <line x1={-it.w / 2 + 0.24} y1="0" x2={it.w / 2 - 0.24} y2="0" stroke="#b45309" strokeOpacity="0.45" strokeWidth="0.08" />
          <circle cx={it.w / 2 - 0.3} cy={it.h / 2 - 0.02} r="0.16" fill="#ff5a4e" />
          <line x1="0" y1={it.h / 2} x2={-0.55} y2={it.h / 2 + 0.85} stroke="#4a4238" strokeWidth="0.16" strokeLinecap="round" />
          <line x1="0" y1={it.h / 2} x2={0.55} y2={it.h / 2 + 0.85} stroke="#4a4238" strokeWidth="0.16" strokeLinecap="round" />
          <line x1="0" y1={it.h / 2} x2="0" y2={it.h / 2 + 0.95} stroke="#5a5142" strokeWidth="0.14" strokeLinecap="round" />
          {it.label.includes("Softbox") && <>
            <polygon points={`${-it.w / 2},${-it.h / 2} ${it.w / 2},${-it.h / 2} ${it.w / 2 - 0.55},${-it.h / 2 - 0.62} ${-it.w / 2 + 0.55},${-it.h / 2 - 0.62}`}
              fill="#3a342c" opacity="0.92" />
            {[-0.3, 0, 0.3].map((f) => <line key={f} x1={it.w * f} y1={-it.h / 2 + 0.18} x2={it.w * f} y2={it.h / 2 - 0.18} stroke="#b45309" strokeOpacity="0.35" strokeWidth="0.07" />)}
          </>}
          {it.label.includes("Ring") && <circle cx="0" cy="-0.15" r={it.w / 2.5} fill="none"
            stroke={gelById(it.gel)?.color ?? tempColor(effTempK(it))} strokeWidth="0.34" opacity={dimmed || it.lightOff ? 0.2 : 0.45 + lightPower01(it) * 0.5} />}
          {it.label.includes("Tube") && <rect x={-it.w / 2 + 0.3} y="-0.17" width={it.w - 0.6} height="0.34" rx="0.17"
            fill={gelById(it.gel)?.color ?? "#fff7e8"} opacity={dimmed || it.lightOff ? 0.25 : 0.5 + lightPower01(it) * 0.45} />}
          {(it.label.includes("Fresnel") || it.label.includes("Spot") || it.label.includes("HMI")) && <>
            <polygon points={`${-it.w / 2},${-it.h / 2} ${-it.w / 2 - 0.55},${-it.h / 2 - 0.75} ${-it.w / 4},${-it.h / 2 - 0.4}`} fill="#241f1a" />
            <polygon points={`${it.w / 2},${-it.h / 2} ${it.w / 2 + 0.55},${-it.h / 2 - 0.75} ${it.w / 4},${-it.h / 2 - 0.4}`} fill="#241f1a" />
            <circle cx="0" cy="0" r={Math.min(it.w, it.h) / 3.1} fill={gelById(it.gel)?.color ?? tempColor(effTempK(it))} opacity={dimmed || it.lightOff ? 0.18 : 0.4 + lightPower01(it) * 0.55} />
          </>}
          {it.label.includes("Practical") && <>
            <circle r={it.w / 2.6} fill="#f2d8a0" stroke="#b45309" strokeOpacity="0.5" strokeWidth="0.09" />
            <circle r={it.w / 5.2} fill="#fff3cf" />
          </>}
          {it.label.includes("Bounce") && [-0.32, -0.11, 0.11, 0.32].map((f) => (
            <line key={f} x1={it.w * f - 0.3} y1={it.h / 2 - 0.08} x2={it.w * f + 0.3} y2={-it.h / 2 + 0.08}
              stroke="#d5c8a9" strokeWidth="0.12" />))}
        </g>
      )}
      {it.kind === "light" && (it.solo || it.lightOff || dimmed || it.gel) && (() => {
        const parts = [
          it.lightOff ? "OFF" : dimmed ? "MUTED BY SOLO" : it.solo ? "SOLO" : null,
          gelById(it.gel)?.short ?? null,
        ].filter(Boolean).join(" · ");
        const w = Math.max(2.2, parts.length * 0.52 + 0.7);
        return (
          <g pointerEvents="none" transform={`rotate(${-it.rot} 0 ${it.h / 2 + 1.71})`}>
            <rect x={-w / 2} y={it.h / 2 + 1.12} width={w} height={1.18} rx="0.18"
              fill={it.solo && !it.lightOff ? "#96450a" : "#2c2618"} opacity="0.92" />
            <text x="0" y={it.h / 2 + 1.94} textAnchor="middle" fontSize="0.82" fontWeight="700"
              fill="#fff7e8" fontFamily="var(--font-mono)">{parts}</text>
          </g>
        );
      })()}
      {it.kind === "backdrop" && (
        <g>
          <rect x={-it.w / 2} y={-it.h / 2} width={it.w} height={it.h} rx="0.28"
            fill={it.label.includes("Green") ? "#2e9e4f" : it.label.includes("Neon") ? "#2a2138"
              : it.label.includes("Acoustic") ? "#5a4a6b" : it.label.includes("Curtain") ? "#7a3b47" : "#d9cdb2"}
            stroke={ink} strokeOpacity="0.5" strokeWidth="0.1" />
          {Array.from({ length: Math.max(2, Math.floor(it.w / 1.5)) }, (_, i) => (
            <line key={i} x1={-it.w / 2 + (i + 1) * 1.5} y1={-it.h / 2 + 0.12} x2={-it.w / 2 + (i + 1) * 1.5} y2={it.h / 2 - 0.12}
              stroke="#fffaf0" strokeOpacity="0.3" strokeWidth="0.1" />
          ))}
          {it.label.includes("Neon") && (
            <line x1={-it.w / 3} y1="0" x2={it.w / 3} y2="0" stroke="#ff6ec7" strokeWidth="0.22" strokeLinecap="round" opacity="0.95" />
          )}
          {[-1, 1].map((sx) => (
            <g key={sx} stroke="#4a4238" strokeWidth="0.17" strokeLinecap="round">
              <line x1={sx * it.w / 2} y1="0" x2={sx * it.w / 2 - 0.85} y2={it.h / 2 + 1.15} />
              <line x1={sx * it.w / 2} y1="0" x2={sx * it.w / 2 + 0.85} y2={it.h / 2 + 1.15} />
              <line x1={sx * it.w / 2} y1="0" x2={sx * it.w / 2} y2={-it.h / 2 - 0.8} />
            </g>
          ))}
          <circle cx={-it.w / 2} cy="0" r="0.3" fill="#4a4238" />
          <circle cx={it.w / 2} cy="0" r="0.3" fill="#4a4238" />
        </g>
      )}
      {it.kind === "mic" && (
        <g>
          {showCones && it.pattern === "omni" && <circle r="4.2" fill="#b07fe8" opacity="0.09" stroke="#9a6ad4" strokeOpacity="0.45" strokeWidth="0.07" strokeDasharray="0.5 0.35" />}
          {showCones && it.pattern === "cardioid" && (
            <path d="M 0 0.6 C -3.4 -0.6 -4.4 -4.6 0 -6.4 C 4.4 -4.6 3.4 -0.6 0 0.6 Z"
              fill="#b07fe8" opacity="0.11" stroke="#9a6ad4" strokeOpacity="0.5" strokeWidth="0.07" />)}
          {showCones && it.pattern === "supercardioid" && (
            <path d="M 0 1.4 C -1.9 0.2 -2.3 -4.8 0 -7.6 C 2.3 -4.8 1.9 0.2 0 1.4 Z"
              fill="#b07fe8" opacity="0.12" stroke="#9a6ad4" strokeOpacity="0.55" strokeWidth="0.07" />)}
          {showCones && it.pattern === "figure-8" && (
            <g fill="#b07fe8" opacity="0.11" stroke="#9a6ad4" strokeOpacity="0.5" strokeWidth="0.07">
              <ellipse cx="0" cy="-2.6" rx="2.1" ry="2.8" /><ellipse cx="0" cy="2.6" rx="2.1" ry="2.8" />
            </g>)}
          {it.label.includes("Boom") && <>
            <line x1="0" y1="0.7" x2="0" y2={it.h / 2 + 0.6} stroke="#4c4266" strokeWidth="0.2" strokeLinecap="round" />
            <line x1="0" y1={it.h / 2 + 0.6} x2="-0.8" y2={it.h / 2 + 1.5} stroke="#4c4266" strokeWidth="0.17" strokeLinecap="round" />
            <line x1="0" y1={it.h / 2 + 0.6} x2="0.8" y2={it.h / 2 + 1.5} stroke="#4c4266" strokeWidth="0.17" strokeLinecap="round" />
            <circle cx="0" cy={it.h / 2 + 0.6} r="0.34" fill="#2b2338" stroke="#9a6ad4" strokeWidth="0.09" />
          </>}
          <rect x="-0.44" y="-0.88" width="0.88" height="1.56" rx="0.42" fill="#2b2338" stroke="#9a6ad4" strokeWidth="0.11" />
          {[-0.55, -0.25, 0.05].map((y) => (
            <line key={y} x1="-0.44" y1={y} x2="0.44" y2={y} stroke="#9a6ad4" strokeOpacity="0.7" strokeWidth="0.09" />
          ))}
          <line x1="0" y1="0.68" x2="0" y2="1.55" stroke="#4c4266" strokeWidth="0.17" strokeLinecap="round" />
          <polygon points="0,-1.62 -0.32,-0.98 0.32,-0.98" fill="#9a6ad4" />
        </g>
      )}
      {selected && (
        <g pointerEvents="none" data-export-hide="1">
          <rect x={-hw - 0.5} y={-hh - 0.5} width={(hw + 0.5) * 2} height={(hh + 0.5) * 2}
            fill="none" stroke="#d97706" strokeWidth="0.14" strokeDasharray="0.6 0.38" rx="0.5" />
          {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) => (
            <path key={i} d={`M ${sx * (hw + 0.5) - sx * 0.85} ${sy * (hh + 0.5)} L ${sx * (hw + 0.5)} ${sy * (hh + 0.5)} L ${sx * (hw + 0.5)} ${sy * (hh + 0.5) - sy * 0.85}`}
              fill="none" stroke="#b45309" strokeWidth="0.2" strokeLinecap="round" />
          ))}
          <line x1="0" y1={-hh - 0.5} x2="0" y2={-hh - 2.05} stroke="#d97706" strokeWidth="0.12" />
        </g>
      )}
      {selected && (
        <g data-export-hide="1">
          <circle data-rotate-handle="1" cx="0" cy={-hh - 2.5} r="2" fill="transparent" />
          <circle data-rotate-handle="1" cx="0" cy={-hh - 2.5} r="1.18"
            fill="#b45309" stroke="#fff7e8" strokeWidth="0.16" style={{ cursor: "grab" }} />
          <text x="0" y={-hh - 2.14} textAnchor="middle" fontSize="1.15" fontWeight="700" fill="#fff7e8" pointerEvents="none">↻</text>
        </g>
      )}
    </g>
  );
}

/* Plan labels: chips placed by a small collision solver so names never
   overlap each other or sit on top of neighbouring items. */
interface PlacedLabel { it: Item; cx: number; cy: number; w: number; h: number; sub: string | null }
function layoutLabels(items: Item[], selectedId: string | null,
  bounds?: { x1: number; y1: number; x2: number; y2: number }): PlacedLabel[] {
  const labelled = items.filter((i) => i.kind !== "road" && i.kind !== "wall");
  const aabb = (it: Item) => {
    const rad = Math.abs(it.rot % 180) * D2R;
    const w = Math.abs(Math.cos(rad)) * it.w + Math.abs(Math.sin(rad)) * it.h;
    const h = Math.abs(Math.sin(rad)) * it.w + Math.abs(Math.cos(rad)) * it.h;
    return { x1: it.x - w / 2, y1: it.y - h / 2, x2: it.x + w / 2, y2: it.y + h / 2 };
  };
  const obstacles = items.filter((i) => i.kind !== "road").map((it) => ({ id: it.id, box: aabb(it) }));
  const overlapArea = (a: { x1: number; y1: number; x2: number; y2: number },
    b: { x1: number; y1: number; x2: number; y2: number }) =>
    Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) *
    Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const priority = (it: Item) => it.id === selectedId ? 0
    : it.kind === "camera" ? 1 : it.kind === "cast" ? 2 : it.kind === "light" ? 3 : 4;
  const ordered = [...labelled].sort((a, b) => priority(a) - priority(b) || b.label.length - a.label.length);
  const placed: PlacedLabel[] = [];
  for (const it of ordered) {
    const sub = it.kind === "camera" ? `${lensById(it.lensId).short} @ ${it.focal}mm`
      : it.kind === "light" ? [lightPowerLabel(it), gelById(it.gel)?.short,
          it.solo ? "SOLO" : null].filter(Boolean).join(" · ")
      : it.kind === "cast" && it.pose && it.pose !== "auto" ? poseLabel(it.pose)
      : null;
    const textW = Math.max(it.label.length * 0.52, (sub?.length ?? 0) * 0.46);
    const w = textW + 1.4, h = sub ? 2.2 : 1.38;
    const box = aabb(it);
    const hw = (box.x2 - box.x1) / 2, hh = (box.y2 - box.y1) / 2;
    const gap = 0.42;
    const candidates: [number, number][] = [
      [0, hh + gap + h / 2], [0, -hh - gap - h / 2],
      [hw + gap + w / 2, 0], [-hw - gap - w / 2, 0],
      [hw * 0.7 + w / 2, hh + gap + h / 2], [-hw * 0.7 - w / 2, hh + gap + h / 2],
      [hw * 0.7 + w / 2, -hh - gap - h / 2], [-hw * 0.7 - w / 2, -hh - gap - h / 2],
      [0, hh + gap + h * 1.6], [0, -hh - gap - h * 1.6],
      [hw + gap + w / 2, hh * 0.8], [-hw - gap - w / 2, hh * 0.8],
      [hw + gap + w / 2, -hh * 0.8], [-hw - gap - w / 2, -hh * 0.8],
      [0, hh + gap + h * 2.6], [0, -hh - gap - h * 2.6],
      [hw + gap + w / 2, hh + h], [-hw - gap - w / 2, hh + h],
      [hw + gap + w / 2, -hh - h], [-hw - gap - w / 2, -hh - h],
    ];
    let best: PlacedLabel | null = null, bestScore = Infinity;
    candidates.forEach(([dx, dy], idx) => {
      const cx = it.x + dx, cy = it.y + dy;
      const rect = { x1: cx - w / 2 - 0.14, y1: cy - h / 2 - 0.14, x2: cx + w / 2 + 0.14, y2: cy + h / 2 + 0.14 };
      let score = idx * 0.35 + Math.hypot(dx, dy) * 0.12;
      for (const p of placed) {
        score += overlapArea(rect, { x1: p.cx - p.w / 2, y1: p.cy - p.h / 2, x2: p.cx + p.w / 2, y2: p.cy + p.h / 2 }) * 20;
      }
      for (const o of obstacles) {
        if (o.id === it.id) continue;
        score += overlapArea(rect, o.box) * 5.5;
      }
      if (bounds) {
        const outX = Math.max(0, bounds.x1 - rect.x1) + Math.max(0, rect.x2 - bounds.x2);
        const outY = Math.max(0, bounds.y1 - rect.y1) + Math.max(0, rect.y2 - bounds.y2);
        score += (outX + outY) * 26;
      }
      if (score < bestScore) { bestScore = score; best = { it, cx, cy, w, h, sub }; }
    });
    if (best) placed.push(best);
  }
  return placed;
}
function PlanLabels({ items, selectedId, bounds }: {
  items: Item[]; selectedId: string | null;
  bounds?: { x1: number; y1: number; x2: number; y2: number };
}) {
  const placed = layoutLabels(items, selectedId, bounds);
  return (
    <g className="plan-label">
      {placed.map(({ it, cx, cy, w, h, sub }) => {
        const sel = it.id === selectedId;
        const far = Math.hypot(cx - it.x, cy - it.y) > Math.max(it.w, it.h) / 2 + h;
        return (
          <g key={it.id}>
            {far && (
              <g>
                <line x1={it.x} y1={it.y} x2={cx} y2={cy} stroke="#a98a5a" strokeOpacity="0.55"
                  strokeWidth="0.08" strokeDasharray="0.32 0.26" />
                <circle cx={it.x} cy={it.y} r="0.2" fill="#b45309" opacity="0.8" />
              </g>
            )}
            <rect x={cx - w / 2 + 0.1} y={cy - h / 2 + 0.1} width={w} height={h} rx="0.12"
              fill="#1d1912" opacity="0.16" />
            <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx="0.12"
              fill="#fbf8ee" fillOpacity="0.97" stroke={sel ? "#bc5c0d" : "#b7a982"}
              strokeWidth={sel ? 0.14 : 0.08} />
            <rect x={cx - w / 2 + 0.34} y={cy - (sub ? 0.42 : 0) - 0.18} width="0.36" height="0.36" fill={it.color} />
            <text x={cx + 0.34} y={cy - (sub ? 0.14 : -0.3)} textAnchor="middle" fontSize="0.82" fontWeight="700"
              fill="#1d1912">{it.label}</text>
            {sub && (
              <text x={cx + 0.34} y={cy + 0.78} textAnchor="middle" fontSize="0.72" fontWeight="500"
                fill="#6e6350" fontFamily="var(--font-mono)">{sub}</text>
            )}
          </g>
        );
      })}
    </g>
  );
}


/* Miniature plan preview — dashboard cards and template gallery. */
function PlanDefs() {
  return (
    <defs>
      <linearGradient id="cone-light" x1="0.5" y1="1" x2="0.5" y2="0">
        <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.30" />
        <stop offset="100%" stopColor="#fde68a" stopOpacity="0.03" />
      </linearGradient>
      <linearGradient id="cone-warm" x1="0.5" y1="1" x2="0.5" y2="0">
        <stop offset="0%" stopColor="#ff9a3c" stopOpacity="0.34" />
        <stop offset="100%" stopColor="#ffd9a0" stopOpacity="0.03" />
      </linearGradient>
      <linearGradient id="cone-cool" x1="0.5" y1="1" x2="0.5" y2="0">
        <stop offset="0%" stopColor="#7cc4ff" stopOpacity="0.30" />
        <stop offset="100%" stopColor="#dceaff" stopOpacity="0.03" />
      </linearGradient>
      <radialGradient id="glow-warm">
        <stop offset="0%" stopColor="#ffdf9e" stopOpacity="0.85" />
        <stop offset="55%" stopColor="#eec27a" stopOpacity="0.32" />
        <stop offset="100%" stopColor="#eec27a" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="glow-cool">
        <stop offset="0%" stopColor="#e8f2ff" stopOpacity="0.85" />
        <stop offset="55%" stopColor="#bcd8ff" stopOpacity="0.3" />
        <stop offset="100%" stopColor="#bcd8ff" stopOpacity="0" />
      </radialGradient>
    </defs>
  );
}
function MiniPlan({ doc: d }: { doc: Doc }) {
  const { scene: sc, items: its } = d;
  const pad = 2.2;
  const tier = (i: Item) => i.kind === "road" ? 0 : i.label === "Rug" ? 1 : i.kind === "set" || i.kind === "wall" ? 2 : 3;
  const sorted = [...its].sort((a, b) => tier(a) - tier(b));
  return (
    <svg viewBox={`${-sc.roomL / 2 - pad} ${-sc.roomW / 2 - pad} ${sc.roomL + pad * 2} ${sc.roomW + pad * 2}`}
      preserveAspectRatio="xMidYMid meet" className="block h-full w-full" aria-hidden="true">
      <PlanDefs />
      <rect x={-sc.roomL / 2 - pad} y={-sc.roomW / 2 - pad} width={sc.roomL + pad * 2} height={sc.roomW + pad * 2} fill={envById(sc.environment).planTint} />
      {Array.from({ length: Math.floor(sc.roomL / 5) + 1 }, (_, i) => (
        <line key={`v${i}`} x1={-sc.roomL / 2 + i * 5} y1={-sc.roomW / 2} x2={-sc.roomL / 2 + i * 5} y2={sc.roomW / 2}
          stroke="#8a6a34" strokeOpacity="0.14" strokeWidth="0.07" />
      ))}
      {Array.from({ length: Math.floor(sc.roomW / 5) + 1 }, (_, i) => (
        <line key={`h${i}`} x1={-sc.roomL / 2} y1={-sc.roomW / 2 + i * 5} x2={sc.roomL / 2} y2={-sc.roomW / 2 + i * 5}
          stroke="#8a6a34" strokeOpacity="0.14" strokeWidth="0.07" />
      ))}
      <rect x={-sc.roomL / 2} y={-sc.roomW / 2} width={sc.roomL} height={sc.roomW}
        fill="#fffdf4" fillOpacity="0.6" stroke="#4a4234" strokeWidth="0.28" rx="0.35" />
      {its.filter((i) => i.kind === "light"
        && !(its.some((o) => o.kind === "light" && o.solo) && !i.solo)).map((l) => (
        <circle key={l.id} cx={l.x} cy={l.y} r={3.4 + l.power / 70}
          fill={gelById(l.gel)?.color ?? (effTempK(l) > 6200 ? "url(#glow-cool)" : "url(#glow-warm)")}
          opacity={lightPower01(l) <= 0 ? 0.04 : gelById(l.gel) ? 0.32 : 0.18 + lightPower01(l) * 0.4} />
      ))}
      {sorted.map((it) => <ItemShapeMemo key={it.id} it={it} selected={false} showCones={it.kind === "camera"} />)}
    </svg>
  );
}
/** Realistic top-down thumbnail for a catalog entry. */
function CatalogThumb({ entry }: { entry: LibEntry }) {
  const it = useMemo(() => mkItem(entry, 0, 0), [entry.label, entry.kind, entry.w, entry.h]); // eslint-disable-line react-hooks/exhaustive-deps
  const pad = 0.85;
  const w = Math.max(entry.w, 1.9) + pad * 2, h = Math.max(entry.h, 1.9) + pad * 2;
  return (
    <svg viewBox={`${-w / 2} ${-h / 2} ${w} ${h}`} preserveAspectRatio="xMidYMid meet"
      className="h-full w-full" aria-hidden="true">
      <PlanDefs />
      <ItemShapeMemo it={it} selected={false} showCones={false} />
    </svg>
  );
}

/* ================= Next Level — Future Scope demo =================
   Presentation mode, camera-movement playback, 3D orbit, AI lighting
   suggestions, before/after and live stats. Chapter 1 lists 3D preview
   and AI lighting as future scope, so these are labelled as a demo of
   that future scope — the Chapter 1 core above is unchanged. */
const pad2 = (n: number) => String(n).padStart(2, "0");
const fmtTC = (raw: number) => {
  const t = Math.max(0, raw);
  return `${pad2(Math.floor(t / 3600))}:${pad2(Math.floor(t / 60) % 60)}:${pad2(Math.floor(t) % 60)}:${pad2(Math.floor((t % 1) * 24))}`;
};

function useCountUp(value: number, dur = 950): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion()) { setV(value); return; }
    let raf = 0; let t0: number | null = null;
    const step = (now: number) => {
      if (t0 === null) t0 = now;
      const f = clampN((now - t0) / dur, 0, 1);
      setV(value * (1 - Math.pow(1 - f, 3)));
      if (f < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, dur]);
  return v;
}
function StatCounter({ value, label, sub, format, dark = false }: {
  value: number; label: string; sub?: string; format?: (n: number) => string; dark?: boolean;
}) {
  const v = useCountUp(value);
  return (
    <div className={`border-t-2 pt-2.5 text-left ${dark ? "border-[#f5b95e]/50" : "border-[var(--ink)]"}`}>
      <div className={`font-display text-[30px] font-medium leading-none ${dark ? "text-[#fff7e8]" : "text-[var(--text)]"}`}>
        {format ? format(v) : Math.round(v).toLocaleString("en-IN")}
      </div>
      <div className={`ss-kicker mt-2 !text-[10px] ${dark ? "text-[#cbbd9d]" : "text-[var(--dim)]"}`}>{label}</div>
      {sub && <div className={`mt-0.5 font-mono text-[11px] ${dark ? "text-[#a8977a]" : "text-[var(--faint)]"}`}>{sub}</div>}
    </div>
  );
}
function ApertureHero({ size = 190 }: { size?: number }) {
  return (
    <div aria-hidden className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" width={size} height={size} fill="none"
        stroke="#e8dcc2" strokeWidth="0.4" strokeLinecap="round">
        <circle cx="12" cy="12" r="10.6" strokeOpacity="0.35" />
        <circle cx="12" cy="12" r="9.2" stroke="#f5b95e" strokeOpacity="0.85" />
        <path d="M14.5 3.6 9.8 12M20.6 8.2 12.6 12.4M19 17.4 12.2 13.4M9.5 20.4l4.7-8.4M3.4 15.8l8-4.2M5 6.6l6.8 4" />
        <circle cx="12" cy="12" r="1.1" fill="#f5b95e" stroke="none" />
      </svg>
      <span className="absolute -bottom-1 left-0 font-mono text-[10px] uppercase tracking-[0.2em] text-[#a8977a]">f/2.8 · 1/50</span>
      <span className="absolute -bottom-1 right-0 font-mono text-[10px] uppercase tracking-[0.2em] text-[#a8977a]">ISO 800</span>
    </div>
  );
}
function RecBar({ playing, time, length, onToggle, moveLabel }: {
  playing: boolean; time: number; length: number; onToggle: () => void; moveLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-[3px] border border-[#453a26] bg-[#100d08] py-1.5 pl-4 pr-1.5 text-[#fff7e8]">
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full bg-[#ff3b30] ${playing ? "ss-rec" : "opacity-35"}`} aria-hidden />
      <span className="font-mono text-[13px] font-bold tracking-[0.14em]">{playing ? "REC" : "READY"}</span>
      <span className="font-mono text-[15px] font-semibold text-[#eec27a]" aria-label={`Timecode ${fmtTC(time)}`}>{fmtTC(time)}</span>
      <span className="hidden font-mono text-[11.5px] text-[#cbbd9d] sm:inline">/ {fmtTC(length)}</span>
      {moveLabel && <span className="hidden rounded-[3px] bg-[#2a2216] px-2.5 py-1 text-[11px] font-bold text-[#eec27a] md:inline">{moveLabel}</span>}
      <span aria-hidden className="relative mx-1 hidden h-[3px] min-w-16 flex-1 overflow-hidden bg-[#332a1b] sm:block">
        <span className="absolute inset-0 origin-left bg-[#c2610c] will-change-transform"
          style={{ transform: `scaleX(${length ? Math.min(1, time / length) : 0})` }} />
      </span>
      <button type="button" onClick={onToggle}
        aria-label={playing ? "Pause camera movement playback" : "Play camera movement playback"}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-[3px] bg-[#96450a] text-[12px] text-[#fff7e8] hover:bg-[#7e3a08]">
        <span aria-hidden>{playing ? "❚❚" : "▶"}</span>
      </button>
    </div>
  );
}

/** Pseudo-3D orbit preview: the 2D plan extruded into shaded boxes.
    Drag to orbit, scroll to zoom — walls, furniture, people, cameras
    and lights all stand up in space. (Future Scope demo.) */
function Orbit3D({ items, scene, autoSpin = false, tall = false, movingIds,
  selectedId, onSelect, onMoveItem, onMoveStart, onShotSize }: {
  items: Item[]; scene: SceneSettings; autoSpin?: boolean; tall?: boolean;
  movingIds?: ReadonlySet<string>;
  /* Pro-editor grammar: selection + transform gizmo + framing shortcuts.
     Optional so the presentation / Next Level previews stay view-only. */
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onMoveItem?: (id: string, x: number, y: number, height?: number) => void;
  onMoveStart?: (id: string) => void;
  onShotSize?: (code: string, ratio: number, focal: number, height: number) => void;
}) {
  const [yaw, setYaw] = useState(-34);
  const [elev, setElev] = useState(54);
  const [zoom, setZoom] = useState(1);
  const [spin, setSpin] = useState(autoSpin && !prefersReducedMotion());
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const orbitRafRef = useRef(0);
  const orbitDeltaRef = useRef({ dx: 0, dy: 0 });
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ d0: number; z0: number } | null>(null);
  const candidateRef = useRef<{ id: string; x: number; y: number } | null>(null);
  const gizmoRef = useRef<null | {
    axis: "x" | "y" | "z"; id: string; startX: number; startY: number;
    origX: number; origY: number; origH: number;
    unit: { x: number; y: number }; rectW: number; rectH: number;
  }>(null);
  const gizmoRafRef = useRef(0);
  const gizmoPointRef = useRef<{ clientX: number; clientY: number } | null>(null);
  useEffect(() => { setSpin(autoSpin && !prefersReducedMotion()); }, [autoSpin]);
  useEffect(() => () => cancelAnimationFrame(orbitRafRef.current), []);
  const [walkT, setWalkT] = useState(0);
  const anyWalking = (movingIds?.size ?? 0) > 0 && !prefersReducedMotion();
  useEffect(() => {
    if (!anyWalking) return;
    let raf = 0; let t0: number | null = null;
    const tick = (now: number) => {
      if (t0 === null) t0 = now;
      setWalkT((now - t0) / 1000); raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anyWalking]);
  useEffect(() => {
    if (!spin) return;
    let raf = 0; let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 0 : clampN((now - last) / 1000, 0, 0.06); last = now;
      setYaw((y) => y + dt * 16);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spin]);
  const W = 820, H = tall ? 560 : 470;
  const scale = Math.min(800 / (scene.roomL * 1.18), (H - 56) / (scene.roomW * 0.66 + scene.roomH * 0.85)) * zoom;
  const yr = yaw * D2R, er = elev * D2R;
  const proj = (x: number, y: number, z: number) => {
    const u = x * Math.cos(yr) - y * Math.sin(yr);
    const v = x * Math.sin(yr) + y * Math.cos(yr);
    return { sx: W / 2 + u * scale, sy: H * 0.56 + v * Math.cos(er) * scale - z * Math.sin(er) * scale, v };
  };
  const pts = (list: { sx: number; sy: number }[]) => list.map((p) => `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`).join(" ");
  const cornersOf = (it: Item) => {
    const a = it.rot * D2R, c = Math.cos(a), s = Math.sin(a);
    return [[-it.w / 2, -it.h / 2], [it.w / 2, -it.h / 2], [it.w / 2, it.h / 2], [-it.w / 2, it.h / 2]]
      .map(([lx, ly]) => ({ x: it.x + lx! * c - ly! * s, y: it.y + lx! * s + ly! * c }));
  };
  const box = (it: Item, z0: number, z1: number, color: string, opacity = 1) => {
    const cs = cornersOf(it);
    const bot = cs.map((p) => proj(p.x, p.y, z0));
    const top = cs.map((p) => proj(p.x, p.y, z1));
    const faces = cs.map((p, i) => {
      const j = (i + 1) % 4, q = cs[j]!;
      const midV = (bot[i]!.v + bot[j]!.v) / 2;
      const nx = q.y - p.y, ny = -(q.x - p.x);
      const facing = 0.72 + 0.3 * Math.abs(Math.sin(Math.atan2(ny, nx) - yr));
      return { i, midV, poly: pts([bot[i]!, bot[j]!, top[j]!, top[i]!]), fill: shade(color, facing) };
    }).sort((a, b) => a.midV - b.midV);
    return (
      <g key={it.id} opacity={opacity}>
        {faces.map((f) => <polygon key={f.i} points={f.poly} fill={f.fill} stroke="#241a0c" strokeOpacity="0.28" strokeWidth="1" />)}
        <polygon points={pts(top)} fill={shade(color, 1.14)} stroke="#241a0c" strokeOpacity="0.32" strokeWidth="1" />
      </g>
    );
  };
  const label = (it: Item, z: number, color = "#fff7e8") => {
    const p = proj(it.x, it.y, z);
    return (
      <text key={`lb-${it.id}`} x={p.sx} y={p.sy - 7} textAnchor="middle" fontSize="13" fontWeight="700" fill={color}
        style={{ paintOrder: "stroke", stroke: "#171208", strokeWidth: 3.5 }}>{it.label}</text>
    );
  };
  const fwdOf = (it: Item) => ({ x: Math.sin(it.rot * D2R), y: -Math.cos(it.rot * D2R) });
  const cone = (it: Item, z: number, len: number, spreadDeg: number, fill: string, opacity: number) => {
    const f = fwdOf(it), a = Math.atan2(f.y, f.x), sp = spreadDeg * D2R;
    const p0 = proj(it.x, it.y, z);
    const p1 = proj(it.x + Math.cos(a - sp) * len, it.y + Math.sin(a - sp) * len, Math.max(0.2, z - len * 0.16));
    const p2 = proj(it.x + Math.cos(a + sp) * len, it.y + Math.sin(a + sp) * len, Math.max(0.2, z - len * 0.16));
    return <polygon key={`cone-${it.id}`} points={pts([p0, p1, p2])} fill={fill} opacity={opacity} />;
  };
  const renderItem = (it: Item): ReactNode => {
    const z0 = baseZ(it, items);
    const hgt = it.kind === "wall" ? scene.roomH * 0.92 : Math.max(0.12, effHeight(it));
    if (it.label === "Rug" || it.kind === "road") {
      const cs = cornersOf(it).map((p) => proj(p.x, p.y, 0.04));
      return <polygon key={it.id} points={pts(cs)} fill={it.kind === "road" ? "#4a4d54" : shade(it.color || "#b3543f", 0.95)} opacity="0.92" />;
    }
    if (it.kind === "cast" && it.label !== "Dog" && !it.label.includes("Crowd")) {
      const look = personLook(it);
      const pose = it.pose ?? "auto";
      const walking = (anyWalking && (movingIds?.has(it.id) ?? false)) || pose === "walking";
      const seat0 = walking || pose === "standing" || pose === "dancing"
        || pose === "reclining" || pose === "pair" ? null : seatContext(it, items);
      const seat: SeatContext | null = pose === "seated" && !seat0
        ? { kind: "chair", seat: null, seatTop: 1.58, anchorX: it.x, anchorY: it.y,
            support: "lap", table: null, relaxed: false }
        : seat0;
      const seated = seat !== null;
      const reclining = pose === "reclining";
      const ax = seat ? seat.anchorX : it.x, ay = seat ? seat.anchorY : it.y;
      const f = fwdOf(it), lat = { x: -f.y, y: f.x };
      const standH = effHeight(it);
      const hipZ = reclining ? 0.55 : seated ? seat.seatTop + 0.27 : standH * 0.52;
      const shoZ = reclining ? 0.95 : seated ? hipZ + standH * 0.305 : standH * 0.822;
      const crownZ = reclining ? 1.2 : seated ? seatedCrownFt(it, seat) : standH;
      const bob = walking ? Math.abs(Math.sin(walkT * Math.PI / 0.37)) * 0.07 : 0;
      const leanF = reclining ? 1.55
        : seated ? (seat.relaxed ? -0.22 : seat.support === "table" ? 0.16 : 0.06)
        : walking ? 0.12 : 0;
      const joint = (latOff: number, fwdOff: number, z: number) =>
        proj(ax + lat.x * latOff + f.x * fwdOff, ay + lat.y * latOff + f.y * fwdOff, z0 + z);
      const limb = (a: { sx: number; sy: number }, b: { sx: number; sy: number },
        color: string, wFt: number, key: string) => (
        <line key={key} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke={color}
          strokeWidth={Math.max(3.5, scale * wFt)} strokeLinecap="round" />
      );
      const pantsC = shade(look.outfit, 0.55);
      const legsArms: ReactNode[] = [];
      for (const sd of [-1, 1]) {
        const hip = joint(sd * 0.27, 0, hipZ);
        if (seated) {
          /* thigh forward over the seat edge, shin down, foot flat */
          const knee = joint(sd * 0.5, 1.32, seat.seatTop + 0.16);
          const ankle = joint(sd * 0.47, 1.16, 0.14);
          const toe = joint(sd * 0.47, 1.72, 0.07);
          legsArms.push(limb(hip, knee, pantsC, 0.42, `th${sd}`));
          legsArms.push(limb(knee, ankle, pantsC, 0.3, `sh${sd}`));
          legsArms.push(limb(ankle, toe, "#2a211a", 0.2, `ft${sd}`));
        } else if (reclining) {
          /* legs stretched out along the floor, feet at the far end */
          const ankle = joint(sd * 0.34, -2.45, 0.22);
          const toe = joint(sd * 0.34, -2.95, 0.14);
          legsArms.push(limb(hip, ankle, pantsC, 0.36, `lg${sd}`));
          legsArms.push(limb(ankle, toe, "#2a211a", 0.2, `ft${sd}`));
        } else {
          const phase = walking ? Math.sin(walkT * Math.PI / 0.37 + (sd > 0 ? 0 : Math.PI)) : 0;
          const lift = walking ? Math.max(0, Math.cos(walkT * Math.PI / 0.37 + (sd > 0 ? 0 : Math.PI))) * 0.34 : 0;
          const ankle = joint(sd * (pose === "dancing" && sd > 0 ? 0.85 : 0.36), phase * 0.85, 0.14 + lift);
          const toe = joint(sd * (pose === "dancing" && sd > 0 ? 0.85 : 0.36), phase * 0.85 + 0.52, 0.07 + lift * 0.7);
          legsArms.push(limb(hip, ankle, pantsC, 0.36, `lg${sd}`));
          legsArms.push(limb(ankle, toe, "#2a211a", 0.2, `ft${sd}`));
        }
        const shoulder = joint(sd * 0.62, leanF, shoZ + bob);
        let elbow: { sx: number; sy: number }, handP: { sx: number; sy: number };
        if (seated && seat.support === "table") {
          elbow = joint(sd * 0.72, 0.08, 2.36);
          handP = joint(sd * 0.42, 1.28, 2.58);
        } else if (seated && seat.support === "armrest") {
          elbow = joint(sd * 0.86, 0.05, 2.2);
          handP = joint(sd * 0.88, 0.85, 2.27);
        } else if (seated) {
          elbow = joint(sd * 0.82, -0.02, seat.relaxed ? 2.12 : 2.2);
          handP = joint(sd * 0.48, 1.0, 2.02);
        } else if (pose === "dancing" && sd > 0) {
          elbow = joint(1.05, leanF, shoZ + 0.75);
          handP = joint(1.3, leanF, shoZ + 1.7);
        } else if (pose === "pair" && sd > 0) {
          elbow = joint(1.05, leanF + 0.1, shoZ - 1.0);
          handP = joint(1.75, leanF + 0.15, shoZ - 1.75);
        } else if (reclining) {
          elbow = joint(sd * 0.8, leanF - 0.7, 0.55);
          handP = joint(sd * 0.66, leanF - 1.5, 0.4);
        } else {
          const phase = walking ? Math.sin(walkT * Math.PI / 0.37 + (sd > 0 ? Math.PI : 0)) : 0;
          elbow = joint(sd * 0.78, phase * 0.34, shoZ - 1.05 + bob);
          handP = joint(sd * 0.7, phase * 0.62, shoZ - 1.95 + bob);
        }
        legsArms.push(limb(shoulder, elbow, look.outfit, 0.3, `ua${sd}`));
        legsArms.push(limb(elbow, handP, shade(look.outfit, 0.92), 0.24, `fa${sd}`));
        legsArms.push(<circle key={`hd${sd}`} cx={handP.sx} cy={handP.sy}
          r={Math.max(3, scale * 0.17)} fill={look.skin} />);
      }
      const torsoIt = { ...it, x: ax + f.x * leanF * 0.55, y: ay + f.y * leanF * 0.55, w: 1.18, h: 0.66 };
      const headC = joint(0, leanF, crownZ - 0.42 + bob);
      const hairC = joint(0, leanF - 0.16, crownZ - 0.3 + bob);
      return (
        <g key={it.id}>
          {legsArms}
          {box(reclining ? { ...torsoIt, w: 1.18, h: 2.5 } : torsoIt,
            z0 + hipZ - 0.12 + bob, z0 + shoZ + 0.16 + bob, look.outfit)}
          <circle cx={hairC.sx} cy={hairC.sy} r={Math.max(7, scale * 0.47)} fill={look.hair} />
          <circle cx={headC.sx} cy={headC.sy} r={Math.max(6, scale * 0.42)} fill={look.skin} />
          {label(it, z0 + crownZ + 0.55)}
        </g>
      );
    }
    if (it.kind === "camera") {
      const camH = effHeight(it);
      const top = proj(it.x, it.y, camH - 0.35);
      const feet = [[-0.9, 0.7], [0.9, 0.7], [0, -1]].map(([dx, dy]) => proj(it.x + dx!, it.y + dy!, 0));
      return (
        <g key={it.id}>
          {cone(it, camH, Math.min(13, coneLen(it.focal, camCrop(it))), fovDeg(it) / 2, "#5b93ff", 0.16)}
          {feet.map((f, i) => <line key={i} x1={top.sx} y1={top.sy} x2={f.sx} y2={f.sy} stroke="#2b3442" strokeWidth="3.4" strokeLinecap="round" />)}
          {box({ ...it, w: 1.15, h: 1.7 }, camH - 0.42, camH + 0.42, "#2b3442")}
          {label(it, camH + 1.05, "#bcd4ff")}
        </g>
      );
    }
    if (it.kind === "light") {
      const lh = effHeight(it);
      const head = proj(it.x, it.y, lh);
      const base = proj(it.x, it.y, 0);
      const glow = gelById(it.gel)?.color ?? tempColor(effTempK(it));
      const eff01 = (items.some((o) => o.kind === "light" && o.solo) && !it.solo)
        ? 0 : lightPower01(it);
      return (
        <g key={it.id}>
          {eff01 > 0 && cone(it, lh, 9.5, 27, glow, 0.05 + eff01 * 0.2)}
          <line x1={base.sx} y1={base.sy} x2={head.sx} y2={head.sy} stroke="#3a342c" strokeWidth="3.4" strokeLinecap="round" />
          <circle cx={head.sx} cy={head.sy} r={Math.max(13, scale * 0.85)} fill={glow} opacity={eff01 <= 0 ? 0.06 : 0.32} />
          <circle cx={head.sx} cy={head.sy} r={Math.max(7, scale * 0.44)} fill={glow} stroke="#b45309" strokeWidth="2" opacity={eff01 <= 0 ? 0.35 : 1} />
          {label(it, lh + 1.15, "#eec27a")}
        </g>
      );
    }
    if (it.kind === "mic") {
      const mh = effHeight(it);
      const head = proj(it.x, it.y, mh), base = proj(it.x, it.y, z0);
      return (
        <g key={it.id}>
          <line x1={base.sx} y1={base.sy} x2={head.sx} y2={head.sy} stroke="#4a4458" strokeWidth="3" strokeLinecap="round" />
          <circle cx={head.sx} cy={head.sy} r={Math.max(5.5, scale * 0.34)} fill="#6b5b95" stroke="#241a0c" strokeOpacity="0.4" />
          {label(it, mh + 0.9, "#d9ccff")}
        </g>
      );
    }
    /* Seating + tables as real shapes, so a seated model sits ON the
       furniture in 3D instead of inside a solid block. */
    const subBox = (lx: number, ly: number, w: number, d: number,
      za: number, zb: number, color: string, key: string) => {
      const a = it.rot * D2R, c = Math.cos(a), sn = Math.sin(a);
      return <g key={key}>{box({ ...it, x: it.x + lx * c - ly * sn, y: it.y + lx * sn + ly * c, w, h: d }, za, zb, color)}</g>;
    };
    if (it.label.includes("Sofa") || it.label.includes("Armchair")) {
      const fabric = it.label.includes("Armchair") ? "#7d8471" : "#8a765c";
      return (
        <g key={it.id}>
          {subBox(0, -0.18, it.w, it.h - 0.36, 0.35, 1.3, shade(fabric, 0.88), "base")}
          {subBox(0, -it.h / 2 + 0.42, it.w, 0.85, 0.35, hgt, fabric, "back")}
          {subBox(-(it.w / 2 - 0.42), 0, 0.85, it.h, 0.35, 2.15, shade(fabric, 0.94), "armL")}
          {subBox(it.w / 2 - 0.42, 0, 0.85, it.h, 0.35, 2.15, shade(fabric, 0.94), "armR")}
          {subBox(0, 0.32, it.w - 2.0, it.h - 1.35, 1.3, 1.58, shade(fabric, 1.1), "cushion")}
        </g>
      );
    }
    if (it.label.includes("Chair")) {
      return (
        <g key={it.id}>
          {subBox(0, 0.12, it.w - 0.15, it.h - 0.35, 1.42, 1.62, "#9a7d5c", "seat")}
          {subBox(0, -it.h / 2 + 0.24, it.w - 0.25, 0.3, 1.62, hgt, "#8a6d4e", "back")}
          {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) =>
            subBox(sx * (it.w / 2 - 0.2), sy * (it.h / 2 - 0.2), 0.16, 0.16, 0, 1.42, "#4a3a28", `leg${i}`))}
        </g>
      );
    }
    if (it.label.includes("Table") || it.label.includes("Desk")) {
      const wood = it.label.includes("Desk") ? "#7c5a36" : "#8a6a44";
      return (
        <g key={it.id}>
          {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sy], i) =>
            subBox(sx * (it.w / 2 - 0.2), sy * (it.h / 2 - 0.2), 0.18, 0.18, 0, 2.32, "#4a3a28", `leg${i}`))}
          {it.label.includes("Podcast") &&
            subBox(0, it.h / 2 - 0.25, it.w - 0.6, 0.3, 0.5, 2.32, shade(wood, 0.8), "modesty")}
          {subBox(0, 0, it.w, it.h, 2.32, 2.5, wood, "top")}
        </g>
      );
    }
    if (it.label === "Tree" || it.label === "Plant") {
      const tree = it.label === "Tree";
      const topZ = tree ? 11.5 : 4.2;
      const base = proj(it.x, it.y, 0);
      const top = proj(it.x, it.y, topZ * 0.62);
      const greens = tree ? ["#2e4a28", "#3d5f34", "#4d7340"] : ["#3d5f34", "#4d7340", "#5d854c"];
      return (
        <g key={it.id}>
          <line x1={base.sx} y1={base.sy} x2={top.sx} y2={top.sy}
            stroke="#4a3a28" strokeWidth={tree ? 7 : 4} strokeLinecap="round" />
          {[[0, 0.78, 1], [-0.32, 0.66, 0.72], [0.32, 0.68, 0.76], [0, 0.94, 0.8]].map(([fx, fz, fr], i) => {
            const c = proj(it.x + fx! * it.w * 0.5, it.y, topZ * fz!);
            return <circle key={i} cx={c.sx} cy={c.sy}
              r={Math.max(9, scale * it.w * 0.34 * fr!)} fill={greens[i % 3]} opacity="0.92" />;
          })}
          {tree && label(it, topZ + 0.8, "#cfe3bd")}
        </g>
      );
    }
    const color = it.kind === "wall" ? "#7a6f5e" : it.kind === "backdrop" ? (it.color || "#4a6b8a")
      : it.kind === "grip" ? "#8a8071" : (it.color && it.color !== KIND_COLOR[it.kind] ? it.color : "#a08b6d");
    return (
      <g key={it.id}>
        {box(it, z0, z0 + hgt, color, it.kind === "wall" ? 0.88 : 1)}
        {(it.kind === "backdrop" || hgt > 5.4) && label(it, z0 + hgt + 0.5)}
      </g>
    );
  };
  const roomCorners = [
    { x: -scene.roomL / 2, y: -scene.roomW / 2 }, { x: scene.roomL / 2, y: -scene.roomW / 2 },
    { x: scene.roomL / 2, y: scene.roomW / 2 }, { x: -scene.roomL / 2, y: scene.roomW / 2 },
  ];
  const floorPts = roomCorners.map((p) => proj(p.x, p.y, 0));
  const farWalls = roomCorners.map((p, i) => {
    const q = roomCorners[(i + 1) % 4]!;
    const midV = proj((p.x + q.x) / 2, (p.y + q.y) / 2, 0).v;
    return { i, midV, poly: pts([proj(p.x, p.y, 0), proj(q.x, q.y, 0), proj(q.x, q.y, scene.roomH), proj(p.x, p.y, scene.roomH)]) };
  }).filter((w) => w.midV < 0.5);
  const sorted = [...items].sort((a, b) => proj(a.x, a.y, 0).v - proj(b.x, b.y, 0).v);
  const env = envById(scene.environment);
  const ctrl = "rounded-[3px] bg-[#2a2216] px-3 py-1.5 text-[12px] font-bold text-[#fff7e8] ring-1 ring-[#57492e] hover:bg-[#372c1b]";
  /* ---- pro-editor overlay geometry: selection, aim lines, gizmo ---- */
  const subj3d = items.find((i) => i.kind === "cast" && i.label !== "Dog" && !i.label.includes("Crowd")) ?? null;
  const sel3d = selectedId ? items.find((i) => i.id === selectedId) ?? null : null;
  const faceZ = subj3d ? Math.min(effHeight(subj3d), 5.7) * 0.92 : 5;
  const aimLines = subj3d ? items
    .filter((i) => (i.kind === "light" || i.kind === "camera") && i.id !== subj3d.id)
    .map((i) => {
      const a = proj(i.x, i.y, effHeight(i));
      const b = proj(subj3d.x, subj3d.y, faceZ);
      const soloMuted = i.kind === "light" && items.some((o) => o.kind === "light" && o.solo) && !i.solo;
      return { id: i.id, a, b, selected: i.id === selectedId,
        color: i.kind === "camera" ? "#5b93ff" : (gelById(i.gel)?.color ?? "#f5b95e"),
        opacity: soloMuted || (i.kind === "light" && lightPower01(i) <= 0) ? 0.12 : i.id === selectedId ? 0.95 : 0.45 };
    }) : [];
  const selBox = sel3d ? (() => {
    const z0 = baseZ(sel3d, items);
    const z1 = sel3d.kind === "wall" ? scene.roomH * 0.92 : z0 + Math.max(0.4, effHeight(sel3d));
    const cs = cornersOf(sel3d);
    const bot = cs.map((c) => proj(c.x, c.y, z0));
    const top = cs.map((c) => proj(c.x, c.y, z1));
    const edges: [{ sx: number; sy: number }, { sx: number; sy: number }][] = [];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      edges.push([bot[i]!, bot[j]!], [top[i]!, top[j]!], [bot[i]!, top[i]!]);
    }
    return edges;
  })() : [];
  const gizmo = sel3d && onMoveItem ? (() => {
    const gz = sel3d.kind === "cast" ? effHeight(sel3d) * 0.55
      : Math.max(1, effHeight(sel3d) * 0.72);
    const o = proj(sel3d.x, sel3d.y, gz);
    const L = 3.4;
    const axes = [
      { axis: "x" as const, color: "#e5484d", end: proj(sel3d.x + L, sel3d.y, gz), label: "X" },
      { axis: "y" as const, color: "#46a758", end: proj(sel3d.x, sel3d.y + L, gz), label: "Y" },
      { axis: "z" as const, color: "#3e8ef7", end: proj(sel3d.x, sel3d.y, gz + L), label: "Z" },
    ];
    return { o, axes };
  })() : null;
  const axisUnit = (axis: "x" | "y" | "z") => {
    const a = proj(0, 0, 0);
    const b = axis === "x" ? proj(1, 0, 0) : axis === "y" ? proj(0, 1, 0) : proj(0, 0, 1);
    return { x: b.sx - a.sx, y: b.sy - a.sy };
  };
  const startGizmo = (axis: "x" | "y" | "z") => (e: RPE) => {
    if (!sel3d || !onMoveItem) return;
    e.stopPropagation();
    setSpin(false);
    onMoveStart?.(sel3d.id);
    const svg = (e.currentTarget as Element).closest("svg");
    const rect = svg?.getBoundingClientRect();
    gizmoRef.current = {
      axis, id: sel3d.id, startX: e.clientX, startY: e.clientY,
      origX: sel3d.x, origY: sel3d.y, origH: sel3d.height,
      unit: axisUnit(axis), rectW: rect?.width || W, rectH: rect?.height || H,
    };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const applyGizmo = () => {
    gizmoRafRef.current = 0;
    const g = gizmoRef.current, pt = gizmoPointRef.current;
    if (!g || !pt || !onMoveItem) return;
    const dx = (pt.clientX - g.startX) * (W / g.rectW);
    const dy = (pt.clientY - g.startY) * (H / g.rectH);
    const len2 = g.unit.x * g.unit.x + g.unit.y * g.unit.y || 1;
    const t = (dx * g.unit.x + dy * g.unit.y) / len2;
    if (g.axis === "x") onMoveItem(g.id, g.origX + t, g.origY);
    else if (g.axis === "y") onMoveItem(g.id, g.origX, g.origY + t);
    else onMoveItem(g.id, g.origX, g.origY, clampN(g.origH + t, 0.5, 20));
  };
  /* Histogram estimate from the rig: ambient + sun + light contributions
     set the mean, contrast between sources sets the spread. */
  const hist = (() => {
    const sun = scene.timeOfDay === "Night" ? 0 : scene.sunIntensity / 100;
    const contribs = items.filter((i) => i.kind === "light")
      .map((l) => (subj3d ? lightLux(l, subj3d) / 1400 : lightPower01(l) * 0.4));
    const mean = clampN(0.14 + ambient01(scene) * 0.34 + sun * 0.2
      + Math.min(0.42, contribs.reduce((a, c) => a + c, 0) / 5), 0.05, 0.95);
    const spread = clampN(0.1 + (contribs.length > 1
      ? (Math.max(...contribs) - Math.min(...contribs)) / 6 : 0.05), 0.09, 0.3);
    const bins = Array.from({ length: 18 }, (_, i) => {
      const x = i / 17;
      return Math.exp(-((x - mean) ** 2) / (2 * spread * spread))
        + 0.35 * Math.exp(-((x - 0.06) ** 2) / 0.004) * (1 - mean)
        + 0.3 * Math.exp(-((x - 0.96) ** 2) / 0.004) * mean;
    });
    const max = Math.max(...bins, 0.01);
    return { mean, bins: bins.map((b) => b / max) };
  })();
  return (
    <div className="relative overflow-hidden rounded-[4px] bg-[#171208] ring-1 ring-[#f5b95e]/25">
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full cursor-grab touch-none active:cursor-grabbing"
        role="img" aria-label="3D orbit preview of the set — drag to orbit"
        onPointerDown={(e) => {
          pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointersRef.current.size === 2) {
            const [a, b] = [...pointersRef.current.values()];
            pinchRef.current = { d0: Math.max(24, Math.hypot(a!.x - b!.x, a!.y - b!.y)), z0: zoom };
            dragRef.current = null;
          } else {
            dragRef.current = { x: e.clientX, y: e.clientY };
          }
          setSpin(false); (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (gizmoRef.current) {
            gizmoPointRef.current = { clientX: e.clientX, clientY: e.clientY };
            if (!gizmoRafRef.current) gizmoRafRef.current = requestAnimationFrame(applyGizmo);
            return;
          }
          if (pointersRef.current.has(e.pointerId)) {
            pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          }
          if (pinchRef.current && pointersRef.current.size === 2) {
            const [a, b] = [...pointersRef.current.values()];
            const dNow = Math.max(24, Math.hypot(a!.x - b!.x, a!.y - b!.y));
            setZoom(clampN(pinchRef.current.z0 * (dNow / pinchRef.current.d0), 0.55, 2.4));
            return;
          }
          const d = dragRef.current; if (!d) return;
          orbitDeltaRef.current.dx += e.clientX - d.x;
          orbitDeltaRef.current.dy += e.clientY - d.y;
          dragRef.current = { x: e.clientX, y: e.clientY };
          if (orbitRafRef.current) return;
          orbitRafRef.current = requestAnimationFrame(() => {
            orbitRafRef.current = 0;
            const { dx, dy } = orbitDeltaRef.current;
            orbitDeltaRef.current = { dx: 0, dy: 0 };
            if (dx) setYaw((y) => y + dx * 0.45);
            if (dy) setElev((v) => clampN(v + dy * 0.32, 10, 86));
          });
        }}
        onPointerUp={(e) => {
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchRef.current = null;
          if (gizmoRef.current) {
            gizmoPointRef.current = { clientX: e.clientX, clientY: e.clientY };
            applyGizmo();
            gizmoRef.current = null;
          }
          const cand = candidateRef.current; candidateRef.current = null;
          if (cand && onSelect && Math.hypot(e.clientX - cand.x, e.clientY - cand.y) < 6) onSelect(cand.id);
          dragRef.current = null;
        }}
        onPointerCancel={(e) => {
          pointersRef.current.delete(e.pointerId);
          pinchRef.current = null; gizmoRef.current = null;
          candidateRef.current = null; dragRef.current = null;
        }}
        onWheel={(e) => setZoom((z) => clampN(z * (e.deltaY < 0 ? 1.09 : 0.92), 0.55, 2.4))}>
        <defs>
          <linearGradient id="orbit-bg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={env.exterior ? env.sky[0] : "#2c2110"} />
            <stop offset="100%" stopColor={env.exterior ? env.sky[1] : "#171208"} />
          </linearGradient>
          <radialGradient id="orbit-floor" cx="0.5" cy="0.42" r="0.85">
            <stop offset="0%" stopColor={env.ground[0]} /><stop offset="100%" stopColor={env.ground[1]} />
          </radialGradient>
        </defs>
        <rect width={W} height={H} fill="url(#orbit-bg)" />
        {/* location backdrop silhouettes behind the set */}
        {env.exterior && (
          <g opacity="0.55" pointerEvents="none">
            {env.id === "forest" && Array.from({ length: 13 }, (_, i) => {
              const tx = (i / 12) * W, th = 90 + ((i * 53) % 90);
              return <g key={i}>
                <polygon points={`${tx - 34},${H * 0.52} ${tx},${H * 0.52 - th} ${tx + 34},${H * 0.52}`} fill="#24381f" />
                <circle cx={tx} cy={H * 0.52 - th * 0.66} r={24 + (i % 3) * 7} fill="#2e4a28" />
              </g>;
            })}
            {(env.id === "street" || env.id === "neon" || env.id === "rain" || env.id === "rooftop") &&
              Array.from({ length: 10 }, (_, i) => {
                const bx = (i / 10) * W - 8, bh = 70 + ((i * 61) % 110);
                return <g key={i}>
                  <rect x={bx} y={H * 0.52 - bh} width={58} height={bh} fill={scene.timeOfDay === "Night" ? "#10182c" : "#6a7a72"} />
                  {(env.id === "neon" || env.id === "rain") && (
                    <rect x={bx + 10} y={H * 0.52 - bh + 16} width={38} height={12} rx={3} fill="none"
                      stroke={["#ff3d9a", "#22d3ee", "#ff7847", "#a78bfa"][i % 4]} strokeWidth="2.6" />)}
                </g>;
              })}
            {env.id === "beach" && <rect x="0" y={H * 0.4} width={W} height={H * 0.12} fill="#4a9ac4" opacity="0.85" />}
            {env.id === "desert" && (<>
              <ellipse cx={W * 0.18} cy={H * 0.54} rx={W * 0.36} ry={52} fill="#c98f4e" />
              <ellipse cx={W * 0.84} cy={H * 0.56} rx={W * 0.4} ry={62} fill="#b57f42" />
            </>)}
          </g>
        )}
        {!env.exterior && farWalls.map((w) => (
          <polygon key={w.i} points={w.poly} fill={scene.wallColor} opacity="0.34" stroke="#f5b95e" strokeOpacity="0.35" strokeWidth="1.4" />
        ))}
        {!env.exterior && env.id !== "studio" && (() => {
          const wy = -scene.roomW / 2;
          const x0 = -scene.roomL * 0.34, x1 = -scene.roomL * 0.04;
          const z0 = 2.1, z1 = scene.roomH * 0.8;
          const winFill = scene.timeOfDay === "Night" ? "#1c2745"
            : scene.timeOfDay === "Golden Hour" || scene.timeOfDay === "Dusk" ? "#f6b26b" : "#bcd9ea";
          const mid = proj((x0 + x1) / 2, wy, z0), midT = proj((x0 + x1) / 2, wy, z1);
          const leftM = proj(x0, wy, (z0 + z1) / 2), rightM = proj(x1, wy, (z0 + z1) / 2);
          return (
            <g pointerEvents="none">
              <polygon points={pts([proj(x0, wy, z0), proj(x1, wy, z0), proj(x1, wy, z1), proj(x0, wy, z1)])}
                fill={winFill} opacity={scene.timeOfDay === "Night" ? 0.75 : 0.9} stroke="#241a0c" strokeOpacity="0.4" strokeWidth="2" />
              <line x1={mid.sx} y1={mid.sy} x2={midT.sx} y2={midT.sy}
                stroke="#241a0c" strokeOpacity="0.45" strokeWidth="2.4" />
              <line x1={leftM.sx} y1={leftM.sy} x2={rightM.sx} y2={rightM.sy}
                stroke="#241a0c" strokeOpacity="0.45" strokeWidth="2.4" />
            </g>
          );
        })()}
        {env.id === "studio" && (
          <polygon pointerEvents="none" opacity="0.5" fill="#4a4238"
            points={pts([
              proj(-scene.roomL / 2, -scene.roomW / 2, 0), proj(scene.roomL / 2, -scene.roomW / 2, 0),
              proj(scene.roomL / 2, -scene.roomW / 2, scene.roomH), proj(-scene.roomL / 2, -scene.roomW / 2, scene.roomH),
            ])} />
        )}
        {env.id === "forest" && scene.sunIntensity > 0 && (
          <g pointerEvents="none" fill="#ffe9b0" opacity={0.1 + scene.sunIntensity / 700}>
            {[0.16, 0.38, 0.58, 0.8].map((f, i) => (
              <polygon key={i} points={`${W * f},0 ${W * f + 46},0 ${W * f + 150},${H * 0.72} ${W * f + 84},${H * 0.72}`} />
            ))}
          </g>
        )}
        <polygon points={pts(floorPts)} fill="url(#orbit-floor)" stroke="#8a6a34" strokeWidth="2" />
        {Array.from({ length: Math.floor(scene.roomL / 5) + 1 }, (_, i) => {
          const x = -scene.roomL / 2 + i * 5;
          const a = proj(x, -scene.roomW / 2, 0.02), b = proj(x, scene.roomW / 2, 0.02);
          return <line key={`gx${i}`} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="#8a6a34" strokeOpacity="0.28" strokeWidth="1" />;
        })}
        {Array.from({ length: Math.floor(scene.roomW / 5) + 1 }, (_, i) => {
          const y = -scene.roomW / 2 + i * 5;
          const a = proj(-scene.roomL / 2, y, 0.02), b = proj(scene.roomL / 2, y, 0.02);
          return <line key={`gy${i}`} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="#8a6a34" strokeOpacity="0.28" strokeWidth="1" />;
        })}
        {aimLines.map((l) => (
          <line key={`aim-${l.id}`} x1={l.a.sx} y1={l.a.sy} x2={l.b.sx} y2={l.b.sy}
            stroke={l.color} strokeWidth={l.selected ? 2.2 : 1.4}
            strokeDasharray="7 6" opacity={l.opacity} pointerEvents="none" />
        ))}
        {sorted.map(renderItem)}
        {ambient01(scene) > 0 && (
          <rect width={W} height={H} fill="#fff3d6" opacity={ambient01(scene) * 0.13} pointerEvents="none" />
        )}
        {(scene.dust ?? 0) > 2 && (
          <g fill="#ffeecb" pointerEvents="none" opacity={(scene.dust ?? 0) / 100 * 0.55}>
            {Array.from({ length: 40 }, (_, i) => (
              <circle key={i} cx={(i * 97) % W} cy={(i * 61) % H} r={1 + (i % 3) * 0.7} />
            ))}
          </g>
        )}
        {(scene.fog ?? 0) > 2 && <rect width={W} height={H} fill="#e8eef4" opacity={(scene.fog ?? 0) / 100 * 0.22} pointerEvents="none" />}
        {(scene.rain ?? 0) > 2 && (
          <g stroke="#d6e6ff" strokeLinecap="round" opacity={0.3 + (scene.rain ?? 0) / 100 * 0.5} pointerEvents="none">
            {Array.from({ length: Math.round((scene.rain ?? 0) * 1.2) }, (_, i) => {
              const x = (i * 71) % (W + 30) - 15, y = (i * 47) % H;
              return <line key={i} x1={x} y1={y} x2={x - 6} y2={y + 18} strokeWidth="1.2" />;
            })}
          </g>)}
        {selBox.map(([a, b], i) => (
          <line key={`selbox-${i}`} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy}
            stroke="#fff7e8" strokeWidth="1.6" strokeDasharray="6 4" opacity="0.9" pointerEvents="none" />
        ))}
        {onSelect && items.filter((i) => i.kind !== "road" && i.label !== "Rug").map((it) => {
          const c = proj(it.x, it.y, Math.max(0.6, effHeight(it) * 0.55));
          return (
            <circle key={`hit-${it.id}`} cx={c.sx} cy={c.sy}
              r={clampN(scale * 1.15, 18, 36)} fill="transparent" style={{ cursor: "pointer" }}
              onPointerDown={(e) => { candidateRef.current = { id: it.id, x: e.clientX, y: e.clientY }; }}>
              <title>{it.label} — click to select</title>
            </circle>
          );
        })}
        {gizmo && sel3d && (
          <g>
            <circle cx={gizmo.o.sx} cy={gizmo.o.sy} r="5" fill="#fff7e8" stroke="#241a0c" strokeWidth="1.6" pointerEvents="none" />
            {gizmo.axes.map(({ axis, color, end, label: axLabel }) => {
              const dx = end.sx - gizmo.o.sx, dy = end.sy - gizmo.o.sy;
              const len = Math.hypot(dx, dy) || 1;
              const ux = dx / len, uy = dy / len;
              const tip = { x: end.sx + ux * 13, y: end.sy + uy * 13 };
              const left = { x: end.sx - uy * 6.5, y: end.sy + ux * 6.5 };
              const right = { x: end.sx + uy * 6.5, y: end.sy - ux * 6.5 };
              return (
                <g key={axis} style={{ cursor: "grab", touchAction: "none" }}
                  onPointerDown={startGizmo(axis)}
                  onPointerMove={(e) => {
                    if (!gizmoRef.current) return;
                    gizmoPointRef.current = { clientX: e.clientX, clientY: e.clientY };
                    if (!gizmoRafRef.current) gizmoRafRef.current = requestAnimationFrame(applyGizmo);
                  }}
                  onPointerUp={(e) => {
                    if (!gizmoRef.current) return;
                    gizmoPointRef.current = { clientX: e.clientX, clientY: e.clientY };
                    applyGizmo(); gizmoRef.current = null;
                  }}>
                  <title>{`Drag to move ${sel3d.label} along ${axLabel}${axis === "z" ? " (height)" : ""}`}</title>
                  <line x1={gizmo.o.sx} y1={gizmo.o.sy} x2={end.sx} y2={end.sy}
                    stroke="transparent" strokeWidth="20" />
                  <line x1={gizmo.o.sx} y1={gizmo.o.sy} x2={end.sx} y2={end.sy}
                    stroke={color} strokeWidth="3.4" strokeLinecap="round" pointerEvents="none" />
                  <polygon points={`${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`}
                    fill={color} stroke="#fff7e8" strokeWidth="1.2" pointerEvents="none" />
                  <text x={tip.x + ux * 9} y={tip.y + uy * 9 + 4} textAnchor="middle"
                    fontSize="13" fontWeight="800" fill={color} pointerEvents="none"
                    style={{ paintOrder: "stroke", stroke: "#171208", strokeWidth: 3.5 }}>{axLabel}</text>
                </g>
              );
            })}
          </g>
        )}
      </svg>
      <div className="absolute left-3 top-3 flex items-center gap-2 rounded-[3px] bg-black/45 py-1.5 pl-3 pr-3.5 text-[11.5px] font-bold text-[#eec27a] ring-1 ring-[#453a26]">
        <IconMemo name="orbit" size={15} /> 3D ORBIT · {env.label} · Future Scope demo
      </div>
      {/* histogram inset — exposure estimate from the rig */}
      <div className="absolute right-3 top-3 w-32 rounded-[3px] bg-black/55 px-2.5 pb-2 pt-1.5 ring-1 ring-[#453a26] sm:w-36"
        role="img" aria-label={`Histogram estimate, mean exposure ${Math.round(hist.mean * 100)} percent`}>
        <div className="flex items-baseline justify-between text-[10px] font-bold uppercase tracking-[0.12em] text-[#eec27a]">
          <span>Histogram</span><span className="font-mono normal-case tracking-normal text-[#e8dcc2]">{Math.round(hist.mean * 100)}%</span>
        </div>
        <svg viewBox="0 0 108 34" className="mt-1 block w-full" aria-hidden="true">
          {hist.bins.map((b, i) => (
            <rect key={i} x={i * 6} y={34 - b * 32} width={5} height={Math.max(1, b * 32)}
              fill={i < 5 ? "#7aa2c8" : i > 13 ? "#f5b95e" : "#e8dcc2"} opacity="0.9" />
          ))}
        </svg>
        <div className="flex justify-between font-mono text-[9px] text-[#cbbd9c]"><span>shadows</span><span>highlights</span></div>
      </div>
      {/* mini floor-plan inset */}
      <div className="absolute bottom-16 right-3 hidden w-36 rounded-[3px] bg-black/55 p-1.5 ring-1 ring-[#453a26] min-[560px]:block sm:w-44">
        <div className="flex items-baseline justify-between px-0.5 pb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-[#eec27a]">
          <span>Floor plan</span>
          <span className="max-w-[55%] truncate normal-case tracking-normal text-[#e8dcc2]">{sel3d ? sel3d.label : env.label}</span>
        </div>
        <div className="aspect-[4/3] overflow-hidden rounded-[2px]">
          <MiniPlan doc={{ scene, items, shots: [], keys: {} }} />
        </div>
      </div>
      <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={ctrl} aria-label="Reset 3D view"
            onClick={() => { setYaw(-34); setElev(54); setZoom(1); }}>Reset view</button>
          <button type="button" className={ctrl} aria-label="Top view in 3D"
            onClick={() => { setElev(84); setSpin(false); }}>Top</button>
          <button type="button" className={ctrl} aria-label="Front view in 3D"
            onClick={() => { setYaw(0); setElev(16); setSpin(false); }}>Front</button>
          <button type="button" className={ctrl} aria-pressed={spin} aria-label="Toggle 3D auto-rotate"
            onClick={() => setSpin(!spin)}>{spin ? "❚❚ Auto-rotate" : "▶ Auto-rotate"}</button>
          <button type="button" className={ctrl} aria-label="Zoom out in 3D"
            onClick={() => setZoom((z) => clampN(z * 0.85, 0.55, 2.4))}>−</button>
          <button type="button" className={ctrl} aria-label="Zoom in in 3D"
            onClick={() => setZoom((z) => clampN(z * 1.18, 0.55, 2.4))}>+</button>
        </div>
        <div className="flex items-center gap-1 rounded-[3px] bg-black/55 p-1 ring-1 ring-[#453a26]"
          role="group" aria-label="Framing shortcuts — shot sizes">
          <span className="hidden px-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[#eec27a] sm:inline">Frame</span>
          {SHOT_SIZES.map(([code, name, ratio, focal, height]) => (
            <button key={code} type="button"
              aria-label={`Frame a ${name.toLowerCase()} (${code})`}
              title={`${name} — reframes the preview camera on the actor`}
              className="rounded-[3px] px-2 py-1.5 font-mono text-[11.5px] font-bold text-[#e8dcc2] hover:bg-[#372c1b] hover:text-[#fff7e8]"
              onClick={() => {
                if (onShotSize) onShotSize(code, ratio, focal, height);
                else { setZoom(code === "ECU" ? 2.1 : code === "CU" ? 1.7 : code === "MS" ? 1.25 : code === "WS" ? 0.9 : 0.62); setElev(38); setSpin(false); }
              }}>{code}</button>
          ))}
        </div>
      </div>
      <span className="absolute left-3 top-12 hidden rounded-[3px] bg-black/45 px-3 py-1.5 text-[11px] font-semibold text-[#e8dcc2] ring-1 ring-[#453a26] md:block">
        Drag to orbit · scroll / pinch to zoom{onMoveItem ? " · drag gizmo arrows to move · click an object to select" : ""}
      </span>
    </div>
  );
}

/** Before/after lighting comparison — same camera, lights off vs designed. */
function BeforeAfter({ cam, items, scene, exposure, movingIds }: {
  cam: Item | null; items: Item[]; scene: SceneSettings; exposure?: number;
  movingIds?: ReadonlySet<string>;
}) {
  const [pos, setPos] = useState(50);
  const beforeItems = useMemo(
    () => items.map((i) => (i.kind === "light"
      ? { ...i, intensity: 0, power: 0, lightOff: true, solo: false } : i)), [items]);
  const beforeScene = useMemo(
    () => ({ ...scene, houseLights: false, timeOfDay: scene.timeOfDay === "Day" ? "Dusk" : scene.timeOfDay }), [scene]);
  const baRectRef = useRef<DOMRect | null>(null);
  const baRafRef = useRef(0);
  const baXRef = useRef(0);
  const applyPos = () => {
    baRafRef.current = 0;
    const r = baRectRef.current; if (!r) return;
    setPos((prev) => {
      const next = Math.round(clampN(((baXRef.current - r.left) / r.width) * 100, 2, 98) * 2) / 2;
      return next === prev ? prev : next;
    });
  };
  const setFromPointer = (e: RPE<HTMLDivElement>) => {
    if (!baRectRef.current) baRectRef.current = e.currentTarget.getBoundingClientRect();
    baXRef.current = e.clientX;
    if (!baRafRef.current) baRafRef.current = requestAnimationFrame(applyPos);
  };
  return (
    <div>
      <div className="relative touch-none select-none overflow-hidden rounded-[4px] bg-black shadow-[7px_7px_0_rgba(29,25,18,0.18)] ring-1 ring-black/40"
        onPointerDown={(e) => { baRectRef.current = e.currentTarget.getBoundingClientRect(); setFromPointer(e); (e.currentTarget as Element).setPointerCapture?.(e.pointerId); }}
        onPointerMove={(e) => { if (e.buttons) setFromPointer(e); }}
        onPointerUp={() => { baRectRef.current = null; }}
        onPointerCancel={() => { baRectRef.current = null; }}>
        <ViewfinderMemo cam={cam} items={items} scene={scene} dof guides={false} grain={false} exposure={exposure} movingIds={movingIds} />
        <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}>
          <ViewfinderMemo cam={cam} items={beforeItems} scene={beforeScene} dof guides={false} grain={false} exposure={exposure} movingIds={movingIds} />
        </div>
        <span aria-hidden className="absolute inset-y-0 w-[3px] -translate-x-1/2 bg-[#eec27a]" style={{ left: `${pos}%` }} />
        <span aria-hidden className="absolute top-1/2 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-[3px] bg-[#2c2618] text-[15px] font-bold text-[#eec27a] shadow-[7px_7px_0_rgba(29,25,18,0.14)] ring-2 ring-[#f5b95e]"
          style={{ left: `${pos}%` }}>⇔</span>
        <span className="absolute left-3 top-3 rounded-[3px] bg-black/60 px-3 py-1 text-[11px] font-bold tracking-[0.12em] text-white ring-1 ring-white/25">BEFORE · lights off</span>
        <span className="absolute right-3 top-3 rounded-[3px] bg-[#96450a]/90 px-3 py-1 text-[11px] font-bold tracking-[0.12em] text-[#fff7e8] ring-1 ring-[#f5b95e]/60">AFTER · your lighting</span>
      </div>
      <input type="range" min={2} max={98} step={1} value={pos} aria-label="Before after lighting comparison slider"
        className="mt-1.5 w-full" onChange={(e) => setPos(Number(e.target.value))} />
    </div>
  );
}


/* Memoized render layers (smoothness pass): during a drag only the moved
   item re-renders; viewfinder / orbit / thumbnails skip unrelated renders. */
const IconMemo = memo(Icon);
const ViewfinderMemo = memo(Viewfinder);
const ItemShapeMemo = memo(ItemShape);
const PlanLabelsMemo = memo(PlanLabels);
const MiniPlanMemo = memo(MiniPlan);
const CatalogThumbMemo = memo(CatalogThumb);
const Orbit3DMemo = memo(Orbit3D);
const BeforeAfterMemo = memo(BeforeAfter);
const StatCounterMemo = memo(StatCounter);

/* ---------------- app ---------------- */
type Tool = "select" | "wall" | "road" | "pan";
type RightTab = "details" | "shots" | "checks" | "studio";
type MobilePanel = "plan" | "library" | "frame" | "details";
/** Default plan zoom: fill a laptop canvas, stay readable on a phone. */
const FIT_ZOOM = typeof window !== "undefined" && window.innerWidth >= 1700 ? 2.1
  : typeof window !== "undefined" && window.innerWidth >= 1024 ? 1.85 : 1.12;

/* A saved set carries its name twice: the list record and scene.name inside
   the stored doc. Rename/copy must rewrite BOTH, or reopening (and the next
   save/autosave) brings the old name back. Returns null if unreadable. */
function docDataWithName(data: string, name: string): string | null {
  try {
    const parsed = JSON.parse(data) as Doc;
    if (!parsed || typeof parsed !== "object" || !parsed.scene) return null;
    return JSON.stringify({ ...parsed, scene: { ...parsed.scene, name } });
  } catch { return null; }
}
function errText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function App() {
  const queryClient = useQueryClient();
  const [doc, setDoc] = useState<Doc>(() => templateDoc("Two-Shot Dialogue"));
  /* Browser recovery copy (Chapter 1 NFR-03): kept by the 30-second autosave and
     offered for restore on reopening when it is newer than the server copy. */
  const [pendingDraft, setPendingDraft] = useState<{ doc: Doc; savedAt: number; savedId: number | null } | null>(() => {
    try {
      const raw = localStorage.getItem("cbv-draft");
      if (!raw) return null;
      const p = JSON.parse(raw) as { doc?: Doc; savedAt?: number; savedId?: number | null } & Doc;
      /* Corrupted draft (e.g. items:[null]) must degrade, never crash:
         normalizeDoc drops malformed entries; anything worse throws here
         and is caught below, leaving no recovery copy. */
      if (p && isRecord(p.doc) && Array.isArray(p.doc.items))
        return { doc: normalizeDoc(p.doc),
          savedAt: Number.isFinite(p.savedAt) ? (p.savedAt as number) : 0,
          savedId: Number.isFinite(p.savedId) ? (p.savedId as number) : null };
      if (p && Array.isArray(p.items)) return { doc: normalizeDoc(p), savedAt: 0, savedId: null };
    } catch { /* no recovery copy */ }
    return null;
  });
  const [lastAutosave, setLastAutosave] = useState<number | null>(null);
  /* Honest save state: a failed autosave/draft write must never read as
     "Autosaved". Cleared only by a later successful write of the same kind. */
  const [autosaveError, setAutosaveError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [session, setSession] = useState<StoredSession | null>(() => readStoredSession());
  const role: Role | "guest" = session?.user.role ?? "guest";
  const authToken = session?.token;
  /* Login form + where to land after signing in (editor when gated). */
  const [authMode, setAuthMode] = useState<"signin" | "register">("signin");
  const [authForm, setAuthForm] = useState({ name: "", email: "", password: "", role: "owner" as "owner" | "reviewer" });
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const postLoginRef = useRef<"home" | "editor">("editor");
  const [authTransition, setAuthTransition] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  /* Official website start: everyone opens on the product homepage.
     Sign-in is a dedicated page reached from the nav / CTAs, never a
     login wall in front of the site. */
  const [screen, setScreen] = useState<"home" | "editor" | "features" | "about" | "contact" | "faq" | "login">("home");
  const [navOpen, setNavOpen] = useState(false);
  const [contact, setContact] = useState({ name: "", email: "", subject: "", message: "" });
  const [contactErrors, setContactErrors] = useState<Record<string, string>>({});
  const [contactSent, setContactSent] = useState(false);
  const [contactSavedCount, setContactSavedCount] = useState(() => {
    try { const raw = localStorage.getItem("cbv-contact-messages"); const arr = raw ? JSON.parse(raw) : []; return Array.isArray(arr) ? arr.length : 0; }
    catch { return 0; }
  });
  // Home scrolls as a page; the editor is a fixed workspace. Reset the shell
  // scroller on every switch so the editor never opens half-scrolled away.
  useEffect(() => {
    document.querySelector("[data-generated-space-root]")?.scrollTo(0, 0);
    document.querySelector(".ss-page-scroll")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  }, [screen]);
  const [alignGuides, setAlignGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [zoom, setZoom] = useState(FIT_ZOOM);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [snap, setSnap] = useState(true);
  const [showCones, setShowCones] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [activeCat, setActiveCat] = useState("CAST");
  const [planListOpen, setPlanListOpen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>("details");
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("plan");
  /* Pro-editor grammar: Lighting / Scene / Looks left tabs and a
     Plan / 3D / Frame center viewport switcher. */
  const [leftTab, setLeftTab] = useState<"lighting" | "scene" | "looks">("scene");
  const [viewport, setViewport] = useState<"plan" | "3d" | "frame">("plan");
  const [savedLookName, setSavedLookName] = useState("");
  const [vfCamId, setVfCamId] = useState<string | null>(null);
  const [dof, setDof] = useState(true);
  const [grain, setGrain] = useState(true);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [vfOpen, setVfOpen] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  // Laptop-first workspace: resizable, collapsible side panels, remembered between visits.
  const [leftW, setLeftW] = useState(() => {
    try { const v = Number(localStorage.getItem("cbv-left-w")); if (v >= 200 && v <= 440) return v; } catch { /* private mode */ }
    return window.innerWidth >= 1600 ? 264 : window.innerWidth >= 1280 ? 248 : 216;
  });
  const [rightW, setRightW] = useState(() => {
    try { const v = Number(localStorage.getItem("cbv-right-w")); if (v >= 300 && v <= 580) return v; } catch { /* private mode */ }
    return window.innerWidth >= 1600 ? 400 : window.innerWidth >= 1280 ? 364 : 320;
  });
  const [leftOpen, setLeftOpen] = useState(() => { try { return localStorage.getItem("cbv-left-open") !== "0"; } catch { return true; } });
  const [rightOpen, setRightOpen] = useState(() => { try { return localStorage.getItem("cbv-right-open") !== "0"; } catch { return true; } });
  useEffect(() => {
    try {
      localStorage.setItem("cbv-left-w", String(leftW)); localStorage.setItem("cbv-right-w", String(rightW));
      localStorage.setItem("cbv-left-open", leftOpen ? "1" : "0"); localStorage.setItem("cbv-right-open", rightOpen ? "1" : "0");
    } catch { /* private mode */ }
  }, [leftW, rightW, leftOpen, rightOpen]);
  const startPanelResize = (side: "left" | "right") => (e: RPE) => {
    e.preventDefault();
    const startX = e.clientX, startW = side === "left" ? leftW : rightW;
    let raf = 0; let pendingX = e.clientX;
    const apply = () => {
      raf = 0;
      const dx = pendingX - startX;
      if (side === "left") setLeftW(Math.round(Math.min(440, Math.max(200, startW + dx))));
      else setRightW(Math.round(Math.min(580, Math.max(300, startW - dx))));
    };
    const move = (ev: PointerEvent) => {
      pendingX = ev.clientX;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      cancelAnimationFrame(raf); apply();
    };
    window.addEventListener("pointermove", move, { passive: true }); window.addEventListener("pointerup", up);
  };
  const [guides, setGuides] = useState(true);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [modal, setModal] = useState<null | "templates" | "help" | "storyboard" | "saved" | "file" | "equipment" | "callsheet" | "review" | "project" | "admin" | "wow" | "compare" | "recipes" | "report" | "history">(null);
  /* Improvements layer: global search, sticky-nav shrink, recent sets,
     gear comparison, budget shoot-days, presentation remote timer. */
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIdx, setSearchIdx] = useState(0);
  const [navScrolled, setNavScrolled] = useState(false);
  const [renameOpenId, setRenameOpenId] = useState<number | null>(null);
  const [shootDays, setShootDays] = useState(3);
  const [cmpA, setCmpA] = useState({ bodyId: "canon-r5", lensId: "canon-rf24-105", focal: 50 });
  const [cmpB, setCmpB] = useState({ bodyId: "sony-a7iv", lensId: "sony-fe85gm", focal: 85 });
  const [presentSecs, setPresentSecs] = useState(0);
  const [slideSecs, setSlideSecs] = useState(0);
  const [recentSets, setRecentSets] = useState<{ id: number; name: string; at: number }[]>(() => {
    try {
      const raw = localStorage.getItem("cbv-recent-sets");
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((r) => r && typeof r.id === "number").slice(0, 6) : [];
    } catch { return []; }
  });
  const rememberRecent = useCallback((id: number, name: string) => {
    setRecentSets((prev) => {
      const next = [{ id, name, at: Date.now() }, ...prev.filter((r) => r.id !== id)].slice(0, 6);
      try { localStorage.setItem("cbv-recent-sets", JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }, []);
  /* Sticky nav shrinks once the page scrolls (capture: page scrollers are inner divs). */
  useEffect(() => {
    let raf = 0; let last = false;
    const onScroll = (e: Event) => {
      const t = e.target as HTMLElement | Document;
      const top = t instanceof Document ? window.scrollY : (t.scrollTop ?? 0);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const next = top > 28;
        if (next !== last) { last = next; setNavScrolled(next); }
      });
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => { document.removeEventListener("scroll", onScroll, true); cancelAnimationFrame(raf); };
  }, []);
  /* Ctrl/⌘+K opens global search from anywhere, even inside a field. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault(); setSearchQuery(""); setSearchIdx(0); setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  /* Next Level (Future Scope demo): presentation tour + wow tools. */
  const [presentOpen, setPresentOpen] = useState(false);
  const [presentStep, setPresentStep] = useState(0);
  const [presentAuto, setPresentAuto] = useState(true);
  const [presentNotes, setPresentNotes] = useState(false);
  const [moveLabel, setMoveLabel] = useState("");
  const [aiGoal, setAiGoal] = useState<"portrait" | "podcast" | "product">("portrait");
  const [aiNote, setAiNote] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const presentDollyRef = useRef(false);
  const presentTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [clientViewOnly, setClientViewOnly] = useState(false);
  const viewOnly = role === "reviewer" || clientViewOnly;
  /* Guests never edit: the editor routes them to login (demo one-tap). */
  const canEdit = !!session && !viewOnly;
  const [reviewAuthor, setReviewAuthor] = useState("Client");
  const [reviewText, setReviewText] = useState("");
  const [shareCodeInput, setShareCodeInput] = useState("");
  const [activeShareToken, setActiveShareToken] = useState<string | null>(null);
  const [newUser, setNewUser] = useState({ name: "", email: "", role: "reviewer" as "owner" | "reviewer" | "admin", password: "" });
  const [verifyPw, setVerifyPw] = useState({ email: "", password: "" });
  const [newCatalog, setNewCatalog] = useState({ name: "", kind: "prop" as Kind, widthFt: 2, depthFt: 2 });
  const [renameDraft, setRenameDraft] = useState<Record<number, string>>({});
  const [notice, setNotice] = useState("");
  interface HistEntry { label: string; doc: string; at: number }
  const [past, setPast] = useState<HistEntry[]>([]);
  const [future, setFuture] = useState<HistEntry[]>([]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<null | {
    type: "move" | "rotate" | "draw" | "pan"; id?: string;
    startX: number; startY: number; origX: number; origY: number; origRot: number;
    panX: number; panY: number; moved: boolean;
    clientX: number; clientY: number; scale: number; tapDeselect?: boolean;
    baseX?: number; baseY?: number; baseRot?: number;
    historyLabel?: string; historyPushed?: boolean;
  }>(null);
  /* Multi-touch plan gestures: track every active pointer so a second
     finger turns a drag into pinch-zoom + two-finger pan. */
  const planPointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<null | {
    d0: number; z0: number; pan0: { x: number; y: number };
    mid0: { x: number; y: number }; anchor: { x: number; y: number }; scale0: number;
  }>(null);
  const [drawPreview, setDrawPreviewState] = useState<null | { x1: number; y1: number; x2: number; y2: number }>(null);
  const drawPreviewRef = useRef<typeof drawPreview>(null);
  const setDrawPreview = (v: typeof drawPreview) => { drawPreviewRef.current = v; setDrawPreviewState(v); };
  const importRef = useRef<HTMLInputElement | null>(null);

  const { scene, items, shots, keys } = doc;
  const cameras = useMemo(() => items.filter((i) => i.kind === "camera"), [items]);
  const cast = useMemo(() => items.filter((i) => i.kind === "cast"), [items]);
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const vfCam = cameras.find((c) => c.id === vfCamId) ?? cameras[0] ?? null;

  const renderedItems = useMemo(() => items.map((it) => {
    const k = interpKeys(keys[it.id], time);
    return k ? { ...it, x: k.x, y: k.y, rot: k.rot } : it;
  }), [items, keys, time]);
  const selectedRendered = selected
    ? renderedItems.find((i) => i.id === selected.id) ?? selected : null;
  /* Cast whose keyframes are actually moving right now — they get the
     walk cycle in every live preview; paused playback stands still. */
  const movingIds = useMemo(() => {
    const out = new Set<string>();
    if (!playing) return out;
    for (const it of items) {
      if (it.kind !== "cast") continue;
      const a = interpKeys(keys[it.id], time);
      const b = interpKeys(keys[it.id], Math.min(scene.length, time + 0.14));
      if (a && b && Math.hypot(b.x - a.x, b.y - a.y) > 0.015) out.add(it.id);
    }
    return out;
  }, [items, keys, time, playing, scene.length]);


  useEffect(() => {
    if (!playing) return;
    let raf = 0; let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 0 : Math.min(0.08, Math.max(0, (now - last) / 1000)); last = now;
      setTime((t) => {
        const nt = t + dt;
        if (nt >= scene.length) { if (loop) return nt % scene.length; setPlaying(false); return scene.length; }
        return nt;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, scene.length, loop]);

  const flashTimerRef = useRef(0);
  const flash = (msg: string) => {
    setNotice(msg);
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setNotice(""), 3200);
  };
  /* ---- session lifecycle ---- */
  const applySession = (next: StoredSession | null) => {
    setSession(next);
    try {
      if (next) localStorage.setItem("cbv-session", JSON.stringify(next));
      else localStorage.removeItem("cbv-session");
      localStorage.removeItem("cbv-role"); /* legacy demo switcher key */
    } catch { /* private mode — session lasts for this tab only */ }
    queryClient.invalidateQueries();
  };
  const signInWith = async (email: string, password: string, land: "home" | "editor") => {
    setAuthBusy(true); setAuthError("");
    try {
      const r = await api.authLogin({ email: email.trim(), password });
      if (!r.ok || !r.session) { setAuthError(r.message); return false; }
      applySession(r.session);
      setReviewAuthor(r.session.user.name);
      setScreen(land);
      if (!prefersReducedMotion()) {
        setAuthTransition(`Signed in as ${r.session.user.name} — ${ROLE_LABEL[r.session.user.role]}`);
        window.setTimeout(() => setAuthTransition(null), 1200);
      }
      flash(`Signed in as ${r.session.user.name} — ${ROLE_LABEL[r.session.user.role]}.`);
      return true;
    } catch (err) {
      setAuthError(errText(err, "Sign-in failed — try again."));
      return false;
    } finally { setAuthBusy(false); }
  };
  const demoSignIn = (account: (typeof DEMO_ACCOUNTS)[number], land: "home" | "editor" = "editor") => {
    setAuthMode("signin");
    setAuthForm((f) => ({ ...f, email: account.email, password: DEMO_PASSWORD }));
    void signInWith(account.email, DEMO_PASSWORD, land);
  };
  const submitAuth = async () => {
    const email = authForm.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setAuthError("Please enter a valid email address."); return; }
    if (authMode === "register" && !authForm.name.trim()) { setAuthError("Please enter your name."); return; }
    if (authForm.password.length < 8) { setAuthError("Password must be at least 8 characters."); return; }
    if (authMode === "signin") { await signInWith(email, authForm.password, screen === "editor" ? "editor" : postLoginRef.current); return; }
    setAuthBusy(true); setAuthError("");
    try {
      const r = await api.authRegister({ name: authForm.name.trim(), email, password: authForm.password, role: authForm.role });
      if (!r.ok || !r.session) { setAuthError(r.message); return; }
      applySession(r.session);
      setReviewAuthor(r.session.user.name);
      setScreen(screen === "editor" ? "editor" : postLoginRef.current);
      if (!prefersReducedMotion()) {
        setAuthTransition(`Welcome, ${r.session.user.name} — ${ROLE_LABEL[r.session.user.role]}`);
        window.setTimeout(() => setAuthTransition(null), 1200);
      }
      flash(r.message);
    } catch (err) { setAuthError(errText(err, "Could not create the account — try again.")); }
    finally { setAuthBusy(false); }
  };
  const signOut = async () => {
    const token = session?.token;
    applySession(null);
    setClientViewOnly(false); setActiveShareToken(null);
    postLoginRef.current = "editor";
    setNavOpen(false);
    setScreen("home");
    flash("Signed out. You are back on the StudioSim homepage.");
    if (token) { try { await api.authLogout({ token }); } catch { /* already gone */ } }
  };
  const goLogin = (land: "home" | "editor" = "home", mode: "signin" | "register" = "signin") => {
    postLoginRef.current = land; setAuthMode(mode); setAuthError(""); setNavOpen(false); setScreen("login");
  };
  /* Validate a restored session once on load: expired/revoked/deactivated
     falls back to signed-out safely instead of trusting localStorage. */
  useEffect(() => {
    const stored = readStoredSession();
    if (!stored) return;
    let live = true;
    api.authMe({ token: stored.token }).then((r) => {
      if (!live) return;
      if (!r.user) { applySession(null); setScreen("home"); flash("Your session expired — please sign in again from the top right."); }
      else if (r.user.role !== stored.user.role || r.user.name !== stored.user.name)
        applySession({ ...stored, user: r.user });
    }).catch(() => { /* offline — keep the local session until expiry */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pushHistory = useCallback((label = "Edit set") => {
    setPast((p) => [...p.slice(-59), { label, doc: JSON.stringify(doc), at: Date.now() }]); setFuture([]);
  }, [doc]);
  const undo = () => {
    const prev = past[past.length - 1]; if (!prev) return;
    setFuture((f) => [{ label: prev.label, doc: JSON.stringify(doc), at: Date.now() }, ...f]);
    setPast(past.slice(0, -1));
    setDoc(normalizeDoc(JSON.parse(prev.doc) as Doc)); setSelectedId(null);
  };
  const redo = () => {
    const nxt = future[0]; if (!nxt) return;
    setPast((p) => [...p, { label: nxt.label, doc: JSON.stringify(doc), at: Date.now() }]);
    setFuture(future.slice(1));
    setDoc(normalizeDoc(JSON.parse(nxt.doc) as Doc)); setSelectedId(null);
  };
  /** Jump straight to any point in the undo history list. */
  const jumpHistory = (index: number) => {
    const entry = past[index]; if (!entry) return;
    const after = past.slice(index + 1);
    setFuture([
      ...after.map((e) => ({ label: e.label, doc: e.doc, at: e.at })),
      { label: entry.label, doc: JSON.stringify(doc), at: Date.now() },
      ...future,
    ]);
    setPast(past.slice(0, index));
    setDoc(normalizeDoc(JSON.parse(entry.doc) as Doc)); setSelectedId(null);
    flash(`Back to before: ${entry.label}`);
  };

  const updateItem = (id: string, patch: Partial<Item>) => {
    if (!canEdit) return;
    setDoc((d) => {
      const base = d.items.find((i) => i.id === id);
      if (!base) return d;
      /* Moving/rotating a keyframed item shifts its whole track by the
         same delta. Otherwise the plan/Frame keep rendering the track
         position and the drag looks stuck while the base item moves. */
      const dx = patch.x !== undefined ? patch.x - base.x : 0;
      const dy = patch.y !== undefined ? patch.y - base.y : 0;
      const drot = patch.rot !== undefined ? angleDiff(patch.rot, base.rot) : 0;
      const track = d.keys[id];
      const shiftedTrack = track?.length && (dx !== 0 || dy !== 0 || drot !== 0)
        ? track.map((k) => {
            const c = clampInside({ ...base, x: k.x + dx, y: k.y + dy,
              rot: ((k.rot + drot) % 360 + 360) % 360 }, d.scene);
            return { ...k, x: c.x, y: c.y, rot: c.rot };
          })
        : null;
      let next = d.items.map((i) => (i.id === id ? clampInside({ ...i, ...patch }, d.scene) : i));
      /* Auto face aim: every light tracks the lead actor's face as the
         actor or the lights move (manual aim on one light still wins
         for that edit). */
      if (d.scene.autoFaceAim) {
        const subj = next.find((i) => i.kind === "cast" && i.label !== "Dog" && !i.label.includes("Crowd"));
        if (subj) {
          next = next.map((i) => (i.kind === "light" && !(i.id === id && patch.rot !== undefined)
            ? { ...i, rot: Math.round(bearing(i.x, i.y, subj.x, subj.y)) } : i));
        }
      }
      return shiftedTrack
        ? { ...d, items: next, keys: { ...d.keys, [id]: shiftedTrack } }
        : { ...d, items: next };
    });
  };
  const updateScene = (patch: Partial<SceneSettings>) => {
    if (!canEdit) return;
    setDoc((d) => {
      const scene = clampRoomFt({ ...d.scene, ...patch });
      return { ...d, scene, items: d.items.map((i) => clampInside(i, scene)) };
    });
  };

  const addFromLibrary = (e: LibEntry, at?: { x: number; y: number }) => {
    if (!canEdit) { flash("Reviewers can view, comment and approve — only the owner edits a set."); return; }
    if (e.kind === "light" && items.filter((i) => i.kind === "light").length >= 8) {
      flash("Placed lights 8/8 — remove a light before adding another."); return;
    }
    pushHistory(`Add ${e.label}`);
    const n = items.filter((i) => i.kind === e.kind).length;
    const it = mkItem(e, at?.x ?? (n % 5 - 2) * 2.4, at?.y ?? (n % 3) * 2.4 - 1,
      e.kind === "camera" || e.kind === "light" ? 0 : 0);
    if (e.kind === "cast") it.label = `${e.label.replace(" Actor", "")} ${String.fromCharCode(65 + cast.length)}`;
    if (e.kind === "camera") it.label = `Cam ${String.fromCharCode(65 + cameras.length)} — ${e.bodyId ? bodyById(e.bodyId).name.replace(" (drone)", "") : e.label.replace(" Camera", "")}`;
    const placed = clampInside(it, scene);
    setDoc((d) => ({ ...d, items: [...d.items, placed] }));
    setSelectedId(placed.id);
    if (e.kind === "camera") setVfCamId(it.id);
    flash(`${it.label} added — drag it into place.`);
  };

  const deleteItem = (id: string) => {
    if (!canEdit) return;
    pushHistory(`Delete ${items.find((i) => i.id === id)?.label ?? "item"}`);
    setDoc((d) => ({
      ...d, items: d.items.filter((i) => i.id !== id),
      shots: d.shots.filter((s) => s.cameraId !== id),
      keys: Object.fromEntries(Object.entries(d.keys).filter(([k]) => k !== id)),
    }));
    if (selectedId === id) setSelectedId(null);
  };
  const duplicateItem = (it: Item) => {
    if (!canEdit) return;
    if (it.kind === "light" && items.filter((i) => i.kind === "light").length >= 8) {
      flash("Placed lights 8/8 — remove a light before duplicating another."); return;
    }
    pushHistory(`Duplicate ${it.label}`);
    const copy = clampInside({ ...it, id: nid(), x: it.x + 2.5, y: it.y + 2.5, label: `${it.label} copy` }, scene);
    setDoc((d) => ({ ...d, items: [...d.items, copy] }));
    setSelectedId(copy.id);
  };

  const attachBody = (cam: Item, bodyId: string) => {
    if (!canEdit) return;
    pushHistory(`Attach body ${bodyById(bodyId).name}`);
    const body = bodyById(bodyId);
    let lens = lensById(cam.lensId);
    let note = "";
    if (lensFit(body, lens) === null) {
      lens = lensById(body.defaultLens);
      note = ` ${lensById(cam.lensId).short} does not fit the ${body.mount} mount, so ${lens.short} was attached instead.`;
    }
    const isoOptions = [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 102400].filter((v) => v <= body.maxIso);
    updateItem(cam.id, {
      bodyId: body.id, lensId: lens.id,
      bodyPrice: body.price, bodyRent: body.rent,
      lensPrice: lens.price, lensRent: lens.rent,
      focal: Math.min(lens.maxF, Math.max(lens.minF, cam.focal)),
      aperture: Math.max(cam.aperture, lens.maxAp),
      iso: isoOptions.includes(cam.iso) ? cam.iso : (isoOptions[isoOptions.length - 1] ?? 800),
    });
    flash(`${body.name} attached (${body.sensor}, ${body.mount} mount).${note}`);
  };
  const attachLens = (cam: Item, lensId: string) => {
    if (!canEdit) return;
    pushHistory(`Attach lens ${lensById(lensId).short}`);
    const lens = lensById(lensId);
    const fit = lensFit(bodyById(cam.bodyId), lens);
    updateItem(cam.id, {
      lensId: lens.id, lensPrice: lens.price, lensRent: lens.rent,
      focal: Math.min(lens.maxF, Math.max(lens.minF, cam.focal)),
      aperture: Math.max(cam.aperture, lens.maxAp),
    });
    flash(`${lens.name} attached${fit === "adapter" ? " via adapter" : ""} — ${lens.minF === lens.maxF ? `${lens.minF}mm prime` : `${lens.minF}–${lens.maxF}mm`}, max f/${lens.maxAp}.`);
  };

  const attachLightModel = (item: Item, gearId: string) => {
    if (!canEdit) return;
    const def = lightById(gearId);
    pushHistory(`Attach light ${def.name}`);
    const modifier = def.modifiers.includes(item.modifier ?? "bare") ? (item.modifier ?? "bare") : def.modifiers[0]!;
    updateItem(item.id, {
      gearId, modifier, power: def.watts,
      tempK: Math.min(def.cctMax, Math.max(def.cctMin, item.tempK)),
      price: def.price, rentPrice: def.rent,
    });
    flash(`${def.name} attached — ${def.watts}W, ${def.lux1m.toLocaleString("en-IN")} lux @1m bare, CRI ${def.cri}. Dimmer now drives real lux.`);
  };
  const attachMicModel = (item: Item, gearId: string) => {
    if (!canEdit) return;
    const def = micById(gearId);
    pushHistory(`Attach mic ${def.name}`);
    updateItem(item.id, {
      gearId, pattern: def.switchable ? item.pattern : def.pattern,
      gain: def.recGain, price: def.price, rentPrice: def.rent,
    });
    flash(`${def.name} attached — ${patternLabel(def.pattern)}, ${def.freq}, gain set to the recommended ${def.recGain} dB.`);
  };

  /* plan coordinates — the viewBox follows the canvas aspect so a portrait
     phone fills the width with the room instead of letterboxing it small. */
  const [planAspect, setPlanAspect] = useState(() =>
    typeof window !== "undefined" ? Math.max(0.4, Math.min(2.4, window.innerWidth / Math.max(1, window.innerHeight))) : 1.5);
  useEffect(() => {
    const measure = () => {
      const r = svgRef.current?.getBoundingClientRect();
      if (r && r.width > 40 && r.height > 40) {
        const a = Math.max(0.4, Math.min(2.4, r.width / r.height));
        setPlanAspect((prev) => (Math.abs(prev - a) > 0.02 ? a : prev));
      }
    };
    measure();
    const t = window.setTimeout(measure, 80);
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => { window.clearTimeout(t); window.removeEventListener("resize", measure); window.removeEventListener("orientationchange", measure); };
  }, [screen, mobilePanel]);
  const vbW = (planAspect < 1 ? 46 : 68) / zoom;
  const vbH = vbW / planAspect;
  const vbX = pan.x - vbW / 2, vbY = pan.y - vbH / 2;
  const planRectRef = useRef<DOMRect | null>(null);
  const toPlan = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current; if (!svg) return { x: 0, y: 0 };
    // During a drag the canvas cannot move, so reuse the rect captured on
    // pointer-down instead of forcing a layout read on every move event.
    const r = planRectRef.current ?? svg.getBoundingClientRect();
    const scale = Math.min(r.width / vbW, r.height / vbH);
    const ox = (r.width - vbW * scale) / 2, oy = (r.height - vbH * scale) / 2;
    return { x: vbX + (e.clientX - r.left - ox) / scale, y: vbY + (e.clientY - r.top - oy) / scale, scale };
  };
  const snapV = (v: number) => (snap ? Math.round(v * 2) / 2 : Math.round(v * 10) / 10);
  const zoomAnimRef = useRef(0);
  const zoomFallbackRef = useRef(0);
  const wheelZoomRef = useRef({ raf: 0, factor: 1, clientX: 0, clientY: 0 });
  /** Smooth eased zoom (buttons / Fit / keys); wheel zoom stays cursor-anchored. */
  const animateZoom = (target: number, targetPan?: { x: number; y: number }) => {
    cancelAnimationFrame(zoomAnimRef.current);
    window.clearTimeout(zoomFallbackRef.current);
    if (prefersReducedMotion()) { setZoom(target); if (targetPan) setPan(targetPan); return; }
    const z0 = zoom, p0 = pan, p1 = targetPan ?? pan;
    let t0: number | null = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(zoomFallbackRef.current);
      setZoom(target); setPan(p1);
    };
    /* If rAF is throttled or its clock differs, still land on the target
       instead of leaving the zoom label/plan stuck at the old value. */
    zoomFallbackRef.current = window.setTimeout(finish, 360);
    const step = (now: number) => {
      if (done) return;
      if (t0 === null) t0 = now;
      const f = Math.min(1, Math.max(0, (now - t0) / 280));
      const e = 1 - Math.pow(1 - f, 3);
      setZoom(z0 + (target - z0) * e);
      setPan({ x: p0.x + (p1.x - p0.x) * e, y: p0.y + (p1.y - p0.y) * e });
      if (f < 1) zoomAnimRef.current = requestAnimationFrame(step);
      else finish();
    };
    zoomAnimRef.current = requestAnimationFrame(step);
  };

  /** Register a plan pointer; a second finger starts pinch-zoom/pan and
      cancels any single-finger drag so the set never jumps. */
  const beginPlanPointer = (e: RPE): boolean => {
    planPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (planPointersRef.current.size < 2) return false;
    const [a, b] = [...planPointersRef.current.values()];
    if (!a || !b) return false;
    dragRef.current = null;
    setDrawPreview(null);
    setAlignGuides({ v: [], h: [] });
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const anchor = toPlan({ clientX: mid.x, clientY: mid.y });
    pinchRef.current = {
      d0: Math.max(24, Math.hypot(a.x - b.x, a.y - b.y)), z0: zoom,
      pan0: { ...pan }, mid0: mid, anchor: { x: anchor.x, y: anchor.y },
      scale0: anchor.scale ?? 8,
    };
    return true;
  };
  const applyPinch = () => {
    const pinch = pinchRef.current;
    const pts = [...planPointersRef.current.values()];
    if (!pinch || pts.length < 2) return;
    const [a, b] = pts;
    if (!a || !b) return;
    const d = Math.max(24, Math.hypot(a.x - b.x, a.y - b.y));
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const nz = Math.min(3.2, Math.max(0.45, pinch.z0 * (d / pinch.d0)));
    const scaleNew = pinch.scale0 * (nz / pinch.z0);
    setZoom(nz);
    setPan({
      x: pinch.anchor.x - (pinch.anchor.x - pinch.pan0.x) * (pinch.z0 / nz) - (mid.x - pinch.mid0.x) / scaleNew,
      y: pinch.anchor.y - (pinch.anchor.y - pinch.pan0.y) * (pinch.z0 / nz) - (mid.y - pinch.mid0.y) / scaleNew,
    });
  };

  const onItemDown = (e: RPE, it: Item) => {
    if (e.pointerType === "mouse" && e.button !== 0) return; // middle/right drag pans (handled on the plan)
    e.stopPropagation();
    planRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
    if (beginPlanPointer(e)) return;
    const p = toPlan(e);
    setSelectedId(it.id);
    if (it.kind === "camera") setVfCamId(it.id);
    if (viewOnly || tool === "wall" || tool === "road") return;
    const isHandle = (e.target as Element).getAttribute("data-rotate-handle") === "1";
    const base = items.find((i) => i.id === it.id) ?? it;
    dragRef.current = {
      type: isHandle ? "rotate" : "move", id: it.id,
      startX: p.x, startY: p.y, origX: it.x, origY: it.y, origRot: it.rot,
      baseX: base.x, baseY: base.y, baseRot: base.rot,
      historyLabel: `Move / rotate ${it.label}`, historyPushed: false,
      panX: pan.x, panY: pan.y, moved: false,
      clientX: e.clientX, clientY: e.clientY, scale: p.scale ?? 8,
    };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const onPlanDown = (e: RPE) => {
    planRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
    if (beginPlanPointer(e)) return;
    const p = toPlan(e);
    const base = {
      startX: p.x, startY: p.y, origX: 0, origY: 0, origRot: 0,
      panX: pan.x, panY: pan.y, moved: false,
      clientX: e.clientX, clientY: e.clientY, scale: p.scale ?? 8,
    };
    if (!viewOnly && (tool === "wall" || tool === "road")) {
      dragRef.current = { ...base, type: "draw", startX: snapV(p.x), startY: snapV(p.y) };
      setDrawPreview({ x1: snapV(p.x), y1: snapV(p.y), x2: snapV(p.x), y2: snapV(p.y) });
      return;
    }
    /* One finger on empty plan pans (select tool too); a clean tap with no
       travel still deselects, decided on pointer-up. */
    dragRef.current = {
      ...base, type: "pan",
      tapDeselect: tool === "select" && e.button === 0,
    };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const dragRafRef = useRef(0);
  const dragPointRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const applyPlanMove = (pt: { clientX: number; clientY: number }) => {
    const drag = dragRef.current; if (!drag) return;
    if ((drag.type === "move" || drag.type === "rotate") && !drag.historyPushed) {
      drag.historyPushed = true;
      pushHistory(drag.historyLabel ?? "Move / rotate item");
    }
    const p = toPlan(pt);
    if (Math.hypot(pt.clientX - drag.clientX, pt.clientY - drag.clientY) > 5) drag.moved = true;
    if (drag.type === "move" && drag.id) {
      const moving = renderedItems.find((i) => i.id === drag.id);
      let nx = snapV(drag.origX + (p.x - drag.startX));
      let ny = snapV(drag.origY + (p.y - drag.startY));
      const v: number[] = [], h: number[] = [];
      if (moving && snap) {
        let snappedX = false, snappedY = false;
        for (const o of renderedItems) {
          if (o.id === moving.id || o.kind === "road") continue;
          if (!snappedX) {
            for (const target of [o.x, o.x - o.w / 2, o.x + o.w / 2]) {
              for (const edge of [nx, nx - moving.w / 2, nx + moving.w / 2]) {
                if (Math.abs(target - edge) < 0.42) {
                  nx += target - edge; v.push(target); snappedX = true; break;
                }
              }
              if (snappedX) break;
            }
          }
          if (!snappedY) {
            for (const target of [o.y, o.y - o.h / 2, o.y + o.h / 2]) {
              for (const edge of [ny, ny - moving.h / 2, ny + moving.h / 2]) {
                if (Math.abs(target - edge) < 0.42) {
                  ny += target - edge; h.push(target); snappedY = true; break;
                }
              }
              if (snappedY) break;
            }
          }
          if (snappedX && snappedY) break;
        }
      }
      setAlignGuides((prev) =>
        prev.v.length === v.length && prev.h.length === h.length &&
        prev.v.every((x, i) => x === v[i]) && prev.h.every((y, i) => y === h[i])
          ? prev : { v, h });
      const fx = Math.round(nx * 20) / 20, fy = Math.round(ny * 20) / 20;
      if (moving && (moving.x !== fx || moving.y !== fy)) {
        const desired = clampInside({ ...moving, x: fx, y: fy }, scene);
        updateItem(drag.id, {
          x: (drag.baseX ?? moving.x) + (desired.x - drag.origX),
          y: (drag.baseY ?? moving.y) + (desired.y - drag.origY),
        });
      }
    } else if (drag.type === "rotate" && drag.id) {
      const it = renderedItems.find((i) => i.id === drag.id); if (!it) return;
      let rot = bearing(it.x, it.y, p.x, p.y);
      if (snap) rot = Math.round(rot / 5) * 5;
      const fr = ((Math.round(rot) % 360) + 360) % 360;
      if (Math.round(it.rot) !== fr) {
        updateItem(drag.id, {
          rot: (((drag.baseRot ?? it.rot) + angleDiff(fr, drag.origRot)) % 360 + 360) % 360,
        });
      }
    } else if (drag.type === "pan") {
      if (!drag.moved) return; // still a possible tap
      /* Client-delta pan: stable regardless of the pan state mid-gesture. */
      setPan({
        x: drag.panX - (pt.clientX - drag.clientX) / drag.scale,
        y: drag.panY - (pt.clientY - drag.clientY) / drag.scale,
      });
    } else if (drag.type === "draw") {
      setDrawPreview({ x1: drag.startX, y1: drag.startY, x2: snapV(p.x), y2: snapV(p.y) });
    }
  };
  /** Pointer events can fire far faster than the display refreshes; keep only
      the latest point and apply it once per animation frame (60fps drag). */
  const onPlanMove = (e: RPE) => {
    if (planPointersRef.current.has(e.pointerId)) {
      planPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinchRef.current) { applyPinch(); return; }
    if (!dragRef.current) return;
    dragPointRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (dragRafRef.current) return;
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = 0;
      const pt = dragPointRef.current; dragPointRef.current = null;
      if (pt) applyPlanMove(pt);
    });
  };
  const onPlanUp = (e?: RPE) => {
    if (e) planPointersRef.current.delete(e.pointerId);
    else planPointersRef.current.clear();
    if (planPointersRef.current.size < 2) pinchRef.current = null;
    if (pinchRef.current) return;
    cancelAnimationFrame(dragRafRef.current); dragRafRef.current = 0;
    const pendingPt = dragPointRef.current; dragPointRef.current = null;
    if (pendingPt && dragRef.current) applyPlanMove(pendingPt);
    planRectRef.current = null;
    const drag = dragRef.current; dragRef.current = null;
    setAlignGuides({ v: [], h: [] });
    if (drag?.type === "pan" && drag.tapDeselect && !drag.moved) setSelectedId(null);
    if (drag?.type === "draw" && drawPreviewRef.current) {
      const { x1, y1, x2, y2 } = drawPreviewRef.current;
      const len = Math.hypot(x2 - x1, y2 - y1);
      setDrawPreview(null);
      if (len >= 2) {
        pushHistory();
        const entry = findLib(tool === "wall" ? "Wall" : "Road");
        const it = mkItem(entry, (x1 + x2) / 2, (y1 + y2) / 2,
          Math.round((Math.atan2(x2 - x1, -(y2 - y1)) / D2R + 90 + 360) % 360));
        it.w = Math.round(len * 2) / 2;
        if (tool === "road") { it.h = it.w; it.w = 14; }
        const placed = clampInside(it, scene);
        setDoc((d) => ({ ...d, items: [...d.items, placed] }));
        setSelectedId(placed.id);
        flash(`${tool === "wall" ? "Wall" : "Road"} drawn — ${fmtLen(len, scene.units)} long.`);
      }
    }
  };

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
      if (presentOpen) return; // presentation tour owns the keyboard
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const mod = e.metaKey || e.ctrlKey;
      if (!canEdit && !["?", "Escape", "+", "=", "-", "_", "0", "[", "]"].includes(e.key)) return;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); if (selected) duplicateItem(selected); }
      else if (mod) return;
      else if ((e.key === "Delete" || e.key === "Backspace") && selectedId) deleteItem(selectedId);
      else if (e.key.toLowerCase() === "r" && selected) updateItem(selected.id, { rot: (selected.rot + (e.shiftKey ? 345 : 15)) % 360 });
      else if (e.key.toLowerCase() === "g") { setSnap((v) => !v); flash(snap ? "Snap off — free placement." : "Snap on — grid + alignment guides."); }
      else if (e.key.toLowerCase() === "v") setTool("select");
      else if (e.key.toLowerCase() === "h") setTool("pan");
      else if (e.key === "[") setLeftOpen((o) => !o);
      else if (e.key === "]") setRightOpen((o) => !o);
      else if (e.key === "?" ) setModal("help");
      else if (e.key === "+" || e.key === "=") animateZoom(Math.min(3.2, zoom * 1.25));
      else if (e.key === "-" || e.key === "_") animateZoom(Math.max(0.45, zoom * 0.8));
      else if (e.key === "0") animateZoom(FIT_ZOOM, { x: 0, y: 0 });
      else if (e.key === "Escape") { setSelectedId(null); setModal(null); }
      else if (selected && e.key.startsWith("Arrow")) {
        e.preventDefault();
        const s = e.shiftKey ? 2 : 0.5;
        updateItem(selected.id, {
          x: selected.x + (e.key === "ArrowRight" ? s : e.key === "ArrowLeft" ? -s : 0),
          y: selected.y + (e.key === "ArrowDown" ? s : e.key === "ArrowUp" ? -s : 0),
        });
      }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* persistence */
  const scenesQuery = useQuery({
    queryKey: ["scenes", session?.user.id ?? "guest"],
    queryFn: () => api.listScenes({ authToken }),
    enabled: role === "owner" || role === "admin",
  });
  const saveMut = useMutation({
    mutationFn: (_vars: { auto?: boolean }) => api.saveScene({ id: savedId, name: scene.name, data: JSON.stringify(doc), authToken }),
    onSuccess: (r, vars) => {
      setSavedId(r.scene.id); rememberRecent(r.scene.id, r.scene.name);
      setAutosaveError(null); setLastAutosave(Date.now());
      if (!vars.auto) flash(`Saved “${r.scene.name}”.`);
      queryClient.invalidateQueries({ queryKey: ["scenes"] });
    },
    onError: (err, vars) => {
      const msg = errText(err, "unknown error");
      if (vars.auto) {
        setAutosaveError(msg);
        flash(`Autosave failed: ${msg} Your latest changes are not saved yet — press Save to retry.`);
      } else flash(`Save failed: ${msg}`);
    },
  });
  const deleteSceneMut = useMutation({
    mutationFn: (id: number) => api.deleteScene({ id, authToken }),
    onSuccess: (_r, id) => {
      if (savedId === id) setSavedId(null);
      queryClient.invalidateQueries({ queryKey: ["scenes"] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      queryClient.invalidateQueries({ queryKey: ["shareLinks"] });
      flash("Saved scene deleted.");
    },
    onError: (err) => flash(`Could not delete that scene: ${errText(err, "try again")}`),
  });
  const docRef = useRef(doc); docRef.current = doc;
  const savedIdRef = useRef(savedId); savedIdRef.current = savedId;
  const canEditRef = useRef(canEdit); canEditRef.current = canEdit;
  const screenRef = useRef(screen); screenRef.current = screen;
  /* NFR-03: autosave every 30 seconds — browser recovery copy always, server copy
     too once the set has been saved. A refresh loses at most 30 seconds of work. */
  useEffect(() => {
    const t = setInterval(() => {
      if (screenRef.current !== "editor") return;
      const now = Date.now();
      try {
        localStorage.setItem("cbv-draft", JSON.stringify({ doc: docRef.current, savedAt: now, savedId: savedIdRef.current }));
        setDraftError(null);
        if (savedIdRef.current == null) setLastAutosave(now);
      } catch {
        setDraftError("Browser storage is full or blocked, so the recovery copy could not be written.");
        flash("Autosave warning: browser storage is full or blocked — press Save to keep this set.");
      }
      if (savedIdRef.current != null && canEditRef.current) saveMut.mutate({ auto: true });
    }, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* Debounced recovery copy: writes ~1.2s after editing pauses, on idle time,
     so a crash loses seconds — without stringifying the doc mid-drag. */
  useEffect(() => {
    if (screen !== "editor") return;
    const t = window.setTimeout(() => {
      const write = () => {
        try {
          localStorage.setItem("cbv-draft",
            JSON.stringify({ doc: docRef.current, savedAt: Date.now(), savedId: savedIdRef.current }));
          setDraftError(null);
        } catch {
          setDraftError("Browser storage is full or blocked, so the recovery copy could not be written.");
        }
      };
      if ("requestIdleCallback" in window) window.requestIdleCallback(write, { timeout: 2000 });
      else write();
    }, 1200);
    return () => window.clearTimeout(t);
  }, [doc, screen]);
  /* Discard the recovery copy silently when the server copy is newer. */
  useEffect(() => {
    if (!pendingDraft || pendingDraft.savedId == null || !scenesQuery.data) return;
    const server = scenesQuery.data.scenes.find((x) => x.id === pendingDraft.savedId);
    if (server && new Date(server.updated_at).getTime() >= pendingDraft.savedAt) setPendingDraft(null);
  }, [pendingDraft, scenesQuery.data]);
  const reviewsQuery = useQuery({
    queryKey: ["reviews", savedId, activeShareToken],
    queryFn: () => api.listReviews({ sceneId: savedId, sceneName: scene.name, token: activeShareToken ?? undefined, authToken }),
    enabled: modal === "review",
  });
  const reviewMut = useMutation({
    mutationFn: (status: "comment" | "approved" | "changes") =>
      api.addReview({ sceneId: savedId, sceneName: scene.name, author: session?.user.name || reviewAuthor || "Client", text: reviewText.trim() || (status === "approved" ? "Approved this layout." : "Changes requested."), status, token: activeShareToken ?? undefined, authToken }),
    onSuccess: () => { setReviewText(""); queryClient.invalidateQueries({ queryKey: ["reviews", savedId] }); flash("Review saved."); },
    onError: (err) => flash(`Could not save the review: ${errText(err, "try again")}`),
  });
  const usersQuery = useQuery({ queryKey: ["users", session?.user.id ?? "guest"], queryFn: () => api.listUsers({ authToken }), enabled: modal === "admin" && role === "admin" });
  const adminCatalogQuery = useQuery({ queryKey: ["catalog"], queryFn: () => api.listCatalog({}) });
  const shareLinksQuery = useQuery({
    queryKey: ["shareLinks", savedId],
    queryFn: () => api.listShareLinks({ sceneId: savedId, sceneName: scene.name, authToken }),
    enabled: modal === "review" && (role === "owner" || role === "admin"),
  });
  const addUserMut = useMutation({
    mutationFn: () => api.addUser({ ...newUser, authToken }),
    onSuccess: () => { setNewUser({ name: "", email: "", role: "reviewer", password: "" }); queryClient.invalidateQueries({ queryKey: ["users"] }); flash("User added — they can sign in now; password stored only as salted PBKDF2."); },
    onError: (err) => flash(`Could not add user: ${err instanceof Error ? err.message : "check the fields"}`),
  });
  const addCatalogMut = useMutation({
    mutationFn: () => api.addCatalogItem({ name: newCatalog.name.trim(), kind: newCatalog.kind as "prop", widthFt: newCatalog.widthFt, depthFt: newCatalog.depthFt, authToken }),
    onSuccess: () => { setNewCatalog({ name: "", kind: "prop", widthFt: 2, depthFt: 2 }); queryClient.invalidateQueries({ queryKey: ["catalog"] }); flash("Catalog item added — it now appears in the library."); },
    onError: (err) => flash(`Could not add that catalog item: ${errText(err, "try again")}`),
  });
  const createShareMut = useMutation({
    mutationFn: () => api.createShareLink({ sceneId: savedId, sceneName: scene.name, authToken }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["shareLinks", savedId] }); flash("Share code created — hard to guess, and you can revoke it any time."); },
    onError: (err) => flash(`Could not create a share code: ${errText(err, "save the set first")}`),
  });
  const resolveShareMut = useMutation({
    mutationFn: () => api.resolveShareLink({ token: shareCodeInput.trim() }),
    onSuccess: async (r) => {
      if (!r.ok || !r.sceneName || r.sceneId == null || !r.data) { flash(r.message); return; }
      let parsed: Doc;
      try { parsed = validateSceneDoc(JSON.parse(r.data) as unknown); }
      catch { flash("That share code's set could not be read — nothing was opened."); return; }
      /* Guests opening a code are signed in as the Reviewer demo;
         a signed-in Owner/Admin previews in read-only client mode
         without losing their own session. */
      if (!session) {
        const reviewer = DEMO_ACCOUNTS.find((a) => a.role === "reviewer")!;
        const ok = await signInWith(reviewer.email, DEMO_PASSWORD, "editor");
        if (!ok) { flash("Share code accepted, but Reviewer demo sign-in failed — sign in from the sign-in page."); return; }
      } else if (role !== "reviewer") setClientViewOnly(true);
      loadDoc(parsed, r.sceneId);
      setActiveShareToken(shareCodeInput.trim());
      setModal(null);
      flash(`Opened “${r.sceneName}” as Reviewer — view, comment and approve.`);
    },
    onError: (err) => flash(`That share code could not be checked: ${errText(err, "try again")}`),
  });
  const loadDoc = (d: Doc, id: number | null) => {
    pushHistory(`Open set “${d.scene.name}”`);
    setActiveShareToken(null);
    setDoc(normalizeDoc(d)); setSavedId(id); setSelectedId(null); setTime(0);
    if (id != null) rememberRecent(id, d.scene.name);
    setVfCamId(d.items.find((i) => i.kind === "camera")?.id ?? null);
    setModal(null); setMobilePanel("plan"); setScreen("editor");
  };

  const download = (name: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  /** Clone an SVG for export with editor markers (selection, rotate
      handle, HUD, thirds grid) and SMIL animation stripped — a clean still. */
  const cleanSvgClone = (svg: SVGSVGElement): SVGSVGElement => {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.querySelectorAll("[data-export-hide]").forEach((el) => el.remove());
    clone.querySelectorAll("animate, animateTransform, animateMotion").forEach((el) => el.remove());
    clone.removeAttribute("class"); clone.removeAttribute("style");
    return clone;
  };
  const svgToPng = (clone: SVGSVGElement, w: number, h: number, bg: string, filename: string) => {
    clone.setAttribute("width", String(w)); clone.setAttribute("height", String(h));
    const url = URL.createObjectURL(new Blob(
      [new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const ctx = c.getContext("2d"); if (!ctx) return;
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      c.toBlob((b) => { if (b) download(filename, b); });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };
  /** Camera Frame as a clean PNG — no HUD, grid, AF box or editor markers. */
  const exportFramePNG = () => {
    const svg = frameRef.current?.querySelector("svg");
    if (!svg || !vfCam) { flash("Add a camera first — the Frame export needs a camera preview."); return; }
    svgToPng(cleanSvgClone(svg as unknown as SVGSVGElement), 1600, 900, "#14100a",
      `${scene.name.replace(/\s+/g, "-")}-${vfCam.label.replace(/\s+/g, "-")}-frame.png`);
    flash(`Frame PNG exported from ${vfCam.label} — clean still, no editor markers.`);
  };
  /** Floor plan as a scalable SVG (selection markers stripped). */
  const exportPlanSVG = () => {
    const svg = svgRef.current; if (!svg) return;
    const clone = cleanSvgClone(svg);
    clone.setAttribute("width", "1600"); clone.setAttribute("height", "1035");
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("x", String(vbX)); bg.setAttribute("y", String(vbY));
    bg.setAttribute("width", String(vbW)); bg.setAttribute("height", String(vbH));
    bg.setAttribute("fill", "#f2ede2");
    clone.insertBefore(bg, clone.firstChild);
    download(`${scene.name.replace(/\s+/g, "-")}-plan.svg`,
      new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }));
    flash("Floor plan SVG exported — scales cleanly for print and slides.");
  };
  const exportPNG = () => {
    const svg = svgRef.current; if (!svg) return;
    const clone = cleanSvgClone(svg);
    clone.setAttribute("width", "1600"); clone.setAttribute("height", "1035");
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = 1600; c.height = 1035;
      const ctx = c.getContext("2d"); if (!ctx) return;
      ctx.fillStyle = "#f2ede2"; ctx.fillRect(0, 0, 1600, 1035); ctx.drawImage(img, 0, 0, 1600, 1035);
      c.toBlob((b) => {
        if (b) {
          download(`${scene.name.replace(/\s+/g, "-")}-plan.png`, b);
          flash("Floor plan PNG exported — ready for slides or print.");
        } else flash("Floor plan PNG export failed — try Plan SVG instead.");
      });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => { URL.revokeObjectURL(url); flash("Floor plan PNG export failed — try Plan SVG instead."); };
    img.src = url;
  };
  const exportCSV = () => {
    const rows = [["Shot", "Camera", "Body", "Lens", "Focal", "Equiv", "Aperture", "Shot size", "Subjects in frame", "Notes"]];
    shots.forEach((s) => {
      const cam = items.find((i) => i.id === s.cameraId);
      if (!cam) return;
      const subs = cast.filter((c) => inFrame(cam, c));
      rows.push([s.name, cam.label, bodyById(cam.bodyId).name, lensById(cam.lensId).name, `${cam.focal}mm`, `${effFocal(cam)}mm`, `f/${cam.aperture}`, subs[0] ? shotSize(cam, subs[0]) : "—",
        subs.map((c) => c.label).join("; ") || "none", s.notes]);
    });
    download(`${scene.name.replace(/\s+/g, "-")}-shot-list.csv`,
      new Blob([toCsv(rows)], { type: "text/csv" }));
    flash(`Shot list CSV exported — ${Math.max(0, rows.length - 1)} shot${rows.length === 2 ? "" : "s"} with camera, lens and subjects.`);
  };

  /* FR-05: a real PDF call sheet containing every entered detail. */
  const downloadCallSheetPDF = () => {
    const gear = items.filter((i) => i.kind !== "cast" && i.kind !== "wall" && i.kind !== "road")
      .map((i) => i.kind === "camera"
        ? `- ${i.label}: ${bodyById(i.bodyId).name} + ${lensById(i.lensId).name} @ ${i.focal}mm f/${i.aperture} ISO ${i.iso} 1/${i.shutter}s`
        : `- ${i.label} (${i.kind})`);
    const raw = [
      `CALL SHEET - ${scene.name}`, "",
      `Date: ${scene.callDate || "TBD"}`,
      `Location: ${scene.callLocation}`,
      `Room: ${ftToM(scene.roomL).toFixed(1)} x ${ftToM(scene.roomW).toFixed(1)} x ${ftToM(scene.roomH).toFixed(1)} m - ${scene.timeOfDay}`,
      "", "CREW", ...scene.crew.split("\n"),
      "", "SCHEDULE", ...scene.schedule.split("\n"),
      "", "EQUIPMENT", ...(gear.length ? gear : ["- (none on plan)"]),
      "", "SHOT LIST",
      ...(shots.length ? shots.map((sh) => {
        const cam = items.find((i) => i.id === sh.cameraId);
        return `- ${sh.name} (${sh.status})${cam ? ` - ${bodyById(cam.bodyId).name} + ${lensById(cam.lensId).name} @ ${cam.focal}mm` : ""}${sh.notes ? ` - ${sh.notes}` : ""}`;
      }) : ["- (no shots yet)"]),
      "", `Budget: Rs ${scene.budget.toLocaleString("en-IN")} - buy Rs ${equipTotals.buy.toLocaleString("en-IN")}, rent/day Rs ${equipTotals.rent.toLocaleString("en-IN")}`,
      "Generated by StudioSim (Chapter 1 project - Dhyey V. Seta, ku2407u1042).",
    ];
    downloadTextPdf(`${scene.name.replace(/\s+/g, "-")}-call-sheet.pdf`, raw);
    flash("Call sheet PDF downloaded with date, location, crew, schedule, equipment and shots.");
  };

  /* Shared plain-text PDF writer: call sheet and the full project report. */
  const downloadTextPdf = (filename: string, raw: string[]) => {
    const lines: string[] = [];
    for (const line of raw) {
      const clean = line.replace(/[^\x20-\x7E]/g, "-");
      if (clean.length <= 92) lines.push(clean);
      else {
        let rest = clean;
        while (rest.length > 92) {
          let cut = rest.lastIndexOf(" ", 92);
          if (cut < 40) cut = 92;
          lines.push(rest.slice(0, cut)); rest = rest.slice(cut).trimStart();
        }
        if (rest) lines.push(rest);
      }
    }
    const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const pages: string[][] = [];
    for (let i = 0; i < lines.length; i += 46) pages.push(lines.slice(i, i + 46));
    if (!pages.length) pages.push([""]);
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [];
    const obj = (n: number, body: string) => { offsets[n] = pdf.length; pdf += `${n} 0 obj\n${body}\nendobj\n`; };
    const pageObj = (i: number) => 4 + i * 2;
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`);
    obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    obj(4 + pages.length * 2, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
    const boldObj = 4 + pages.length * 2;
    pages.forEach((pageLines, i) => {
      const content = "BT /F1 11 Tf 48 792 Td 15 TL " +
        pageLines.map((l) => {
          const isHead = /^[A-Z0-9][A-Z0-9 \-\/]{3,}$/.test(l.trim()) && l.trim().length > 3;
          return `${isHead ? "/F2 12.5 Tf " : ""}(${esc(l)}) Tj T*${isHead ? " /F1 11 Tf" : ""}`;
        }).join(" ") + " ET";
      obj(pageObj(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 ${boldObj} 0 R >> >> /Contents ${pageObj(i) + 1} 0 R >>`);
      obj(pageObj(i) + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    });
    const xrefAt = pdf.length;
    const count = 5 + pages.length * 2;
    pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
    for (let n = 1; n < count; n++) pdf += `${String(offsets[n] ?? 0).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
    download(filename, new Blob([pdf], { type: "application/pdf" }));
  };

  const setKey = (it: Item) => {
    if (!canEdit) return;
    const cur = renderedItems.find((i) => i.id === it.id) ?? it;
    setDoc((d) => {
      const existing = (d.keys[it.id] ?? []).filter((k) => Math.abs(k.t - time) > 0.05);
      return { ...d, keys: { ...d.keys, [it.id]: [...existing, { t: Math.round(time * 10) / 10, x: cur.x, y: cur.y, rot: cur.rot }].sort((a, b) => a.t - b.t) } };
    });
    flash(`Key set for ${it.label} at ${time.toFixed(1)}s. Move it, scrub, set another — then press Play.`);
  };

  /* studio computations */
  const lights = useMemo(() => items.filter((i) => i.kind === "light"), [items]);
  const anySolo = lights.some((l) => l.solo);
  /** Lights actually contributing: soloed ones when a solo is active. */
  const activeLights = useMemo(
    () => (anySolo ? lights.filter((l) => l.solo) : lights), [lights, anySolo]);
  const mics = useMemo(() => items.filter((i) => i.kind === "mic"), [items]);
  const subject = cast[0] ?? null;
  /* The 8-light cap applies to every rigging path, not just Add. A preset,
     recipe, look or AI rig may replace existing labelled lights, but it
     must not create a ninth placed light or delete a same-named non-light. */
  const lightRigWouldExceedCap = (labels: string[], placedCount = labels.length) => {
    const replacedIds = new Set(labels
      .map((label) => items.find((i) => i.kind === "light" && i.label === label)?.id)
      .filter((id): id is string => !!id));
    return lights.length - replacedIds.size + placedCount > 8;
  };
  const flashLightCap = (action: string) =>
    flash(`Placed lights ${lights.length}/8 — remove a light before ${action}.`);
  const lightAtSubject = useMemo(() => subject
    ? activeLights.reduce((sum, l) => sum + lightContribution(l, subject), 0)
      + (scene.timeOfDay === "Day" ? scene.sunIntensity / 8 : scene.timeOfDay === "Night" ? 0.4 : 3)
      + ambient01(scene) * 5
    : 0, [subject, activeLights, scene.timeOfDay, scene.sunIntensity, scene.houseLights, scene.ambient]);
  const exposureStops = (cam: Item) => {
    const evSetting = Math.log2((cam.aperture ** 2) * cam.shutter) - Math.log2(cam.iso / 100);
    const evScene = Math.log2(Math.max(0.05, lightAtSubject) * 22);
    return Math.round((evScene - evSetting) * 10) / 10;
  };
  /* Chapter 1 echo estimate: RT60 = 0.161 × room volume / total absorption (SI). */
  const acoustics = useMemo(() => {
    const L = ftToM(scene.roomL), W = ftToM(scene.roomW), H = ftToM(scene.roomH);
    const volume = L * W * H;
    let absorption = 2 * L * W * 0.1 + 2 * (L + W) * H * 0.08; // floor/ceiling + walls (sabins)
    for (const i of items) {
      if (i.label.includes("Acoustic")) absorption += 12;
      else if (i.label.includes("Curtain")) absorption += 8;
      else if (i.kind === "set") absorption += 1.5;
      else if (i.kind === "cast") absorption += 0.5;
    }
    const rt60 = 0.161 * volume / Math.max(1, absorption);
    const pickups = mics.map((m) => micPickup(m, cast, rt60));
    const roomScore = 108 - rt60 * 52;
    const score = pickups.length
      ? Math.max(5, Math.min(98, Math.round(roomScore * 0.45
          + (pickups.reduce((a, x) => a + x.quality, 0) / pickups.length) * 0.55)))
      : Math.max(5, Math.min(98, Math.round(roomScore - 14)));
    return { volume, absorption, rt60, score, pickups };
  }, [scene, items, mics, cast]);
  const echoScore = acoustics.score;
  const equipTotals = useMemo(() => {
    let buy = 0, rent = 0;
    for (const i of items) {
      if (i.kind === "cast" || i.kind === "wall" || i.kind === "road") continue;
      if (i.kind === "camera") {
        if (i.bodyOwnRent === "buy") buy += i.bodyPrice; else if (i.bodyOwnRent === "rent") rent += i.bodyRent;
        if (i.lensOwnRent === "buy") buy += i.lensPrice; else if (i.lensOwnRent === "rent") rent += i.lensRent;
      } else if (i.ownRent === "buy") buy += i.price;
      else if (i.ownRent === "rent") rent += i.rentPrice;
    }
    return { buy, rent };
  }, [items]);
  /* One row per purchasable thing — equipment list and budget chart share it. */
  const equipRows = items.filter((i) => i.kind !== "cast" && i.kind !== "wall" && i.kind !== "road")
    .flatMap((it) => it.kind === "camera" ? [
      { key: `${it.id}-body`, name: `${it.label} — ${bodyById(it.bodyId).name} (body)`,
        ownRent: it.bodyOwnRent, price: it.bodyPrice, rent: it.bodyRent,
        set: (patch: Partial<Item>) => updateItem(it.id, patch),
        fields: ["bodyOwnRent", "bodyPrice", "bodyRent"] as [keyof Item, keyof Item, keyof Item] },
      { key: `${it.id}-lens`, name: `${it.label} — ${lensById(it.lensId).name} (lens)`,
        ownRent: it.lensOwnRent, price: it.lensPrice, rent: it.lensRent,
        set: (patch: Partial<Item>) => updateItem(it.id, patch),
        fields: ["lensOwnRent", "lensPrice", "lensRent"] as [keyof Item, keyof Item, keyof Item] },
    ] : [{
      key: it.id,
      name: it.kind === "light" ? `${it.label} — ${lightById(it.gearId).name}`
        : it.kind === "mic" ? `${it.label} — ${micById(it.gearId).name}` : it.label,
      ownRent: it.ownRent, price: it.price, rent: it.rentPrice,
      set: (patch: Partial<Item>) => updateItem(it.id, patch),
      fields: ["ownRent", "price", "rentPrice"] as [keyof Item, keyof Item, keyof Item],
    }]);

  const applyLightPreset = (preset: string) => {
    if (!canEdit) return;
    if (!subject) { flash("Add a subject (cast) first — presets arrange lights around them."); return; }
    if (lightRigWouldExceedCap(["Key Light", "Fill Light", "Rim Light"])) {
      flashLightCap("applying this preset"); return;
    }
    pushHistory(`Lighting preset: ${preset}`);
    const place = (label: string, dx: number, dy: number, power: number, tempK: number) => {
      const x = subject.x + dx, y = subject.y + dy;
      const rot = Math.round(bearing(x, y, subject.x, subject.y));
      const existing = items.find((i) => i.kind === "light" && i.label === label);
      if (existing) return { ...existing, x, y, rot, power, tempK, intensity: 90,
        gel: undefined, lightMode: "continuous" as const, lightOff: false, solo: false };
      const it = mkItem(findLib(label === "Key Light" ? "Softbox" : label === "Fill Light" ? "Key LED Panel" : "Back / Rim Light"), x, y, rot, label);
      return { ...it, power, tempK, intensity: 90 };
    };
    let trio: Item[] = [];
    if (preset === "Rembrandt") trio = [place("Key Light", -6, -5, 300, 4800), place("Fill Light", 7, 2, 60, 5600), place("Rim Light", 3, -7, 180, 5600)];
    else if (preset === "Butterfly") trio = [place("Key Light", 0, -6, 280, 5200), place("Fill Light", 0, 4, 120, 5600), place("Rim Light", -5, -7, 150, 5600)];
    else if (preset === "Loop") trio = [place("Key Light", -4.5, -5.5, 260, 5000), place("Fill Light", 6, -1, 110, 5600), place("Rim Light", 4, -7, 160, 5600)];
    else if (preset === "Split") trio = [place("Key Light", -7.5, -0.5, 320, 4500), place("Fill Light", 8, 3, 25, 5600), place("Rim Light", 5, -7, 200, 5600)];
    else trio = [place("Key Light", -6, -4, 300, 5000), place("Fill Light", 6.5, -2, 140, 5600), place("Rim Light", 0, -8, 220, 5600)];
    const trioIds = new Set(trio.map((t) => t.id));
    setDoc((d) => ({ ...d, items: [...d.items.filter((i) => !trioIds.has(i.id)), ...trio.map((t) => clampInside(t, d.scene))] }));
    flash(`${preset} lighting applied around ${subject.label}.`);
  };
  /* ---- Lighting Lab A/B comparison slots ----
     Two full lighting setups over the same set. The plan always shows the
     active slot; switching captures the current setup into its slot and
     applies the other. First open of an empty slot copies the current
     setup, so B starts as a clone of A to diverge from. */
  const activeSlot: "A" | "B" = doc.lightingSlots?.active ?? "A";
  const switchSlot = (target: "A" | "B") => {
    if (target === activeSlot) return;
    if (!canEdit) { flash("Reviewers view the result — only the owner switches lighting setups."); return; }
    pushHistory(`Lighting setup ${activeSlot} → ${target}`);
    const current = captureLightStates(items);
    const slots: LightingSlots = {
      active: target,
      A: doc.lightingSlots?.A ?? null,
      B: doc.lightingSlots?.B ?? null,
    };
    slots[activeSlot] = current;
    const firstOpen = !slots[target];
    if (firstOpen) slots[target] = current;
    const applied = applyLightStates(items, slots[target])
      .map((i) => clampInside(i, scene));
    setDoc((d) => ({ ...d, items: applied, lightingSlots: slots }));
    flash(firstOpen
      ? `Setup ${target} created as a copy of ${activeSlot} — now edit it independently.`
      : `Setup ${target} active — ${activeSlot} is kept as you left it.`);
  };
  const copySlotToOther = () => {
    if (!canEdit) return;
    const other: "A" | "B" = activeSlot === "A" ? "B" : "A";
    pushHistory(`Copy lighting setup ${activeSlot} → ${other}`);
    const current = captureLightStates(items);
    const slots: LightingSlots = {
      active: activeSlot,
      A: doc.lightingSlots?.A ?? null,
      B: doc.lightingSlots?.B ?? null,
    };
    slots[activeSlot] = current;
    slots[other] = current;
    setDoc((d) => ({ ...d, lightingSlots: slots }));
    flash(`Setup ${other} overwritten with a copy of ${activeSlot}.`);
  };
  const addAngleSuggestions = () => {
    if (!canEdit) return;
    if (!subject) { flash("Add a host/subject first."); return; }
    pushHistory();
    const guest = cast[1];
    const mk = (label: string, x: number, y: number, tx: number, ty: number, focal: number) => {
      const it = mkItem(findLib("Mirrorless Camera"), x, y, Math.round(bearing(x, y, tx, ty)), label);
      return { ...it, focal };
    };
    const cams = [
      mk("Cam — Wide Two-Shot", (subject.x + (guest?.x ?? subject.x)) / 2, subject.y + 13, subject.x, subject.y, 24),
      mk(`Cam — ${subject.label} Close`, subject.x - 6, subject.y + 7, subject.x, subject.y, 50),
      ...(guest ? [mk(`Cam — ${guest.label} Close`, guest.x + 6, guest.y + 7, guest.x, guest.y, 50),
        mk("Cam — Over Shoulder", subject.x - 1.6, subject.y + 2.6, guest.x, guest.y, 50)] : []),
    ];
    setDoc((d) => ({ ...d, items: [...d.items, ...cams.map((c) => clampInside(c, d.scene))] }));
    flash("Suggested camera angles added — drag to fine-tune.");
  };

  /* ===== Next Level (Future Scope demo) ===== */
  const anglesCovered = useMemo(() => cameras.filter((c) => cast.some((p) => inFrame(c, p))).length, [cameras, cast]);
  const lightingScore = useMemo(() => {
    const on = activeLights.filter((l) => lightPower01(l) > 0);
    if (!on.length) return 16;
    const bright = clampN(100 - Math.abs(Math.log2(Math.max(0.15, lightAtSubject) / 7)) * 26, 8, 100);
    const powers = on.map((l) => (subject ? Math.max(1, lightLux(l, subject)) : Math.max(1, l.power * lightPower01(l))));
    const ratio = Math.max(...powers) / Math.max(1, Math.min(...powers));
    const balance = clampN(106 - ratio * 9, 32, 100);
    const aim = cast.length
      ? on.filter((l) => cast.some((c) => Math.abs(angleDiff(bearing(l.x, l.y, c.x, c.y), l.rot)) < 50)).length / on.length
      : 0.5;
    return Math.round(clampN(bright * 0.45 + balance * 0.3 + aim * 100 * 0.25, 5, 99));
  }, [activeLights, lightAtSubject, subject, cast]);
  const budgetUsed = equipTotals.buy + equipTotals.rent;
  const budgetPct = scene.budget > 0 ? Math.round((budgetUsed / scene.budget) * 100) : 0;
  const shotCount = shots.length || cameras.length;

  /* Lighting recipes library: named looks, one click, one undo step. */
  const applyRecipe = (recipe: LightRecipe) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner applies lighting."); return; }
    if (!subject) { flash("Add a subject (cast) first — recipes arrange lights around them."); setScreen("editor"); return; }
    if (lightRigWouldExceedCap(recipe.lights.map((rl) => rl.label), recipe.lights.length)) {
      flashLightCap("applying this recipe"); return;
    }
    pushHistory(`Lighting recipe: ${recipe.name}`);
    const placed = recipe.lights.map((rl) => {
      const x = subject.x + rl.dx, y = subject.y + rl.dy;
      const rot = Math.round(bearing(x, y, subject.x, subject.y));
      const existing = items.find((i) => i.kind === "light" && i.label === rl.label);
      const base = existing ?? mkItem(findLib(rl.lib), x, y, rot, rl.label);
      const ld = lightById(base.gearId);
      return clampInside({ ...base, x, y, rot, power: ld.watts,
        tempK: Math.min(ld.cctMax, Math.max(ld.cctMin, rl.tempK)), intensity: rl.intensity,
        gel: undefined, lightMode: "continuous" as const, lightOff: false, solo: false }, scene);
    });
    const placedIds = new Set(placed.map((t) => t.id));
    setDoc((d) => ({ ...d, items: [...d.items.filter((i) => !placedIds.has(i.id)), ...placed] }));
    setModal(null); setScreen("editor"); setMobilePanel("frame");
    flash(`${recipe.name} applied around ${subject.label} — ${recipe.ratio}.`);
  };

  /* ===== Cinematic environments + Looks (Next Level extension) ===== */
  const applyEnvironment = (env: EnvDef) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner changes location."); return; }
    pushHistory(`Location: ${env.label}`);
    updateScene({
      environment: env.id, floor: env.floor, wallColor: env.wall,
      timeOfDay: env.tod, todHour: env.hour,
      sunDir: env.sunDir, sunHeight: env.sunHeight, sunIntensity: env.sunIntensity,
      fog: env.fog, rain: env.rain, dust: env.dust, ceiling: !env.exterior,
    });
    flash(`${env.label} — ${env.motivated}`);
  };
  const applyLook = (look: CineLook) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner applies looks."); return; }
    if (!subject) { flash("Add an actor first — looks rig lights around them."); return; }
    if (lightRigWouldExceedCap(look.lights.map((ll) => ll.label), look.lights.length)) {
      flashLightCap("applying this look"); return;
    }
    pushHistory(`Cinematic look: ${look.name}`);
    const placed = look.lights.map((ll) => {
      const x = subject.x + ll.dx, y = subject.y + ll.dy;
      const rot = Math.round(bearing(x, y, subject.x, subject.y));
      const existing = items.find((i) => i.kind === "light" && i.label === ll.label);
      const base = existing ?? mkItem(findLib(ll.lib), x, y, rot, ll.label);
      const ld = lightById(base.gearId);
      const role = ll.label.toLowerCase().includes("rim") ? "rim"
        : ll.label.toLowerCase().includes("fill") ? "fill" : "key";
      return clampInside({ ...base, x, y, rot, intensity: ll.intensity,
        tempK: Math.min(ld.cctMax, Math.max(ld.cctMin, ll.tempK)),
        gel: ll.gel, modifier: ll.modifier ?? base.modifier ?? "bare",
        role, motivation: base.motivation,
        lightMode: "continuous" as const, lightOff: false, solo: false }, scene);
    });
    const placedIds = new Set(placed.map((t) => t.id));
    setDoc((d) => ({
      ...d,
      items: [...d.items.filter((i) => !placedIds.has(i.id)), ...placed],
      scene: { ...d.scene, lookId: look.id, fog: look.fog, rain: look.rain, dust: look.dust,
        ...(look.hour != null ? { todHour: look.hour, timeOfDay: todFromHour(look.hour),
          sunIntensity: todFromHour(look.hour) === "Night" ? 0 : Math.max(40, d.scene.sunIntensity) } : {}) },
    }));
    setMobilePanel("frame");
    flash(`${look.name} look applied — ${look.desc}`);
  };
  /** Shot-size preset: dolly the preview camera to the exact distance
      (and a sensible focal/height) for ECU…EWS on the subject. */
  const applyShotSize = (code: string, ratio: number, focal: number, height: number) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner reframes."); return; }
    const cam = vfCam;
    if (!cam || !subject) { flash("Add a camera and an actor first — shot sizes frame the actor."); return; }
    pushHistory(`Shot size ${code}`);
    const lens = lensById(cam.lensId);
    const f = Math.min(lens.maxF, Math.max(lens.minF, focal));
    const probe = { ...cam, focal: f };
    const frameH = effHeight(subject) / ratio;
    const depth = clampN(frameH / (2 * Math.tan(vfovRad(probe) / 2)), 2.2, 42);
    const dx = cam.x - subject.x, dy = cam.y - subject.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = subject.x + (dx / len) * depth, ny = subject.y + (dy / len) * depth;
    const placed = clampInside({ ...cam, x: nx, y: ny }, scene);
    updateItem(cam.id, { x: placed.x, y: placed.y, focal: f, height,
      rot: Math.round(bearing(placed.x, placed.y, subject.x, subject.y)) });
    setSelectedId(cam.id);
    flash(`${code} on ${subject.label} — ${cam.label} at ${f}mm, ${depth.toFixed(1)} ft out.`);
  };

  /* ===== Pro-editor parity: Lighting / Scene / Looks actions ===== */
  const MOTIVATION_DEFAULT: Record<string, string> = {
    key: "Main motivated source — window, sun or rigged key.",
    fill: "Lifts shadows without killing contrast.",
    rim: "Separates the actor from the background.",
    practical: "Seen in frame — justifies the warm fill.",
    "sun-moon": "The location's own sun / moon does the work.",
    negative: "Black solid eats bounce — deeper shadow side.",
  };
  const placeAroundSubject = (role: string) => {
    const baseAngle: Record<string, number> = {
      key: -55, fill: 55, rim: 165, practical: 100, "sun-moon": -140, negative: 78,
    };
    const a = ((baseAngle[role] ?? -55) + lights.length * 14) * D2R;
    const d = role === "rim" ? 9.5 : 8;
    const cx = subject?.x ?? 0, cy = subject?.y ?? -3;
    return { x: cx + Math.sin(a) * d, y: cy + Math.cos(a) * d, cx, cy };
  };
  const addModifierLight = (entry: (typeof ADD_LIGHTS)[number]) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner rigs lights."); return; }
    if (lights.length >= 8) { flash("Placed lights 8/8 — remove a light before adding another."); return; }
    pushHistory(`Add light: ${entry.label}`);
    const pos = placeAroundSubject(entry.role);
    const same = items.filter((i) => i.label.startsWith(entry.label)).length;
    const label = same ? `${entry.label} ${same + 1}` : entry.label;
    const it = mkItem(findLib(entry.lib), pos.x, pos.y,
      Math.round(bearing(pos.x, pos.y, pos.cx, pos.cy)), label);
    const placed = clampInside({ ...it, modifier: entry.modifier, gel: entry.gel,
      role: entry.role, motivation: MOTIVATION_DEFAULT[entry.role] }, scene);
    setDoc((d) => ({ ...d, items: [...d.items, placed] }));
    setSelectedId(placed.id); setRightTab("details");
    flash(`${label} placed (${lights.length + 1}/8) — aimed at ${subject ? subject.label : "the mark"}. Tune it in the inspector.`);
  };
  const addLightModel = (defId: string) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner rigs lights."); return; }
    if (lights.length >= 8) { flash("Placed lights 8/8 — remove a light before adding another."); return; }
    const def = lightById(defId);
    pushHistory(`Add light: ${def.name}`);
    const pos = placeAroundSubject("key");
    const it = mkItem(findLib("Key LED Panel"), pos.x, pos.y,
      Math.round(bearing(pos.x, pos.y, pos.cx, pos.cy)), def.name);
    const placed = clampInside({ ...it, gearId: def.id, power: def.watts,
      tempK: Math.min(def.cctMax, Math.max(def.cctMin, 5600)),
      modifier: def.modifiers.includes("reflector") ? "reflector" : "bare",
      price: def.price, rentPrice: def.rent,
      role: "key", motivation: MOTIVATION_DEFAULT.key }, scene);
    setDoc((d) => ({ ...d, items: [...d.items, placed] }));
    setSelectedId(placed.id); setRightTab("details");
    flash(`${def.name} placed (${lights.length + 1}/8) — ${def.lux1m.toLocaleString("en-IN")} lux @1m bare.`);
  };
  const removeAllLights = () => {
    if (!canEdit || lights.length === 0) return;
    pushHistory("Remove all lights");
    setDoc((d) => ({ ...d, items: d.items.filter((i) => i.kind !== "light") }));
    if (selected?.kind === "light") setSelectedId(null);
    flash("All lights removed — ambient and sun only. Undo brings the rig back.");
  };
  /** Distance of all lights: scale every light's floor distance from the
      actor proportionally, keeping direction and aim (inverse-square
      does the rest — closer is brighter, fast). */
  const setAllLightDistance = (targetM: number) => {
    if (!canEdit || !subject || lights.length === 0) return;
    const avgFt = lights.reduce((a, l) => a + dist(l, subject), 0) / lights.length;
    if (avgFt <= 0) return;
    const factor = mToFt(targetM) / avgFt;
    setDoc((d) => ({
      ...d,
      items: d.items.map((i) => {
        if (i.kind !== "light") return i;
        const nx = subject.x + (i.x - subject.x) * factor;
        const ny = subject.y + (i.y - subject.y) * factor;
        return clampInside({ ...i, x: nx, y: ny,
          rot: Math.round(bearing(nx, ny, subject.x, subject.y)) }, d.scene);
      }),
    }));
  };
  const toggleAutoFaceAim = (on: boolean) => {
    if (!canEdit) return;
    updateScene({ autoFaceAim: on });
    if (on && subject) {
      setDoc((d) => ({
        ...d,
        items: d.items.map((i) => (i.kind === "light"
          ? { ...i, rot: Math.round(bearing(i.x, i.y, subject.x, subject.y)) } : i)),
      }));
      flash(`Auto face aim on — every light tracks ${subject.label}'s face.`);
    } else {
      flash("Auto face aim off — aim lights by hand.");
    }
  };
  const saveMyLook = () => {
    if (!canEdit) { flash("Reviewers view the result — only the owner saves looks."); return; }
    if (lights.length === 0) { flash("Rig at least one light first — a look is a lighting setup."); return; }
    const existing = scene.savedLooks ?? [];
    const name = savedLookName.trim() || `My look ${existing.length + 1}`;
    const dominantGel = lights.map((l) => gelById(l.gel)).find(Boolean);
    const look: SavedLook = {
      id: nid(), name,
      desc: `${lights.length} light${lights.length === 1 ? "" : "s"} · ${envById(scene.environment).label} · ${hourLabel(scene.todHour ?? 10)}`,
      tint: dominantGel?.color ?? lookById(scene.lookId)?.tint ?? "#8a6a34",
      fog: scene.fog ?? 0, rain: scene.rain ?? 0, dust: scene.dust ?? 0,
      todHour: scene.todHour, timeOfDay: scene.timeOfDay,
      states: captureLightStates(items),
    };
    updateScene({ savedLooks: [...existing, look] });
    setSavedLookName("");
    flash(`${name} saved to My looks — ${look.desc}.`);
  };
  const applySavedLook = (look: SavedLook) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner applies looks."); return; }
    pushHistory(`My look: ${look.name}`);
    setDoc((d) => ({
      ...d,
      items: applyLightStates(d.items, look.states).map((i) => clampInside(i, d.scene)),
      scene: { ...d.scene, lookId: "", fog: look.fog, rain: look.rain, dust: look.dust,
        ...(look.todHour != null ? { todHour: look.todHour, timeOfDay: look.timeOfDay ?? todFromHour(look.todHour) } : {}) },
    }));
    setMobilePanel("frame");
    flash(`${look.name} look applied — ${look.desc}.`);
  };
  const deleteSavedLook = (id: string) => {
    if (!canEdit) return;
    updateScene({ savedLooks: (scene.savedLooks ?? []).filter((l) => l.id !== id) });
    flash("Saved look deleted.");
  };
  const blockingTarget = (selected?.kind === "cast" ? selected : subject);
  const applyBlockingAction = (action: (typeof BLOCKING_ACTIONS)[number]) => {
    if (!canEdit) { flash("Reviewers view the result — only the owner blocks actors."); return; }
    if (!blockingTarget) { flash("Add an actor first — blocking needs a cast member."); return; }
    pushHistory(`Blocking: ${action.label}`);
    updateItem(blockingTarget.id, { pose: action.pose });
    setSelectedId(blockingTarget.id);
    flash(`${blockingTarget.label}: ${action.label} — ${action.hint.toLowerCase()}.`);
  };
  const faceTarget = (which: "camera" | "partner") => {
    if (!canEdit || !blockingTarget) return;
    const target = which === "camera" ? vfCam : cast.find((c) => c.id !== blockingTarget.id);
    if (!target) { flash(which === "camera" ? "Add a camera first." : "Add a second actor for partner eyeline."); return; }
    pushHistory(`Eyeline: ${blockingTarget.label}`);
    updateItem(blockingTarget.id, {
      rot: Math.round(bearing(blockingTarget.x, blockingTarget.y, target.x, target.y)),
    });
    flash(`${blockingTarget.label} now faces ${target.label} — eyeline set.`);
  };

  /* One-click Demo Set: the perfect class example, ready to present. */
  const loadDemoSet = () => {
    loadDoc(demoDoc(), null);
    flash("Demo Set loaded — podcast two-shot, 3 cameras, keyframed dolly. Press Play, or Present to Class.");
  };

  /* Full project report: Chapter 1 summary + this set + FR traceability. */
  const reportLines = (): string[] => [
    "STUDIOSIM - PROJECT REPORT",
    `${scene.name}`,
    "Dhyey V. Seta (ku2407u1042) - B.Tech CSE Cybersecurity, Karnavati University",
    "Software Engineering - Chapter 1: Software Development Approach for StudioSim",
    "",
    "THE POINT OF THE PROJECT",
    "Plan the shoot before you roll. StudioSim moves the expensive mistakes",
    "off the set and onto the screen, where they are free: block cast, cameras",
    "and lights on a floor plan, preview the exact frame, check lighting and",
    "podcast echo, then walk on set with a shot list and call sheet.",
    "",
    "PROBLEM AND OBJECTIVES",
    "- On-set trial-and-error burns booked studio hours and rental money.",
    "- Wrong lens or flat lighting is discovered at the most expensive moment.",
    "- Clients approve blind; podcast echo and angles are guessed until record.",
    "- Objectives: cut trial-and-error, stop wasted rent, let clients approve",
    "  something they can see, and choose gear confidently in advance.",
    "",
    "SDLC APPROACH",
    "Agile Scrum with Prototyping - requirements for a visual tool change once",
    "users see the prototype, and the riskiest part (usability + realism) is",
    "validated first. Six sprints plus a buffer over 14 weeks, solo, with",
    "umbrella activities (tracking, risk, QA, configuration) throughout.",
    "Waterfall was rejected (freezes requirements before the canvas is seen);",
    "Spiral was rejected (risk overhead suits far larger projects).",
    "",
    "THIS SET - LIVE NUMBERS",
    `Room ${ftToM(scene.roomL).toFixed(1)} x ${ftToM(scene.roomW).toFixed(1)} x ${ftToM(scene.roomH).toFixed(1)} m - ${scene.timeOfDay} - ${items.length} objects on plan`,
    `Cast ${cast.length} - Cameras ${cameras.length} (${anglesCovered} angles on cast) - Lights ${lights.length} - Mics ${mics.length}`,
    `Lighting score ${lightingScore}/100 - Echo score ${echoScore}/100 (RT60 ${acoustics.rt60.toFixed(2)}s)`,
    `Shots planned ${shotCount} - Budget ${fmtINR(scene.budget)} - buy ${fmtINR(equipTotals.buy)} - rent/day ${fmtINR(equipTotals.rent)} (${budgetPct}% used)`,
    "",
    "CAMERAS ON THIS SET",
    ...(cameras.length ? cameras.map((c) =>
      `- ${c.label}: ${bodyById(c.bodyId).name} + ${lensById(c.lensId).name} @ ${c.focal}mm (${effFocal(c)}mm equiv, FOV ${fovDeg(c).toFixed(1)} deg) f/${c.aperture} ISO ${c.iso}`)
      : ["- (no cameras yet)"]),
    "",
    "SHOT LIST",
    ...(shots.length ? shots.map((sh) => {
      const cam = items.find((i) => i.id === sh.cameraId);
      return `- ${sh.name} (${sh.status})${cam ? ` - ${cam.label} @ ${cam.focal}mm` : ""}${sh.notes ? ` - ${sh.notes}` : ""}`;
    }) : ["- (no shots yet)"]),
    "",
    "FORMULAS",
    "Field of view: FOV = 2 x atan(sensor width / (2 x focal length)).",
    "Lighting estimate: brightness ~ power x intensity x cos(aim) / distance^2",
    "(inverse-square law), summed over lights at the subject.",
    "Echo estimate: RT60 = 0.161 x room volume / total absorption (sabins).",
    "",
    "REQUIREMENT TRACEABILITY",
    ...FR_TRACE.map(([id, what, where]) => `${id}  ${what}  ->  ${where}`),
    "",
    "SECURITY (PROTOTYPE - HONEST SCOPE)",
    "Login and roles are implemented as a local prototype — accounts in this Space's database, salted PBKDF2 passwords, random session tokens and role checks in the server actions, with public demo accounts for the class demo. Demo sessions are isolated to sets created by demo accounts — never legacy or registered users' sets — and the demo Administrator cannot manage real users or the shared catalog, and registered Owners see only their own sets. Production authentication (bcrypt/Argon2, email verification, rate limiting) is future work.",
    "Share codes are 128-bit random and revocable; stored passwords use",
    "salted PBKDF2 (prototype hashing). In viva call it a local-prototype",
    "login, not production security. Security checks so far are basic security",
    "testing of the client app, not a penetration test; an OWASP ZAP scan",
    "against a local preview is a future second opinion.",
    "",
    "SCOPE",
    "In v1: set builder, lighting + camera simulators, podcast acoustics,",
    "shot list, call sheet, budget, roles and revocable sharing.",
    "Future scope (prototyped, labelled): cinematic environments (forest,",
    "street, rooftop, beach, desert, neon city, rain alley, cafe, studio),",
    "cinematic looks + atmosphere, 3D orbit preview, AI lighting assistant,",
    "camera-movement playback, presentation mode.",
    "",
    "Generated by StudioSim - plan the shoot before you roll.",
  ];
  const downloadReportPDF = () => {
    downloadTextPdf(`StudioSim-Project-Report-${scene.name.replace(/\s+/g, "-")}.pdf`, reportLines());
    flash("Project report PDF downloaded — Chapter 1 summary, this set, FR traceability.");
  };

  /** One-click camera moves: writes keyframes, then plays them live. */
  const applyMovePreset = (kind: "dolly" | "pan" | "orbit" | "walk" | "tracking" | "handheld" | "crane") => {
    if (!canEdit) { flash("Reviewers watch the playback — only the owner sets camera moves."); return; }
    const cam = vfCam;
    if (!cam) { flash("Add a camera first — movement presets animate the preview camera."); return; }
    if ((kind === "walk" || kind === "tracking") && !subject) { flash("Add an actor first — this preset moves with them across frame."); return; }
    pushHistory();
    const L = Math.max(10, scene.length);
    if (L !== scene.length) updateScene({ length: L });
    const tx = subject?.x ?? 0, ty = subject?.y ?? 0;
    const clampPt = (x: number, y: number) => { const c = clampInside({ ...cam, x, y }, scene); return { x: c.x, y: c.y }; };
    const face = (x: number, y: number) => Math.round(bearing(x, y, tx, ty));
    let camKeys: Key[] = [];
    let actorKeys: Key[] | null = null;
    let label = "";
    if (kind === "dolly") {
      const dx = cam.x - tx, dy = cam.y - ty;
      const d0 = Math.max(9, Math.hypot(dx, dy));
      const ux = dx / Math.max(0.01, Math.hypot(dx, dy)), uy = dy / Math.max(0.01, Math.hypot(dx, dy));
      const at = (d: number) => clampPt(tx + ux * d, ty + uy * d);
      const p0 = at(d0), p1 = at(Math.max(6.5, d0 * 0.68)), p2 = at(Math.max(4.6, d0 * 0.44));
      camKeys = [
        { t: 0, ...p0, rot: face(p0.x, p0.y) },
        { t: Math.round(L * 0.55 * 10) / 10, ...p1, rot: face(p1.x, p1.y) },
        { t: L, ...p2, rot: face(p2.x, p2.y) },
      ];
      label = `Dolly-in · ${cam.label}`;
    } else if (kind === "pan") {
      const base = face(cam.x, cam.y);
      camKeys = [0, 0.36, 0.72, 1].map((f, i) => ({
        t: Math.round(L * f * 10) / 10, x: cam.x, y: cam.y,
        rot: (base + [-28, 0, 28, 0][i]! + 360) % 360,
      }));
      label = `Pan sweep · ${cam.label}`;
    } else if (kind === "orbit") {
      const r = clampN(Math.hypot(cam.x - tx, cam.y - ty), 6.5, 15);
      const a0 = Math.atan2(cam.y - ty, cam.x - tx);
      camKeys = [-38, -19, 0, 19, 38].map((off, i) => {
        const a = a0 + off * D2R;
        const p = clampPt(tx + Math.cos(a) * r, ty + Math.sin(a) * r);
        return { t: Math.round((L * i) / 4 * 10) / 10, ...p, rot: face(p.x, p.y) };
      });
      label = `Orbit arc · ${cam.label}`;
    } else if (kind === "tracking") {
      /* Lateral tracking: camera slides parallel while the actor walks. */
      const s = subject!;
      const y = s.y;
      const x0 = clampInside({ ...s, x: s.x - 5 }, scene).x;
      const x1 = clampInside({ ...s, x: s.x + 5 }, scene).x;
      actorKeys = [0, 0.5, 1].map((f) => ({
        t: Math.round(L * f * 10) / 10, x: x0 + (x1 - x0) * f, y, rot: 90,
      }));
      const camY = cam.y;
      camKeys = actorKeys.map((k) => {
        const p = clampPt(k.x + (cam.x - s.x) * 0.35, camY);
        return { t: k.t, ...p, rot: Math.round(bearing(p.x, p.y, k.x, k.y)) };
      });
      label = `Tracking shot · ${cam.label} with ${s.label}`;
    } else if (kind === "handheld") {
      /* Handheld: small organic drift around the locked position. */
      const base = face(cam.x, cam.y);
      camKeys = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f, i) => {
        const p = clampPt(cam.x + [0, 0.35, -0.3, 0.25, -0.2, 0.1][i]!,
          cam.y + [0, -0.25, 0.2, -0.3, 0.15, 0][i]!);
        return { t: Math.round(L * f * 10) / 10, ...p,
          rot: (base + [0, 2.5, -2, 1.8, -1.2, 0.6][i]! + 360) % 360 };
      });
      label = `Handheld drift · ${cam.label}`;
    } else if (kind === "crane") {
      /* Crane/jib: camera arcs in and rises — height rides in the keys'
         rot channel visually via a closer, higher-feeling end frame;
         position sweeps an arc toward the subject. */
      const r0 = clampN(Math.hypot(cam.x - tx, cam.y - ty), 8, 16);
      const a0 = Math.atan2(cam.y - ty, cam.x - tx);
      camKeys = [0, 0.33, 0.66, 1].map((f) => {
        const a = a0 + (-30 + f * 44) * D2R;
        const r = r0 * (1 - f * 0.34);
        const p = clampPt(tx + Math.cos(a) * r, ty + Math.sin(a) * r);
        return { t: Math.round(L * f * 10) / 10, ...p, rot: face(p.x, p.y) };
      });
      updateItem(cam.id, { height: Math.min(16, cam.height + 5) });
      label = `Crane arc · ${cam.label}`;
    } else {
      const s = subject!;
      const y = s.y;
      const x0 = clampInside({ ...s, x: s.x - 5.5 }, scene).x;
      const x1 = clampInside({ ...s, x: s.x + 5.5 }, scene).x;
      actorKeys = [
        { t: 0, x: x0, y, rot: 90 },
        { t: Math.round(L * 0.5 * 10) / 10, x: (x0 + x1) / 2, y, rot: 90 },
        { t: L, x: x1, y, rot: 90 },
      ];
      camKeys = actorKeys.map((k) => ({
        t: k.t, x: cam.x, y: cam.y, rot: Math.round(bearing(cam.x, cam.y, k.x, k.y)),
      }));
      label = `Actor walk + tracking pan · ${s.label}`;
    }
    setDoc((d) => ({
      ...d,
      keys: {
        ...d.keys, [cam.id]: camKeys,
        ...(actorKeys && subject ? { [subject.id]: actorKeys } : {}),
      },
    }));
    setVfCamId(cam.id); setSelectedId(cam.id);
    setMoveLabel(label); setTime(0); setLoop(true); setPlaying(true); setTimelineOpen(true);
    flash(`${label} — rolling. Watch the preview, plan and timecode move together.`);
  };

  /** AI Lighting Assistant (Future Scope demo): a rule-based suggestion
      engine driven by the Chapter 1 inverse-square estimate. Lights
      glide to the suggested positions so the class sees the change. */
  const applyAiLighting = (goal: "portrait" | "podcast" | "product") => {
    if (!canEdit) { flash("Reviewers view the result — only the owner applies lighting."); return; }
    if (aiBusy) return;
    const focus = goal === "product"
      ? items.find((i) => i.label.includes("Product")) ?? items.find((i) => i.label.includes("Table")) ?? subject
      : subject;
    if (!focus) { flash("Add a subject (or product table) first — the assistant lights around it."); return; }
    const guest = cast[1];
    const cx = goal === "podcast" && guest ? (focus.x + guest.x) / 2 : focus.x;
    const cy = goal === "podcast" && guest ? (focus.y + guest.y) / 2 : focus.y;
    const plans = {
      portrait: {
        trio: [["Key Light", -5.6, -4.6, 300, 4800], ["Fill Light", 6.4, -1.6, 95, 5600], ["Rim Light", 3.4, -6.8, 210, 5600]],
        why: "Portrait: key at 45° for modelling and catchlights, fill at roughly 3:1 so shadows keep detail, rim to separate hair from the backdrop. 4800K key keeps skin warm against a neutral 5600K fill.",
      },
      podcast: {
        trio: [["Key Light", -7.2, -3.4, 260, 4500], ["Fill Light", 7.2, -3.4, 260, 4500], ["Rim Light", 0, -8.2, 190, 6200]],
        why: "Podcast: matched keys either side so host and guest expose evenly, warm 4500K faces against a cool 6200K rim for depth on camera. Keep cardioid mics 1–2 ft from each speaker for the echo score.",
      },
      product: {
        trio: [["Key Light", -4.6, -5.2, 320, 5600], ["Fill Light", 6.8, -2.2, 80, 5600], ["Rim Light", 0, -7.4, 240, 5600]],
        why: "Product: one big soft key for a clean highlight roll-off, weak fill so edges keep contrast, strong rim to carve the product off the backdrop. Everything at 5600K so colours stay true for catalogue work.",
      },
    } as const;
    const plan = plans[goal];
    if (lightRigWouldExceedCap(plan.trio.map(([label]) => label), plan.trio.length)) {
      flashLightCap("applying AI lighting"); return;
    }
    pushHistory();
    const place = (label: string, dx: number, dy: number, power: number, tempK: number): Item => {
      const x = cx + dx, y = cy + dy;
      const rot = Math.round(bearing(x, y, cx, cy));
      const existing = items.find((i) => i.kind === "light" && i.label === label);
      const base = existing ?? mkItem(
        findLib(label === "Key Light" ? "Softbox" : label === "Fill Light" ? "Key LED Panel" : "Back / Rim Light"),
        x, y, rot, label);
      return clampInside({ ...base, x, y, rot, power, tempK, intensity: 92,
        gel: undefined, lightMode: "continuous" as const, lightOff: false, solo: false }, scene);
    };
    const targets = plan.trio.map(([label, dx, dy, power, tempK]) => place(label, dx, dy, power, tempK));
    const targetIds = new Set(targets.map((t) => t.id));
    const starts = new Map(targets.map((t) => {
      const cur = items.find((i) => i.id === t.id);
      return [t.id, cur ? { x: cur.x, y: cur.y, rot: cur.rot } : { x: t.x, y: t.y + 5, rot: t.rot }];
    }));
    const predicted = targets.reduce((sum, l) => sum + lightContribution(l, { ...focus, x: cx, y: cy }), 0);
    setAiGoal(goal); setAiBusy(true);
    setAiNote(`${plan.why} Predicted brightness at the subject ≈ ${predicted.toFixed(1)} units (inverse-square estimate).`);
    let t0: number | null = null;
    const dur = 1150;
    const step = (now: number) => {
      if (t0 === null) t0 = now;
      const f = clampN((now - t0) / dur, 0, 1);
      const e = 1 - Math.pow(1 - f, 3);
      setDoc((d) => {
        const others = d.items.filter((i) => !targetIds.has(i.id));
        const moved = targets.map((t) => {
          const s = starts.get(t.id)!;
          return {
            ...t,
            x: s.x + (t.x - s.x) * e, y: s.y + (t.y - s.y) * e,
            rot: Math.round(s.rot + angleDiff(t.rot, s.rot) * e),
          };
        });
        return { ...d, items: [...others, ...moved] };
      });
      if (f < 1) requestAnimationFrame(step);
      else { setAiBusy(false); flash(`AI lighting for ${goal} applied — drag the before/after slider to compare.`); }
    };
    requestAnimationFrame(step);
  };

  const presentationSummary = () => [
    `StudioSim — ${scene.name}`,
    `By Dhyey V. Seta (ku2407u1042), B.Tech CSE Cybersecurity, Karnavati University`,
    ``,
    `Room ${ftToM(scene.roomL).toFixed(1)} x ${ftToM(scene.roomW).toFixed(1)} x ${ftToM(scene.roomH).toFixed(1)} m · ${scene.timeOfDay} · ${items.length} objects on plan`,
    `Coverage: ${anglesCovered}/${cameras.length} camera angles on cast · ${shotCount} shots planned`,
    `Lighting score ${lightingScore}/100 · Echo score ${echoScore}/100 (RT60 ${acoustics.rt60.toFixed(2)}s)`,
    `Budget ${fmtINR(scene.budget)} · buy ${fmtINR(equipTotals.buy)} · rent/day ${fmtINR(equipTotals.rent)} (${budgetPct}% used)`,
    ``,
    `Cameras:`,
    ...(cameras.length ? cameras.map((c) => `- ${c.label}: ${bodyById(c.bodyId).name} + ${lensById(c.lensId).name} @ ${c.focal}mm (${effFocal(c)}mm equiv) f/${c.aperture} ISO ${c.iso}`) : ["- (none yet)"]),
    ``,
    `Shot list:`,
    ...(shots.length ? shots.map((s) => `- ${s.name} (${s.status})${s.notes ? ` — ${s.notes}` : ""}`) : ["- (build from cameras in the Shot List tab)"]),
    ``,
    `Call: ${scene.callDate || "TBD"} · ${scene.callLocation}`,
    `Chapter 1 core: set builder, lighting & camera simulators, podcast acoustics, shot list, call sheet, budget, roles & revocable sharing.`,
    `Location: ${envById(scene.environment).label} · ${hourLabel(scene.todHour ?? 10)} · aspect ${scene.aspect ?? "16:9"}${lookById(scene.lookId) ? ` · ${lookById(scene.lookId)!.name} look` : ""}`,
    `Future Scope demo: cinematic environments & looks, presentation mode, camera-movement playback, 3D orbit, AI lighting suggestions.`,
  ].join("\n");
  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(presentationSummary());
      flash("Presentation summary copied — paste it anywhere to share.");
    } catch {
      download(`${scene.name.replace(/\s+/g, "-")}-summary.txt`,
        new Blob([presentationSummary()], { type: "text/plain" }));
      flash("Clipboard blocked here, so the summary downloaded as a text file instead.");
    }
  };

  /** Designed one-page storyboard poster PDF (drawn, not plain text). */
  const downloadPosterPDF = () => {
    const esc = (t: string) => t.replace(/[^\x20-\x7E]/g, "-")
      .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const frameShots = (shots.length ? shots
      : cameras.map((c, i) => ({ id: c.id, cameraId: c.id, name: `${i + 1}. ${c.label}`, notes: "", status: "planned" }))).slice(0, 6);
    let c = "";
    const rect = (x: number, y: number, w: number, h: number, rgb: string) => {
      c += `${rgb} rg ${x} ${y} ${w} ${h} re f\n`;
    };
    const text = (x: number, y: number, size: number, rgb: string, s: string, bold = false) => {
      c += `BT /${bold ? "F2" : "F1"} ${size} Tf ${rgb} rg ${x} ${y} Td (${esc(s)}) Tj ET\n`;
    };
    rect(0, 0, 595, 842, "0.09 0.07 0.03");
    rect(0, 792, 595, 50, "0.71 0.33 0.04");
    rect(40, 778, 64, 4, "0.96 0.73 0.37");
    text(40, 812, 25, "1 0.97 0.91", "StudioSim", true);
    text(40, 796, 10.5, "1 0.9 0.72", "VIRTUAL PHOTOGRAPHY + PODCAST STUDIO  -  STORYBOARD POSTER");
    text(40, 748, 27, "1 0.97 0.91", scene.name.slice(0, 34), true);
    text(40, 728, 12, "0.85 0.78 0.62",
      `Room ${ftToM(scene.roomL).toFixed(1)} x ${ftToM(scene.roomW).toFixed(1)} x ${ftToM(scene.roomH).toFixed(1)} m  -  ${scene.timeOfDay}  -  ${items.length} objects  -  ${cameras.length} cameras  -  ${cast.length} cast`);
    const stats: [string, string][] = [
      [`${anglesCovered}/${cameras.length}`, "ANGLES ON CAST"],
      [`${lightingScore}/100`, "LIGHTING SCORE"],
      [`${echoScore}/100`, "ECHO SCORE"],
      [`${shotCount}`, "SHOTS PLANNED"],
    ];
    stats.forEach(([v, l], i) => {
      const x = 40 + i * 131;
      rect(x, 648, 119, 58, "0.16 0.12 0.06");
      rect(x, 702, 119, 4, "0.85 0.47 0.02");
      text(x + 12, 678, 19, "1 0.85 0.48", v, true);
      text(x + 12, 660, 8, "0.8 0.73 0.58", l);
    });
    text(40, 624, 14, "1 0.97 0.91", "Storyboard frames", true);
    if (!frameShots.length) text(40, 600, 11.5, "0.85 0.78 0.62", "Add a camera to storyboard its frame.");
    frameShots.forEach((s, i) => {
      const col = i % 2, row = Math.floor(i / 2);
      const x = 40 + col * 266, y = 452 - row * 138;
      const cam = items.find((it) => it.id === s.cameraId);
      rect(x, y, 249, 128, "0.13 0.1 0.05");
      rect(x + 10, y + 42, 229, 76, "0.2 0.16 0.09");
      rect(x + 10, y + 112, 229, 6, "0.85 0.47 0.02");
      text(x + 20, y + 88, 15, "1 0.85 0.48", cam ? `${cam.focal}mm  f/${cam.aperture}` : "—", true);
      text(x + 20, y + 68, 10.5, "0.9 0.84 0.7", cam ? bodyById(cam.bodyId).name.slice(0, 30) : "");
      text(x + 20, y + 54, 10.5, "0.9 0.84 0.7", cam ? lensById(cam.lensId).name.slice(0, 34) : "");
      text(x + 12, y + 24, 12, "1 0.97 0.91", s.name.slice(0, 36), true);
      const subs = cam ? cast.filter((p) => inFrame(cam, p)).map((p) => p.label).join(", ") : "";
      text(x + 12, y + 9, 9.5, "0.8 0.73 0.58", (subs || "empty frame").slice(0, 44));
    });
    const footY = frameShots.length > 4 ? 66 : frameShots.length > 2 ? 150 : 238;
    text(40, footY + 44, 12, "1 0.97 0.91",
      `Budget Rs ${scene.budget.toLocaleString("en-IN")}  -  buy Rs ${equipTotals.buy.toLocaleString("en-IN")}  -  rent/day Rs ${equipTotals.rent.toLocaleString("en-IN")}  (${budgetPct}% used)`, true);
    text(40, footY + 26, 11, "0.85 0.78 0.62",
      `Call: ${scene.callDate || "TBD"}  -  ${scene.callLocation}`.slice(0, 78));
    text(40, footY + 8, 10, "0.65 0.58 0.45",
      "Dhyey V. Seta (ku2407u1042) - B.Tech CSE Cybersecurity, Karnavati University - Chapter 1 project");
    const pdfObjs: string[] = [];
    const obj = (n: number, body: string) => { pdfObjs[n] = body; };
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Kids [4 0 R] /Count 1 >>");
    obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    obj(4, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 6 0 R >> >> /Contents 5 0 R >>");
    obj(5, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
    obj(6, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (let n = 1; n <= 6; n++) { offsets[n] = pdf.length; pdf += `${n} 0 obj\n${pdfObjs[n]}\nendobj\n`; }
    const xrefAt = pdf.length;
    pdf += `xref\n0 7\n0000000000 65535 f \n`;
    for (let n = 1; n <= 6; n++) pdf += `${String(offsets[n] ?? 0).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
    download(`${scene.name.replace(/\s+/g, "-")}-storyboard-poster.pdf`,
      new Blob([pdf], { type: "application/pdf" }));
    flash("Storyboard poster PDF downloaded — print it or drop it in your slides.");
  };

  const PRESENT_STEPS = 16;
  const openPresentation = () => {
    setPresentStep(0); setPresentAuto(true); setPresentNotes(false); presentDollyRef.current = false;
    setPresentSecs(0); setSlideSecs(0);
    setModal(null); setPresentOpen(true);
    try {
      const p = document.documentElement.requestFullscreen?.();
      if (p && typeof p.catch === "function") p.catch(() => { /* iframe may block fullscreen */ });
    } catch { /* fullscreen unavailable — overlay still fills the frame */ }
  };
  const closePresentation = () => {
    setPresentOpen(false); setPlaying(false);
    try { if (document.fullscreenElement) void document.exitFullscreen(); } catch { /* already out */ }
  };
  /* Remote-friendly timers: total talk time + time on this slide. */
  useEffect(() => {
    if (!presentOpen) return;
    const t = setInterval(() => { setPresentSecs((v) => v + 1); setSlideSecs((v) => v + 1); }, 1000);
    return () => clearInterval(t);
  }, [presentOpen]);
  useEffect(() => { setSlideSecs(0); }, [presentStep]);
  useEffect(() => {
    if (!presentOpen || !presentAuto) return;
    const t = setTimeout(() => {
      setPresentStep((s) => (s >= PRESENT_STEPS - 1 ? s : s + 1));
    }, 12000);
    return () => clearTimeout(t);
  }, [presentOpen, presentAuto, presentStep]);
  useEffect(() => {
    if (!presentOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
        e.preventDefault(); setPresentStep((s) => Math.min(PRESENT_STEPS - 1, s + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault(); setPresentStep((s) => Math.max(0, s - 1));
      } else if (e.key.toLowerCase() === "n") {
        setPresentNotes((v) => { if (!v) setPresentAuto(false); return !v; });
      } else if (e.key === "Home") { e.preventDefault(); setPresentStep(0); }
      else if (e.key === "End") { e.preventDefault(); setPresentStep(PRESENT_STEPS - 1); }
      else if (e.key === "Escape") closePresentation();
      else if (e.key.toLowerCase() === "f") {
        try {
          if (document.fullscreenElement) void document.exitFullscreen();
          else { const p = document.documentElement.requestFullscreen?.(); if (p?.catch) p.catch(() => {}); }
        } catch { /* fullscreen unavailable */ }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentOpen]);
  /* The future-scope step rolls a dolly move by itself — the class sees the
     preview, plan and timecode move together without a click. */
  useEffect(() => {
    if (!presentOpen || presentStep !== 14 || presentDollyRef.current) return;
    presentDollyRef.current = true;
    if (vfCam && (keys[vfCam.id]?.length ?? 0) > 0) { setTime(0); setPlaying(true); }
    else if (canEdit && vfCam) applyMovePreset("dolly");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentOpen, presentStep]);

  /* checks */
  const checks = useMemo(() => {
    const out: { level: "ok" | "warn" | "bad"; text: string }[] = [];
    if (cameras.length === 0) out.push({ level: "bad", text: "No camera on the plan — add one from the Library." });
    if (cast.length === 0) out.push({ level: "warn", text: "No cast placed yet. Blocking starts with who is in the scene." });
    cameras.forEach((cam) => {
      const subs = cast.filter((c) => inFrame(cam, c));
      if (cast.length && subs.length === 0) out.push({ level: "bad", text: `${cam.label} sees no cast — rotate it or widen the lens (lower mm).` });
      else if (subs.length) out.push({ level: "ok", text: `${cam.label}: ${shotSize(cam, subs[0]!)} on ${subs.map((s) => s.label).join(", ")}.` });
      const fit = lensFit(bodyById(cam.bodyId), lensById(cam.lensId));
      if (fit === "adapter") out.push({ level: "warn", text: `${cam.label}: ${lensById(cam.lensId).name} needs a ${lensById(cam.lensId).mounts.join("/")} → ${bodyById(cam.bodyId).mount} adapter on the ${bodyById(cam.bodyId).name}.` });
      if (lensById(cam.lensId).coverage > bodyById(cam.bodyId).crop)
        out.push({ level: "warn", text: `${cam.label}: lens coverage forces a ${camCrop(cam).toFixed(2)}× crop mode — ${cam.focal}mm frames like ${effFocal(cam)}mm.` });
    });
    if (cast.length >= 2 && cameras.length >= 2) {
      const [a, b] = [cast[0]!, cast[1]!];
      const side = (p: Item) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
      const sides = new Set(cameras.map(side).filter((s) => s !== 0));
      if (sides.size > 1) out.push({ level: "warn", text: `180° line crossed: cameras sit on both sides of the ${a.label} ↔ ${b.label} axis. Eyelines will flip in the edit.` });
      else out.push({ level: "ok", text: `180° line respected — all cameras on one side of the ${a.label} ↔ ${b.label} axis.` });
    }
    items.filter((i) => i.kind === "light" && lightPower01(i) > 0
      && !(items.some((o) => o.kind === "light" && o.solo) && !i.solo)).forEach((l) => {
      if (cast.length && !cast.some((c) => Math.abs(angleDiff(bearing(l.x, l.y, c.x, c.y), l.rot)) < 50))
        out.push({ level: "warn", text: `${l.label} is not aimed at any cast member.` });
    });
    for (let i = 0; i < cast.length; i++) for (let j = i + 1; j < cast.length; j++) {
      if (dist(cast[i]!, cast[j]!) < 1.6) out.push({ level: "warn", text: `${cast[i]!.label} and ${cast[j]!.label} are standing on top of each other.` });
    }
    if (shots.length === 0 && cameras.length) out.push({ level: "warn", text: "Shot list is empty — add shots from the Shot List tab." });
    const ls = items.filter((i) => i.kind === "light" && lightPower01(i) > 0
      && !(items.some((o) => o.kind === "light" && o.solo) && !i.solo));
    if (ls.length >= 2 && cast.length) {
      const luxes = ls.map((l) => Math.max(1, lightLux(l, cast[0]!)));
      const ratio = Math.max(...luxes) / Math.min(...luxes);
      if (ratio > 4) out.push({ level: "warn", text: `Unbalanced lighting: strongest light puts ${ratio.toFixed(0)}× the lux of the weakest on ${cast[0]!.label}, past the 4:1 threshold. Raise fill or dim the key unless you want hard split lighting.` });
      else out.push({ level: "ok", text: `Lighting balance ${ratio.toFixed(1)}:1 in lux on ${cast[0]!.label} across ${ls.length} lights (${Math.round(luxes.reduce((a, b) => a + b, 0)).toLocaleString("en-IN")} lux total).` });
    }
    items.filter((i) => i.kind === "mic").forEach((m) => {
      if (cast.length) {
        const pk = micPickup(m, cast, acoustics.rt60);
        const def = micById(m.gearId);
        if (pk.levelDbfs > -3) out.push({ level: "bad", text: `${m.label} (${def.name}) is clipping at ${pk.levelDbfs.toFixed(0)} dBFS — lower the gain.` });
        else if (pk.levelDbfs < -32) out.push({ level: "warn", text: `${m.label} (${def.name}) is too quiet at ${pk.levelDbfs.toFixed(0)} dBFS, ${pk.distM.toFixed(2)} m from ${pk.speaker?.label} — raise gain or move closer (ideal ${def.idealM[0]}–${def.idealM[1]} m).` });
        else out.push({ level: "ok", text: `${m.label} (${def.name}, ${patternLabel(m.pattern)}): ${pk.levelDbfs.toFixed(0)} dBFS at ${pk.distM.toFixed(2)} m, voice ${pk.directToRoomDb.toFixed(0)} dB above the room.` });
      }
    });
    if (items.length > 50) out.push({ level: "warn", text: `${items.length} objects on the plan — past the 50-object performance target (drag response ≤100 ms).` });
    else out.push({ level: "ok", text: `${items.length} objects — within the 50-object performance target. Room ${ftToM(scene.roomL).toFixed(1)}×${ftToM(scene.roomW).toFixed(1)}×${ftToM(scene.roomH).toFixed(1)} m, all objects inside the boundary.` });
    return out;
  }, [items, cameras, cast, shots, scene, acoustics]);

  const axis = scene.showAxis && cast.length >= 2 ? [cast[0]!, cast[1]!] as const : null;
  const btn = "rounded-[3px] px-3 py-1.5 text-[13px] font-semibold text-[var(--dim)] underline decoration-transparent underline-offset-4 hover:text-[var(--text)] hover:decoration-[var(--accent-bright)] disabled:opacity-35";
  const btnActive = "rounded-[10px] bg-gradient-to-r from-[#e86a10] to-[#c2185b] px-5 py-2 text-[13px] font-bold text-[#fff8ec] shadow-[0_8px_20px_rgba(232,106,16,0.38)] hover:brightness-110 disabled:opacity-40";
  const panelTitle = "ss-kicker flex items-center gap-2 text-[var(--text)] before:h-3.5 before:w-1 before:rounded-full before:bg-gradient-to-b before:from-[#e86a10] before:to-[#c2185b] after:h-px after:flex-1 after:bg-[var(--border)]";

  /* ---- Site navigation: full bar on dashboard + info pages, compact in the
     editor header/menu so the workspace stays usable. ---- */
  type Page = "home" | "editor" | "features" | "about" | "contact" | "faq" | "login";
  const goPage = (pg: Page) => {
    setNavOpen(false);
    /* Guests browse everything except the Studio: the editor prompts
       login (with one-tap demo accounts) instead of silently editing. */
    if (pg === "editor" && !session) { goLogin("editor"); return; }
    if (pg === "login") { goLogin("editor"); return; }
    setScreen(pg);
  };
  const goSection = (id: string) => {
    setNavOpen(false);
    if (screen !== "home") setScreen("home");
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start",
    }), screen === "home" ? 30 : 110);
  };
  const goTemplates = () => goSection("templates-section");
  const navItems: { key: string; label: string; active: boolean; go: () => void }[] = [
    { key: "product", label: "Product", active: screen === "features", go: () => goSection("features-section") },
    { key: "environments", label: "Environments", active: false, go: () => goSection("environments-section") },
    { key: "templates", label: "Templates", active: false, go: goTemplates },
    { key: "roles", label: "Roles", active: false, go: () => goSection("roles-section") },
    { key: "about", label: "About", active: screen === "about", go: () => goPage("about") },
    { key: "contact", label: "Contact", active: screen === "contact", go: () => goPage("contact") },
    { key: "help", label: "Help", active: screen === "faq", go: () => goPage("faq") },
  ];
  /* Signed-in chip (name + role badge) / Login entry, shared by navs. */
  const sessionChip = session ? (
    <span className="flex shrink-0 items-center gap-2">
      <span className="hidden max-w-44 items-center gap-2 rounded-[3px] border border-[var(--border-strong)] bg-[var(--surface2)] py-1.5 pl-3 pr-1.5 min-[560px]:flex"
        title={`${session.user.email} — signed in as ${ROLE_LABEL[session.user.role]}`}>
        <span className="truncate text-[13px] font-bold">{session.user.name}</span>
        <span className="shrink-0 rounded-[2px] bg-[var(--ink)] px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] text-[#f5b95e]">
          {ROLE_LABEL[session.user.role]}</span>
      </span>
      <button type="button" aria-label={`Sign out ${session.user.name}`}
        className="shrink-0 rounded-[3px] border border-[var(--border-strong)] px-2.5 py-2 text-[12.5px] font-bold text-[var(--dim)] hover:border-[var(--ink)] hover:text-[var(--text)] sm:px-3 sm:text-[13px]"
        onClick={() => void signOut()}>Sign out</button>
    </span>
  ) : (
    <button type="button" aria-label="Sign in to StudioSim" onClick={() => goLogin("editor")}
      className="shrink-0 rounded-[3px] border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-2 text-[13px] font-bold text-[var(--accent)] hover:bg-[#fbe3ba] sm:px-4">
      Sign in</button>
  );
  /* Global search: saved sets, templates, library gear, bodies, lenses, pages. */
  interface SearchHit { key: string; group: string; title: string; sub: string; run: () => void }
  const searchHits: SearchHit[] = (() => {
    const q = searchQuery.trim().toLowerCase();
    const match = (...parts: string[]) => !q || parts.join(" ").toLowerCase().includes(q);
    const hits: SearchHit[] = [];
    for (const sv of scenesQuery.data?.scenes ?? []) {
      if (!match(sv.name, "saved set")) continue;
      hits.push({ key: `set-${sv.id}`, group: "Your sets", title: sv.name,
        sub: `Saved set · updated ${new Date(sv.updated_at).toLocaleDateString([], { day: "numeric", month: "short" })}`,
        run: () => {
          try { loadDoc(normalizeDoc(JSON.parse(sv.data) as Doc), sv.id); flash(`Opened “${sv.name}”.`); }
          catch { flash("That saved set could not be read."); }
        } });
    }
    for (const t of TEMPLATES) {
      if (!match(t.name, t.desc, "template")) continue;
      hits.push({ key: `tpl-${t.name}`, group: "Templates", title: t.name, sub: t.desc,
        run: () => { loadDoc(templateDoc(t.name), null); flash(`${t.name} loaded.`); } });
    }
    for (const e of ENVIRONMENTS) {
      if (!match(e.label, e.desc, "environment location cinema place")) continue;
      hits.push({ key: `env-${e.id}`, group: "Locations", title: e.label, sub: e.desc,
        run: () => { setScreen("editor"); applyEnvironment(e); } });
    }
    for (const look of CINE_LOOKS) {
      if (!match(look.name, look.desc, "cinematic look grade")) continue;
      hits.push({ key: `look-${look.id}`, group: "Cinematic Looks", title: look.name, sub: look.desc,
        run: () => { setScreen("editor"); applyLook(look); } });
    }
    if (match("demo set", "class demo", "podcast portrait example"))
      hits.push({ key: "demo", group: "Templates", title: "Class Demo Set", sub: "One click: podcast two-shot, 3 cameras, dolly keyframed", run: loadDemoSet });
    for (const cat of LIBRARY) for (const e of cat.entries) {
      if (!match(e.label, cat.cat, e.kind, "add gear library")) continue;
      hits.push({ key: `lib-${e.label}`, group: `Add to set · ${cat.cat}`, title: e.label,
        sub: `${e.w} × ${e.h} ft footprint — adds to the current set`,
        run: () => { setScreen("editor"); addFromLibrary(e); } });
    }
    for (const b of BODIES) {
      if (!match(b.name, b.brand, b.mount, b.sensor, "camera body")) continue;
      hits.push({ key: `body-${b.id}`, group: "Camera bodies", title: b.name,
        sub: `${b.sensor} · ${b.mount} · ${fmtINR(b.rent)}/day${vfCam ? ` — attach to ${vfCam.label}` : ""}`,
        run: () => {
          setScreen("editor");
          if (vfCam && canEdit) attachBody(vfCam, b.id);
          else flash(vfCam ? "Reviewers cannot change gear." : "Add a camera first, then attach a body.");
        } });
    }
    for (const l of LENSES) {
      if (!match(l.name, l.short, l.brand, l.mounts.join(" "), "lens")) continue;
      hits.push({ key: `lens-${l.id}`, group: "Lenses", title: l.name,
        sub: `${focalRange(l)} · f/${l.maxAp} · ${l.mounts.join(" / ")}${l.rent ? ` · ${fmtINR(l.rent)}/day` : ""}${vfCam ? ` — attach to ${vfCam.label}` : ""}`,
        run: () => {
          setScreen("editor");
          if (!vfCam) { flash("Add a camera first, then attach a lens."); return; }
          if (!canEdit) { flash("Reviewers cannot change gear."); return; }
          if (lensFit(bodyById(vfCam.bodyId), l) === null) {
            flash(`${l.short} does not fit the ${bodyById(vfCam.bodyId).mount} mount on ${vfCam.label}.`);
            return;
          }
          attachLens(vfCam, l.id);
        } });
    }
    for (const l of LIGHTS) {
      if (!match(l.name, l.brand, l.type, "light lux cri")) continue;
      hits.push({ key: `light-${l.id}`, group: "Lights", title: l.name,
        sub: `${l.watts}W · ${l.lux1m.toLocaleString("en-IN")} lux @1m · CRI ${l.cri} · ${fmtINR(l.rent)}/day${selected?.kind === "light" ? ` — attach to ${selected.label}` : " — add to set"}`,
        run: () => {
          setScreen("editor");
          if (!canEdit) { flash("Reviewers cannot change gear."); return; }
          if (selected?.kind === "light") attachLightModel(selected, l.id);
          else addFromLibrary({ label: l.name, kind: "light", w: 1.8, h: 1.8, glyph: "☀", gearId: l.id, modifier: "reflector" });
        } });
    }
    for (const m of MICS) {
      if (!match(m.name, m.brand, m.type, m.pattern, "mic microphone")) continue;
      hits.push({ key: `mic-${m.id}`, group: "Microphones", title: m.name,
        sub: `${patternLabel(m.pattern)} · ${m.freq} · ${fmtINR(m.rent)}/day${selected?.kind === "mic" ? ` — attach to ${selected.label}` : " — add to set"}`,
        run: () => {
          setScreen("editor");
          if (!canEdit) { flash("Reviewers cannot change gear."); return; }
          if (selected?.kind === "mic") attachMicModel(selected, m.id);
          else addFromLibrary({ label: m.name, kind: "mic", w: 1, h: 1.6, glyph: "●", gearId: m.id });
        } });
    }
    const pageHits: [string, string, string, () => void][] = [
      ["page-home", "Home", "Dashboard — your sets and templates", () => goPage("home")],
      ["page-studio", "Studio", "Open the set builder", () => goPage("editor")],
      ["page-features", "Features", "FR-01 to FR-05 and the NFRs", () => goPage("features")],
      ["page-about", "About Us", "The point of StudioSim and its maker", () => goPage("about")],
      ["page-contact", "Contact Us", "Send a message", () => goPage("contact")],
      ["page-faq", "Help / FAQ", "Answers and shortcuts", () => goPage("faq")],
      ["page-present", "Present to Class", "16-slide presentation with speaker notes", openPresentation],
      ["page-compare", "Compare gear", "Two camera + lens combos side by side", () => setModal("compare")],
      ["page-recipes", "Lighting recipes", "Named looks, one click to apply", () => setModal("recipes")],
      ["page-report", "Project report", "Chapter 1 summary + this set as a PDF", () => setModal("report")],
      ["page-history", "Undo history", "Jump to any earlier state of this set", () => setModal("history")],
    ];
    for (const [key, title, sub, run] of pageHits)
      if (match(title, sub)) hits.push({ key, group: "Go to", title, sub, run });
    return hits.slice(0, 40);
  })();
  const runSearchHit = (hit: SearchHit) => { setSearchOpen(false); setSearchQuery(""); hit.run(); };

  const navLinkCls = (active: boolean) =>
    `whitespace-nowrap px-2 py-2 text-[13px] font-bold underline underline-offset-[6px] ${
      active ? "text-[var(--accent)] decoration-[var(--accent-bright)] decoration-2"
        : "text-[var(--dim)] decoration-transparent hover:text-[var(--text)] hover:decoration-[var(--accent-bright)]"}`;
  const siteNavLinkCls = (active: boolean) =>
    `whitespace-nowrap rounded-full px-3 py-2 text-[13px] font-bold transition-colors ${
      active ? "bg-[#ffb340]/20 text-[#ffd98a]"
        : "text-[#e9dfc6] hover:bg-white/10 hover:text-[#fff7e8]"}`;
  const initials = session
    ? session.user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "S"
    : "";
  const siteNav = (
    <header className="ss-nav-dark sticky top-0 z-40 flex-none pt-safe text-[#fff7e8]">
      <div className="mx-auto flex w-full max-w-7xl items-center gap-2 px-4 sm:gap-3 sm:px-6">
        <button type="button" aria-label="StudioSim — go to homepage" onClick={() => goPage("home")}
          className="flex shrink-0 items-center gap-2.5 py-2.5 pr-1 text-left">
          <LogoMark size={36} />
          <span className="leading-none">
            <span className="font-display block text-[22px] font-semibold text-[#fff7e8]">StudioSim</span>
            <span className="mt-1 hidden text-[10px] font-semibold uppercase tracking-[0.14em] text-[#ffb340] min-[480px]:block">
              Cinematic scene simulator</span>
          </span>
        </button>
        <nav aria-label="Main navigation" className="ml-4 hidden items-center xl:flex">
          {navItems.map((n) => (
            <button key={n.key} type="button" aria-current={n.active ? "page" : undefined}
              className={siteNavLinkCls(n.active)} onClick={n.go}>{n.label}</button>
          ))}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button type="button" aria-label="Search sets, templates and gear (Ctrl K)"
            title="Search sets, templates, gear, bodies and lenses (Ctrl/⌘+K)"
            className="hidden h-10 w-10 place-items-center rounded-full text-[#e9dfc6] hover:bg-white/10 hover:text-[#ffd98a] lg:grid"
            onClick={() => { setSearchQuery(""); setSearchIdx(0); setSearchOpen(true); }}>
            <IconMemo name="search" size={18} />
          </button>
          {session ? (<>
            <span className="flex items-center gap-2.5" title={`${session.user.email} — signed in as ${ROLE_LABEL[session.user.role]}`}>
              <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#e86a10] to-[#c2185b] text-[12px] font-bold text-[#fff7e8]">{initials}</span>
              <span className="hidden leading-tight min-[900px]:block">
                <span className="block max-w-36 truncate text-[13px] font-bold text-[#fff7e8]">{session.user.name}</span>
                <span className="block text-[11px] font-semibold text-[#ffb340]">{ROLE_LABEL[session.user.role]}</span>
              </span>
            </span>
            <button type="button" className={`${btnActive} px-3.5 sm:px-5`} onClick={() => goPage("editor")}>Open Studio</button>
            <button type="button" aria-label={`Sign out ${session.user.name}`}
              className="hidden px-2 py-2 text-[13px] font-bold text-[#e9dfc6] hover:text-[#ffd98a] min-[900px]:block"
              onClick={() => void signOut()}>Sign out</button>
          </>) : (<>
            <button type="button" aria-label="Sign in to StudioSim"
              className="hidden px-2.5 py-2 text-[13.5px] font-bold text-[#fff7e8] hover:text-[#ffd98a] sm:block"
              onClick={() => goLogin("editor")}>Sign in</button>
            <button type="button" aria-label="Get started with StudioSim — create a free account"
              className={`${btnActive} px-4 sm:px-5`} onClick={() => goLogin("editor", "register")}>Get started</button>
          </>)}
          <button type="button" aria-label={navOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={navOpen} aria-haspopup="true" onClick={() => setNavOpen(!navOpen)}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#fff7e8] hover:bg-white/10 xl:hidden">
            <IconMemo name={navOpen ? "close" : "menu"} size={22} />
          </button>
        </div>
      </div>
      {navOpen && (
        <nav aria-label="Main navigation — mobile" className="ss-pop border-t border-[#ffb340]/25 xl:hidden">
          <div className="mx-auto grid w-full max-w-7xl grid-cols-2 px-4 py-2 sm:px-6">
            {navItems.map((n) => (
              <button key={n.key} type="button" aria-current={n.active ? "page" : undefined}
                className={`border-b border-white/10 px-1 py-3 text-left text-[14.5px] font-bold ${
                  n.active ? "text-[#ffd98a]" : "text-[#fff7e8]"}`}
                onClick={n.go}>{n.label}</button>
            ))}
            <button type="button" className="border-b border-white/10 px-1 py-3 text-left text-[14.5px] font-bold text-[#fff7e8]"
              onClick={() => { setNavOpen(false); openPresentation(); }}>Present to Class</button>
          </div>
          <button type="button" className="flex w-full items-center gap-2.5 border-t border-white/10 px-4 py-3 text-left text-[14px] font-bold text-[#fff7e8] sm:px-6"
            onClick={() => { setNavOpen(false); setSearchQuery(""); setSearchIdx(0); setSearchOpen(true); }}>
            <IconMemo name="search" size={16} /> Search sets, templates and gear</button>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-4 py-3.5 sm:px-6">
            {session ? (<>
              <span className="flex min-w-0 items-center gap-2.5">
                <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#e86a10] to-[#c2185b] text-[12px] font-bold text-[#fff7e8]">{initials}</span>
                <span className="min-w-0 text-[13.5px]"><strong className="block truncate">{session.user.name}</strong>
                  <span className="text-[#cbbd9d]">{ROLE_LABEL[session.user.role]} · {session.user.email}</span></span>
              </span>
              <span className="flex gap-2">
                <button type="button" className={btnActive} onClick={() => goPage("editor")}>Open Studio</button>
                <button type="button" className="rounded-[10px] border border-[#ffb340]/50 px-4 py-2 text-[13px] font-bold text-[#ffd98a] hover:bg-white/10" onClick={() => void signOut()}>Sign out</button>
              </span>
            </>) : (<>
              <span className="text-[13.5px] text-[#cbbd9d]">Free for the class demo — demo roles included.</span>
              <span className="flex gap-2">
                <button type="button" className="rounded-[10px] border border-[#ffb340]/50 px-4 py-2 text-[13px] font-bold text-[#ffd98a] hover:bg-white/10" onClick={() => goLogin("editor")}>Sign in</button>
                <button type="button" className={btnActive} onClick={() => goLogin("editor", "register")}>Get started</button>
              </span>
            </>)}
          </div>
        </nav>
      )}
    </header>
  );
  const footerCol = (title: string, links: { label: string; go?: () => void; href?: string }[]) => (
    <nav aria-label={`Footer — ${title}`}>
      <h3 className="text-[12px] font-bold uppercase tracking-[0.14em] text-[#ffb340]">{title}</h3>
      <ul className="mt-3 space-y-1">
        {links.map((l) => (
          <li key={l.label}>
            {l.href ? (
              <a href={l.href} target="_blank" rel="noreferrer"
                className="inline-block py-1 text-[13.5px] font-semibold text-[#e9dfc6] underline decoration-transparent underline-offset-4 hover:text-[#ffd98a] hover:decoration-[#ffb340]">
                {l.label} ↗</a>
            ) : (
              <button type="button" onClick={l.go}
                className="py-1 text-left text-[13.5px] font-semibold text-[#e9dfc6] underline decoration-transparent underline-offset-4 hover:text-[#ffd98a] hover:decoration-[#ffb340]">
                {l.label}</button>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
  const siteFooter = (
    <footer className="ss-night-band relative mt-20 overflow-hidden rounded-[24px] px-6 pb-6 pt-10 text-[#f3efe3] shadow-[0_24px_54px_rgba(60,24,60,0.30)] sm:px-9">
      <div className="grid gap-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <p className="flex items-center gap-2.5"><LogoMark size={34} />
            <span className="font-display text-[22px] font-semibold text-[#fff7e8]">StudioSim</span></p>
          <p className="mt-3 max-w-xs text-[13.5px] leading-relaxed text-[#d8cbae]">
            The cinematic scene and lighting simulator. Plan the scene before you roll —
            in any location, with real cameras, lenses and motivated light.
          </p>
          <p className="mt-4 text-[12.5px] leading-relaxed text-[#cbbd9d]">
            Built by <strong className="text-[#ffd98a]">Dhyey V. Seta</strong> (ku2407u1042)<br />
            B.Tech CSE Cybersecurity, Karnavati University
          </p>
        </div>
        {footerCol("Product", [
          { label: "Features", go: () => goPage("features") },
          { label: "Environments", go: () => goSection("environments-section") },
          { label: "Templates", go: goTemplates },
          { label: "Roles", go: () => goSection("roles-section") },
          { label: "Open Studio", go: () => goPage("editor") },
        ])}
        {footerCol("Company", [
          { label: "About", go: () => goPage("about") },
          { label: "Contact", go: () => goPage("contact") },
          { label: "Present to Class", go: openPresentation },
          { label: "GitHub", href: "https://github.com/DhyeySeta/StudioSim" },
        ])}
        {footerCol("Resources", [
          { label: "Help / FAQ", go: () => goPage("faq") },
          { label: "Project — Chapter 1", go: () => setModal("project") },
          { label: "Sign in", go: () => goLogin("editor") },
          { label: "Create account", go: () => goLogin("editor", "register") },
        ])}
      </div>
      <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/15 pt-5 text-[12px] text-[#cbbd9d]">
        <p>© {new Date().getFullYear()} StudioSim · Dhyey V. Seta</p>
        <p>Software Engineering project · Unitedworld Institute of Technology, Karnavati University</p>
        <p className="ml-auto font-mono text-[11px] text-[#ffb340]">Plan the scene before you roll.</p>
      </div>
    </footer>
  );
  const copyHandle = async (label: string, value: string) => {
    try { await navigator.clipboard.writeText(value); flash(`${label} copied — ${value}`); }
    catch { flash(value); }
  };
  const submitContact = () => {
    const errs: Record<string, string> = {};
    if (!contact.name.trim()) errs.name = "Please enter your name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim())) errs.email = "Please enter a valid email address.";
    if (!contact.subject.trim()) errs.subject = "Please add a subject.";
    if (contact.message.trim().length < 10) errs.message = "Please write a message of at least 10 characters.";
    setContactErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      const raw = localStorage.getItem("cbv-contact-messages");
      const arr = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(arr) ? arr : [];
      list.push({ ...contact, name: contact.name.trim(), email: contact.email.trim(),
        subject: contact.subject.trim(), message: contact.message.trim(), at: new Date().toISOString() });
      localStorage.setItem("cbv-contact-messages", JSON.stringify(list));
      setContactSavedCount(list.length);
      setContactSent(true);
    } catch {
      flash("Your message could not be saved — browser storage is full or blocked. Copy it somewhere safe and try again.");
    }
  };
  const infoShell = (num: string, kicker: string, title: ReactNode, lede: string, body: ReactNode) => (
    <div key={screen} className="ss-page-in ss-home-bg ss-page-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto w-full max-w-6xl px-4 pb-12 pt-8 sm:px-6 lg:pt-12">
        <p className="ss-kicker flex items-center gap-3 text-[var(--accent)]">
          <span>{num} — {kicker}</span>
          <span aria-hidden className="h-[3px] flex-1 rounded-full bg-gradient-to-r from-[#e86a10] via-[#c2185b] to-[#0e7c86]" />
        </p>
        <h1 className="font-display mt-5 max-w-3xl text-[44px] font-semibold leading-[1.03] sm:text-[62px]">{title}</h1>
        <p className="mt-5 max-w-2xl text-[15.5px] leading-relaxed text-[var(--dim)]">{lede}</p>
        {body}
        {siteFooter}
      </div>
      {notice && <div role="status" className="ss-pop pointer-events-none fixed bottom-8 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-[3px] border border-[#f5b95e]/50 bg-[#171310] px-5 py-2.5 text-center text-[12.5px] font-semibold text-[#fff7e8] shadow-[6px_6px_0_rgba(29,25,18,0.25)]">{notice}</div>}
    </div>
  );
  const aboutPage = infoShell("01", "About Us",
    <>The studio, <em className="text-[var(--accent)]">before</em> the studio.</>,
    "StudioSim is a cinematic scene simulator: block actors, cameras and motivated light in any location — forest, street, rooftop, rainy alley, cafe or studio stage — preview the exact frame, then walk on set with a shot list and call sheet. It began as a Chapter 1 studio/podcast planner (FR-01–FR-05, unchanged); the cinematic environments and looks are its Next Level direction. The point is simple — mistakes made in planning are free; the same mistakes on a real set cost time, rentals and retakes.",
    <>
      <div className="mt-12 grid gap-10 lg:grid-cols-[1fr_360px] lg:gap-14">
        <div>
          <h2 className="font-display border-t-2 border-[var(--ink)] pt-4 text-[27px] font-semibold">Why it exists</h2>
          <div className="mt-4 space-y-4 text-[14.5px] leading-relaxed text-[var(--dim)]">
            <p>Photographers and podcasters usually discover problems after the gear is rigged: the lens is too tight for the room, the key light fights the fill, the guest's mic is too far away, or the client approves a look they never actually saw. StudioSim moves those decisions onto a plan first — room size, camera and light cones, real body-and-lens field of view, lighting balance and RT60 echo are all estimated live while you drag.</p>
            <p>It is built as a Software Engineering course project to Chapter 1 of <em>Software Development Approach for StudioSim</em> — Agile Scrum with prototyping, requirements FR-01 to FR-05 and NFR-01 to NFR-04, roles with revocable share codes, and the field-of-view, inverse-square lighting and Sabine RT60 formulas behind every number on screen. The site and the chapter tell the same story.</p>
          </div>
          <h2 className="font-display mt-12 border-t-2 border-[var(--ink)] pt-4 text-[27px] font-semibold">Objectives</h2>
          <ol className="mt-2">
            {["Let a creator design a complete studio set virtually before booking or rigging anything.",
              "Make camera framing predictable — real bodies, attachable lenses, focal length and field of view.",
              "Make lighting and podcast acoustics measurable, with presets, scores and honest estimates.",
              "Turn the plan into crew-ready deliverables: shot list, storyboard and call sheet PDF.",
              "Let clients review and approve a set through a revocable share code, without editing it."].map((t, i) => (
              <li key={t} className="flex items-baseline gap-4 border-b border-[var(--border)] py-3">
                <span aria-hidden className="shrink-0 font-mono text-[12px] font-semibold text-[var(--accent)]">{String(i + 1).padStart(2, "0")}</span>
                <span className="text-[14.5px] leading-relaxed">{t}</span>
              </li>
            ))}
          </ol>
          <div className="mt-12 grid gap-8 sm:grid-cols-2">
            <div>
              <h3 className="ss-kicker text-[var(--accent)]">In scope — version 1</h3>
              <ul className="mt-3 space-y-2 text-[13.5px] leading-relaxed text-[var(--dim)]">
                {["2D set builder with rooms 2–30 m, height 2–6 m", "Lighting simulator with five classic presets",
                  "Camera simulator — body, lens, focal, aperture, ISO, shutter", "Podcast acoustics and echo score",
                  "Shot list, storyboard, call sheet PDF, budget", "Login page + Owner / Reviewer / Administrator roles, revocable sharing"].map((t) => (
                  <li key={t} className="flex gap-2"><span className="mt-0.5 shrink-0 text-[var(--accent)]"><IconMemo name="check" size={14} /></span>{t}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="ss-kicker text-[var(--accent)]">Future scope</h3>
              <ul className="mt-3 space-y-2 text-[13.5px] leading-relaxed text-[var(--dim)]">
                {["Cinematic environments — forest, street, rooftop, beach, desert, neon city, rain alley, cafe", "Cinematic Looks — neo-noir, moonlight, teal & orange and more", "Pro editor — Lighting / Scene / Looks panels, Plan / 3D / Frame viewport, transform gizmo", "AI lighting assistant (portrait / podcast / product)",
                  "Camera-movement playback — dolly, pan, orbit", "Production authentication (bcrypt/Argon2, email verification)", "Studio booking"].map((t) => (
                  <li key={t} className="flex gap-2"><span aria-hidden className="shrink-0 font-mono text-[var(--faint)]">→</span>{t}</li>
                ))}
              </ul>
              <p className="mt-3 text-[13px] leading-relaxed text-[var(--dim)]">
                Prototyped in Next Level Studio and labelled Future Scope wherever they appear, so the version-1 scope stays exactly as written.</p>
            </div>
          </div>
        </div>
        <aside className="relative self-start border border-[var(--border-strong)] bg-[var(--surface)] p-6 shadow-[8px_8px_0_rgba(29,25,18,0.13)]">
          <span aria-hidden className="ss-tape -top-2 left-8 -rotate-6" />
          <p className="ss-kicker text-[var(--accent)]">The maker</p>
          <p className="font-display mt-3 text-[30px] font-semibold leading-tight">Dhyey V. Seta</p>
          <dl className="mt-4">
            {[["KU ID", "ku2407u1042"], ["Programme", "B.Tech Computer Science Engineering (Cybersecurity)"],
              ["Institute", "Unitedworld Institute of Technology"], ["University", "Karnavati University"],
              ["Project", "StudioSim — Software Engineering, Chapter 1"]].map(([k, v]) => (
              <div key={k} className="flex items-baseline gap-4 border-t border-[var(--border)] py-2.5 last:border-b">
                <dt className="w-24 shrink-0 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--faint)]">{k}</dt>
                <dd className="text-[13.5px] font-medium leading-snug">{v}</dd>
              </div>
            ))}
          </dl>
          <p aria-hidden className="font-hand mt-5 rotate-[-1.5deg] text-[21px] text-[var(--accent)]">plan the shoot before you roll</p>
          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
            <button type="button" className={btnActive} onClick={() => goPage("editor")}>Open the Studio</button>
            <button type="button" className="text-[13.5px] font-bold underline decoration-[var(--border-strong)] underline-offset-[6px] hover:text-[var(--accent)] hover:decoration-[var(--accent-bright)]"
              onClick={() => goPage("contact")}>Contact Us</button>
          </div>
        </aside>
      </div>
    </>);
  const featuresPage = infoShell("02", "Features",
    <>Five requirements, <em className="text-[var(--accent)]">one</em> plan.</>,
    "Every feature maps to a numbered requirement in Chapter 1 — FR-01 to FR-05 for what StudioSim does, NFR-01 to NFR-04 for how well it does it. Open the Studio and each row below is live, not a mockup.",
    <>
      <div className="mt-12 border-t-2 border-[var(--ink)]">
        {([
          ["FR-01", "Build the virtual set", "High priority",
            "Set the room (2–30 m, height 2–6 m) and place cast, cameras, lights, mics, backdrops and props on a 2D canvas. Blue cones show what each camera sees, warm cones where each light falls, and objects are kept inside the boundary automatically.",
            "Open the Studio", () => goPage("editor")],
          ["FR-02", "Rearrange fearlessly", "High priority",
            "Drag, move, rotate, duplicate and delete with full undo/redo history, snap and alignment guides, and keyboard shortcuts. Planning only works when changing your mind is free.",
            "Try editing", () => goPage("editor")],
          ["FR-03", "Light it before you rig it", "High priority",
            "Rembrandt, butterfly, loop, split and three-point presets arrange key, fill and rim around the subject. Per-light power, angle and colour temperature feed an inverse-square brightness estimate and a lighting score that flags imbalance past 4:1. Beyond Chapter 1, the Next Level pro-editor extension adds Lighting / Scene / Looks panels, a Plan / 3D / Frame viewport (orbit, transform gizmo, aim lines, mini plan + histogram insets), modifier-first add-a-light (softbox to snoot, flags, diffusion, bounce), colour gels (¼/½/full CTO & CTB plus creative colours), power in stops, role + motivation per light, direction / floor-distance / height / to-the-face sliders, A/B setups, saved looks, ambient brightness and auto face aim — all labelled Future Scope in the editor.",
            "Open the Studio", () => goPage("editor")],
          ["FR-04", "Know your frame before you rent the lens", "High priority",
            `${BODIES.length} real camera bodies and ${LENSES.length} attachable lenses, mount- and crop-checked. Focal length, aperture, ISO and shutter drive a field-of-view cone computed from sensor width — the preview reframes instantly, so you rent the lens that fits the room.`,
            "Pick a template", goTemplates],
          ["FR-05", "Walk on set with a plan in hand", "Medium priority",
            "A storyboard rendered from each camera's real position, a shot list with size, subjects and lens per shot, a buy-vs-rent budget, and a call sheet — date, location, crew, schedule, equipment — exported as a real PDF for the crew.",
            "Call sheet", () => setModal("callsheet")],
        ] as const).map(([id, title, pri, desc, cta, go], i) => (
          <article key={id} className="grid gap-3 border-b border-[var(--border)] py-7 sm:grid-cols-[92px_1fr_auto] sm:gap-6">
            <p className="font-mono text-[13px] font-semibold text-[var(--accent)]">{id}
              <span className="mt-1 block text-[10.5px] font-medium uppercase tracking-[0.12em] text-[var(--faint)]">{pri}</span></p>
            <div className="min-w-0">
              <h2 className="font-display text-[24px] font-semibold leading-tight">
                <span aria-hidden className="mr-3 font-mono text-[12px] font-semibold text-[var(--faint)]">{String(i + 1).padStart(2, "0")}</span>{title}</h2>
              <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[var(--dim)]">{desc}</p>
            </div>
            <button type="button" aria-label={`${cta} — ${id} ${title}`} onClick={go}
              className="self-start whitespace-nowrap text-[13.5px] font-bold text-[var(--accent)] underline decoration-[var(--accent-bright)] decoration-2 underline-offset-[6px] hover:text-[var(--text)]">{cta} →</button>
          </article>
        ))}
      </div>
      <section aria-label="Non-functional requirements" className="mt-12">
        <h2 className="font-display border-t-2 border-[var(--ink)] pt-4 text-[27px] font-semibold">Fast, learnable, safe</h2>
        <div className="mt-6 grid gap-x-10 gap-y-6 sm:grid-cols-2">
          {[["NFR-01 · Performance", "Drag response ≤100 ms with up to 50 objects on the plan."],
            ["NFR-02 · Usability", "A new user builds a basic set within 10 minutes — templates, search, collapsible panels."],
            ["NFR-03 · Reliability", "Autosave every 30 seconds with a browser recovery copy, restored if newer than the server copy."],
            ["NFR-04 · Security (prototype)", "Share codes are 128-bit random and revocable; passwords use salted PBKDF2. Login and roles are implemented as a local prototype — accounts in this Space's database, salted PBKDF2 passwords, random session tokens and role checks in the server actions, with public demo accounts for the class demo. Demo sessions are isolated to sets created by demo accounts — never legacy or registered users' sets — and the demo Administrator cannot manage real users or the shared catalog, and registered Owners see only their own sets. Production authentication (bcrypt/Argon2, email verification, rate limiting) is future work. Checks so far are basic security testing of the client app, not a penetration test — an OWASP ZAP scan against a local preview is a future second opinion."]].map(([t, d]) => (
            <div key={t} className="border-t border-[var(--border)] pt-4">
              <h3 className="font-mono text-[12.5px] font-semibold text-[var(--accent)]">{t}</h3>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--dim)]">{d}</p>
            </div>
          ))}
        </div>
      </section>
      <section aria-label="Future scope" className="relative mt-14 border border-[var(--ink)] bg-[#171310] px-6 py-8 text-[#fff7e8] shadow-[8px_8px_0_rgba(29,25,18,0.16)] sm:px-9">
        <p className="ss-kicker text-[#f5b95e]">Future Scope demo</p>
        <h2 className="font-display mt-3 text-[30px] font-medium leading-tight">Prototyped, and labelled as such.</h2>
        <p className="mt-2.5 max-w-2xl text-[14px] leading-relaxed text-[#d8c9a8]">
          3D orbit preview, AI lighting assistant and camera-movement playback live in Next Level Studio —
          beyond version 1, exactly where Chapter 1 puts them. Present to Class tours the whole story full-screen.</p>
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
          <button type="button" onClick={() => setModal("wow")}
            className="rounded-[3px] border border-[#f5b95e] bg-[#96450a] px-6 py-2.5 text-[13px] font-bold text-[#fff7e8] hover:bg-[#7e3a08]">Open Next Level Studio</button>
          <button type="button" onClick={openPresentation}
            className="flex items-center gap-2 text-[13px] font-bold text-[#eec27a] underline decoration-[#f5b95e]/60 underline-offset-[6px] hover:text-[#fff7e8]">
            <IconMemo name="present" size={16} /> Present to Class</button>
        </div>
      </section>
    </>);
  const faqPage = infoShell("03", "Help / FAQ",
    <>Questions, <em className="text-[var(--accent)]">answered</em> on the plan.</>,
    "The short answers first. For the full walkthrough — shortcuts, roles, formulas — open Help & shortcuts; it is also one press of the ? key inside the Studio.",
    <>
      <div className="mt-12 grid gap-10 lg:grid-cols-[1fr_300px] lg:gap-14">
        <div className="border-t-2 border-[var(--ink)]">
          {([
            ["What is StudioSim, in one line?",
             "A virtual studio planner: design the set, lighting, camera framing and podcast acoustics on a 2D plan before spending time and money on a real set — plan the shoot before you roll."],
            ["How do I start a set?",
             "From Home, press + New Set for a blank room, pick a ready-blocked template (Templates in the navigation bar), or reopen a saved set. In the Studio, drag cast, cameras and lights from the catalog onto the plan; cones show camera view and light fall live."],
            ["How do camera bodies and lenses work?",
             `Select a camera on the plan, then choose from ${BODIES.length} real bodies and ${LENSES.length} attachable lenses in the dropdowns. Mount compatibility and crop are checked, and field of view is computed from sensor width and focal length — change the focal length and the frame re-composes instantly (FR-04).`],
            ["What do the lighting presets and score mean?",
             "Rembrandt, butterfly, loop, split and three-point presets place key, fill and rim lights around the subject. Each light's power, angle and colour temperature feed an inverse-square brightness estimate; the lighting score warns when the strongest-to-weakest ratio passes 4:1 (FR-03). As a Next Level extension beyond Chapter 1, the Lighting panel adds lights by modifier (softbox, beauty dish, stripbox, octabox, umbrella, Fresnel, RGB tube, snoot, flags, diffusion, bounce), fits CTO/CTB and creative gels, sets power in stops, solos or mutes lights, and keeps two setups in A/B slots; the Scene panel blocks actors (dialogue, over-shoulder, entrance, interview) and the Looks panel applies cinematic presets or your saved looks. The centre viewport switches between Plan, 3D (gizmo + aim lines + insets) and Frame (2.39:1 guides, ECU–EWS) — labelled Future Scope, so the Chapter 1 core stays exactly as written."],
            ["What is the podcast echo score?",
             "StudioSim estimates reverberation time (RT60) from room volume and surface absorption using the Sabine formula, then scores how echoey the room will sound. Add absorption — curtains, panels, rug — and watch the score improve before you record."],
            ["Does my work save automatically?",
             "Yes. Autosave runs every 30 seconds (NFR-03) with a browser recovery copy, plus the server copy once you press Save. If a newer recovery copy exists when you reopen, StudioSim offers to restore it."],
            ["How do sharing and roles work?",
             "The Owner creates, edits, deletes and shares. Share generates a hard-to-guess code for one set; a Reviewer opening it can view, comment and approve, but not edit. Revoking the code stops it opening immediately. The Administrator manages users and the gear catalog. Honestly scoped: Login and roles are implemented as a local prototype — accounts in this Space's database, salted PBKDF2 passwords, random session tokens and role checks in the server actions, with public demo accounts for the class demo. Demo sessions are isolated to sets created by demo accounts — never legacy or registered users' sets — and the demo Administrator cannot manage real users or the shared catalog, and registered Owners see only their own sets. Production authentication (bcrypt/Argon2, email verification, rate limiting) is future work."],
            ["What can I export?",
             "A clean camera Frame PNG (no editor markers), the floor plan as SVG or PNG, a call sheet PDF with date, location, crew, schedule and equipment (FR-05), a storyboard from each camera's real position, the shot list, an equipment and buy-vs-rent budget list, and the scene file itself."],
            ["How does Present to Class work?",
             "It opens a 16-slide full-screen narrative — problem, users, solution, live demo mapped to FR-01–FR-05, NFRs, SDLC, risks, future scope, conclusion. Arrow keys or Space move, N toggles speaker notes, F is fullscreen, Esc exits."],
            ["Are the 3D preview and AI lighting part of version 1?",
             "No — Chapter 1 keeps them in future scope. They are prototyped in Next Level Studio and labelled Future Scope demo wherever they appear, so the version-1 scope stays honest."],
          ] as const).map(([q, a], i) => (
            <details key={q} className="group border-b border-[var(--border)]" open={i === 0}>
              <summary className="flex cursor-pointer items-baseline gap-4 py-4 text-[15px] font-bold marker:content-none [&::-webkit-details-marker]:hidden">
                <span aria-hidden className="shrink-0 font-mono text-[12px] font-semibold text-[var(--accent)]">Q{String(i + 1).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1">{q}</span>
                <span aria-hidden className="shrink-0 font-mono text-[16px] text-[var(--dim)] group-open:hidden">+</span>
                <span aria-hidden className="hidden shrink-0 font-mono text-[16px] text-[var(--dim)] group-open:block">−</span>
              </summary>
              <p className="max-w-2xl pb-5 pl-11 text-[14px] leading-relaxed text-[var(--dim)]">{a}</p>
            </details>
          ))}
        </div>
        <aside className="relative self-start border border-[var(--border-strong)] bg-[var(--surface)] p-6 shadow-[8px_8px_0_rgba(29,25,18,0.13)]">
          <span aria-hidden className="ss-tape -top-2 left-8 -rotate-6" />
          <p className="ss-kicker text-[var(--accent)]">Still stuck?</p>
          <p className="font-display mt-3 text-[24px] font-semibold leading-tight">Open the full help, or ask directly.</p>
          <p className="mt-2.5 text-[13.5px] leading-relaxed text-[var(--dim)]">
            Help & shortcuts covers the 3-step quick start, every keyboard shortcut and the formulas.
            Anything else, send a message from Contact Us.</p>
          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
            <button type="button" className={btnActive} onClick={() => setModal("help")}>Help & shortcuts</button>
            <button type="button" className="text-[13.5px] font-bold underline decoration-[var(--border-strong)] underline-offset-[6px] hover:text-[var(--accent)] hover:decoration-[var(--accent-bright)]"
              onClick={() => goPage("contact")}>Contact Us</button>
          </div>
          <p className="mt-5 border-t border-[var(--border)] pt-4 font-mono text-[11px] leading-relaxed text-[var(--dim)]">
            Shortcuts — <span className="ss-kbd">Ctrl/⌘ Z</span> undo · <span className="ss-kbd">Ctrl/⌘ D</span> duplicate ·{" "}
            <span className="ss-kbd">R</span> rotate · <span className="ss-kbd">?</span> help</p>
        </aside>
      </div>
    </>);
  const contactField = (key: "name" | "email" | "subject", label: string, type: string, autoComplete: string, placeholder: string) => (
    <div>
      <label htmlFor={`contact-${key}`} className="ss-kicker block !text-[10.5px] text-[var(--dim)]">{label}</label>
      <input id={`contact-${key}`} type={type} autoComplete={autoComplete} placeholder={placeholder}
        value={contact[key]} aria-invalid={!!contactErrors[key]} aria-describedby={contactErrors[key] ? `contact-${key}-error` : undefined}
        className="mt-2 w-full" maxLength={key === "subject" ? 120 : 80}
        onChange={(e) => { setContact({ ...contact, [key]: e.target.value }); setContactErrors({ ...contactErrors, [key]: "" }); }} />
      {contactErrors[key] && <p id={`contact-${key}-error`} role="alert" className="mt-1.5 text-[12.5px] font-semibold text-red-700">{contactErrors[key]}</p>}
    </div>
  );
  const contactPage = infoShell("04", "Contact Us",
    <>Say hello, <em className="text-[var(--accent)]">before</em> the shoot.</>,
    "Questions about StudioSim, the Chapter 1 project, or a set you are planning — write below, or reach Dhyey directly on Instagram and LinkedIn.",
    <>
      <div className="mt-12 grid gap-10 lg:grid-cols-[1fr_360px] lg:gap-14">
        <section aria-label="Contact form" className="border-t-2 border-[var(--ink)] pt-6">
          {contactSent ? (
            <div role="status" className="border border-[var(--accent-bright)] bg-[var(--accent-soft)] px-6 py-7">
              <p className="flex items-center gap-3 text-[var(--accent)]">
                <span className="grid h-10 w-10 place-items-center rounded-[2px] bg-[var(--ink)] text-[#f3efe3]"><IconMemo name="check" size={20} /></span>
                <span className="font-display text-[26px] font-semibold text-[var(--text)]">Message saved — thank you, {contact.name.trim().split(" ")[0]}.</span>
              </p>
              <p className="mt-3 max-w-lg text-[14px] leading-relaxed text-[#7c4a12]">
                “{contact.subject.trim()}” is saved on this device ({contactSavedCount} message{contactSavedCount === 1 ? "" : "s"} in this browser).
                For a faster reply, ping <strong>@dhyey6333</strong> on Instagram.</p>
              <button type="button" className={`${btnActive} mt-5`} onClick={() => {
                setContact({ name: "", email: "", subject: "", message: "" }); setContactErrors({}); setContactSent(false);
              }}>Send another message</button>
            </div>
          ) : (
            <form noValidate onSubmit={(e) => { e.preventDefault(); submitContact(); }}>
              <div className="grid gap-5 sm:grid-cols-2">
                {contactField("name", "Your name", "text", "name", "e.g. Priya Shah")}
                {contactField("email", "Your email", "email", "email", "you@example.com")}
              </div>
              <div className="mt-5">{contactField("subject", "Subject", "text", "off", "e.g. Question about the lighting simulator")}</div>
              <div className="mt-5">
                <label htmlFor="contact-message" className="ss-kicker block !text-[10.5px] text-[var(--dim)]">Message</label>
                <textarea id="contact-message" rows={6} maxLength={2000} placeholder="Write your message…"
                  value={contact.message} aria-invalid={!!contactErrors.message}
                  aria-describedby={contactErrors.message ? "contact-message-error" : undefined}
                  className="mt-2 w-full resize-y"
                  onChange={(e) => { setContact({ ...contact, message: e.target.value }); setContactErrors({ ...contactErrors, message: "" }); }} />
                {contactErrors.message && <p id="contact-message-error" role="alert" className="mt-1.5 text-[12.5px] font-semibold text-red-700">{contactErrors.message}</p>}
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
                <button type="submit" className={`${btnActive} flex items-center gap-2 px-7 py-2.5`}>
                  <IconMemo name="mail" size={16} /> Send message</button>
                <span className="font-mono text-[11px] text-[var(--dim)]">Saved on this device, in this browser.</span>
              </div>
            </form>
          )}
        </section>
        <aside className="relative self-start border border-[var(--border-strong)] bg-[var(--surface)] p-6 shadow-[8px_8px_0_rgba(29,25,18,0.13)]">
          <span aria-hidden className="ss-tape -top-2 left-8 -rotate-6" />
          <p className="ss-kicker text-[var(--accent)]">Direct</p>
          <p className="font-display mt-3 text-[26px] font-semibold leading-tight">Dhyey V. Seta</p>
          <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-[var(--dim)]">
            ku2407u1042 · B.Tech CSE Cybersecurity<br />Unitedworld Institute of Technology, Karnavati University</p>
          <dl className="mt-5">
            {([["Instagram", "@dhyey6333"], ["LinkedIn", "dhyey-seta-6412bb288"]] as const).map(([label, value]) => (
              <div key={label} className="flex items-center gap-3 border-t border-[var(--border)] py-3 last:border-b">
                <div className="min-w-0 flex-1">
                  <dt className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--faint)]">{label}</dt>
                  <dd className="mt-0.5 truncate text-[14.5px] font-bold">{value}</dd>
                </div>
                <button type="button" aria-label={`Copy ${label} handle ${value}`}
                  className="flex shrink-0 items-center gap-1.5 rounded-[3px] border border-[var(--ink)] px-3 py-1.5 text-[12px] font-bold hover:bg-[var(--surface2)]"
                  onClick={() => void copyHandle(label, value)}><IconMemo name="copy" size={14} /> Copy</button>
              </div>
            ))}
          </dl>
          <p aria-hidden className="font-hand mt-5 rotate-[-1.5deg] text-[21px] text-[var(--accent)]">DMs open — set questions welcome</p>
        </aside>
      </div>
    </>);

  /* ---- Official sign-in page: clean split screen ----
     Left: brand panel with product proof. Right: the sign-in card.
     Subtle fade only — no filmstrip, Ken Burns or grain gimmicks.
     Demo accounts stay one tap, as quiet text links under the form. */
  const loginPage = (
    <div key="login" className="ss-page-in ss-page-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[var(--surface)]">
      <div className="grid min-h-full lg:grid-cols-[1.05fr_1fr]">
        {/* Brand panel */}
        <aside className="ss-night-band relative overflow-hidden px-5 py-7 text-[#f3efe3] sm:px-10 lg:flex lg:flex-col lg:px-14 lg:py-12 [&>*]:relative [&>*]:z-10">
          <div aria-hidden className="pointer-events-none absolute inset-0 !z-0">
            <div className="absolute inset-0 opacity-55"><EnvArt id="neon" className="block h-full w-full" /></div>
            <div className="absolute inset-0 bg-gradient-to-t from-[#170f24] via-[#2a1430]/72 to-[#170f24]/45" />
          </div>
          <button type="button" aria-label="StudioSim — back to homepage" onClick={() => setScreen("home")}
            className="flex items-center gap-2.5 text-left">
            <LogoMark size={38} />
            <span className="leading-none">
              <span className="font-display block text-[23px] font-semibold text-[#fff7e8]">StudioSim</span>
              <span className="mt-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-[#cbbd9d]">
                Cinematic scene simulator</span>
            </span>
          </button>
          <h1 className="font-display mt-7 max-w-md text-[34px] font-medium leading-[1.08] text-[#fff7e8] sm:text-[44px] lg:mt-14">
            Plan the scene before you <em className="ss-grad-text">roll.</em>
          </h1>
          <p className="mt-4 hidden max-w-md text-[15px] leading-relaxed text-[#d8cbae] sm:block">
            Block actors, cameras and motivated light in any location, preview the exact
            frame, and walk on set with a shot list and call sheet.
          </p>
          <ul className="mt-7 hidden space-y-3 text-[14px] font-medium text-[#e9dfc6] lg:block">
            {[
              `${ENVIRONMENTS.length} cinematic environments — forest to night neon city`,
              `${BODIES.length} camera bodies and ${LENSES.length} lenses, mount- and crop-checked`,
              "Lighting simulator with gels, flash stops and A/B setups",
              "Shot list, storyboard, call sheet PDF and budget",
              "Share a set for review — comment and approve by role",
            ].map((t) => (
              <li key={t} className="flex items-start gap-2.5">
                <span className="mt-0.5 shrink-0 text-[#f5b95e]"><IconMemo name="check" size={16} strokeWidth={2.2} /></span>
                {t}
              </li>
            ))}
          </ul>
          <figure className="mt-10 hidden max-w-lg lg:block">
            <div className="overflow-hidden rounded-[6px] border border-[#453a26] bg-[#100d09] shadow-[0_18px_40px_rgba(0,0,0,0.35)]">
              <div className="flex items-center gap-2 border-b border-[#453a26] px-3.5 py-2.5" aria-hidden>
                <span className="h-2.5 w-2.5 rounded-full bg-[#e04a3a]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#f5b95e]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#7fae8e]" />
                <span className="ml-2 font-mono text-[11px] text-[#a8977a]">StudioSim Studio — Night City · Neon Alley</span>
              </div>
              <div className="aspect-[16/9] bg-[#f3ead6]">
                <MiniPlanMemo doc={(TEMPLATE_PREVIEWS.find((t) => t.name === "Night City — Neon Alley") ?? TEMPLATE_PREVIEWS[0]!).doc} />
              </div>
            </div>
            <figcaption className="mt-3 text-[12.5px] text-[#a8977a]">
              A real StudioSim plan — cameras, cones and motivated neon practicals, ready to block.
            </figcaption>
          </figure>
          <p className="mt-auto hidden pt-10 text-[12px] text-[#a8977a] lg:block">
            StudioSim · Dhyey V. Seta (ku2407u1042) · Karnavati University
          </p>
        </aside>

        {/* Sign-in panel */}
        <section aria-label={authMode === "signin" ? "Sign in" : "Create account"}
          className="ss-auth-bg flex flex-col px-5 py-8 sm:px-10 lg:px-14 lg:py-12">
          <div className="ss-auth-fade mx-auto w-full max-w-md">
            <button type="button" onClick={() => setScreen("home")}
              className="text-[13px] font-bold text-[var(--dim)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--accent)]">
              ← Back to homepage</button>
            <h2 className="font-display mt-6 text-[32px] font-semibold leading-tight">
              {authMode === "signin" ? "Welcome back" : "Create your account"}
            </h2>
            <p className="mt-2 text-[14px] leading-relaxed text-[var(--dim)]">
              {authMode === "signin"
                ? "Sign in to open the Studio, your saved sets and shared reviews."
                : "Free for the class demo. Owners build and share sets; Reviewers view, comment and approve."}
            </p>

            {screen === "editor" && !session && (
              <p role="status" className="mt-5 border border-[var(--accent-bright)] bg-[var(--accent-soft)] px-4 py-3 text-[13.5px] font-medium text-[#7c4a12]">
                The Studio needs a sign-in before editing. Your set “{scene.name}” is loaded
                and waiting — sign in, or continue as the demo Owner below.
              </p>
            )}
            {session && (
              <div className="mt-5 flex flex-wrap items-center gap-3 border border-[var(--border)] bg-[var(--surface2)] px-4 py-3.5">
                <p className="min-w-0 flex-1 text-[13.5px]">
                  Signed in as <strong>{session.user.name}</strong>
                  <span className="block truncate text-[12.5px] text-[var(--dim)]">
                    {ROLE_LABEL[session.user.role]} · {session.user.email}</span>
                </p>
                <button type="button" className={btnActive} onClick={() => setScreen("editor")}>Open Studio</button>
                <button type="button" className="text-[13px] font-bold text-[var(--dim)] underline underline-offset-4 hover:text-[var(--text)]"
                  onClick={() => void signOut()}>Sign out</button>
                <p className="w-full text-[12.5px] text-[var(--dim)]">
                  Signing in below switches to another account — handy for demoing each role.</p>
              </div>
            )}

            <div className="mt-6 flex rounded-[4px] border border-[var(--border)] bg-[var(--surface2)] p-1" role="tablist" aria-label="Sign in or create account">
              {([["signin", "Sign in"], ["register", "Create account"]] as const).map(([m, label]) => (
                <button key={m} type="button" role="tab" aria-selected={authMode === m}
                  className={`flex-1 rounded-[3px] px-3 py-2 text-[13.5px] font-bold transition-colors duration-200 ${
                    authMode === m ? "bg-gradient-to-r from-[#e86a10] to-[#c2185b] text-[#fff8ec] shadow-[0_6px_16px_rgba(232,106,16,0.35)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                  onClick={() => { setAuthMode(m); setAuthError(""); }}>{label}</button>
              ))}
            </div>

            <form className="mt-6" onSubmit={(e) => { e.preventDefault(); void submitAuth(); }}>
              <div key={authMode} className="ss-auth-fade space-y-4">
                {authMode === "register" && (
                  <label className="block text-[13px] font-bold">Name
                    <input {...FIELDS.authRegister.name} aria-label="Your name" autoComplete="name" placeholder="Your name"
                      className="mt-1.5 w-full font-normal" value={authForm.name}
                      onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })} />
                  </label>
                )}
                <label className="block text-[13px] font-bold">Email
                  <input {...FIELDS.authLogin.email} aria-label="Email" type="email" autoComplete="email"
                    placeholder="you@example.com" className="mt-1.5 w-full font-normal" value={authForm.email}
                    onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })} />
                </label>
                <label className="block text-[13px] font-bold">Password
                  <span className="mt-1.5 flex gap-2">
                    <input {...FIELDS.authLogin.password} aria-label="Password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={authMode === "register" ? "new-password" : "current-password"}
                      placeholder={authMode === "register" ? "At least 8 characters" : "Your password"}
                      className="min-w-0 flex-1 font-normal" value={authForm.password}
                      onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })} />
                    <button type="button" className={btn} aria-pressed={showPassword}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      onClick={() => setShowPassword(!showPassword)}>{showPassword ? "Hide" : "Show"}</button>
                  </span>
                </label>
                {authMode === "register" && (
                  <fieldset>
                    <legend className="text-[13px] font-bold">Role</legend>
                    <div className="mt-1.5 grid grid-cols-2 gap-2">
                      {([["owner", "Owner", "Build & share sets"], ["reviewer", "Reviewer", "View, comment, approve"]] as const).map(([r, label, hint]) => (
                        <label key={r} className={`cursor-pointer rounded-[12px] border-2 px-3.5 py-3 transition-colors duration-200 ${authForm.role === r ? (r === "owner" ? "border-[#e86a10] bg-[#fbe3ba]" : "border-[#0e7c86] bg-[#d7f2ee]") : "border-[var(--border)] bg-white/60 hover:border-[var(--border-strong)]"}`}>
                          <span className="flex items-center gap-2 text-[14px] font-bold">
                            <input type="radio" name="register-role" value={r} checked={authForm.role === r}
                              aria-label={`Register as ${label}`}
                              onChange={() => setAuthForm({ ...authForm, role: r })} />{label}</span>
                          <span className="mt-0.5 block text-[12px] text-[var(--dim)]">{hint}</span>
                        </label>
                      ))}
                    </div>
                    <p className="mt-2 text-[12px] text-[var(--dim)]">Administrator accounts are created by an existing administrator, never self-registered.</p>
                  </fieldset>
                )}
              </div>
              {authError && (
                <p key={authError} role="alert" className="ss-pop mt-4 border border-red-300 bg-red-50 px-4 py-3 text-[13px] font-semibold text-red-800">{authError}</p>
              )}
              <button type="submit" disabled={authBusy} className={`${btnActive} mt-6 flex w-full items-center justify-center gap-2.5 py-3 text-[15px]`}>
                {authBusy && (
                  <svg aria-hidden className="ss-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                    <path d="M12 3a9 9 0 1 0 9 9" />
                  </svg>
                )}
                {authBusy ? (authMode === "signin" ? "Signing in…" : "Creating account…")
                  : authMode === "signin" ? "Sign in" : "Create account"}
              </button>
              <p className="mt-4 text-center text-[13px] text-[var(--dim)]">
                {authMode === "signin" ? "New to StudioSim? " : "Already have an account? "}
                <button type="button" className="font-bold text-[var(--accent)] underline underline-offset-4"
                  onClick={() => { setAuthMode(authMode === "signin" ? "register" : "signin"); setAuthError(""); }}>
                  {authMode === "signin" ? "Create an account" : "Sign in"}</button>
              </p>
            </form>

            <div className="mt-8 flex items-center gap-3" aria-hidden>
              <span className="h-px flex-1 bg-[var(--border)]" />
              <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--faint)]">Demo accounts</span>
              <span className="h-px flex-1 bg-[var(--border)]" />
            </div>
            <p className="mt-3 text-center text-[12.5px] text-[var(--dim)]">
              One tap, no typing — every demo account uses the password{" "}
              <code className="font-mono font-bold text-[var(--text)]">{DEMO_PASSWORD}</code>.
            </p>
            <div className="mt-3 divide-y divide-[var(--border)] border-y border-[var(--border)]">
              {DEMO_ACCOUNTS.map((a) => (
                <button key={a.role} type="button" disabled={authBusy}
                  aria-label={`Sign in as ${ROLE_LABEL[a.role]} demo — ${a.email}`}
                  className="group flex w-full items-center gap-3 rounded-[10px] px-2 py-3 text-left transition-colors hover:bg-white/70 disabled:opacity-50"
                  onClick={() => demoSignIn(a, "editor")}>
                  <span aria-hidden className={`h-9 w-1.5 shrink-0 rounded-full ${a.role === "owner" ? "bg-gradient-to-b from-[#ffb340] to-[#c2185b]" : a.role === "reviewer" ? "bg-gradient-to-b from-[#2dd4bf] to-[#0e7c86]" : "bg-gradient-to-b from-[#8b5cf6] to-[#2a1450]"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-bold text-[var(--text)]">{ROLE_LABEL[a.role]} demo</span>
                    <span className="block text-[12px] leading-snug text-[var(--dim)]">{a.email} · {a.blurb}</span>
                  </span>
                  <span aria-hidden className="shrink-0 text-[13px] font-bold text-[var(--accent)]">Sign in →</span>
                </button>
              ))}
            </div>

            <button type="button" aria-label="Browse as guest — homepage, templates and presentation"
              className="mt-6 w-full rounded-[3px] border border-[var(--border-strong)] px-5 py-3 text-[14px] font-bold hover:border-[var(--ink)] hover:bg-[var(--surface2)]"
              onClick={() => { setNavOpen(false); setScreen("home"); }}>
              Browse as guest
            </button>
            <p className="mt-2.5 text-center text-[12.5px] text-[var(--dim)]">
              Homepage, templates, features and the class presentation — no account needed.
            </p>

            <div className="mt-7 border-t border-[var(--border)] pt-5">
              <label className="block text-[13px] font-bold">Have a share code?
                <span className="mt-2 flex gap-2">
                  <input {...FIELDS.resolveShareLink.token} aria-label="Open with a share code"
                    placeholder="Paste code — opens as Reviewer"
                    className="min-w-0 flex-1 font-mono font-normal"
                    value={shareCodeInput}
                    onChange={(e) => setShareCodeInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && shareCodeInput.trim().length >= 8) resolveShareMut.mutate(); }} />
                  <button type="button" aria-label="Open shared set with code"
                    className="shrink-0 rounded-[3px] border border-[var(--ink)] px-4 py-2 text-[13px] font-bold hover:bg-[var(--surface2)] disabled:opacity-40"
                    disabled={shareCodeInput.trim().length < 8 || resolveShareMut.isPending}
                    onClick={() => resolveShareMut.mutate()}>
                    {resolveShareMut.isPending ? "Opening…" : "Open"}
                  </button>
                </span>
              </label>
            </div>

            <p className="mt-8 text-[12px] leading-relaxed text-[var(--dim)]">
              <strong className="text-[var(--text)]">Honest scope:</strong> local-prototype auth —
              accounts live in this Space's database, passwords are stored only as salted PBKDF2
              hashes, sessions are random tokens checked in the server actions, and demo credentials
              are public by design, so demo sessions are isolated to demo-created sets. Production
              authentication (bcrypt/Argon2, email verification, rate limiting) is future work —
              do not reuse a real password here.
            </p>
          </div>
        </section>
      </div>
      {notice && <div role="status" className="ss-pop pointer-events-none fixed bottom-8 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-[3px] bg-[#171310] px-5 py-2.5 text-center text-[12.5px] font-semibold text-[#fff7e8] shadow-[0_10px_28px_rgba(29,25,18,0.28)]">{notice}</div>}
    </div>
  );

  const infoPage = screen === "about" ? aboutPage : screen === "features" ? featuresPage
    : screen === "contact" ? contactPage : screen === "faq" ? faqPage
    : screen === "login" ? loginPage : null;

  const gridLines = useMemo(() => {
    const lines: ReactNode[] = [];
    if (showGrid) {
      for (let x = Math.floor(vbX); x <= vbX + vbW; x++) {
        lines.push(<line key={`v${x}`} x1={x} y1={vbY} x2={x} y2={vbY + vbH}
          stroke="#8a6a34" strokeOpacity={x % 5 === 0 ? 0.22 : 0.09} strokeWidth={x % 5 === 0 ? 0.055 : 0.032} />);
      }
      for (let y = Math.floor(vbY); y <= vbY + vbH; y++) {
        lines.push(<line key={`h${y}`} x1={vbX} y1={y} x2={vbX + vbW} y2={y}
          stroke="#8a6a34" strokeOpacity={y % 5 === 0 ? 0.22 : 0.09} strokeWidth={y % 5 === 0 ? 0.055 : 0.032} />);
      }
    }
    return lines;
  }, [showGrid, vbX, vbY, vbW, vbH]);
  const curEnv = envById(scene.environment);
  const floorTint = curEnv.planTint;
  const planTier = (i: Item) => i.kind === "road" ? 0 : i.label === "Rug" ? 1 : i.kind === "wall" ? 2 : i.kind === "set" ? 3 : 4;
  const sortedItems = useMemo(
    () => [...renderedItems].sort((a, b) => planTier(a) - planTier(b)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [renderedItems]);
  const planLabelBounds = useMemo(
    () => ({ x1: vbX + 0.4, y1: vbY + 0.4, x2: vbX + vbW - 0.4, y2: vbY + vbH - 0.4 }),
    [vbX, vbY, vbW, vbH]);

  /* ===== Left pro-editor panels: Lighting / Scene / Looks =====
     Arcross-style editor grammar, adapted for cinema locations.
     The Chapter 1 catalog lives inside Scene ("Add to set"); the
     inspector on the right keeps Details / Studio / Shots / Checks. */
  const toggleRow = (label: string, hint: string, checked: boolean,
    onChange: (v: boolean) => void, aria: string) => (
    <div className="flex items-center justify-between gap-3 py-1">
      <span className="min-w-0">
        <span className="block text-[13px] font-bold leading-tight">{label}</span>
        <span className="block text-[11.5px] leading-snug text-[var(--dim)]">{hint}</span>
      </span>
      <button type="button" role="switch" aria-checked={checked} aria-label={aria}
        disabled={!canEdit}
        className={`relative h-7 w-12 shrink-0 rounded-full ring-1 transition-colors disabled:opacity-45 ${checked
          ? "bg-[#96450a] ring-transparent" : "bg-[var(--surface2)] ring-[var(--border-strong)]"}`}
        onClick={() => onChange(!checked)}>
        <span aria-hidden className={`absolute top-1 h-5 w-5 rounded-full bg-[#fff7e8] shadow ring-1 ring-black/20 transition-all ${checked ? "left-6" : "left-1"}`} />
      </button>
    </div>
  );
  const avgLightDistM = subject && lights.length
    ? ftToM(lights.reduce((a, l) => a + dist(l, subject), 0) / lights.length) : 0;
  const lightingPanel = (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-4 pt-3.5">
      <div className={panelTitle}>Add a light</div>
      <p className="mt-1.5 text-[12px] leading-snug text-[var(--dim)]">
        Click to place it aimed at {subject ? subject.label : "the actor"} — then drag it
        on the plan or with the 3D gizmo. Modifier losses are labelled estimates.
      </p>
      <div className="mt-2.5 grid grid-cols-2 gap-1.5" role="group" aria-label="Add a light by modifier">
        {ADD_LIGHTS.map((entry) => (
          <button key={entry.label} type="button" disabled={!canEdit || lights.length >= 8}
            aria-label={`Add ${entry.label} light`}
            title={`${entry.label} — ${entry.hint}`}
            className="card-lift rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left hover:border-[var(--border-strong)] disabled:opacity-45"
            onClick={() => addModifierLight(entry)}>
            <span className="flex items-center gap-1.5 text-[12.5px] font-bold leading-tight">
              <IconMemo name="sun" size={14} />{entry.label}
            </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-[var(--dim)]">{entry.hint} · {roleLabel(entry.role)}</span>
          </button>
        ))}
      </div>
      <details className="mt-3 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
        <summary className="cursor-pointer text-[12.5px] font-bold" aria-label="More lights — real fixtures">
          More lights — real fixtures
        </summary>
        <div className="mt-2 space-y-1">
          {LIGHTS.map((def) => (
            <button key={def.id} type="button" disabled={!canEdit || lights.length >= 8}
              aria-label={`Add ${def.name}`}
              className="flex w-full items-center justify-between gap-2 rounded-[3px] px-2 py-1.5 text-left text-[12.5px] hover:bg-[var(--surface2)] disabled:opacity-45"
              onClick={() => addLightModel(def.id)}>
              <span className="min-w-0 truncate font-semibold">{def.name}</span>
              <span className="shrink-0 font-mono text-[11px] text-[var(--dim)]">{def.lux1m.toLocaleString("en-IN")} lux @1m</span>
            </button>
          ))}
        </div>
        <p className="pb-1 pt-1.5 text-[11px] leading-snug text-[var(--dim)]">{GEAR_SOURCE_NOTE}</p>
      </details>
      <details className="mt-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
        <summary className="cursor-pointer text-[12.5px] font-bold" aria-label="More surfaces — backdrops">
          More surfaces — backdrops
        </summary>
        <div className="mt-2 flex flex-wrap gap-1.5 pb-1">
          {["Seamless Paper Backdrop", "Green Screen", "Curtain Backdrop", "Neon Sign Wall", "Acoustic Panels"].map((label) => (
            <button key={label} type="button" disabled={!canEdit}
              aria-label={`Add ${label}`}
              className="rounded-[3px] bg-[var(--surface2)] px-2.5 py-1.5 text-[12px] font-bold ring-1 ring-[var(--border)] hover:ring-[var(--border-strong)] disabled:opacity-45"
              onClick={() => addFromLibrary(findLib(label))}>{label.replace(" Backdrop", "")}</button>
          ))}
        </div>
      </details>

      <div className="mt-5 flex items-baseline justify-between">
        <div className={panelTitle}>Placed lights {lights.length}/8</div>
        {lights.length > 0 && (
          <button type="button" disabled={!canEdit} aria-label="Remove all lights"
            className="shrink-0 pl-2 text-[12px] font-bold text-[var(--accent)] hover:underline disabled:opacity-45"
            onClick={removeAllLights}>Remove all</button>
        )}
      </div>
      {lights.length === 0 ? (
        <p className="mt-2 text-[12.5px] leading-snug text-[var(--dim)]">
          No lights yet — the scene is lit by {curEnv.exterior ? "the location's sun/moon" : "ambient only"}.
          Add a key above to start the rig.
        </p>
      ) : (
        <ul className="mt-1 divide-y divide-[var(--border)]">
          {lights.map((l) => {
            const gel = gelById(l.gel);
            const muted = anySolo && !l.solo;
            return (
              <li key={l.id} className={`py-2 ${muted || l.lightOff ? "opacity-55" : ""}`}>
                <div className="flex items-center gap-2">
                <span aria-hidden className="h-4 w-4 shrink-0 rounded-[2px] ring-1 ring-black/25"
                  style={{ background: gel ? gel.color : tempColor(effTempK(l)) }} />
                <button type="button" className="min-w-0 flex-1 text-left"
                  aria-label={`Edit ${l.label} in the inspector`}
                  onClick={() => { setSelectedId(l.id); setRightTab("details"); setMobilePanel("details"); }}>
                  <span className="block truncate text-[13px] font-bold">
                    {l.label} <span className="font-semibold text-[var(--accent)]">· {roleLabel(inferRole(l))}</span>
                  </span>
                </button>
                </div>
                <div className="mt-1 flex items-center gap-1.5 pl-6">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--dim)]">
                    {lightPowerLabel(l)}{gel ? ` · ${gel.short}` : ""} · ≈{effTempK(l).toLocaleString("en-IN")}K
                    {subject ? ` · ${ftToM(dist(l, subject)).toFixed(1)} m` : ""}
                  </span>
                <button type="button" aria-pressed={!!l.solo} disabled={!canEdit}
                  aria-label={`Solo ${l.label}`}
                  className={`shrink-0 rounded-[3px] px-2.5 py-1 text-[12px] font-bold ring-1 disabled:opacity-45 ${l.solo
                    ? "bg-[#96450a] text-[#fff7e8] ring-transparent"
                    : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                  onClick={() => updateItem(l.id, { solo: !l.solo })}>Solo</button>
                <button type="button" aria-pressed={!l.lightOff} disabled={!canEdit}
                  aria-label={l.lightOff ? `Turn on ${l.label}` : `Turn off ${l.label}`}
                  className={`shrink-0 rounded-[3px] px-2.5 py-1 text-[12px] font-bold ring-1 disabled:opacity-45 ${l.lightOff
                    ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
                    : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                  onClick={() => updateItem(l.id, { lightOff: !l.lightOff })}>
                  {l.lightOff ? "Off" : "On"}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className={`${panelTitle} mt-5`}>Ambient</div>
      <div className="mt-1">
        {toggleRow("Ambient / studio lighting",
          "Soft, shadowless fill for the whole location. Off = motivated sources only.",
          scene.houseLights,
          (v) => updateScene({ houseLights: v }),
          "Toggle ambient studio lighting")}
        <div className="flex items-center gap-2">
          <label htmlFor="ambient-pct" className="w-24 shrink-0 text-[12.5px] font-medium text-[var(--dim)]">
            Brightness
          </label>
          <input id="ambient-pct" type="range" min={0} max={100} step={0.5}
            disabled={!canEdit || !scene.houseLights}
            aria-label="Ambient brightness percent" className="min-w-0 flex-1"
            value={scene.ambient ?? 50}
            onChange={(e) => updateScene({ ambient: Number(e.target.value) })} />
          <span className="w-12 shrink-0 text-right font-mono text-[12px] font-semibold">
            {(scene.ambient ?? 50).toFixed(scene.ambient != null && scene.ambient % 1 ? 1 : 0)}%
          </span>
        </div>
        <div className="mt-1 flex gap-1.5" role="group" aria-label="Ambient brightness presets">
          {[2.5, 10, 25, 50].map((v) => (
            <button key={v} type="button" disabled={!canEdit}
              aria-pressed={scene.houseLights && (scene.ambient ?? 50) === v}
              aria-label={`Ambient brightness ${v} percent`}
              className={`rounded-[3px] px-2.5 py-1 font-mono text-[11.5px] font-bold ring-1 disabled:opacity-45 ${scene.houseLights && (scene.ambient ?? 50) === v
                ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
                : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
              onClick={() => updateScene({ houseLights: true, ambient: v })}>{v}%</button>
          ))}
        </div>
      </div>

      <div className="mt-4 border-t border-[var(--border)] pt-3">
        {toggleRow("Auto face aim",
          subject ? `Every light tracks ${subject.label}'s face as blocking moves.`
            : "Every light tracks the lead actor's face.",
          !!scene.autoFaceAim, toggleAutoFaceAim, "Toggle auto face aim")}
        <div className="mt-2 flex items-center gap-2">
          <label htmlFor="all-light-dist" className="w-24 shrink-0 text-[12.5px] font-medium text-[var(--dim)]">
            Distance of all lights
          </label>
          <input id="all-light-dist" type="range" min={0.5} max={6} step={0.1}
            disabled={!canEdit || !subject || lights.length === 0}
            aria-label="Distance of all lights in metres" className="min-w-0 flex-1"
            value={Math.min(6, Math.max(0.5, avgLightDistM || 2.4))}
            onChange={(e) => setAllLightDistance(Number(e.target.value))} />
          <span className="w-12 shrink-0 text-right font-mono text-[12px] font-semibold">
            {lights.length ? `${avgLightDistM.toFixed(1)} m` : "—"}
          </span>
        </div>
        <p className="mt-1 text-[11.5px] leading-snug text-[var(--dim)]">
          Scales every light toward / away from the actor, direction kept —
          inverse-square law does the exposure change.
        </p>
      </div>

      <div className={`${panelTitle} mt-5`}>Lighting presets</div>
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Lighting presets">
        {["Rembrandt", "Butterfly", "Loop", "Split", "Three-Point"].map((preset) => (
          <button key={preset} type="button" disabled={!canEdit}
            aria-label={`Apply ${preset} lighting preset`}
            className="rounded-[3px] bg-[var(--accent-soft)] px-3 py-1.5 text-[12.5px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] hover:bg-[#fbe3ba] disabled:opacity-45"
            onClick={() => applyLightPreset(preset)}>{preset}</button>
        ))}
        <button type="button" className={`${btn} !px-1`} onClick={() => setModal("recipes")}>
          Recipe library →</button>
      </div>
      <p className="mt-4 text-[11.5px] leading-snug text-[var(--dim)]">
        Lighting is Chapter 1 FR-03; gels, flash stops, A/B setups and this
        modifier list are the Lighting Lab extension. Select any light for
        role, motivation, power in stops and position sliders.
      </p>
    </div>
  );
  const looksPanel = (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-4 pt-3.5">
      <div className={panelTitle}>Cinematic Looks</div>
      <p className="mt-1.5 text-[12px] leading-snug text-[var(--dim)]">
        One click re-rigs key / fill / rim, gels, atmosphere and grade around
        {" "}{subject ? subject.label : "your actor"} — in any location.
        <span className="font-semibold text-[var(--accent)]"> Future Scope demo.</span>
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-[3px] bg-[var(--surface2)] p-1" role="group" aria-label="Lighting setup A or B">
          {(["A", "B"] as const).map((slot) => (
            <button key={slot} type="button" aria-pressed={activeSlot === slot} disabled={!canEdit}
              aria-label={`Switch to lighting setup ${slot}`}
              className={`rounded-[3px] px-4 py-1.5 font-mono text-[13px] font-bold disabled:opacity-45 ${activeSlot === slot
                ? "bg-[#96450a] text-[#fff7e8]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
              onClick={() => switchSlot(slot)}>{slot}{activeSlot === slot ? " · live" : ""}</button>
          ))}
        </div>
        <button type="button" className={btn} disabled={!canEdit}
          aria-label={`Copy setup ${activeSlot} over setup ${activeSlot === "A" ? "B" : "A"}`}
          onClick={copySlotToOther}>Copy {activeSlot} → {activeSlot === "A" ? "B" : "A"}</button>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="Cinematic looks presets">
        {CINE_LOOKS.map((look, li) => (
          <button key={look.id} type="button" disabled={!canEdit}
            aria-pressed={scene.lookId === look.id}
            aria-label={`Apply ${look.name} cinematic look`}
            className={`card-lift overflow-hidden rounded-[12px] border text-left disabled:opacity-45 ${scene.lookId === look.id
              ? "border-[#e86a10] ring-2 ring-[#e86a10]/60"
              : "border-[var(--border)] hover:border-[var(--accent-bright)]"}`}
            onClick={() => applyLook(look)}>
            <span aria-hidden className="relative block h-[72px] overflow-hidden"
              style={{ background: `linear-gradient(135deg, ${look.tint} 0%, ${["#22d3ee", "#ffb340", "#93c5fd", "#f59e0b", "#fde68a", "#ec4899", "#d97706", "#166534", "#fb7185", "#84cc16"][li]} 135%)` }}>
              <span className="absolute inset-x-0 top-0 h-[9px] bg-black/90" />
              <span className="absolute inset-x-0 bottom-0 h-[9px] bg-black/90" />
              {look.lights.map((ll, i) => (
                <span key={i} className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#fff3cf] shadow-[0_0_8px_3px_rgba(255,233,176,0.55)]"
                  style={{ left: `${50 + ll.dx * 4.2}%`, top: `${52 + ll.dy * 4.2}%` }} />
              ))}
              <span className="absolute left-1/2 top-[38%] h-5 w-5 -translate-x-1/2 rounded-full bg-[#171310]/85" />
              <span className="absolute bottom-0 left-1/2 h-6 w-10 -translate-x-1/2 rounded-t-full bg-[#171310]/85" />
              <span className="absolute bottom-[13px] right-1 rounded-full bg-black/60 px-2 py-0.5 font-mono text-[10px] font-bold text-[#ffd98a]">
                {look.lights.length} lights
              </span>
              {scene.lookId === look.id && (
                <span className="absolute left-1 top-[13px] rounded-full bg-gradient-to-r from-[#e86a10] to-[#c2185b] px-2 py-0.5 text-[10px] font-bold text-[#fff7e8]">Applied</span>
              )}
            </span>
            <span className="block bg-[var(--surface)] px-2.5 py-2">
              <span className="block text-[12.5px] font-bold leading-tight">{look.name}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-[var(--dim)]">{look.desc}</span>
            </span>
          </button>
        ))}
      </div>
      {scene.lookId && (
        <button type="button" className={`${btn} mt-2 !px-0`} disabled={!canEdit}
          aria-label="Clear the cinematic look grade"
          onClick={() => updateScene({ lookId: "" })}>Clear look grade</button>
      )}

      <div className={`${panelTitle} mt-5`}>My looks</div>
      <div className="mt-2 flex gap-1.5">
        <input aria-label="Name for the look to save" placeholder="Name this setup…"
          className="min-w-0 flex-1" value={savedLookName} maxLength={60}
          onChange={(e) => setSavedLookName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") saveMyLook(); }} />
        <button type="button" disabled={!canEdit} aria-label="Save current lighting setup as my look"
          className="shrink-0 rounded-[3px] bg-[#96450a] px-3.5 py-2 text-[12.5px] font-bold text-[#fff7e8] hover:bg-[#7e3a08] disabled:opacity-45"
          onClick={saveMyLook}>Save look</button>
      </div>
      {(scene.savedLooks ?? []).length === 0 ? (
        <p className="mt-2 text-[12.5px] leading-snug text-[var(--dim)]">
          No saved looks yet. Rig a setup you love — lights, gels, atmosphere,
          clock — and save it here to re-apply in one click.
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {(scene.savedLooks ?? []).map((look) => (
            <li key={look.id} className="flex items-center gap-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
              <span aria-hidden className="h-8 w-8 shrink-0 rounded-[3px] ring-1 ring-black/25"
                style={{ background: `color-mix(in srgb, ${look.tint} 62%, #241a0c)` }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-bold">{look.name}</span>
                <span className="block truncate text-[11px] text-[var(--dim)]">{look.desc}</span>
              </span>
              <button type="button" disabled={!canEdit}
                aria-label={`Apply saved look ${look.name}`}
                className="shrink-0 rounded-[3px] bg-[var(--accent-soft)] px-3 py-1.5 text-[12px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] hover:bg-[#fbe3ba] disabled:opacity-45"
                onClick={() => applySavedLook(look)}>Apply</button>
              <button type="button" disabled={!canEdit}
                aria-label={`Delete saved look ${look.name}`}
                className="shrink-0 px-1 text-[var(--dim)] hover:text-red-600 disabled:opacity-45"
                onClick={() => deleteSavedLook(look.id)}>✕</button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-[11.5px] leading-snug text-[var(--dim)]">
        A/B slots keep two full rigs over the same set — switch instantly and
        compare in the Frame. Saved looks travel with the scene file.
      </p>
    </div>
  );
  const sceneControls = (
    <div className="border-b border-[var(--border)] px-3.5 pb-4 pt-3.5">
      <div className={panelTitle}>Location · any place</div>
      <p className="mt-1.5 text-[12px] leading-snug text-[var(--dim)]">
        Cinema happens everywhere — not just a photoshoot studio.
        <span className="font-semibold text-[var(--accent)]"> {curEnv.label}:</span> {curEnv.motivated}
        <span className="font-semibold"> Future Scope demo.</span>
      </p>
      <div className="mt-2.5 grid grid-cols-2 gap-1.5" role="group" aria-label="Cinematic environments">
        {ENVIRONMENTS.map((e) => (
          <button key={e.id} type="button" disabled={!canEdit} aria-pressed={curEnv.id === e.id}
            aria-label={`Switch environment to ${e.label}`}
            title={`${e.label} — ${e.desc}`}
            className={`rounded-[3px] px-2.5 py-2 text-left ring-1 transition-colors disabled:opacity-45 ${curEnv.id === e.id
              ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
              : "bg-[var(--surface2)] text-[var(--text)] ring-[var(--border)] hover:ring-[var(--border-strong)]"}`}
            onClick={() => applyEnvironment(e)}>
            <span className="block text-[12.5px] font-bold leading-tight">{e.label}</span>
            <span className={`mt-0.5 block text-[10.5px] leading-snug ${curEnv.id === e.id ? "text-[#e8dcc2]" : "text-[var(--dim)]"}`}>{e.desc}</span>
          </button>
        ))}
      </div>
      <div className="mt-3">
        <div className="flex items-baseline justify-between">
          <label htmlFor="scene-tod-hour" className="text-[13px] font-bold">Time of day</label>
          <span className="font-mono text-[12px] font-semibold">{hourLabel(scene.todHour ?? curEnv.hour)} · {scene.timeOfDay}</span>
        </div>
        <input id="scene-tod-hour" type="range" min={0} max={24} step={0.25} disabled={!canEdit}
          aria-label="Time of day in hours" className="w-full"
          value={scene.todHour ?? curEnv.hour}
          onChange={(ev) => {
            const h = Number(ev.target.value);
            const tod = todFromHour(h);
            updateScene({ todHour: h, timeOfDay: tod,
              sunHeight: Math.round(clampN(Math.sin((h - 6) / 12 * Math.PI) * 62, 2, 68)),
              sunIntensity: tod === "Night" ? 0 : tod === "Golden Hour" ? 88 : tod === "Dusk" ? 34 : 86 });
          }} />
        <div className="flex justify-between font-mono text-[10.5px] text-[var(--dim)]">
          <span>12 AM</span><span>sunrise</span><span>noon</span><span>golden</span><span>midnight</span>
        </div>
      </div>
      <div className="mt-2 space-y-1">
        {([["fog", "Fog / haze"], ["rain", "Rain"], ["dust", "Dust in the air"]] as const).map(([key, label]) => (
          <div key={key} className="flex items-center gap-2">
            <label htmlFor={`scene-atmo-${key}`} className="w-24 shrink-0 text-[12.5px] font-medium text-[var(--dim)]">{label}</label>
            <input id={`scene-atmo-${key}`} type="range" min={0} max={100} step={1} disabled={!canEdit}
              aria-label={`${label} amount`} className="min-w-0 flex-1"
              value={scene[key] ?? 0}
              onChange={(ev) => updateScene({ [key]: Number(ev.target.value) })} />
            <span className="w-10 shrink-0 text-right font-mono text-[12px] font-semibold">{scene[key] ?? 0}%</span>
          </div>
        ))}
      </div>
      <div className={`${panelTitle} mt-4`}>Location size &amp; backdrop</div>
      <div className="mt-2 grid grid-cols-3 gap-2 text-[12px] font-medium">
        <label>Length m<input aria-label="Location length in metres, 2 to 30" type="number" min={2} max={30} step={0.1} className="mt-0.5 w-full"
          value={+ftToM(scene.roomL).toFixed(1)} onChange={(e) => updateScene({ roomL: mToFt(Math.min(30, Math.max(2, Number(e.target.value) || 2))) })} /></label>
        <label>Width m<input aria-label="Location width in metres, 2 to 30" type="number" min={2} max={30} step={0.1} className="mt-0.5 w-full"
          value={+ftToM(scene.roomW).toFixed(1)} onChange={(e) => updateScene({ roomW: mToFt(Math.min(30, Math.max(2, Number(e.target.value) || 2))) })} /></label>
        <label>Height m<input aria-label="Location height in metres, 2 to 6" type="number" min={2} max={6} step={0.1} className="mt-0.5 w-full"
          value={+ftToM(scene.roomH).toFixed(1)} onChange={(e) => updateScene({ roomH: mToFt(Math.min(6, Math.max(2, Number(e.target.value) || 2))) })} /></label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] font-medium">
        <label className="flex items-center gap-2">Backdrop / wall
          <input aria-label="Backdrop wall colour" type="color" value={scene.wallColor}
            className="h-8 w-14 cursor-pointer rounded bg-transparent"
            onChange={(e) => updateScene({ wallColor: e.target.value })} /></label>
        <label className="flex items-center gap-2">Floor
          <select aria-label="Floor finish" value={scene.floor}
            onChange={(e) => updateScene({ floor: e.target.value })}>
            {["Wood Planks", "Concrete", "Asphalt / Street", "Grass", "Forest Floor", "Sand", "Stage Boards", "Tile"].map((f) => <option key={f}>{f}</option>)}
          </select></label>
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" aria-label="Show ceiling in frame" checked={scene.ceiling}
            onChange={(e) => updateScene({ ceiling: e.target.checked })} /> Ceiling
        </label>
      </div>
      <div className={`${panelTitle} mt-4`}>Actor blocking</div>
      {cast.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] leading-snug text-[var(--dim)]">
          Add an actor from the catalog below — then block the beat here.
        </p>
      ) : (<>
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Blocking actor">
          {cast.map((c) => (
            <button key={c.id} type="button" aria-pressed={blockingTarget?.id === c.id}
              aria-label={`Block ${c.label}`}
              className={`rounded-[3px] px-2.5 py-1.5 text-[12px] font-bold ring-1 ${blockingTarget?.id === c.id
                ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
                : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
              onClick={() => setSelectedId(c.id)}>{c.label}</button>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5" role="group" aria-label="Actor blocking actions">
          {BLOCKING_ACTIONS.map((action) => (
            <button key={action.label} type="button" disabled={!canEdit}
              aria-pressed={blockingTarget?.pose === action.pose && action.label !== "Over-shoulder" && action.label !== "Hero standing"
                ? true : blockingTarget?.pose === action.pose && action.label === "Hero standing"}
              aria-label={`Blocking action ${action.label} for ${blockingTarget?.label ?? "actor"}`}
              title={action.hint}
              className={`rounded-[3px] px-2.5 py-2 text-left ring-1 disabled:opacity-45 ${blockingTarget?.pose === action.pose
                ? "bg-[var(--accent-soft)] text-[var(--text)] ring-[color-mix(in_srgb,var(--accent-bright)_45%,transparent)]"
                : "bg-[var(--surface)] text-[var(--text)] ring-[var(--border)] hover:ring-[var(--border-strong)]"}`}
              onClick={() => applyBlockingAction(action)}>
              <span className="block text-[12.5px] font-bold leading-tight">{action.label}</span>
              <span className="mt-0.5 block text-[10.5px] leading-snug text-[var(--dim)]">{action.hint}</span>
            </button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" disabled={!canEdit} aria-label="Face the preview camera"
            className="rounded-[3px] bg-[var(--surface2)] px-3 py-1.5 text-[12px] font-bold ring-1 ring-[var(--border)] hover:ring-[var(--border-strong)] disabled:opacity-45"
            onClick={() => faceTarget("camera")}>Face camera</button>
          <button type="button" disabled={!canEdit} aria-label="Face the scene partner"
            className="rounded-[3px] bg-[var(--surface2)] px-3 py-1.5 text-[12px] font-bold ring-1 ring-[var(--border)] hover:ring-[var(--border-strong)] disabled:opacity-45"
            onClick={() => faceTarget("partner")}>Face partner</button>
          <label className="flex cursor-pointer items-center gap-2 px-1 text-[12.5px] font-medium">
            <input type="checkbox" aria-label="Show 180 degree line" checked={scene.showAxis}
              onChange={(e) => updateScene({ showAxis: e.target.checked })} /> 180° line
          </label>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--dim)]">
          Tape T-marks sit under every actor on the plan — keep cameras on one
          side of the 180° axis between the first two cast members.
        </p>
      </>)}
    </div>
  );

  /* Presentation script — the POINT first, features as evidence.
     Narrative: title → problem → users → solution → scope → live demo
     mapped to FR-01..FR-05 → NFRs → SDLC → architecture/formulas →
     risks → future scope → conclusion. Every slide carries a 20–30s
     speaker note (toggle with the Notes button or the N key). */
  const presentMeta: { kicker: string; title: string; caption: string; points: string[]; note: string; tag?: string }[] = [
    { kicker: "Software Engineering · Chapter 1", title: "StudioSim", tag: "The point of the project",
      caption: "Plan the shoot before you roll — StudioSim lets photographers and podcasters design, light and frame a studio virtually, before spending time and money on a real set.",
      points: ["Dhyey V. Seta · ku2407u1042", "B.Tech CSE Cybersecurity, Karnavati University", "Problem → solution → live demo → SDLC"],
      note: "Good morning, I am Dhyey V. Seta. My project is StudioSim, and its point fits in one line: plan the shoot before you roll. Instead of discovering problems after renting a studio and rigging lights, StudioSim lets you rehearse the whole shoot virtually first. I will show the problem, the solution, a live demo mapped to my requirements, and finally the software engineering process behind it." },
    { kicker: "01 · The problem", title: "Shoots are planned by trial and error — on the clock", tag: "Why this project exists",
      caption: "Today the first real test of a setup happens after the studio is booked, the crew has arrived and the meter is running. Every mistake is discovered at the most expensive possible moment.",
      points: ["Wrong lens or lighting found only after rigging", "Re-rigging eats booked hours — time and money wasted", "The client cannot visualise the set, so approval is blind", "Podcast echo and camera angles are guessed, then regretted"],
      note: "First, the problem. In a real shoot, planning is mostly trial and error on set. The studio is booked, lights are rigged, and only then do you discover the lens is too tight or the lighting looks flat. Fixing it burns paid hours. The client also approves blind, because they cannot picture the set. And for podcasts, echo and angles are pure guesswork until recording starts." },
    { kicker: "02 · Who it is for", title: "Four people, one shared picture", tag: "Users & roles",
      caption: "StudioSim gives everyone on a shoot the same visual plan before anyone spends anything — each role sees exactly what it needs.",
      points: ["Photographer / podcaster — Owner: builds and edits the set", "Client — Reviewer: views, comments and approves the shared plan", "Studio owner — checks the layout fits their space before booking", "Administrator — manages users, roles and the gear catalog"],
      note: "Who is it for? Four users. The photographer or podcaster is the Owner who builds the set. The client is a Reviewer who opens a shared link, comments and approves — no more blind approval. The studio owner can verify the layout fits their room. And an Administrator manages accounts and the gear catalog. These are exactly the three roles in my Chapter 1 requirements." },
    { kicker: "03 · The solution", title: "Rehearse the shoot virtually, then shoot it for real", tag: "Solution overview",
      caption: "One flow replaces on-set guesswork: build the set, light it, frame it, check the scores, share it for approval — and walk in with documents the crew can execute.",
      points: ["Decisions are tested where they are cheap: on screen", "Camera, lighting and echo feedback is instant, not after the shoot", "The output is a shot list and call sheet, not just a picture"],
      note: "The solution is one flow. You build the room on a 2D plan, place cast, cameras and lights, preview the exact frame, check lighting and echo scores, share it with the client for approval, and export a shot list and call sheet. Every decision is tested where mistakes are free — on screen — and the crew walks in with a plan instead of guesses." },
    { kicker: "04 · Objectives & scope", title: "A focused v1 — and honest boundaries", tag: "Scope in / out",
      caption: "The objective is not to simulate physics perfectly; it is to remove expensive surprises. So v1 covers planning end-to-end and deliberately leaves the rest for future scope.",
      points: ["Objective: cut on-set trial time and wasted rental money", "Objective: let clients approve a set they can actually see", "Objective: choose gear and angles with confidence, in advance"],
      note: "My objectives: reduce trial-and-error time, stop wasted rental money, let clients approve something they can see, and choose gear confidently in advance. Scope is deliberately focused — set builder, lighting, camera, podcast, shot list, call sheet, budget and sharing are in. 3D preview, AI lighting, studio booking and simultaneous editing are future scope, which I will demo at the end, clearly labelled." },
    { kicker: "05 · Live demo — set builder", title: "FR-01 · Build the virtual set", tag: "FR-01 · High priority",
      caption: "The point: the room and every piece of gear exist virtually first, so layout mistakes cost a drag, not a re-rig.",
      points: ["Notice — room size, boundary, camera and light cones on one plan", `This set: ${items.length} objects in a ${ftToM(scene.roomL).toFixed(1)} × ${ftToM(scene.roomW).toFixed(1)} × ${ftToM(scene.roomH).toFixed(1)} m room`, "Requirement FR-01 — room 2–30 m, height 2–6 m, objects stay inside"],
      note: "Now the live demo, mapped to requirements. FR-01 is the set builder: set the room dimensions — two to thirty metres, height two to six — and place cast, cameras, lights, mics, backdrops and props on the 2D canvas. Notice the cones: blue is what each camera sees, warm is where each light falls. Objects are kept inside the boundary automatically, exactly as specified." },
    { kicker: "06 · Live demo — editing", title: "FR-02 · Rearrange fearlessly", tag: "FR-02 · High priority",
      caption: "The point: planning only works if changing your mind is free. Every edit is reversible, so users experiment instead of committing too early.",
      points: ["Notice — drag, rotate, duplicate, delete — with undo/redo below", "Snap, alignment guides and keyboard shortcuts for speed", "Requirement FR-02 — full editing with undo/redo history"],
      note: "FR-02 is editing: drag, move, rotate, duplicate and delete, with undo and redo. This matters because planning only works when changing your mind is free — if every experiment felt permanent, users would stop experimenting. There are snap and alignment guides, plus shortcuts like Control-Z and Control-D. Try the undo and redo buttons here; the plan itself responds live." },
    { kicker: "07 · Live demo — lighting", title: "FR-03 · Light it before you rig it", tag: "FR-03 · High priority",
      caption: "The point: lighting is the most expensive thing to fix on set, so StudioSim previews the look — and scores it — before a single stand is raised.",
      points: ["Notice — drag the slider — lights off vs your designed look", `Lighting score ${lightingScore}/100 · brightness estimated by the inverse-square law`, "Lighting Lab — gels, flash stops, A/B setups, solo/mute, model poses", "Requirement FR-03 — Rembrandt, butterfly, loop, split, three-point presets"],
      note: "FR-03 is the lighting simulator. Five classic presets — Rembrandt, butterfly, loop, split and three-point — arrange key, fill and rim lights around the subject, and each light has power, angle and colour temperature. Drag this slider: same camera, lights off versus designed. Brightness is estimated with the inverse-square law, and the score warns you if lighting is unbalanced past four-to-one." },
    { kicker: "08 · Live demo — camera & lens", title: "FR-04 · Know your frame before you rent the lens", tag: "FR-04 · High priority",
      caption: "The point: field of view decides whether the shot fits the room. StudioSim computes it from the real body and lens, so the rental decision is evidence-based.",
      points: ["Notice — tap a focal length — the frame re-composes instantly", `${BODIES.length} camera bodies · ${LENSES.length} attachable lenses · mount and crop checked`, "Requirement FR-04 — body, lens, focal, aperture, ISO, shutter, FOV"],
      note: "FR-04 is the camera simulator. Pick from real camera bodies and attachable lenses, then set focal length, aperture, ISO and shutter. Field of view is computed from sensor width and focal length, and the preview reframes instantly — tap an enabled focal length and watch the frame recompose. Mount compatibility and crop are checked too, so you rent the lens that actually fits the room." },
    { kicker: "09 · Live demo — deliverables", title: "FR-05 · Walk on set with a plan in hand", tag: "FR-05 · Medium priority",
      caption: "The point: a plan only saves money if the crew can execute it. StudioSim turns the virtual set into a shot list and a printable call sheet.",
      points: ["Notice — storyboard frames rendered from each camera's real position", `${shotCount} shots planned · ${anglesCovered}/${cameras.length} angles on cast · buy-vs-rent budget checked`, "Requirement FR-05 — shot list + call sheet PDF (date, crew, schedule, gear)"],
      note: "FR-05 turns planning into deliverables. The storyboard renders every camera's actual frame, the shot list records size, subjects and lens per shot, and the call sheet — date, location, crew, schedule, equipment — exports as a real PDF. The budget estimator also compares buy versus rent prices. This is the document the crew executes, which is where the saved time actually happens." },
    { kicker: "10 · Non-functional requirements", title: "Fast, learnable, safe", tag: "NFR-01 → NFR-04",
      caption: "Features impress; non-functional requirements decide whether people trust the tool on a real shoot day.",
      points: ["NFR-01 Performance — drag response ≤100 ms with up to 50 objects", "NFR-02 Usability — a new user builds a basic set within 10 minutes", "NFR-03 Reliability — autosave every 30 seconds with recovery copy", "NFR-04 Security (prototype) — login + roles, revocable share codes, salted PBKDF2 passwords"],
      note: "Four non-functional requirements. Performance: drag response within a hundred milliseconds at fifty objects. Usability: a new user builds a basic set in ten minutes without training — templates and a quick start help there. Reliability: autosave every thirty seconds with a recovery copy. Security, honestly: login and the Owner, Reviewer and Administrator roles are implemented as a local prototype — accounts in this Space database, salted PBKDF2 passwords never plain text, random session tokens, role checks in the server actions, and public demo accounts for this class demo. Production authentication with bcrypt or Argon2, email verification and rate limiting is future work. Share codes are 128-bit random and revocable." },
    { kicker: "11 · SDLC model", title: "Agile Scrum + Prototyping — chosen, not defaulted", tag: "Software process",
      caption: "A visual simulator cannot be fully specified on paper: users must see the canvas, lighting and field of view before they know what they want. The process has to learn as it builds.",
      points: ["Prototype first validates the riskiest part: usability and realism", "Each sprint ships a usable increment — builder, lighting, camera…", "Umbrella activities throughout: tracking, risk, QA, configuration"],
      note: "For the SDLC model I chose Agile Scrum with Prototyping. Why? Requirements for a visual tool change once users see the prototype, and the biggest risk — usability and realism — must be validated early. Why not Waterfall? It freezes requirements before anyone sees the canvas. Why not Spiral? Its risk-analysis overhead suits huge projects, not a solo build. Six sprints plus a buffer, with umbrella activities running throughout." },
    { kicker: "12 · Architecture & formulas", title: "Simple stack, honest maths", tag: "Design",
      caption: "A React + TypeScript client talks to typed server actions over a relational database — and every preview is a labelled estimate from a real formula, never a fake number.",
      points: ["Client → typed actions → database with numbered migrations", "Login sessions carry the role; every action checks it server-side", "Estimates are labelled estimates — no physically-accurate claims"],
      note: "Architecture is deliberately simple: a React and TypeScript client, typed server actions as the only boundary, and a relational database with numbered migrations. Login is implemented as a local prototype: the session token carries the Owner, Reviewer or Administrator role and every server action checks it before reading or writing, so a Reviewer session cannot edit even if a button were shown. Demo accounts are public for the class demo, and production authentication is future work. The maths is real but honest: field of view from sensor width and focal length, lighting brightness by inverse-square, and echo by the RT60 formula. Every number is labelled an estimate." },
    { kicker: "13 · Risks & mitigation", title: "What could go wrong — and the plan for it", tag: "Risk management",
      caption: "Each risk in Chapter 1 has a probability, an impact, a mitigation and a contingency, reviewed every sprint — not discovered at submission time.",
      points: ["Biggest risk: the preview looks unrealistic → prototype early, label estimates", "Scope creep → backlog priorities; low-priority work is postponed", "Exams and illness → two buffer weeks are already in the plan"],
      note: "Risks are managed, not hoped away. Unrealistic lighting preview: prototype early and label estimates honestly. Field-of-view errors: formula-based calculation with checks. Slow canvas: the fifty-object performance target. Scope creep: prioritised backlog, low-priority features postponed. Data loss: thirty-second autosave. Even exams and illness are planned for — weeks thirteen and fourteen are buffer." },
    { kicker: "14 · Future scope — prototyped", title: "Where StudioSim goes next", tag: "Future Scope demo — not v1",
      caption: "Chapter 1 keeps 3D preview, AI lighting and studio booking in future scope. This slide prototypes that future — including the cinematic direction: any location, not just a studio — clearly labelled, so the v1 scope stays exactly as written.",
      points: ["Cinematic environments — forest, street, rooftop, neon city, rain alley, cafe", "Cinematic Looks + atmosphere: fog, rain, dust, time-of-day", "3D orbit preview, AI lighting, camera-movement playback"],
      note: "Finally, future scope — and I want to be clear this is a prototype demo, not part of version one. Chapter 1 lists 3D preview, AI lighting suggestions and studio booking as future work. The direction since is cinema: the same blocking and lighting tool now works in ten locations — forest, street, rooftop, beach, desert, neon city, rainy alley, cafe — with cinematic looks, atmosphere and 2.39-to-1 frame guides. Here you can drag to orbit the set in 3D and watch a dolly move play back. The roadmap is real; the labelling keeps viva honest." },
    { kicker: "Conclusion", title: "Thank you — questions?", tag: "Key takeaway",
      caption: "Plan the scene before you roll: StudioSim lets filmmakers design, light and frame any location virtually, before spending time and money on a real set.",
      points: ["Problem solved: expensive on-set trial and error", "FR-01 → FR-05 delivered · NFR-01 → NFR-04 designed in", "Agile Scrum + Prototyping · future scope already prototyped"],
      note: "To conclude: StudioSim moves the expensive mistakes off the set and onto the screen, where they are free. The set builder, lighting and camera simulators, podcast acoustics, shot list, call sheet and budget deliver FR-01 to FR-05, built with Agile Scrum and prototyping over six sprints. Plan the shoot before you roll. Thank you — I am happy to take questions." },
  ];
  return (
    /* Both screens are fixed-height workspaces sized to fit exactly between
       the shell's header/bottom insets, and each owns its scrolling inside
       the frame: home scrolls its own container, the editor's panels scroll
       themselves. Nothing relies on the shell root scrolling, so wheel and
       touch work everywhere in the frame. */
    <div className="flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]"
      style={{
        height: "calc(100dvh - var(--header-height, 0px) - max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)))",
      }}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      {screen !== "editor" || !session ? (<>
        {screen !== "login" && !(screen === "editor" && !session) && siteNav}
        {screen === "editor" && !session ? loginPage : screen !== "home" ? infoPage : (
        <div key="home" className="ss-page-in ss-home-bg ss-page-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-7xl px-4 pb-12 pt-5 sm:px-6 lg:py-10">

            {/* Official homepage hero */}
            <section aria-label="StudioSim introduction" className="ss-night-band relative overflow-hidden rounded-[28px] px-6 py-10 text-[#fff7e8] shadow-[0_30px_70px_rgba(60,24,60,0.38)] sm:px-10 lg:px-12 lg:py-14">
              <HeroScene />
              <div className="relative z-10 grid items-center gap-10 lg:grid-cols-[1fr_1.08fr] lg:gap-14">
              <div className="ss-fade-up">
                <p className="ss-glass inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-bold text-[#ffd98a]">
                  <span aria-hidden className="ss-rec h-2 w-2 rounded-full bg-[#ff5e5e]" />
                  Cinematic scene &amp; lighting simulator
                </p>
                <h1 className="font-display mt-6 text-[50px] font-semibold leading-[1.0] text-[#fff7e8] sm:text-[76px]">
                  Plan the scene<br />before you <em className="ss-grad-text">roll.</em>
                </h1>
                <p className="mt-5 max-w-lg text-[16.5px] leading-relaxed text-[#e9dfc6]">
                  StudioSim lets filmmakers block actors, cameras and motivated light in any
                  location — forest, street, rooftop, rainy alley, cafe or studio stage —
                  preview the exact frame, and walk on set with a shot list and call sheet.
                </p>
                <div className="mt-8 flex flex-wrap items-center gap-3">
                  {session ? (
                    <button type="button" className={`${btnActive} px-7 py-3.5 text-[15px]`} onClick={() => goPage("editor")}>
                      Open Studio</button>
                  ) : (
                    <button type="button" aria-label="Start planning free — create your StudioSim account"
                      className={`${btnActive} px-7 py-3.5 text-[15px]`} onClick={() => goLogin("editor", "register")}>
                      Start planning — it&apos;s free</button>
                  )}
                  <button type="button" aria-label="Watch the demo — Present to Class presentation"
                    className="ss-glass flex items-center gap-2 rounded-[10px] px-6 py-3.5 text-[14.5px] font-bold text-[#fff7e8]"
                    onClick={openPresentation}>
                    <IconMemo name="present" size={17} /> Watch demo</button>
                </div>
                <p className="mt-4 text-[13px] text-[#cbbd9d]">
                  {session
                    ? <>Signed in as <strong className="text-[#ffd98a]">{session.user.name}</strong> ({ROLE_LABEL[session.user.role]}) — your sets are below.</>
                    : "Free demo accounts for Owner, Reviewer and Administrator · No install · Runs in your browser"}
                </p>
                <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2" role="group" aria-label="Quick starts">
                  <button type="button" className="text-[13.5px] font-bold text-[#ffd98a] underline decoration-[#ffb340]/70 underline-offset-[5px] hover:text-[#fff7e8]"
                    onClick={() => loadDoc({ scene: { ...DEFAULT_SCENE, name: "Untitled set" }, items: [], shots: [], keys: {} }, null)}>
                    + New set</button>
                  <button type="button" className="text-[13.5px] font-bold text-[#7dd3fc] underline decoration-[#2dd4bf]/70 underline-offset-[5px] hover:text-[#fff7e8]"
                    onClick={() => goPage("editor")}>
                    Continue “{scene.name}”</button>
                  <button type="button" aria-label="Load the one-click class demo set"
                    className="text-[13.5px] font-bold text-[#f9a8d4] underline decoration-[#ec4899]/70 underline-offset-[5px] hover:text-[#fff7e8]"
                    onClick={loadDemoSet}>
                    Load demo set</button>
                  <button type="button" className="text-[13.5px] font-bold text-[#cbbd9d] underline decoration-white/40 underline-offset-[5px] hover:text-[#ffd98a]"
                    onClick={() => { setSearchQuery(""); setSearchIdx(0); setSearchOpen(true); }}>
                    Search everything ⌘K</button>
                </div>
              </div>

              {/* Product preview — the real editor plan, in a browser frame */}
              <div className="ss-fade-up" style={{ animationDelay: "90ms" }}>
                <button type="button" aria-label={`Open current set ${scene.name} in the Studio editor`}
                  className="group block w-full rotate-[1.1deg] overflow-hidden rounded-[16px] border border-[#ffb340]/40 bg-[#fffaf0] text-left text-[var(--text)] shadow-[0_34px_70px_rgba(0,0,0,0.5)] transition-all duration-300 hover:rotate-0 hover:shadow-[0_40px_84px_rgba(0,0,0,0.55)]"
                  onClick={() => goPage("editor")}>
                  <span className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface2)] px-4 py-3" aria-hidden>
                    <span className="h-2.5 w-2.5 rounded-full bg-[#e04a3a]" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#f5b95e]" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#7fae8e]" />
                    <span className="ml-2 min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--dim)]">
                      <span className="hidden sm:inline">StudioSim Studio — </span>{scene.name}</span>
                    <span className="hidden shrink-0 items-center gap-1 text-[11px] font-bold text-[var(--dim)] sm:flex">
                      <span className="rounded-[3px] bg-[var(--ink)] px-2 py-1 text-[#f3efe3]">Plan</span>
                      <span className="px-2 py-1">3D</span>
                      <span className="px-2 py-1">Frame</span>
                    </span>
                  </span>
                  <span className="block aspect-[16/10] overflow-hidden bg-[#f3ead6]">
                    <MiniPlanMemo doc={doc} />
                  </span>
                  <span className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border)] px-4 py-3.5">
                    <span className="font-display min-w-0 flex-1 truncate text-[18px] font-semibold">{scene.name}</span>
                    <span className="font-mono text-[11.5px] text-[var(--dim)]">
                      {items.length} objects · {cameras.length} cameras · room {ftToM(scene.roomL).toFixed(1)} × {ftToM(scene.roomW).toFixed(1)} m</span>
                    <span className="shrink-0 text-[13px] font-bold text-[var(--accent)] underline decoration-[var(--accent-bright)] underline-offset-4 group-hover:text-[var(--text)]">
                      Open Studio →</span>
                  </span>
                </button>
                <p className="mt-4 text-center text-[12.5px] font-medium text-[#cbbd9d]">
                  Live preview of your current set — drag, light and frame it in the Studio.
                </p>
              </div>
              </div>
            </section>

            {/* Environment marquee */}
            <div className="ss-marquee relative mt-6 overflow-hidden rounded-full border border-[var(--border-strong)] bg-[#1c1220] py-2.5 shadow-[0_12px_28px_rgba(60,24,60,0.25)]" aria-hidden>
              <div className="ss-marquee-track flex w-max items-center gap-8 pr-8">
                {[...ENVIRONMENTS, ...ENVIRONMENTS].map((e, i) => (
                  <span key={`${e.id}-${i}`} className="flex items-center gap-2.5 whitespace-nowrap font-mono text-[11.5px] font-bold uppercase tracking-[0.14em] text-[#e9dfc6]">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: `linear-gradient(135deg, ${e.sky[0]}, ${e.ground[0]})` }} />
                    {e.label}
                    <span className="text-[#ffb340]">✦</span>
                  </span>
                ))}
              </div>
            </div>

            {/* Trust stats */}
            <div aria-label="StudioSim at a glance" className="mt-10 grid grid-cols-2 gap-3 lg:grid-cols-4">
              {([[`${ENVIRONMENTS.length}`, "cinematic environments", "forest, neon city, cafe & more"],
                 [`${BODIES.length}`, "camera bodies", "real sensors, mounts & prices"],
                 [`${LENSES.length}`, "attachable lenses", "mount- and crop-checked"],
                 [`${CINE_LOOKS.length}`, "cinematic looks", "neo-noir to golden hour"]] as const).map(([n, label, sub], i) => (
                <div key={label} className={`card-lift rounded-[18px] px-5 py-6 text-[#fff7e8] shadow-[0_16px_34px_rgba(60,24,60,0.22)] ${["bg-gradient-to-br from-[#0b5e52] to-[#14b8a6]", "bg-gradient-to-br from-[#b34a08] to-[#f59e0b]", "bg-gradient-to-br from-[#7e1d5e] to-[#ec4899]", "bg-gradient-to-br from-[#2a1450] to-[#6d28d9]"][i]}`}>
                  <p className="font-display text-[44px] font-semibold leading-none">{n}</p>
                  <p className="mt-2 text-[13.5px] font-bold">{label}</p>
                  <p className="mt-0.5 text-[12.5px] text-white/85">{sub}</p>
                </div>
              ))}
            </div>

            {/* Features */}
            <section id="features-section" aria-label="Features" className="mt-20 scroll-mt-24">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="ss-kicker text-[var(--accent)]">Product</p>
                  <h2 className="font-display mt-3 text-[36px] font-semibold leading-[1.08] sm:text-[46px]">
                    Everything you need before the shoot</h2>
                  <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-[var(--dim)]">
                    One workspace for blocking, lighting, camera choice and production paperwork —
                    so expensive mistakes happen on screen, where they are free.
                  </p>
                </div>
                <button type="button" className="text-[14px] font-bold text-[var(--accent)] underline decoration-[var(--accent-bright)] decoration-2 underline-offset-[6px] hover:text-[var(--text)]"
                  onClick={() => goPage("features")}>View all features →</button>
              </div>
              <div className="mt-9 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {([["plan", "Set builder", "Drag cast, cameras, lights, mics and props on a scaled floor plan. Camera and light cones update live, in any of the 10 environments."],
                   ["sun", "Lighting simulator", "Real light models with lux estimates, colour gels, flash stops, modifiers, solo/mute and A/B setups — plus cinematic looks in one click."],
                   ["camera", "Camera simulator", `${BODIES.length} bodies and ${LENSES.length} lenses with focal length, aperture, ISO and shutter driving a true field-of-view frame preview.`],
                   ["clipboard", "Shot list & call sheet", "Plan coverage shot by shot, then export the shot list, storyboard, call sheet PDF and equipment budget for the crew."],
                   ["mic", "Podcast mode", "Mic pickup patterns, gain and RT60 echo scoring for solo and two-guest podcast sets, with acoustic treatment guidance."],
                   ["share", "Share & review", "Send a revocable share code. Reviewers open the set read-only, comment and approve — Owners keep full control."]] as const).map(([icon, title, desc], fi) => (
                  <article key={title} className="card-lift overflow-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[0_8px_22px_rgba(120,64,10,0.08)] hover:border-[var(--border-strong)]">
                    <span aria-hidden className={`-mx-6 -mt-6 mb-5 block h-1.5 bg-gradient-to-r ${["from-[#14b8a6] to-[#0e7c86]", "from-[#f59e0b] to-[#e86a10]", "from-[#ec4899] to-[#c2185b]", "from-[#6d28d9] to-[#2a1450]", "from-[#0ea5e9] to-[#2563eb]", "from-[#e84393] to-[#f59e0b]"][fi]}`} />
                    <span className={`grid h-12 w-12 place-items-center rounded-[13px] text-white shadow-[0_10px_20px_rgba(60,24,60,0.25)] ${["bg-gradient-to-br from-[#14b8a6] to-[#0b5e52]", "bg-gradient-to-br from-[#ffb340] to-[#e86a10]", "bg-gradient-to-br from-[#ec4899] to-[#9d174d]", "bg-gradient-to-br from-[#8b5cf6] to-[#4c1d95]", "bg-gradient-to-br from-[#38bdf8] to-[#1d4ed8]", "bg-gradient-to-br from-[#f59e0b] to-[#c2185b]"][fi]}`}>
                      <IconMemo name={icon} size={23} strokeWidth={1.7} /></span>
                    <h3 className="font-display mt-4 text-[21px] font-semibold">{title}</h3>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--dim)]">{desc}</p>
                  </article>
                ))}
              </div>
            </section>

            <section id="environments-section" aria-label="Environments" className="mt-20 scroll-mt-24">
              <p className="ss-kicker text-[var(--accent)]">Environments</p>
              <h2 className="font-display mt-3 text-[36px] font-semibold leading-[1.08] sm:text-[46px]">Shoot anywhere</h2>
              <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[var(--dim)]">
                StudioSim is not a photoshoot-studio toy. Pick a place and the plan, the Frame
                and the 3D preview re-dress themselves — sun through forest canopy, neon
                practicals, rain in the backlight — with time-of-day, fog, rain and dust
                under your hand.
              </p>
              <div className="mt-6 grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
                {ENVIRONMENTS.map((e) => (
                  <button key={e.id} type="button"
                    aria-label={`Start a scene in ${e.label} — ${e.template}`}
                    className="card-lift group overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--surface)] pb-3.5 text-left shadow-[0_10px_24px_rgba(60,24,60,0.14)] hover:border-[var(--accent-bright)]"
                    onClick={() => { loadDoc(templateDoc(e.template), null); flash(`${e.template} loaded — ${e.motivated}`); }}>
                    <span aria-hidden className="relative block h-32 overflow-hidden sm:h-36">
                      <span className="absolute inset-0 transition-transform duration-500 group-hover:scale-[1.07]">
                        <EnvArt id={e.id} />
                      </span>
                      <span className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/55 to-transparent" />
                      <span className="absolute bottom-2 left-2.5 rounded-full bg-black/45 px-2.5 py-1 font-mono text-[9.5px] font-bold uppercase tracking-[0.12em] text-[#ffd98a] backdrop-blur-sm">
                        {hourLabel(e.hour)} · {e.tod}</span>
                    </span>
                    <span className="font-display mt-3 block px-3.5 text-[17.5px] font-semibold leading-tight">{e.label}</span>
                    <span className="mt-1 block px-3.5 text-[11.5px] leading-snug text-[var(--dim)]">{e.desc}</span>
                    <span className="mt-2 block px-3.5 text-[11.5px] font-bold text-[var(--accent)] underline decoration-[var(--accent-bright)] underline-offset-4 group-hover:text-[var(--coral)]">
                      Block this scene →</span>
                  </button>
                ))}
              </div>
              <div className="mt-8 flex flex-wrap items-end justify-between gap-3">
                <h3 className="font-display text-[26px] font-semibold">Cinematic looks</h3>
                <p className="text-[12.5px] text-[var(--dim)]">One click re-rigs the lights — apply them in the Looks panel, on any location.</p>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label="Cinematic looks">
                {CINE_LOOKS.map((look, li) => (
                  <article key={look.id} className="card-lift group overflow-hidden rounded-[14px] bg-[#120a18] shadow-[0_12px_26px_rgba(30,10,40,0.28)]">
                    <span aria-hidden className="relative block h-[74px] overflow-hidden"
                      style={{ background: `linear-gradient(135deg, ${look.tint} 0%, ${["#22d3ee", "#ffb340", "#93c5fd", "#f59e0b", "#fde68a", "#ec4899", "#d97706", "#166534", "#fb7185", "#84cc16"][li]} 130%)` }}>
                      <span className="absolute inset-x-0 top-0 h-[13px] bg-black" />
                      <span className="absolute inset-x-0 bottom-0 h-[13px] bg-black" />
                      <span className="absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/25 blur-[6px]" />
                      <span className="absolute bottom-[16px] right-2 font-mono text-[8.5px] font-bold tracking-[0.14em] text-white/85">2.39:1</span>
                    </span>
                    <span className="block px-3.5 py-3">
                      <span className="font-display block text-[16px] font-semibold leading-tight text-[#fff7e8]">{look.name}</span>
                      <span className="mt-1 block text-[11px] leading-snug text-[#cbbd9d]">{look.desc}</span>
                    </span>
                  </article>
                ))}
              </div>
            </section>

            {/* How it works */}
            <section aria-label="How StudioSim works" className="mt-20">
              <p className="ss-kicker text-[var(--accent)]">How it works</p>
              <h2 className="font-display mt-3 text-[36px] font-semibold leading-[1.08] sm:text-[46px]">
                From idea to call sheet in three steps</h2>
              <ol className="mt-9 grid gap-4 lg:grid-cols-3">
                {([["1", "Plan", "Pick an environment or template, set the room, and block actors, cameras and props on the floor plan.", "Browse templates", goTemplates],
                   ["2", "Light", "Rig motivated light with real fixtures, gels and looks. Check balance, frame and echo before anyone lifts a stand.", "Explore environments", () => goSection("environments-section")],
                   ["3", "Shoot", "Export the shot list, storyboard, call sheet and budget — then share the set for client approval.", "Open the Studio", () => goPage("editor")]] as const).map(([n, title, desc, cta, go], hi) => (
                  <li key={title} className="card-lift overflow-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[0_8px_22px_rgba(120,64,10,0.08)]">
                    <span aria-hidden className={`font-display grid h-14 w-14 place-items-center rounded-full text-[26px] font-semibold text-white shadow-[0_12px_24px_rgba(60,24,60,0.28)] ${["bg-gradient-to-br from-[#14b8a6] to-[#0b5e52]", "bg-gradient-to-br from-[#ffb340] to-[#c2185b]", "bg-gradient-to-br from-[#8b5cf6] to-[#2a1450]"][hi]}`}>{n}</span>
                    <h3 className="font-display mt-3 text-[22px] font-semibold">{title}</h3>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--dim)]">{desc}</p>
                    <button type="button" onClick={go}
                      className="mt-4 text-[13.5px] font-bold text-[var(--accent)] underline decoration-[var(--accent-bright)] underline-offset-[5px] hover:text-[var(--text)]">
                      {cta} →</button>
                  </li>
                ))}
              </ol>
            </section>

            {/* Roles */}
            <section id="roles-section" aria-label="Roles and access" className="mt-20 scroll-mt-24">
              <p className="ss-kicker text-[var(--accent)]">Roles</p>
              <h2 className="font-display mt-3 text-[36px] font-semibold leading-[1.08] sm:text-[46px]">
                The right access for everyone on set</h2>
              <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-[var(--dim)]">
                Free for the class demo, with one-tap demo accounts for every role.
                Demo sessions are isolated to demo-created sets, so real work stays private.
              </p>
              <div className="mt-9 grid gap-4 lg:grid-cols-3">
                {DEMO_ACCOUNTS.map((a) => {
                  const perks: Record<Role, string[]> = {
                    owner: ["Create, edit and delete sets", "Share with revocable codes", "Shot list, call sheet, budget & export"],
                    reviewer: ["Open shared sets read-only", "Comment on the plan", "Approve or request changes"],
                    admin: ["Everything an Owner can do", "Manage users and roles", "Manage the gear catalog"],
                  };
                  const isCurrent = session?.user.role === a.role;
                  return (
                    <article key={a.role} className={`card-lift flex flex-col overflow-hidden rounded-[20px] border bg-[var(--surface)] p-6 shadow-[0_12px_28px_rgba(60,24,60,0.12)] ${a.role === "owner" ? "border-2 border-[#e86a10]" : "border-[var(--border)]"}`}>
                      <span aria-hidden className={`-mx-6 -mt-6 mb-5 block h-2 bg-gradient-to-r ${a.role === "owner" ? "from-[#ffb340] via-[#e86a10] to-[#c2185b]" : a.role === "reviewer" ? "from-[#2dd4bf] to-[#0e7c86]" : "from-[#8b5cf6] to-[#2a1450]"}`} />
                      <div className="flex items-center justify-between gap-3">
                        <h3 className="font-display text-[22px] font-semibold">{ROLE_LABEL[a.role]}</h3>
                        {a.role === "owner" && (
                          <span className="rounded-full bg-gradient-to-r from-[#e86a10] to-[#c2185b] px-2.5 py-1 text-[11px] font-bold text-white">Most used</span>)}
                      </div>
                      <p className="mt-1.5 text-[13px] text-[var(--dim)]">{a.blurb}</p>
                      <p className="mt-5"><span className="font-display text-[30px] font-semibold">Free</span>
                        <span className="ml-2 text-[12.5px] text-[var(--dim)]">class demo account</span></p>
                      <ul className="mt-4 flex-1 space-y-2.5 text-[13.5px] font-medium">
                        {perks[a.role].map((t) => (
                          <li key={t} className="flex items-start gap-2.5">
                            <span className={`mt-0.5 shrink-0 ${a.role === "owner" ? "text-[#e86a10]" : a.role === "reviewer" ? "text-[#0e7c86]" : "text-[#7c3aed]"}`}><IconMemo name="check" size={15} strokeWidth={2.4} /></span>{t}
                          </li>
                        ))}
                      </ul>
                      <button type="button" disabled={authBusy}
                        aria-label={isCurrent ? `Open Studio as ${ROLE_LABEL[a.role]}` : `Try the ${ROLE_LABEL[a.role]} demo — ${a.email}`}
                        className={`${a.role === "owner" ? btnActive : a.role === "reviewer" ? "rounded-[10px] border-2 border-[#0e7c86] px-5 py-2 text-[13px] font-bold text-[#0b5e52] hover:bg-[#0e7c86] hover:text-white" : "rounded-[10px] border-2 border-[#7c3aed] px-5 py-2 text-[13px] font-bold text-[#5b21b6] hover:bg-[#7c3aed] hover:text-white"} mt-6 w-full py-3 disabled:opacity-50`}
                        onClick={() => (isCurrent ? goPage("editor") : demoSignIn(a, "editor"))}>
                        {isCurrent ? "Open Studio" : `Try ${ROLE_LABEL[a.role]} demo`}
                      </button>
                      <p className="mt-3 text-center font-mono text-[11px] text-[var(--dim)]">{a.email}</p>
                    </article>
                  );
                })}
              </div>
            </section>

            {pendingDraft && (
              <div className="mt-12 flex flex-wrap items-center gap-2 rounded-[3px] border border-[var(--accent-bright)] bg-[var(--accent-soft)] px-5 py-4 text-[13.5px] font-medium text-[#7c4a12]" role="status">
                <span className="min-w-0 flex-1">Unsaved work recovered from this browser — “{pendingDraft.doc.scene.name}”
                  {pendingDraft.savedAt ? ` (autosaved ${new Date(pendingDraft.savedAt).toLocaleString()})` : ""}.</span>
                <button type="button" className={btnActive} onClick={() => {
                  loadDoc(pendingDraft.doc, pendingDraft.savedId); setPendingDraft(null);
                  flash("Recovered your autosaved work.");
                }}>Restore it</button>
                <button type="button" className={btn} onClick={() => {
                  setPendingDraft(null);
                  try { localStorage.removeItem("cbv-draft"); } catch { /* private mode */ }
                }}>Discard</button>
              </div>
            )}

            {recentSets.some((r) => scenesQuery.data?.scenes.some((sv) => sv.id === r.id)) && (
              <section aria-label="Recently opened sets" className="mt-14">
                <div className="flex items-baseline gap-4 border-t-2 border-[var(--ink)] pt-4">
                  <span className="ss-kicker text-[var(--accent)]">↺</span>
                  <h2 className="font-display text-[27px] font-semibold">Recently opened</h2>
                  <span className="hidden font-mono text-[11.5px] text-[var(--dim)] sm:block">pick up where you left off</span>
                </div>
                <div className="mt-5 flex flex-wrap gap-3">
                  {recentSets.filter((r) => scenesQuery.data?.scenes.some((sv) => sv.id === r.id)).map((r) => {
                    const sv = scenesQuery.data!.scenes.find((x) => x.id === r.id)!;
                    return (
                      <button key={r.id} type="button" aria-label={`Reopen recently opened set ${sv.name}`}
                        className="card-lift group flex items-center gap-3 border border-[var(--border-strong)] bg-[var(--surface)] py-2 pl-3 pr-4 text-left hover:border-[var(--ink)]"
                        onClick={() => {
                          try { loadDoc(normalizeDoc(JSON.parse(sv.data) as Doc), sv.id); flash(`Opened “${sv.name}”.`); }
                          catch { flash("That saved set could not be read."); }
                        }}>
                        <span className="text-[var(--accent)]"><IconMemo name="clock" size={17} /></span>
                        <span>
                          <span className="font-display block max-w-[220px] truncate text-[16px] font-semibold leading-tight">{sv.name}</span>
                          <span className="block font-mono text-[10.5px] text-[var(--dim)]">
                            opened {new Date(r.at).toLocaleDateString([], { day: "numeric", month: "short" })},{" "}
                            {new Date(r.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                        </span>
                        <span aria-hidden className="text-[13px] font-bold text-[var(--accent)] group-hover:text-[var(--text)]">Open →</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            <section aria-label="Your saved sets" className="mt-16">
              <div className="flex items-baseline gap-4 border-t-2 border-[var(--ink)] pt-4">
                <span className="ss-kicker text-[var(--accent)]">03</span>
                <h2 className="font-display text-[27px] font-semibold">Your sets</h2>
                <span className="font-mono text-[11.5px] text-[var(--dim)]">
                  {scenesQuery.data ? `${scenesQuery.data.scenes.length} saved · most recent first`
                    : role === "guest" ? "sign in to see your sets"
                    : role === "reviewer" ? "reviewers open shared sets by code" : "Loading…"}</span>
                <button type="button" className={`${btn} ml-auto`}
                  onClick={() => loadDoc({ scene: { ...DEFAULT_SCENE, name: "Untitled set" }, items: [], shots: [], keys: {} }, null)}>
                  + New Set</button>
              </div>
              {scenesQuery.error && <p className="mt-3 text-[13.5px] text-red-600">Could not load saved sets — templates below still work.</p>}
              {role === "guest" ? (
                <div className="relative mt-5 border border-dashed border-[var(--border-strong)] px-6 py-7">
                  <p className="font-display text-[19px] font-semibold">Your sets live behind a sign-in</p>
                  <p className="mt-1 max-w-md text-[13.5px] leading-relaxed text-[var(--dim)]">
                    Browse templates freely as a guest. Sign in (one-tap demo Owner included) to
                    build and save sets — demo accounts are isolated to demo-created sets, so
                    pre-login and registered users' sets stay private to their owners.</p>
                  <button type="button" className={`${btnActive} mt-4`} onClick={() => goLogin("editor")}>Sign in — demo accounts inside</button>
                </div>
              ) : role === "reviewer" ? (
                <div className="relative mt-5 border border-dashed border-[var(--border-strong)] px-6 py-7">
                  <p className="font-display text-[19px] font-semibold">Reviewer — shared sets only</p>
                  <p className="mt-1 max-w-md text-[13.5px] leading-relaxed text-[var(--dim)]">
                    You are signed in as {session?.user.name}. Reviewers open a set with its share code
                    (Studio → Share / client review), view it read-only, then comment and approve.
                    Switch to the Owner demo to build and save your own sets.</p>
                  <span className="mt-4 flex flex-wrap gap-2">
                    <button type="button" className={btnActive} onClick={() => { setScreen("editor"); setModal("review"); }}>Open with a share code</button>
                    <button type="button" className={btn} onClick={() => goLogin("editor")}>Switch account</button>
                  </span>
                </div>
              ) : scenesQuery.isPending && (
                <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading your saved sets">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="border border-[var(--border)] bg-[var(--surface)] p-2 pb-4" aria-hidden>
                      <span className="ss-filmstrip block" />
                      <span className="ss-skeleton block aspect-[16/10]" />
                      <span className="ss-skeleton mx-2 mt-3 block h-5 w-2/3" />
                      <span className="ss-skeleton mx-2 mt-2 block h-3.5 w-1/2" />
                    </div>
                  ))}
                  <span className="sr-only">Loading your saved sets…</span>
                </div>
              )}
              {scenesQuery.data?.scenes.length === 0 && (
                <div className="relative mt-5 border border-dashed border-[var(--border-strong)] px-6 py-7">
                  <p className="font-display text-[19px] font-semibold">No saved sets yet</p>
                  <p className="mt-1 max-w-md text-[13.5px] leading-relaxed text-[var(--dim)]">
                    Start from a template or a blank set, press Save in the editor, and it will live here with its plan preview.</p>
                  <p aria-hidden className="font-hand absolute right-6 top-5 hidden rotate-[-2deg] text-[21px] text-[var(--accent)] sm:block">
                    nothing here yet — templates below ↓</p>
                </div>
              )}
              <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {scenesQuery.data?.scenes.map((sv, i) => {
                  let parsed: Doc | null = null;
                  try { parsed = normalizeDoc(JSON.parse(sv.data) as Doc); } catch { parsed = null; }
                  return (
                    <article key={sv.id} className="card-lift ss-fade-up overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--surface)] pb-1 shadow-[0_10px_24px_rgba(60,24,60,0.12)] hover:border-[var(--accent-bright)]"
                      style={{ animationDelay: `${Math.min(i, 6) * 60}ms` }}>
                      <button type="button" aria-label={`Open saved set ${sv.name}`}
                        className="block w-full text-left"
                        onClick={() => {
                          if (parsed) { loadDoc(parsed, sv.id); flash(`Opened “${sv.name}”.`); }
                          else flash("That saved set could not be read.");
                        }}>
                        <span className="ss-filmstrip block" aria-hidden />
                        <span className="block aspect-[16/10] overflow-hidden bg-[#f3ead6]">
                          {parsed ? <MiniPlanMemo doc={parsed} /> : (
                            <span className="grid h-full place-items-center text-[13px] text-[var(--dim)]">Preview unavailable</span>)}
                        </span>
                        <span className="block px-2 pt-3">
                          <span className="font-display block truncate text-[18px] font-semibold leading-tight">{sv.name}</span>
                          <span className="mt-1 block font-mono text-[11px] leading-relaxed text-[var(--dim)]">
                            {parsed ? `Room ${ftToM(parsed.scene.roomL).toFixed(1)} × ${ftToM(parsed.scene.roomW).toFixed(1)} m · ${parsed.items.length} objects · ` : ""}
                            Updated {new Date(sv.updated_at).toLocaleDateString([], { day: "numeric", month: "short" })},{" "}
                            {new Date(sv.updated_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                          </span>
                        </span>
                      </button>
                      <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border)] px-1 pb-1.5 pt-1.5 mt-2.5">
                        <button type="button" className={btn} aria-label={`Open ${sv.name} in editor`}
                          onClick={() => { if (parsed) loadDoc(parsed, sv.id); }}>Open</button>
                        <button type="button" className={btn} disabled={!canEdit} aria-label={`Duplicate saved set ${sv.name}`}
                          onClick={async () => {
                            const copyName = `${sv.name} copy`;
                            const copyData = docDataWithName(sv.data, copyName);
                            if (!copyData) { flash("That saved set could not be read, so it was not duplicated."); return; }
                            try {
                              await api.saveScene({ id: null, name: copyName, data: copyData, authToken });
                              queryClient.invalidateQueries({ queryKey: ["scenes"] }); flash(`Duplicated as “${copyName}”.`);
                            } catch (err) { flash(`Could not duplicate that set: ${errText(err, "try again")}`); }
                          }}>Duplicate</button>
                        <button type="button" className={btn} disabled={!canEdit} aria-label={`Rename saved set ${sv.name}`}
                          aria-expanded={renameOpenId === sv.id}
                          onClick={() => { setRenameDraft((d) => ({ ...d, [sv.id]: sv.name })); setRenameOpenId(renameOpenId === sv.id ? null : sv.id); }}>
                          Rename</button>
                        <button type="button" className={`${btn} ml-auto hover:!text-red-600`} disabled={!canEdit}
                          aria-label={`Delete saved set ${sv.name}`}
                          onClick={() => deleteSceneMut.mutate(sv.id)}>Delete</button>
                      </div>
                      {renameOpenId === sv.id && (
                        <form className="ss-pop flex items-center gap-2 px-2 pb-2.5" onSubmit={async (e) => {
                          e.preventDefault();
                          const name = (renameDraft[sv.id] ?? "").trim();
                          if (!name) { flash("Give the set a name first."); return; }
                          const renamedData = docDataWithName(sv.data, name);
                          if (!renamedData) { flash("That saved set could not be read, so it was not renamed."); return; }
                          try {
                            await api.saveScene({ id: sv.id, name, data: renamedData, authToken });
                            if (savedId === sv.id) updateScene({ name });
                            rememberRecent(sv.id, name);
                            queryClient.invalidateQueries({ queryKey: ["scenes"] });
                            setRenameOpenId(null); flash(`Renamed to “${name}”.`);
                          } catch (err) { flash(`Could not rename that set: ${errText(err, "try again")}`); }
                        }}>
                          <input {...FIELDS.saveScene.name} aria-label={`New name for ${sv.name}`} autoFocus
                            className="min-w-0 flex-1" value={renameDraft[sv.id] ?? ""}
                            onChange={(e) => setRenameDraft((d) => ({ ...d, [sv.id]: e.target.value }))} />
                          <button type="submit" className={btnActive}>Save name</button>
                          <button type="button" className={btn} onClick={() => setRenameOpenId(null)}>Cancel</button>
                        </form>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>

            <section id="templates-section" aria-label="Templates" className="mt-20 scroll-mt-24">
              <p className="ss-kicker text-[var(--accent)]">Templates</p>
              <h2 className="font-display mt-3 text-[36px] font-semibold leading-[1.08] sm:text-[46px]">Start from a template</h2>
              <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-[var(--dim)]">
                Ready-blocked sets for dialogue, podcast, portrait, product and every cinematic
                environment — open one and make it yours.</p>
              <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {TEMPLATE_PREVIEWS.map((t, i) => (
                  <button key={t.name} type="button" aria-label={`Start from template ${t.name}`}
                    className="card-lift ss-fade-up group overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--surface)] text-left shadow-[0_10px_24px_rgba(60,24,60,0.12)] hover:border-[var(--accent-bright)]"
                    style={{ animationDelay: `${Math.min(i, 8) * 50}ms` }}
                    onClick={() => { loadDoc(templateDoc(t.name), null); flash(`${t.name} loaded — drag anything to make it yours.`); }}>
                    <span className="ss-filmstrip block" aria-hidden />
                    <span className="block aspect-[16/10] overflow-hidden bg-[#f3ead6]">
                      <MiniPlanMemo doc={t.doc} />
                    </span>
                    <span className="block px-2 py-3">
                      <span className="flex items-baseline gap-2.5">
                        <span aria-hidden className="shrink-0 font-mono text-[11px] font-semibold text-[var(--accent)]">
                          T.{String(i + 1).padStart(2, "0")}</span>
                        <span className="font-display text-[18px] font-semibold leading-tight">{t.name}</span>
                      </span>
                      <span className="mt-1 block text-[12.5px] leading-snug text-[var(--dim)]">{t.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <section aria-label="Next Level — Future Scope demo" className="ss-night-band relative mt-16 overflow-hidden rounded-[24px] text-[#fff7e8] shadow-[0_26px_60px_rgba(60,24,60,0.35)]">
              <div className="px-6 py-8 sm:px-9">
                <div className="flex flex-wrap items-end gap-x-10 gap-y-5">
                  <div className="min-w-0 flex-1">
                    <p className="ss-kicker flex items-center gap-3 text-[#f5b95e]">
                      <span>05 — Next Level · Future Scope demo</span>
                      <span aria-hidden className="h-px w-16 bg-[#f5b95e]/40" />
                    </p>
                    <h2 className="font-display mt-3 text-[34px] font-medium leading-tight">Shock the class, <em className="text-[#f5b95e]">honestly.</em></h2>
                    <p className="mt-2.5 max-w-xl text-[14px] leading-relaxed text-[#d8c9a8]">
                      Chapter 1 keeps 3D preview and AI lighting in future scope — so here they are,
                      prototyped and labelled as exactly that. Present mode tours the whole product
                      full-screen for the projector.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                    <button type="button" aria-label="Present to class from Next Level band"
                      className="flex items-center gap-2 rounded-[3px] border border-[#f5b95e] bg-[#96450a] px-6 py-2.5 text-[13px] font-bold text-[#fff7e8] hover:bg-[#7e3a08]"
                      onClick={openPresentation}><IconMemo name="present" size={16} /> Present to Class</button>
                    <button type="button" className="text-[13px] font-bold text-[#eec27a] underline decoration-[#f5b95e]/60 underline-offset-[6px] hover:text-[#fff7e8]"
                      onClick={() => setModal("wow")}>Open Next Level Studio</button>
                  </div>
                </div>
                <div className="mt-8 grid border-t border-[#453a26] sm:grid-cols-2 lg:grid-cols-4">
                  {([["present", "Cinematic tour", "Auto-playing guided presentation with captions — arrow keys to drive."],
                    ["camera", "Camera moves", "Dolly, pan, orbit and actor-walk playback with live REC timecode."],
                    ["orbit", "3D orbit preview", "Drag around your set in space — walls, people, lights and cones."],
                    ["wand", "AI lighting assistant", "One click lights portrait, podcast or product — with the reasoning."]] as const).map(([icon, title, desc], i) => (
                    <button key={title} type="button" aria-label={`Open Next Level Studio — ${title}`}
                      className="ss-fade-up border-b border-[#453a26] py-5 pr-5 text-left sm:odd:border-r sm:odd:pr-5 lg:border-b-0 lg:border-r lg:pl-5 lg:first:pl-0 lg:last:border-r-0"
                      style={{ animationDelay: `${i * 70}ms` }}
                      onClick={() => setModal("wow")}>
                      <span className="flex items-center justify-between text-[#f5b95e]">
                        <IconMemo name={icon} size={22} strokeWidth={1.5} />
                        <span aria-hidden className="font-mono text-[11px] text-[#a8977a]">{String(i + 1).padStart(2, "0")}</span>
                      </span>
                      <span className="font-display mt-3 block text-[19px] font-semibold leading-tight">{title}</span>
                      <span className="mt-1 block text-[12.5px] leading-relaxed text-[#cbbd9d]">{desc}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-8 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
                  <StatCounterMemo dark value={anglesCovered} label="Angles on cast" sub={`of ${cameras.length} cameras`} />
                  <StatCounterMemo dark value={lightingScore} label="Lighting score" sub="of 100" />
                  <StatCounterMemo dark value={echoScore} label="Echo score" sub={`RT60 ${acoustics.rt60.toFixed(2)}s`} />
                  <StatCounterMemo dark value={shotCount} label="Shots planned" />
                  <StatCounterMemo dark value={items.length} label="Objects on plan" />
                  <StatCounterMemo dark value={budgetPct} label="Budget used" format={(n) => `${Math.round(n)}%`} sub={fmtINR(budgetUsed)} />
                </div>
                <p aria-hidden className="font-hand mt-6 rotate-[-1deg] text-[21px] text-[#f5b95e]">
                  labelled future scope — viva-safe, promise
                </p>
              </div>
            </section>

            <section className="mt-16">
              <div className="ss-rule-double" aria-hidden />
              <div className="flex flex-wrap items-start gap-x-10 gap-y-5 pt-6">
                <div className="min-w-0 flex-1">
                  <p className="ss-kicker text-[var(--accent)]">06 — Chapter 1 · Software Development Approach</p>
                  <h2 className="font-display mt-2.5 text-[30px] font-medium leading-tight">Built to the project chapter</h2>
                  <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-[var(--dim)]">
                    Agile Scrum with prototyping, FR-01–FR-05, roles and revocable sharing, and the
                    field-of-view, lighting and echo formulas — the site and the chapter tell the same story.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3 lg:pt-9">
                  <button type="button" className={`${btnActive} px-6 py-2.5`} onClick={() => setModal("project")}>
                    Read the project</button>
                  <button type="button" className="text-[13.5px] font-bold underline decoration-[var(--border-strong)] underline-offset-[6px] hover:text-[var(--accent)] hover:decoration-[var(--accent-bright)]"
                    onClick={() => setModal("help")}>How it works</button>
                </div>
              </div>
            </section>
            {/* FAQ */}
            <section aria-label="Frequently asked questions" className="mt-20">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="ss-kicker text-[var(--accent)]">FAQ</p>
                  <h2 className="font-display mt-3 text-[36px] font-semibold leading-[1.08] sm:text-[46px]">
                    Questions, answered</h2>
                </div>
                <button type="button" className="text-[14px] font-bold text-[var(--accent)] underline decoration-[var(--accent-bright)] decoration-2 underline-offset-[6px] hover:text-[var(--text)]"
                  onClick={() => goPage("faq")}>Visit Help / FAQ →</button>
              </div>
              <div className="mt-8 divide-y divide-[var(--border)] border-y border-[var(--border)]">
                {([["Do I need an account to look around?",
                    "No. Browse the homepage, environments, templates, features and the class presentation as a guest. Sign in when you want to build, save or share a set — the demo Owner is one tap on the sign-in page."],
                   ["What can each role do?",
                    "Owner creates, edits, deletes and shares sets. Reviewer opens a shared set read-only, comments and approves. Administrator does everything an Owner can, plus user management and the gear catalog."],
                   ["Are the demo accounts safe to use in class?",
                    "Yes — they are public by design and isolated to sets created by demo accounts. They cannot reach pre-login or registered users' sets, and the demo Administrator cannot manage real users or the shared catalog."],
                   ["Is this production authentication?",
                    "No, honestly: it is a local prototype. Passwords use salted PBKDF2 and role checks run in the server actions, but production auth (bcrypt/Argon2, email verification, rate limiting) is future work. Do not reuse a real password."],
                   ["What do I take to the real shoot?",
                    "A shot list, storyboard frames, a call sheet PDF, an equipment list with buy-vs-rent budget, and a share code your client can approve before the day."]] as const).map(([q, a]) => (
                  <details key={q} className="group">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[15px] font-bold marker:hidden [&::-webkit-details-marker]:hidden">
                      {q}
                      <span aria-hidden className="shrink-0 text-[18px] font-normal text-[var(--accent)] transition-transform duration-200 group-open:rotate-45">+</span>
                    </summary>
                    <p className="max-w-3xl pb-5 text-[14px] leading-relaxed text-[var(--dim)]">{a}</p>
                  </details>
                ))}
              </div>
            </section>

            {/* Final CTA */}
            <section aria-label="Get started with StudioSim" className="ss-night-band relative mt-20 overflow-hidden rounded-[28px] px-6 py-14 text-center text-[#f3efe3] shadow-[0_30px_70px_rgba(60,24,60,0.38)] sm:px-12">
              <p className="flex items-center justify-center gap-2.5">
                <LogoMark size={34} />
                <span className="font-display text-[22px] font-semibold text-[#fff7e8]">StudioSim</span>
              </p>
              <h2 className="font-display relative z-10 mx-auto mt-6 max-w-2xl text-[38px] font-semibold leading-[1.08] text-[#fff7e8] sm:text-[52px]">
                Your next scene, planned before you <em className="ss-grad-text">roll.</em>
              </h2>
              <p className="mx-auto mt-4 max-w-xl text-[15px] leading-relaxed text-[#d8cbae]">
                Start free with a demo account, block your first scene in minutes, and
                bring a plan — not guesswork — to set.
              </p>
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                {session ? (
                  <button type="button" className="relative z-10 rounded-[10px] bg-gradient-to-r from-[#e86a10] to-[#c2185b] px-7 py-3.5 text-[15px] font-bold text-[#fff8ec] shadow-[0_12px_28px_rgba(232,106,16,0.45)] hover:brightness-110"
                    onClick={() => goPage("editor")}>Open Studio</button>
                ) : (
                  <button type="button" aria-label="Start planning free — create your StudioSim account"
                    className="relative z-10 rounded-[10px] bg-gradient-to-r from-[#e86a10] to-[#c2185b] px-7 py-3.5 text-[15px] font-bold text-[#fff8ec] shadow-[0_12px_28px_rgba(232,106,16,0.45)] hover:brightness-110"
                    onClick={() => goLogin("editor", "register")}>Start planning — it&apos;s free</button>
                )}
                <button type="button" aria-label="Watch the demo — Present to Class presentation"
                  className="ss-glass relative z-10 flex items-center gap-2 rounded-[10px] px-6 py-3.5 text-[14.5px] font-bold text-[#fff7e8]"
                  onClick={openPresentation}>
                  <IconMemo name="present" size={17} /> Watch demo</button>
              </div>
            </section>

            {siteFooter}
          </div>
          {notice && <div role="status" className="ss-pop pointer-events-none fixed bottom-8 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-[3px] border border-[#f5b95e]/50 bg-[#171310] px-5 py-2.5 text-center text-[12.5px] font-semibold text-[#fff7e8] shadow-[6px_6px_0_rgba(29,25,18,0.25)]">{notice}</div>}
        </div>)}
      </>) : (<>
      {/* header — logo lockup, scene name, autosave pill, primary actions */}
      <header className="ss-editor-head relative z-30 flex min-h-[58px] items-center gap-1.5 px-2.5 pt-safe shadow-[0_8px_22px_rgba(120,64,10,0.12)] sm:gap-2.5 sm:px-3 lg:px-4">
        <div className="flex items-center gap-2.5">
          <LogoMark size={37} />
          <span className="leading-none">
            <span className="font-display hidden whitespace-nowrap text-[21px] font-semibold text-[var(--text)] min-[480px]:block">StudioSim</span>
            <span className="ss-kicker mt-1 hidden !text-[8.5px] text-[var(--accent)] sm:block">Virtual studio</span>
          </span>
        </div>
        <button type="button" aria-label="Back to home dashboard" title="Home — your sets & templates"
          className="hidden shrink-0 items-center gap-1.5 px-2 py-2 text-[12.5px] font-bold text-[var(--dim)] underline decoration-transparent underline-offset-4 hover:text-[var(--text)] hover:decoration-[var(--accent-bright)] min-[560px]:flex"
          onClick={() => setScreen("home")}><IconMemo name="home" size={15} /><span className="hidden md:inline">Home</span></button>
        <span aria-hidden className="mx-1.5 hidden h-8 w-px bg-[var(--border)] sm:block" />
        <span className="min-w-0 flex-1 sm:flex-none">
          <input {...FIELDS.saveScene.name} aria-label="Scene name" value={scene.name}
            disabled={!canEdit}
            onChange={(e) => updateScene({ name: e.target.value })}
            className="font-display w-full min-w-0 !border-transparent !bg-transparent text-[19px] font-semibold hover:!border-[var(--border)] focus:!bg-[var(--surface)] sm:w-52 2xl:w-64" />
        </span>
        <span className={`hidden items-center gap-2 whitespace-nowrap font-mono text-[11px] lg:flex ${(autosaveError ?? draftError) ? "font-bold text-red-700" : "text-[var(--dim)]"}`}
          role={(autosaveError ?? draftError) ? "alert" : undefined}
          title={(autosaveError ?? draftError)
            ? `Autosave failed: ${autosaveError ?? draftError} Press Save to retry.`
            : "Autosaves every 30 seconds (NFR-03) — browser recovery copy, plus the server copy once saved"}>
          <span aria-hidden className={`h-[7px] w-[7px] ${(autosaveError ?? draftError) ? "bg-red-600" : "bg-emerald-600"}`} />
          {(autosaveError ?? draftError)
            ? "Autosave failed — press Save"
            : lastAutosave ? `Autosaved ${new Date(lastAutosave).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Autosave on"}
        </span>
        <nav className="ml-auto flex items-center gap-1.5" aria-label="Main">
          <span className="mr-1 hidden items-center 2xl:flex">
            {([["features", "Features"], ["about", "About Us"], ["contact", "Contact Us"], ["faq", "Help / FAQ"]] as const).map(([pg, label]) => (
              <button key={pg} type="button" className={navLinkCls(false)} onClick={() => goPage(pg)}>{label}</button>
            ))}
          </span>
          {sessionChip}
          <button type="button" aria-label="Present to class — cinematic presentation mode"
            className="flex items-center gap-1.5 rounded-[10px] bg-gradient-to-r from-[#2c1a33] to-[#571f3d] px-4 py-2 text-[13px] font-bold text-[#ffd98a] shadow-[0_8px_20px_rgba(60,24,60,0.35)] hover:brightness-125"
            title="Presentation mode for the class projector (Future Scope demo)"
            onClick={openPresentation}><IconMemo name="present" size={15} /><span className="hidden sm:inline">Present</span></button>
          <button type="button" className="hidden items-center gap-1.5 rounded-[3px] border border-[var(--ink)] px-4 py-2 text-[13px] font-bold text-[var(--text)] hover:bg-[var(--surface2)] sm:flex"
            title="Share this set for client review"
            onClick={() => setModal("review")}><IconMemo name="share" size={15} />Share</button>
          <button type="button" className="hidden items-center gap-1.5 px-3 py-2 text-[13px] font-bold text-[var(--dim)] underline decoration-transparent underline-offset-4 hover:text-[var(--text)] hover:decoration-[var(--accent-bright)] sm:flex"
            title="Export the plan, shot list, equipment or scene file"
            onClick={() => setModal("file")}><IconMemo name="download" size={15} /><span className="hidden sm:inline">Export</span></button>
          <button type="button" className={btnActive} disabled={saveMut.isPending || !canEdit}
            title="Save this set so you can reopen it later"
            onClick={() => saveMut.mutate({})}>{saveMut.isPending ? "Saving…" : "Save"}</button>
          <div className="relative">
            <button type="button" className="grid h-10 w-10 place-items-center rounded-[3px] text-[16px] font-bold leading-none text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"
              aria-haspopup="menu" aria-expanded={moreOpen}
              aria-label="More actions" title="Templates, saved sets, storyboard, equipment, call sheet, project, admin, role and help"
              onClick={() => setMoreOpen(!moreOpen)}>•••</button>
            {moreOpen && (<>
              <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 cursor-default"
                onClick={() => setMoreOpen(false)} />
              <div role="menu" className="ss-pop absolute right-0 top-full z-40 mt-2 max-h-[calc(100dvh-5rem)] w-64 overflow-y-auto overscroll-contain rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-[7px_7px_0_rgba(29,25,18,0.14)]">
                <button type="button" role="menuitem"
                  className="flex w-full items-center gap-2.5 rounded-[2px] px-3 py-2 text-left text-[13.5px] font-medium hover:bg-[var(--surface2)] sm:hidden"
                  onClick={() => { setModal("file"); setMoreOpen(false); }}>
                  <span className="text-[var(--dim)]"><IconMemo name="download" size={17} strokeWidth={1.5} /></span>Export &amp; file
                </button>
                {([["templates", "Templates", "templates"], ["saved", "Open saved set", "folder"],
                  ["storyboard", "Storyboard", "film"], ["equipment", "Equipment & budget", "gear"],
                  ["callsheet", "Call sheet", "clipboard"], ["review", "Share / client review", "share"],
                  ["wow", "Next Level Studio", "spark"],
                  ["project", "Project — Chapter 1", "book"], ["admin", "Admin — users & catalog", "sliders"],
                  ["help", "Help & shortcuts", "help"]] as const).map(([m, label, icon]) => (
                  <button key={m} type="button" role="menuitem"
                    className="flex w-full items-center gap-2.5 rounded-[2px] px-3 py-2 text-left text-[13.5px] font-medium hover:bg-[var(--surface2)]"
                    onClick={() => { setModal(m); setMoreOpen(false); }}>
                    <span className="text-[var(--dim)]"><IconMemo name={icon} size={17} strokeWidth={1.5} /></span>{label}
                  </button>
                ))}
                <div className="my-1.5 h-px bg-[var(--border)]" aria-hidden />
                {([["home", "Home", "home"], ["features", "Features", "spark"], ["about", "About Us", "users"],
                  ["contact", "Contact Us", "mail"], ["faq", "Help / FAQ", "help"]] as const).map(([pg, label, icon]) => (
                  <button key={pg} type="button" role="menuitem"
                    className="flex w-full items-center gap-2.5 rounded-[2px] px-3 py-2 text-left text-[13.5px] font-medium hover:bg-[var(--surface2)]"
                    onClick={() => { setMoreOpen(false); goPage(pg); }}>
                    <span className="text-[var(--dim)]"><IconMemo name={icon} size={17} strokeWidth={1.5} /></span>{label}
                  </button>
                ))}
                <div className="my-1.5 h-px bg-[var(--border)]" aria-hidden />
                <div className="px-3 py-1.5 text-[13px]">
                  {session ? (<>
                    <span className="block font-bold text-[var(--text)]">{session.user.name}
                      <span className="ml-2 rounded-[2px] bg-[var(--ink)] px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] text-[#f5b95e]">{ROLE_LABEL[session.user.role]}</span></span>
                    <span className="block truncate text-[12px] text-[var(--dim)]">{session.user.email}</span>
                    <span className="mt-1 flex gap-1">
                      <button type="button" className={btn} onClick={() => { setMoreOpen(false); goLogin("editor"); }}>Switch account</button>
                      <button type="button" className={btn} onClick={() => { setMoreOpen(false); void signOut(); }}>Sign out</button>
                    </span>
                  </>) : (
                    <button type="button" className={btn} onClick={() => { setMoreOpen(false); goLogin("editor"); }}>Sign in</button>
                  )}
                </div>
                <div className="hidden items-center justify-between px-3 py-1.5 text-[13px] font-medium text-[var(--dim)] lg:flex">
                  <span>Panels</span>
                  <span className="flex gap-1">
                    <button type="button" className={btn} aria-pressed={leftOpen} aria-label="Toggle catalog panel"
                      title="Show/hide the catalog panel ( [ )" onClick={() => setLeftOpen(!leftOpen)}>◧</button>
                    <button type="button" className={btn} aria-pressed={rightOpen} aria-label="Toggle inspector panel"
                      title="Show/hide the viewfinder & details panel ( ] )" onClick={() => setRightOpen(!rightOpen)}>◨</button>
                  </span>
                </div>
              </div>
            </>)}
          </div>
        </nav>
      </header>
      {viewOnly && (
        <div className="flex flex-wrap items-center justify-center gap-3 border-b border-[var(--border)] bg-[var(--accent-soft)] px-3 py-2 text-[12.5px] font-medium text-[#7c4a12]">
          {role === "reviewer"
            ? `Reviewer${session ? ` (${session.user.name})` : ""} — read-only: view the shared set, comment and approve. Only the Owner edits; sign in as the Owner demo to make changes.`
            : "Client view-only mode — layout is locked for this preview."}
          {role === "reviewer" ? (
            <button type="button" className={btn} onClick={() => goLogin("editor")}>Switch account</button>
          ) : (
            <button type="button" className={btn} onClick={() => setClientViewOnly(false)}>Exit view-only</button>
          )}
        </div>
      )}
      {pendingDraft && (
        <div className="flex flex-wrap items-center justify-center gap-2 border-b border-[var(--border)] bg-[var(--accent-soft)] px-3 py-2 text-[12.5px] font-medium text-[#7c4a12]" role="status">
          <span>Unsaved work recovered from this browser
            {pendingDraft.savedAt ? ` (autosaved ${new Date(pendingDraft.savedAt).toLocaleString()})` : ""} — “{pendingDraft.doc.scene.name}”.
            {pendingDraft.savedId != null ? " It is newer than the server copy." : ""}</span>
          <button type="button" className={btnActive} onClick={() => {
            loadDoc(pendingDraft.doc, pendingDraft.savedId); setPendingDraft(null);
            flash("Recovered your autosaved work.");
          }}>Restore it</button>
          <button type="button" className={btn} onClick={() => {
            setPendingDraft(null);
            try { localStorage.removeItem("cbv-draft"); } catch { /* private mode */ }
          }}>Discard</button>
        </div>
      )}
      {notice && <div role="status" className="ss-pop pointer-events-none fixed bottom-20 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-[3px] bg-[#2c2618] px-5 py-2.5 text-center text-[12.5px] font-semibold text-[#fff7e8] shadow-[7px_7px_0_rgba(29,25,18,0.14)] ring-1 ring-[#d97706]/40 lg:bottom-16">{notice}</div>}

      {/* main: slim icon rail + workspace */}
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Studio tools" className="hidden w-[72px] shrink-0 flex-col items-center gap-1 overflow-y-auto overscroll-contain border-r border-[var(--border)] bg-[var(--surface)] px-2 py-3.5 lg:flex [&>button]:shrink-0">
          {([["templates", "templates", "Templates", "Templates", "Start from a ready-made set"],
            ["saved", "folder", "Open", "Open saved set", "Open a saved set"],
            ["storyboard", "film", "Story", "Storyboard", "Storyboard frames from the shot list"],
            ["equipment", "gear", "Gear", "Equipment & budget", "Equipment list and buy-vs-rent budget"],
            ["callsheet", "clipboard", "Call sheet", "Call sheet", "Crew, schedule and call sheet PDF"]] as const).map(([m, icon, label, aria, tip]) => (
            <button key={m} type="button" aria-label={aria} title={tip} aria-current={modal === m || undefined}
              className={`relative flex w-full flex-col items-center gap-1 rounded-[4px] px-1 py-2.5 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${modal === m
                ? "bg-gradient-to-b from-[#fbe3ba] to-[#f9d7e8] text-[#9d3d08] shadow-[inset_0_0_0_1px_rgba(232,106,16,0.45)]"
                : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"}`}
              onClick={() => setModal(m)}>
              {modal === m && <span aria-hidden className="absolute left-0 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-[3px] bg-[var(--accent-bright)]" />}
              <IconMemo name={icon} size={22} strokeWidth={modal === m ? 2 : 1.7} />
              <span className="text-[10.5px] font-bold leading-tight">{label}</span>
            </button>
          ))}
          <span aria-hidden className="my-2.5 h-px w-8 bg-[var(--border)]" />
          {([["review", "share", "Share", "Share / client review", "Share codes, comments and approval"],
            ["project", "book", "Project", "Project — Chapter 1", "The Chapter 1 project behind StudioSim"],
            ["admin", "sliders", "Admin", "Admin — users & catalog", "Users, roles and the gear catalog"]] as const).map(([m, icon, label, aria, tip]) => (
            <button key={m} type="button" aria-label={aria} title={tip} aria-current={modal === m || undefined}
              className={`relative flex w-full flex-col items-center gap-1 rounded-[4px] px-1 py-2.5 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${modal === m
                ? "bg-[var(--accent-soft)] text-[var(--accent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent-bright)_35%,transparent)]"
                : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"}`}
              onClick={() => setModal(m)}>
              {modal === m && <span aria-hidden className="absolute left-0 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-[3px] bg-[var(--accent-bright)]" />}
              <IconMemo name={icon} size={22} strokeWidth={modal === m ? 2 : 1.7} />
              <span className="text-[10.5px] font-bold leading-tight">{label}</span>
            </button>
          ))}
          <span aria-hidden className="my-2.5 h-px w-8 bg-[var(--border)]" />
          <button type="button" aria-label="Present to class" title="Cinematic presentation mode (Future Scope demo)"
            className="relative flex w-full flex-col items-center gap-1 rounded-[4px] bg-[#2c2618] px-1 py-2.5 text-[#eec27a] ring-1 ring-[#f5b95e]/50 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out hover:bg-[#3a3018]"
            onClick={openPresentation}>
            <IconMemo name="present" size={22} />
            <span className="text-[10.5px] font-bold leading-tight">Present</span>
          </button>
          <button type="button" aria-label="Next Level Studio" title="Next Level Studio — 3D orbit, AI lighting, camera moves (Future Scope demo)"
            aria-current={modal === "wow" || undefined}
            className={`relative flex w-full flex-col items-center gap-1 rounded-[4px] px-1 py-2.5 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${modal === "wow"
              ? "bg-[var(--accent-soft)] text-[var(--accent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent-bright)_35%,transparent)]"
              : "text-[var(--accent)] hover:bg-[var(--accent-soft)]"}`}
            onClick={() => setModal("wow")}>
            <IconMemo name="spark" size={22} />
            <span className="text-[10.5px] font-bold leading-tight">Next Level</span>
          </button>
          <button type="button" aria-label="Help & shortcuts" title="Help & shortcuts ( ? )" aria-current={modal === "help" || undefined}
            className={`relative mt-auto flex w-full flex-col items-center gap-1 rounded-[4px] px-1 py-2.5 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${modal === "help"
              ? "bg-[var(--accent-soft)] text-[var(--accent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent-bright)_35%,transparent)]"
              : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"}`}
            onClick={() => setModal("help")}>
            <IconMemo name="help" size={22} />
            <span className="text-[10.5px] font-bold leading-tight">Help</span>
          </button>
        </nav>
      <div className="studio-main flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        style={{ "--left-col": leftOpen ? `${leftW}px` : "0px", "--right-col": rightOpen ? `${rightW}px` : "0px", "--left-grip": leftOpen ? "6px" : "0px", "--right-grip": rightOpen ? "6px" : "0px" } as CSSProperties}>

        {/* left pro-editor panel — Lighting / Scene / Looks tabs.
            Scene carries location, blocking and the Chapter 1 catalog. */}
        <aside aria-label="Lighting, scene and looks" data-col="1" data-open={leftOpen}
          className={`${mobilePanel === "library" ? "flex" : "hidden"} ss-panel-l min-h-0 flex-1 flex-col border-r border-[var(--border)] bg-[var(--surface)] lg:flex lg:flex-none`}>
          <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3 pb-2.5 pt-3">
            <div className="flex rounded-[3px] border border-[var(--border)] bg-[var(--surface2)] p-1" role="tablist" aria-label="Editor panels">
              {([["lighting", "Lighting"], ["scene", "Scene"], ["looks", "Looks"]] as const).map(([t, label]) => (
                <button key={t} type="button" role="tab" aria-selected={leftTab === t}
                  aria-label={`${label} panel`}
                  className={`flex-1 rounded-[3px] px-2 py-2 text-[13px] font-bold transition-colors ${leftTab === t
                    ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                  onClick={() => setLeftTab(t)}>{label}</button>
              ))}
            </div>
          </div>
          {leftTab === "lighting" && lightingPanel}
          {leftTab === "looks" && looksPanel}
          {leftTab === "scene" && (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {sceneControls}
          <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 pb-3 pt-4">
            <div className="mb-2.5 flex items-baseline justify-between">
              <h2 className="font-display text-[16px] tracking-[0.05em]">Add to set</h2>
              <span className="text-[11px] font-semibold text-[var(--dim)]">Catalog · click or drag</span>
            </div>
            <div className="relative">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--faint)]">
                <IconMemo name="search" size={16} />
              </span>
              <input id="catalog-search" aria-label="Search catalog" placeholder="Search catalog"
                className="w-full !rounded-[3px] !bg-[var(--surface2)] py-2 pl-10 pr-4 shadow-[inset_0_1px_3px_rgba(90,64,20,0.08)]" value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)} />
            </div>
            {!catalogQuery.trim() && (
              <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Catalog categories">
                {LIBRARY.map((cat) => {
                  const kind = cat.entries[0]?.kind ?? "prop";
                  const active = activeCat === cat.cat;
                  return (
                    <button key={cat.cat} type="button" aria-pressed={active}
                      className={`flex items-center gap-1.5 rounded-[3px] px-3 py-1.5 text-[12px] font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${active
                        ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]"
                        : "bg-[var(--surface2)] text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)] hover:ring-[var(--border-strong)]"}`}
                      onClick={() => setActiveCat(cat.cat)}>
                      <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: KIND_COLOR[kind] }} />
                      {cat.cat === "AUDIO / MICS" ? "Audio" : cat.cat.charAt(0) + cat.cat.slice(1).toLowerCase()}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 pt-2.5">
            <div>
              {LIBRARY.map((cat) => {
                const q = catalogQuery.trim().toLowerCase();
                const entries = q ? cat.entries.filter((e) => e.label.toLowerCase().includes(q))
                  : cat.cat === activeCat ? cat.entries : [];
                if (entries.length === 0) return null;
                return (
                  <div key={cat.cat}>
                    {q && <div className={`${panelTitle} px-1.5 pb-1.5 pt-3.5`}>{cat.cat}</div>}
                    {cat.cat === "CAMERA" && !q && (
                      <div className={`${panelTitle} px-1.5 pb-1.5 pt-1`}>Quick add</div>
                    )}
                    <div className="space-y-1.5">
                    {(cat.cat === "CAMERA" && !q ? entries.filter((e) => !e.bodyId) : entries).map((e) => (
                      <button key={e.label} type="button" draggable
                        aria-label={`Add ${e.label}`}
                        title={`Add ${e.label} — click, or drag onto the plan`}
                        onDragStart={(ev) => ev.dataTransfer.setData("text/plain", e.label)}
                        onClick={() => addFromLibrary(e)}
                        className="card-lift group relative flex w-full items-center gap-2.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left hover:border-[var(--border-strong)]">
                        <span aria-hidden className="h-9 w-11 shrink-0 overflow-hidden rounded-[4px] p-0.5 transition-transform group-hover:scale-[1.06]"
                          style={{ background: `color-mix(in srgb, ${KIND_COLOR[e.kind]} 9%, #f7efdc)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${KIND_COLOR[e.kind]} 24%, transparent)` }}>
                          <CatalogThumbMemo entry={e} /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-semibold leading-tight">{e.label}</span>
                          <span className="block whitespace-nowrap text-[10.5px] font-medium text-[var(--dim)]">{e.w} × {e.h} ft footprint</span>
                        </span>
                        <span aria-hidden className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-[3px] bg-[var(--accent-soft)] text-[15px] font-bold text-[var(--accent)] opacity-0 transition-opacity group-hover:opacity-100">+</span>
                      </button>
                    ))}
                    </div>
                    {cat.cat === "CAMERA" && !q && (
                      <div className="pt-4">
                        <div className={`${panelTitle} px-1.5 pb-2`}>Add by camera body</div>
                        <GearDropdown ariaLabel="Add a camera by body"
                          triggerLabel="Choose a body…"
                          triggerSecondary="Grouped by brand · search inside"
                          groups={bodyGroups()} selectedId=""
                          onSelect={(id) => {
                            const entry = cat.entries.find((e) => e.bodyId === id)
                              ?? { label: bodyById(id).name, kind: "camera" as Kind, w: 1.8, h: 2.6, glyph: "▲", bodyId: id };
                            addFromLibrary(entry);
                          }}
                          searchLabel="Search camera bodies to add"
                          searchPlaceholder="Search bodies — FX3, ARRI, full frame…"
                          emptyText="No camera body matches — try a brand or mount."
                          footer="Grouped by brand — picking a body adds it to the plan with a matching lens attached."
                          disabled={!canEdit} />
                        <p className="px-1.5 pt-2.5 text-[11.5px] leading-snug text-[var(--dim)]">
                          Then use the Lens dropdown in the inspector to swap glass — only lenses that fit the body are listed.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
              {(adminCatalogQuery.data?.items.length ?? 0) > 0 && (!catalogQuery.trim() || adminCatalogQuery.data!.items.some((ci) => ci.name.toLowerCase().includes(catalogQuery.trim().toLowerCase()))) && (
                <div>
                  <div className={`${panelTitle} px-1.5 pb-1.5 pt-4`}>Admin catalog</div>
                  <div className="space-y-1.5">
                  {adminCatalogQuery.data!.items
                    .filter((ci) => !catalogQuery.trim() || ci.name.toLowerCase().includes(catalogQuery.trim().toLowerCase()))
                    .map((ci) => (
                      <button key={ci.id} type="button" disabled={!canEdit}
                        aria-label={`Add ${ci.name}`}
                        onClick={() => addFromLibrary({ label: ci.name, kind: ci.kind as Kind, w: ci.widthFt, h: ci.depthFt, glyph: "◆" })}
                        className="card-lift group flex w-full items-center gap-3 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left hover:border-[var(--border-strong)] disabled:opacity-40">
                        <span aria-hidden className="h-10 w-12 shrink-0 overflow-hidden rounded-[4px] bg-[#f7efdc] p-0.5 ring-1 ring-[var(--border)]">
                          <CatalogThumbMemo entry={{ label: ci.name, kind: ci.kind as Kind, w: ci.widthFt, h: ci.depthFt, glyph: "◆" }} /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-semibold leading-tight">{ci.name}</span>
                          <span className="block text-[11px] font-medium capitalize text-[var(--dim)]">{ci.kind} · {ci.widthFt} × {ci.depthFt} ft</span>
                        </span>
                        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-[3px] bg-[var(--accent-soft)] text-[15px] font-bold text-[var(--accent)] opacity-0 transition-opacity group-hover:opacity-100">+</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {catalogQuery.trim() && LIBRARY.every((c) => !c.entries.some((e) => e.label.toLowerCase().includes(catalogQuery.trim().toLowerCase()))) && (
                <p className="px-2 py-5 text-center text-[13px] leading-relaxed text-[var(--dim)]">
                  Nothing matches “{catalogQuery}”.<br />Try “camera”, “light” or “sofa”.</p>
              )}
            </div>
          </div>
          </div>
          )}
          <div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface2)]/50 px-3 py-2.5">
            <button type="button" aria-expanded={planListOpen}
              className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-[12.5px] font-bold text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
              onClick={() => setPlanListOpen(!planListOpen)}>
              <span>On the plan · {items.length}</span>
              <span aria-hidden>{planListOpen ? "▾" : "▸"}</span>
            </button>
            {planListOpen && (
              <div className="max-h-52 overflow-y-auto overscroll-contain pt-1">
                {items.length === 0 && <p className="px-2.5 py-2 text-[12.5px] leading-snug text-[var(--dim)]">
                  Nothing on the plan yet — add something from the catalog above.</p>}
                {items.map((it) => (
                  <div key={it.id} className={`flex items-center gap-1 rounded-[4px] px-1 ${it.id === selectedId ? "bg-[var(--surface)] ring-1 ring-[var(--border)]" : ""}`}>
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1.5 text-left text-[12.5px]"
                      aria-label={`Select ${it.label}`}
                      onClick={() => { setSelectedId(it.id); if (it.kind === "camera") setVfCamId(it.id); setMobilePanel("plan"); }}>
                      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: it.color }} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{it.label}</span>
                        {it.kind === "camera" && <span className="block truncate text-[11px] text-[var(--dim)]">{bodyById(it.bodyId).name} + {lensById(it.lensId).short}</span>}
                      </span>
                    </button>
                    <button type="button" aria-label={`Delete ${it.label}`} className="px-1.5 text-[var(--dim)] hover:text-red-600"
                      onClick={() => deleteItem(it.id)}>✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        <div data-col="2" role="separator" aria-orientation="vertical" aria-label="Resize catalog panel"
          title="Drag to resize · double-click to reset"
          className="panel-resizer hidden lg:block" hidden={!leftOpen}
          onPointerDown={startPanelResize("left")} onDoubleClick={() => setLeftW(248)} />

        {/* center viewport — Plan / 3D / Frame, pro-editor style */}
        <section aria-label="Viewport — plan, 3D and frame" data-col="3" className={`${mobilePanel === "plan" ? "flex" : "hidden"} relative min-h-0 min-w-0 flex-1 flex-col p-2.5 lg:flex lg:p-3.5 lg:pl-2`}>
          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {/* Cinematic location picker — any place, not just a studio */}
          <div className="order-1 flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] lg:order-3 lg:basis-full [&::-webkit-scrollbar]:hidden" role="group" aria-label="Cinematic environment — choose a location">
            <span className="shrink-0 font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-[var(--accent)]">
              Location<span className="ml-1 hidden font-semibold normal-case tracking-normal text-[var(--dim)] xl:inline">· Future Scope</span>
            </span>
            {ENVIRONMENTS.map((e) => (
              <button key={e.id} type="button" disabled={!canEdit} aria-pressed={curEnv.id === e.id}
                aria-label={`Set location to ${e.label}`}
                title={`${e.label} — ${e.desc}`}
                className={`flex shrink-0 items-center gap-2 rounded-full py-1 pl-1 pr-3 text-[12px] font-bold ring-1 transition-all disabled:opacity-45 ${curEnv.id === e.id
                  ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_6px_16px_rgba(60,24,60,0.35)] ring-transparent"
                  : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)] hover:ring-[var(--accent-bright)]"}`}
                onClick={() => applyEnvironment(e)}>
                <span aria-hidden className="block h-6 w-9 shrink-0 overflow-hidden rounded-full ring-1 ring-black/20"><EnvArt id={e.id} /></span>
                {e.short}</button>
            ))}
          </div>
          <span className="order-2 ml-auto hidden min-w-0 truncate text-[11.5px] font-medium text-[var(--dim)] xl:block">{curEnv.motivated}</span>
          <div className="order-2 flex shrink-0 rounded-[3px] border border-[var(--border)] bg-[var(--surface2)] p-1 lg:order-1" role="tablist" aria-label="Viewport">
            {([["plan", "Plan"], ["3d", "3D"], ["frame", "Frame"]] as const).map(([v, label]) => (
              <button key={v} type="button" role="tab" aria-selected={viewport === v}
                aria-label={`${label} viewport`}
                className={`rounded-[3px] px-3 py-1.5 text-[12.5px] font-bold transition-colors sm:px-4 ${viewport === v
                  ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                onClick={() => setViewport(v)}>{label}</button>
            ))}
          </div>
          </div>
          {viewport === "plan" && (
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-[4px] ring-1 ring-[#d5c8a9]"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const entry = findLib(e.dataTransfer.getData("text/plain"));
              const p = toPlan(e as unknown as RPE);
              addFromLibrary(entry, { x: snapV(p.x), y: snapV(p.y) });
            }}>
            <svg ref={svgRef} viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`} preserveAspectRatio="xMidYMid meet"
              className="ss-plan-svg absolute inset-0 h-full w-full touch-none select-none"
              style={{ background: floorTint, cursor: tool === "pan" ? "grab" : tool === "select" ? "default" : "crosshair" }}
              role="application" aria-label="Floor plan grid. Drag items to block the scene."
              onPointerDown={onPlanDown} onPointerMove={onPlanMove} onPointerUp={onPlanUp} onPointerCancel={onPlanUp}
              onContextMenu={(e) => e.preventDefault()}
              onWheel={(e) => {
                // Coalesce wheel bursts into one zoom step per frame.
                const w = wheelZoomRef.current;
                w.factor *= e.deltaY < 0 ? 1.12 : 0.89;
                w.clientX = e.clientX; w.clientY = e.clientY;
                if (w.raf) return;
                w.raf = requestAnimationFrame(() => {
                  w.raf = 0;
                  const factor = w.factor; w.factor = 1;
                  const p = toPlan(w);
                  const nz = Math.min(3.2, Math.max(0.45, zoom * factor));
                  // keep the plan point under the cursor fixed while zooming
                  setPan({ x: p.x - (p.x - pan.x) * (zoom / nz), y: p.y - (p.y - pan.y) * (zoom / nz) });
                  setZoom(nz);
                });
              }}>
              <defs>
                <linearGradient id="cone-cam" x1="0.5" y1="1" x2="0.5" y2="0">
                  <stop offset="0%" stopColor="#2563eb" stopOpacity="0.20" />
                  <stop offset="55%" stopColor="#3b82f6" stopOpacity="0.10" />
                  <stop offset="100%" stopColor="#60a5fa" stopOpacity="0.025" />
                </linearGradient>
                <linearGradient id="cone-light" x1="0.5" y1="1" x2="0.5" y2="0">
                  <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.30" />
                  <stop offset="55%" stopColor="#fbbf24" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#fde68a" stopOpacity="0.03" />
                </linearGradient>
                <linearGradient id="cone-warm" x1="0.5" y1="1" x2="0.5" y2="0">
                  <stop offset="0%" stopColor="#ff9a3c" stopOpacity="0.36" />
                  <stop offset="55%" stopColor="#ffb35c" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#ffd9a0" stopOpacity="0.03" />
                </linearGradient>
                <linearGradient id="cone-cool" x1="0.5" y1="1" x2="0.5" y2="0">
                  <stop offset="0%" stopColor="#7cc4ff" stopOpacity="0.32" />
                  <stop offset="55%" stopColor="#a8d4ff" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#dceaff" stopOpacity="0.03" />
                </linearGradient>
                <radialGradient id="glow-warm">
                  <stop offset="0%" stopColor="#ffdf9e" stopOpacity="0.85" />
                  <stop offset="55%" stopColor="#eec27a" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#eec27a" stopOpacity="0" />
                </radialGradient>
                <radialGradient id="glow-cool">
                  <stop offset="0%" stopColor="#e8f2ff" stopOpacity="0.85" />
                  <stop offset="55%" stopColor="#bcd8ff" stopOpacity="0.3" />
                  <stop offset="100%" stopColor="#bcd8ff" stopOpacity="0" />
                </radialGradient>
                <linearGradient id="light-face" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#fff3cf" />
                  <stop offset="100%" stopColor="#ffc95e" />
                </linearGradient>
                <radialGradient id="paper-vig" cx="0.5" cy="0.46" r="0.85">
                  <stop offset="70%" stopColor="#7c5a1e" stopOpacity="0" />
                  <stop offset="100%" stopColor="#7c5a1e" stopOpacity="0.10" />
                </radialGradient>
              </defs>
              {gridLines}
              <line x1={vbX} y1="0" x2={vbX + vbW} y2="0" stroke="#8a6a34" strokeOpacity="0.3" strokeWidth="0.06" />
              <line x1="0" y1={vbY} x2="0" y2={vbY + vbH} stroke="#8a6a34" strokeOpacity="0.3" strokeWidth="0.06" />
              {/* room boundary, walls and dimension lines */}
              <g pointerEvents="none">
                <rect x={-scene.roomL / 2} y={-scene.roomW / 2} width={scene.roomL} height={scene.roomW}
                  fill="#fffdf4" fillOpacity="0.55" rx="0.35" />
                <rect x={-scene.roomL / 2} y={-scene.roomW / 2} width={scene.roomL} height={scene.roomW}
                  fill="none" stroke="#4a4234" strokeWidth="0.3" rx="0.35" />
                <rect x={-scene.roomL / 2 + 0.32} y={-scene.roomW / 2 + 0.32} width={scene.roomL - 0.64} height={scene.roomW - 0.64}
                  fill="none" stroke="#4a4234" strokeOpacity="0.35" strokeWidth="0.09" rx="0.2" />
                {/* top dimension */}
                <g stroke="#9a7d4a" strokeWidth="0.09">
                  <line x1={-scene.roomL / 2} y1={-scene.roomW / 2 - 1.5} x2={-11.2} y2={-scene.roomW / 2 - 1.5} />
                  <line x1={11.2} y1={-scene.roomW / 2 - 1.5} x2={scene.roomL / 2} y2={-scene.roomW / 2 - 1.5} />
                  <line x1={-scene.roomL / 2} y1={-scene.roomW / 2 - 1.95} x2={-scene.roomL / 2} y2={-scene.roomW / 2 - 1.05} />
                  <line x1={scene.roomL / 2} y1={-scene.roomW / 2 - 1.95} x2={scene.roomL / 2} y2={-scene.roomW / 2 - 1.05} />
                </g>
                <rect x={-10.6} y={-scene.roomW / 2 - 2.45} width={21.2} height={1.9} rx={0.14}
                  fill="#fffdf7" fillOpacity="0.96" stroke="#d5c8a9" strokeWidth="0.09" />
                <text x="0" y={-scene.roomW / 2 - 1.18} textAnchor="middle" fontSize="0.95" fontWeight="700"
                  letterSpacing="0.05" fill="#6d5a38" fontFamily="var(--font-mono)">
                  {curEnv.label.toUpperCase()} · {ftToM(scene.roomL).toFixed(1)} × {ftToM(scene.roomW).toFixed(1)} m{curEnv.exterior ? "" : ` · ceiling ${ftToM(scene.roomH).toFixed(1)} m`} · {hourLabel(scene.todHour ?? curEnv.hour)}
                </text>
                {/* left dimension */}
                <g stroke="#9a7d4a" strokeWidth="0.09">
                  <line x1={-scene.roomL / 2 - 1.5} y1={-scene.roomW / 2} x2={-scene.roomL / 2 - 1.5} y2={scene.roomW / 2} />
                  <line x1={-scene.roomL / 2 - 1.95} y1={-scene.roomW / 2} x2={-scene.roomL / 2 - 1.05} y2={-scene.roomW / 2} />
                  <line x1={-scene.roomL / 2 - 1.95} y1={scene.roomW / 2} x2={-scene.roomL / 2 - 1.05} y2={scene.roomW / 2} />
                </g>
                <text transform={`rotate(-90 ${-scene.roomL / 2 - 2.3} 0)`} x={-scene.roomL / 2 - 2.3} y="0"
                  textAnchor="middle" fontSize="1.02" fontWeight="700" fill="#6d5a38" fontFamily="var(--font-mono)">
                  {ftToM(scene.roomW).toFixed(1)} m
                </text>
              </g>
              {axis && (
                <g pointerEvents="none" data-export-hide="1">
                  <line x1={axis[0].x + (axis[0].x - axis[1].x) * 3} y1={axis[0].y + (axis[0].y - axis[1].y) * 3}
                    x2={axis[1].x + (axis[1].x - axis[0].x) * 3} y2={axis[1].y + (axis[1].y - axis[0].y) * 3}
                    stroke="#c0453e" strokeWidth="0.1" strokeDasharray="1.15 0.7" opacity="0.6" />
                  <rect x={(axis[0].x + axis[1].x) / 2 - 3.2} y={(axis[0].y + axis[1].y) / 2 - 2.35} width={6.4} height={1.5} rx={0.14}
                    fill="#fdf0ec" fillOpacity="0.94" stroke="#e0a49c" strokeWidth="0.08" />
                  <text x={(axis[0].x + axis[1].x) / 2} y={(axis[0].y + axis[1].y) / 2 - 1.32} textAnchor="middle"
                    fontSize="0.92" fontWeight="800" letterSpacing="0.07" fill="#b23a32">180° LINE</text>
                </g>
              )}
              {/* location dressing on the plan — the place reads before the gear */}
              <g pointerEvents="none">
                {curEnv.id === "forest" && Array.from({ length: 14 }, (_, i) => {
                  const x = -scene.roomL / 2 + 1.6 + ((i * 7.3) % (scene.roomL - 3.2));
                  const y = i % 2 === 0 ? -scene.roomW / 2 + 1.5 + (i % 3) : scene.roomW / 2 - 1.5 - (i % 3);
                  return <g key={i} opacity="0.5">
                    <circle cx={x} cy={y} r={1.5 + (i % 3) * 0.45} fill="#5d7d4a" />
                    <circle cx={x} cy={y} r={0.32} fill="#4a3a28" />
                  </g>;
                })}
                {curEnv.id === "beach" && (<>
                  <rect x={-scene.roomL / 2} y={-scene.roomW / 2} width={scene.roomL} height={3.4} fill="#7ec3e8" opacity="0.65" />
                  <path d={`M ${-scene.roomL / 2} ${-scene.roomW / 2 + 3.4} q 3 -0.8 6 0 t 6 0 t 6 0 t 6 0 t 6 0`} fill="none" stroke="#fff" strokeWidth="0.22" opacity="0.8" />
                </>)}
                {curEnv.id === "desert" && [0.22, 0.5, 0.78].map((f, i) => (
                  <path key={i} d={`M ${-scene.roomL / 2} ${-scene.roomW / 2 + scene.roomW * f} q ${scene.roomL / 4} -2.2 ${scene.roomL / 2} 0 t ${scene.roomL / 2} 0`}
                    fill="none" stroke="#c98f4e" strokeWidth="0.3" opacity="0.55" />))}
                {(curEnv.id === "neon" || curEnv.id === "rain") && [0.14, 0.36, 0.6, 0.84].map((f, i) => (
                  <rect key={i} x={-scene.roomL / 2 + scene.roomL * f - 1.7} y={-scene.roomW / 2 + 0.55}
                    width={3.4} height={0.85} rx={0.18} fill="none"
                    stroke={["#ff3d9a", "#22d3ee", "#ff7847", "#a78bfa"][i]} strokeWidth="0.24" opacity="0.85" />))}
                {curEnv.id === "rooftop" && (
                  <rect x={-scene.roomL / 2 + 0.7} y={-scene.roomW / 2 + 0.7} width={scene.roomL - 1.4} height={scene.roomW - 1.4}
                    fill="none" stroke="#8a7a5e" strokeWidth="0.34" strokeDasharray="1.4 0.8" opacity="0.7" />)}
                {(scene.rain ?? 0) > 2 && Array.from({ length: 26 }, (_, i) => {
                  const x = -scene.roomL / 2 + ((i * 4.7) % scene.roomL);
                  const y = -scene.roomW / 2 + ((i * 3.1) % scene.roomW);
                  return <line key={i} x1={x} y1={y} x2={x - 0.35} y2={y + 0.9} stroke="#7aa2c8" strokeWidth="0.12" opacity="0.6" />;
                })}
                {(scene.fog ?? 0) > 2 && (
                  <rect x={-scene.roomL / 2} y={-scene.roomW / 2} width={scene.roomL} height={scene.roomW}
                    fill="#eef2f6" opacity={(scene.fog ?? 0) / 100 * 0.3} />)}
              </g>
              {/* living lighting — glow falloff + room brightness respond live */}
              <g pointerEvents="none">
                <rect x={-scene.roomL / 2} y={-scene.roomW / 2} width={scene.roomL} height={scene.roomW} rx="0.35"
                  fill={scene.timeOfDay === "Night" ? "#232c4a" : scene.timeOfDay === "Dusk" ? "#6b5a8a"
                    : scene.timeOfDay === "Golden Hour" ? "#f0a860" : "#fff6dd"}
                  opacity={scene.timeOfDay === "Night" ? 0.16 : scene.timeOfDay === "Day" ? 0.05 : 0.11} />
                {activeLights.map((l) => (
                  <circle key={l.id} cx={l.x} cy={l.y} r={3.2 + (l.power / 55) * lightPower01(l)}
                    fill={gelById(l.gel)?.color ?? (effTempK(l) > 6200 ? "url(#glow-cool)" : "url(#glow-warm)")}
                    opacity={lightPower01(l) <= 0 ? 0.04
                      : gelById(l.gel) ? 0.3 : 0.2 + lightPower01(l) * 0.55} />
                ))}
                <rect x={-scene.roomL / 2} y={-scene.roomW / 2} width={scene.roomL} height={scene.roomW} rx="0.35"
                  fill="#fff2cf"
                  opacity={Math.min(0.17, activeLights.reduce((a, l) => a + l.power * lightPower01(l), 0) / 5200
                    + ambient01(scene) * 0.1)} />
              </g>
              {sortedItems.map((it) => (
                <g key={it.id} className="plan-item" onPointerDown={(e) => onItemDown(e, it)}>
                  <title>{it.label}{it.kind === "camera" ? ` — ${bodyById(it.bodyId).name} + ${lensById(it.lensId).short} @ ${it.focal}mm` : ""} (drag to move, R to rotate)</title>
                  <ItemShapeMemo it={it} selected={it.id === selectedId} showCones={showCones}
                    dimmed={it.kind === "light" && anySolo && !it.solo} />
                </g>
              ))}
              {(alignGuides.v.length > 0 || alignGuides.h.length > 0) && (
                <g pointerEvents="none" data-export-hide="1">
                  {alignGuides.v.map((x) => (
                    <line key={`av${x}`} x1={x} y1={vbY} x2={x} y2={vbY + vbH}
                      stroke="#d6336c" strokeWidth="0.09" strokeDasharray="0.55 0.35" opacity="0.85" />
                  ))}
                  {alignGuides.h.map((y) => (
                    <line key={`ah${y}`} x1={vbX} y1={y} x2={vbX + vbW} y2={y}
                      stroke="#d6336c" strokeWidth="0.09" strokeDasharray="0.55 0.35" opacity="0.85" />
                  ))}
                </g>
              )}
              {/* actor blocking marks — tape T-marks, like a real set floor */}
              <g pointerEvents="none">
                {sortedItems.filter((i) => i.kind === "cast" && i.label !== "Dog" && !i.label.includes("Crowd")).map((it) => (
                  <g key={`mark-${it.id}`} transform={`translate(${it.x} ${it.y}) rotate(${it.rot})`} opacity="0.85">
                    <path d="M -0.85 1.15 H 0.85 M 0 1.15 V 1.95" fill="none" stroke="#c0453e" strokeWidth="0.2" strokeLinecap="round" />
                  </g>
                ))}
              </g>
              <PlanLabelsMemo items={sortedItems} selectedId={selectedId} bounds={planLabelBounds} />
              {drawPreview && (
                <line x1={drawPreview.x1} y1={drawPreview.y1} x2={drawPreview.x2} y2={drawPreview.y2}
                  stroke={tool === "wall" ? "#3a342c" : "#43464c"} strokeWidth={tool === "wall" ? 0.68 : 3} strokeLinecap="round" opacity="0.85" />
              )}
              <rect x={vbX} y={vbY} width={vbW} height={vbH} fill="url(#paper-vig)" pointerEvents="none" />
            </svg>
            {/* floating tools */}
            <div className="absolute left-1/2 top-3 z-10 flex w-[calc(100%-0.75rem)] max-w-[calc(100%-0.75rem)] -translate-x-1/2 items-center justify-between gap-0.5 overflow-x-auto sm:w-auto rounded-[3px] border border-[var(--border)] bg-[var(--surface)] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0 [&_button]:whitespace-nowrap">
              {([["select", "↖", "Select", "Select and drag items (V)"], ["wall", "━", "Wall", "Drag on the plan to draw a wall"],
                ["road", "║", "Road", "Drag on the plan to lay a road"], ["pan", "✥", "Pan", "Drag to pan the plan (H)"]] as [Tool, string, string, string][]).map(([t, icon, label, tip]) => (
                <button key={t} type="button" aria-pressed={tool === t} aria-label={`${label} tool`} title={tip}
                  className={`rounded-[3px] px-1.5 py-1.5 text-[11.5px] font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out sm:px-3.5 sm:text-[12.5px] ${tool === t
                    ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]" : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"}`}
                  onClick={() => setTool(t)}><span aria-hidden className="mr-1">{icon}</span>{label}</button>
              ))}
              <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden />
              <button type="button" className="min-w-0 rounded-[3px] px-1.5 py-1.5 text-[13px] font-bold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)] disabled:opacity-35 sm:px-2.5"
                disabled={!past.length} onClick={undo} aria-label="Undo" title="Undo (Ctrl/⌘+Z)">↩</button>
              <button type="button" className="min-w-0 rounded-[3px] px-1.5 py-1.5 text-[13px] font-bold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)] disabled:opacity-35 sm:px-2.5"
                disabled={!future.length} onClick={redo} aria-label="Redo" title="Redo (Ctrl/⌘+Shift+Z)">↪</button>
              <button type="button" className="hidden place-items-center rounded-[3px] px-2 py-1.5 text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)] min-[480px]:grid"
                onClick={() => setModal("history")} aria-label="Undo history list" title="Undo history — jump to any earlier state">
                <IconMemo name="clock" size={15} /></button>
              <button type="button" className="hidden place-items-center rounded-[3px] px-2 py-1.5 text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)] min-[480px]:grid"
                onClick={() => { setSearchQuery(""); setSearchIdx(0); setSearchOpen(true); }}
                aria-label="Search sets, templates and gear (Ctrl K)" title="Search everything (Ctrl/⌘+K)">
                <IconMemo name="search" size={15} /></button>
              <div className="relative">
                <button type="button" aria-haspopup="true" aria-expanded={viewOpen} title="Snap, cones and grid"
                  className="min-w-0 rounded-[3px] px-1.5 py-1.5 text-[11.5px] font-bold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)] sm:px-3.5 sm:text-[12.5px]"
                  onClick={() => setViewOpen(!viewOpen)}>View</button>
                {viewOpen && (<>
                  <button type="button" aria-label="Close view options" className="fixed inset-0 z-10 cursor-default"
                    onClick={() => setViewOpen(false)} />
                  <div className="ss-pop ss-view-menu absolute right-0 top-full z-20 mt-2 w-52 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-2 shadow-[7px_7px_0_rgba(29,25,18,0.14)]">
                    {([["Snap to grid", snap, setSnap], ["Camera & light cones", showCones, setShowCones],
                      ["Grid", showGrid, setShowGrid]] as [string, boolean, (v: boolean) => void][]).map(([label, val, set]) => (
                      <label key={label} className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-[13px] font-medium hover:bg-[var(--surface2)]">
                        {label}
                        <input type="checkbox" aria-label={label} checked={val} onChange={(e) => set(e.target.checked)} />
                      </label>
                    ))}
                    <p className="px-2.5 pb-1 pt-1.5 text-[11.5px] leading-snug text-[var(--dim)]">
                      Scroll zooms to cursor · right-drag pans · G snap · ⌘D duplicate · R rotate · ? all shortcuts</p>
                  </div>
                </>)}
              </div>
            </div>

            {items.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center p-4">
                <div className="ss-rise w-full max-w-sm rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-8 text-center shadow-[7px_7px_0_rgba(29,25,18,0.14)]">
                  <span className="mx-auto flex justify-center"><LogoMark size={52} /></span>
                  <h2 className="font-display mt-4 text-[23px] tracking-[0.04em]">Plan your shoot</h2>
                  <p className="mx-auto mt-1.5 max-w-[280px] text-[13.5px] leading-relaxed text-[var(--dim)]">
                    Block cast, cameras and lights, preview the frame, then export a shot list and call sheet.</p>
                  <div className="mt-6 flex flex-col items-center gap-2">
                    <button type="button" className={`${btnActive} px-7 py-2.5 text-[14px]`}
                      onClick={() => setModal("templates")}>Start with a template</button>
                    <button type="button" className={`${btn} px-5 py-2 text-[13.5px]`}
                      onClick={() => { setMobilePanel("library"); setTimeout(() => document.getElementById("catalog-search")?.focus(), 60); }}>
                      Blank set — add items</button>
                  </div>
                  <p className="mt-5 flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-medium text-[var(--dim)]">
                    <kbd className="ss-kbd">V</kbd> select <kbd className="ss-kbd">H</kbd> pan
                    <kbd className="ss-kbd">G</kbd> snap <kbd className="ss-kbd">R</kbd> rotate
                    <kbd className="ss-kbd">?</kbd> shortcuts
                  </p>
                </div>
              </div>
            )}
            {/* scale + zoom */}
            <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-[3px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]">
              <div className="flex overflow-hidden rounded-[3px] bg-[var(--surface2)] p-0.5" role="group" aria-label="Units">
                {(["ft", "m"] as const).map((u) => (
                  <button key={u} type="button" aria-pressed={scene.units === u}
                    className={`rounded-[3px] px-2.5 py-0.5 font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${scene.units === u ? "bg-[#2c2618] text-[#fff7e8] shadow" : "text-[var(--dim)]"}`}
                    onClick={() => updateScene({ units: u })}>{u}</button>
                ))}
              </div>
              <span className="hidden font-mono font-semibold min-[480px]:inline">{scene.units === "ft" ? "5 ft" : "1.5 m"}</span>
              <span aria-hidden className="hidden h-1.5 border-b-2 border-l-2 border-r-2 border-[var(--text)] min-[480px]:block"
                style={{ width: `${(5 / vbW) * 100 * 0.9}px`, minWidth: 28 }} />
            </div>
            <div className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-[3px] border border-[var(--border)] bg-[var(--surface)] px-1.5 py-1">
              <span className="hidden px-1.5 font-mono text-[12px] font-semibold text-[var(--dim)] min-[480px]:inline">{Math.round(zoom / FIT_ZOOM * 100)}%</span>
              <button type="button" className={btn} aria-label="Zoom out" title="Zoom out ( − )" onClick={() => animateZoom(Math.max(0.45, zoom * 0.8))}>−</button>
              <button type="button" className={btn} title="Fit the room ( 0 )" onClick={() => animateZoom(FIT_ZOOM, { x: 0, y: 0 })}>Fit</button>
              <button type="button" className={btn} aria-label="Zoom in" title="Zoom in ( + )" onClick={() => animateZoom(Math.min(3.2, zoom * 1.25))}>+</button>
            </div>
            {selected && (
              <div className="absolute bottom-3 left-1/2 z-10 flex max-w-[calc(100%-19rem)] -translate-x-1/2 items-center gap-1 rounded-[3px] border border-[var(--border)] bg-[var(--surface)] py-1 pl-4 pr-1.5 text-[12.5px] max-lg:bottom-[4.25rem] max-lg:max-w-[calc(100%-2rem)]">
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: selected.color }} />
                <span className="truncate font-bold">{selected.label}</span>
                <span className="hidden whitespace-nowrap font-mono text-[11.5px] text-[var(--dim)] md:inline">{fmtLen(selectedRendered?.x ?? selected.x, scene.units)}, {fmtLen(-(selectedRendered?.y ?? selected.y), scene.units)} · {Math.round(selectedRendered?.rot ?? selected.rot)}°</span>
                <button type="button" className={`${btn} font-bold lg:hidden`} aria-label="Edit selected item details"
                  onClick={() => setMobilePanel("details")}>Edit</button>
                <button type="button" className={btn} aria-label="Rotate selected item" title="Rotate 15° (R)"
                  onClick={() => updateItem(selected.id, { rot: (selected.rot + 15) % 360 })}>↻</button>
                <button type="button" className={btn} aria-label="Duplicate selected item" title="Duplicate (Ctrl/⌘+D)"
                  onClick={() => duplicateItem(selected)}>⧉</button>
                <button type="button" className={`${btn} hover:!text-red-600`} aria-label="Delete selected item" title="Delete (Del)"
                  onClick={() => deleteItem(selected.id)}>✕</button>
              </div>
            )}
          </div>
          )}
          {viewport === "3d" && (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <Orbit3DMemo items={renderedItems} scene={scene} tall movingIds={movingIds}
                selectedId={selectedId}
                onSelect={(id) => {
                  setSelectedId(id);
                  const it = items.find((i) => i.id === id);
                  if (it?.kind === "camera") setVfCamId(id);
                }}
                onMoveStart={(id) => pushHistory(`Move ${items.find((i) => i.id === id)?.label ?? "item"} in 3D`)}
                onMoveItem={(id, x, y, height) => {
                  const base = items.find((i) => i.id === id);
                  const rendered = renderedItems.find((i) => i.id === id);
                  if (!base || !rendered) return;
                  const patch = { x: base.x + (x - rendered.x), y: base.y + (y - rendered.y) };
                  updateItem(id, height != null ? { ...patch, height } : patch);
                }}
                onShotSize={applyShotSize} />
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[12.5px]">
                <span className="font-bold">{curEnv.label} · {hourLabel(scene.todHour ?? curEnv.hour)}
                  {lookById(scene.lookId) ? ` · ${lookById(scene.lookId)!.name} look` : ""}</span>
                <span className="text-[var(--dim)]">
                  {selected
                    ? `${selected.label} selected — drag the X / Y / Z gizmo arrows to move it, dashed lines show aim to ${subject ? subject.label : "the actor"}.`
                    : "Click any object to select it — the gizmo, aim lines and inspector follow."}
                </span>
                <span className="ml-auto font-mono text-[11px] font-semibold text-[var(--accent)]">
                  3D preview · Future Scope demo
                </span>
              </div>
            </div>
          )}
          {viewport === "frame" && (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <div className="overflow-hidden rounded-[4px] bg-[#171310] p-3 ring-1 ring-[#453a26] sm:p-4">
                <div className="flex flex-wrap items-center gap-2 pb-3">
                  <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#f5b95e]">
                    Frame · {vfCam ? vfCam.label : "no camera"}
                  </span>
                  <span className="text-[12px] font-medium text-[#e8dcc2]">
                    {curEnv.label} · {hourLabel(scene.todHour ?? curEnv.hour)} · {scene.aspect ?? "16:9"}
                    {lookById(scene.lookId) ? ` · ${lookById(scene.lookId)!.name} look` : ""}
                  </span>
                  <select aria-label="Frame camera" className="ml-auto max-w-[190px] !rounded-[3px] font-semibold"
                    value={vfCam?.id ?? ""} onChange={(e) => { setVfCamId(e.target.value); setSelectedId(e.target.value); }}>
                    {cameras.length === 0 && <option value="">No cameras</option>}
                    {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </div>
                <div className="relative overflow-hidden rounded-[3px] bg-black ring-1 ring-black/50">
                  <span aria-label={`Lighting setup ${activeSlot} active`}
                    className="absolute left-2.5 top-2.5 z-10 rounded-[3px] bg-[#2c2618]/90 px-2.5 py-1 font-mono text-[11px] font-bold tracking-[0.12em] text-[#eec27a] ring-1 ring-[#f5b95e]/50">
                    SETUP {activeSlot}{anySolo ? " · SOLO" : ""}
                  </span>
                  <ViewfinderMemo cam={vfCam ? (renderedItems.find((i) => i.id === vfCam.id) ?? vfCam) : null}
                    items={renderedItems} scene={scene} dof={dof} guides={guides} grain={grain}
                    exposure={vfCam ? exposureStops(vfCam) : undefined} movingIds={movingIds} />
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
                  <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#cbbd9c]">Aspect</span>
                  <div className="flex overflow-hidden rounded-[3px] bg-[#2a2216] p-0.5 ring-1 ring-[#453a26]" role="group" aria-label="Aspect ratio frame guides in frame viewport">
                    {ASPECTS.map((a) => (
                      <button key={a} type="button" disabled={!canEdit} aria-pressed={(scene.aspect ?? "16:9") === a}
                        aria-label={`Frame aspect ratio ${a} in frame viewport`}
                        className={`rounded-[3px] px-2.5 py-1.5 font-mono text-[12px] font-bold disabled:opacity-45 ${(scene.aspect ?? "16:9") === a
                          ? "bg-[#96450a] text-[#fff7e8]" : "text-[#cbbd9c] hover:text-[#fff7e8]"}`}
                        onClick={() => updateScene({ aspect: a })}>{a}</button>
                    ))}
                  </div>
                  <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#cbbd9c]">Shot</span>
                  <div className="flex overflow-hidden rounded-[3px] bg-[#2a2216] p-0.5 ring-1 ring-[#453a26]" role="group" aria-label="Shot size presets in frame viewport">
                    {SHOT_SIZES.map(([code, name, ratio, focal, height]) => (
                      <button key={code} type="button" disabled={!canEdit || !vfCam || !subject}
                        aria-label={`Frame a ${name.toLowerCase()} (${code}) in frame viewport`}
                        title={`${name} — reframes the camera on ${subject ? subject.label : "the actor"}`}
                        className="rounded-[3px] px-2.5 py-1.5 font-mono text-[12px] font-bold text-[#cbbd9c] hover:bg-[#372c1b] hover:text-[#fff7e8] disabled:opacity-40"
                        onClick={() => applyShotSize(code, ratio, focal, height)}>{code}</button>
                    ))}
                  </div>
                  <button type="button" className="ml-auto rounded-[3px] bg-[#96450a] px-3.5 py-2 text-[12.5px] font-bold text-[#fff7e8] hover:bg-[#7e3a08]"
                    aria-label="Export camera frame as PNG from frame viewport" onClick={exportFramePNG}>
                    Frame PNG ↓</button>
                </div>
              </div>
              <p className="px-1 pt-2 text-[12px] leading-snug text-[var(--dim)]">
                Through the lens of {vfCam ? vfCam.label : "your camera"} — aspect guides,
                shot sizes ECU–EWS, gels and atmosphere all read live. The inspector
                keeps the same preview while you edit.
              </p>
            </div>
          )}
        </section>

        {/* right rail */}
        <div data-col="4" role="separator" aria-orientation="vertical" aria-label="Resize inspector panel"
          title="Drag to resize · double-click to reset"
          className="panel-resizer hidden lg:block" hidden={!rightOpen}
          onPointerDown={startPanelResize("right")} onDoubleClick={() => setRightW(364)} />
        {/* One scroll container for the whole panel: wheel/touch over the
            camera preview (the frame) scrolls too, and on the mobile Frame
            tab nothing below the preview is clipped unreachable. */}
        <aside aria-label="Viewfinder and details" data-col="5" data-open={rightOpen}
          className={`${mobilePanel === "frame" || mobilePanel === "details" ? "flex" : "hidden"} ss-panel-r min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain border-l border-[var(--border)] bg-[var(--surface)] lg:flex lg:flex-none`}>
          <div className={`${mobilePanel === "details" ? "hidden" : "block"} shrink-0 lg:block`}>
            <div className="mx-3.5 mt-3.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="flex items-center gap-2 px-1">
                <button type="button" aria-expanded={vfOpen} title="Show or hide the camera preview"
                  className="flex items-center gap-1.5 py-1 text-left"
                  onClick={() => setVfOpen(!vfOpen)}>
                  <span className={panelTitle}>Camera preview</span>
                  <span aria-hidden className="text-[11px] text-[var(--dim)]">{vfOpen ? "▾" : "▸"}</span>
                </button>
                <select aria-label="Viewfinder camera" className="ml-auto max-w-[190px] !rounded-[3px] font-semibold"
                  value={vfCam?.id ?? ""} onChange={(e) => { setVfCamId(e.target.value); setSelectedId(e.target.value); }}>
                  {cameras.length === 0 && <option value="">No cameras</option>}
                  {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </div>
              {vfOpen && (<>
              <div ref={frameRef} className="relative mt-2 overflow-hidden rounded-[4px] bg-black shadow-[6px_6px_0_rgba(29,25,18,0.16)] ring-1 ring-black/30">
                <span aria-label={`Lighting setup ${activeSlot} active`}
                  className="absolute left-2.5 top-2.5 z-10 rounded-[3px] bg-[#2c2618]/90 px-2.5 py-1 font-mono text-[11px] font-bold tracking-[0.12em] text-[#eec27a] ring-1 ring-[#f5b95e]/50">
                  SETUP {activeSlot}{anySolo ? " · SOLO" : ""}
                </span>
                <ViewfinderMemo cam={vfCam ? (renderedItems.find((i) => i.id === vfCam.id) ?? vfCam) : null}
                  items={renderedItems} scene={scene} dof={dof} guides={guides} grain={grain}
                  exposure={vfCam ? exposureStops(vfCam) : undefined} movingIds={movingIds} />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pt-2.5 text-[12px] font-medium text-[var(--dim)]">
                <span>{curEnv.label} · {hourLabel(scene.todHour ?? curEnv.hour)} · {scene.timeOfDay}
                  {lookById(scene.lookId) ? ` · ${lookById(scene.lookId)!.name} look` : ""}</span>
                <label className="ml-auto flex items-center gap-1.5">
                  <input type="checkbox" aria-label="Depth of field" checked={dof} onChange={(e) => setDof(e.target.checked)} /> Depth of field
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" aria-label="Rule of thirds grid" checked={guides} onChange={(e) => setGuides(e.target.checked)} /> Thirds grid
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" aria-label="Film grain" checked={grain} onChange={(e) => setGrain(e.target.checked)} /> Film grain
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-1 pt-2">
                <span className="shrink-0 text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--dim)]">Aspect</span>
                <div className="flex overflow-hidden rounded-[3px] bg-[var(--surface2)] p-0.5" role="group" aria-label="Aspect ratio frame guides">
                  {ASPECTS.map((a) => (
                    <button key={a} type="button" disabled={!canEdit} aria-pressed={(scene.aspect ?? "16:9") === a}
                      aria-label={`Frame aspect ratio ${a}`}
                      className={`rounded-[3px] px-2 py-1 font-mono text-[11.5px] font-bold disabled:opacity-45 ${(scene.aspect ?? "16:9") === a
                        ? "bg-[#2c2618] text-[#f5b95e]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                      onClick={() => updateScene({ aspect: a })}>{a}</button>
                  ))}
                </div>
                <span className="shrink-0 text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--dim)]">Shot</span>
                <div className="flex overflow-hidden rounded-[3px] bg-[var(--surface2)] p-0.5" role="group" aria-label="Shot size presets">
                  {SHOT_SIZES.map(([code, name, ratio, focal, height]) => (
                    <button key={code} type="button" disabled={!canEdit || !vfCam || !subject}
                      aria-label={`Frame a ${name.toLowerCase()} (${code}) on the subject`}
                      title={`${name} — reframes ${vfCam ? vfCam.label : "the camera"} on ${subject ? subject.label : "the subject"}`}
                      className="rounded-[3px] px-2 py-1 font-mono text-[11.5px] font-bold text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)] disabled:opacity-40"
                      onClick={() => applyShotSize(code, ratio, focal, height)}>{code}</button>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 px-1 pt-2">
                <div className="flex overflow-hidden rounded-[3px] bg-[var(--surface2)] p-0.5" role="group" aria-label="Lighting setup A or B">
                  {(["A", "B"] as const).map((slot) => (
                    <button key={slot} type="button" aria-pressed={activeSlot === slot}
                      aria-label={`Lighting setup ${slot}${activeSlot === slot ? " (active)" : ""}`}
                      className={`rounded-[3px] px-3 py-1 font-mono text-[12px] font-bold ${activeSlot === slot
                        ? "bg-[#96450a] text-[#fff7e8]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                      onClick={() => switchSlot(slot)}>{slot}</button>
                  ))}
                </div>
                <span className="text-[11.5px] font-semibold text-[var(--dim)]">
                  Setup {activeSlot} live{doc.lightingSlots?.B ? "" : " · B copies A on first open"}
                </span>
                <button type="button" className={`${btn} ml-auto !px-2`}
                  aria-label="Export camera frame as PNG" onClick={exportFramePNG}>
                  Frame PNG ↓</button>
                <button type="button" className={`${btn} !px-2`}
                  aria-label="Export floor plan as SVG" onClick={exportPlanSVG}>
                  Plan SVG ↓</button>
              </div>
              {vfCam && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 py-1.5 text-[12.5px]">
                  <label htmlFor="vf-focal" className="shrink-0 font-bold text-[var(--dim)]">Focal</label>
                  <input id="vf-focal" type="range" min={lensById(vfCam.lensId).minF} max={lensById(vfCam.lensId).maxF} step={1} value={vfCam.focal}
                    disabled={lensById(vfCam.lensId).minF === lensById(vfCam.lensId).maxF}
                    aria-label="Focal length in millimetres" className="min-w-[150px] flex-1 max-lg:order-first max-lg:basis-full"
                    onChange={(e) => updateItem(vfCam.id, { focal: Number(e.target.value) })} />
                  <span className="shrink-0 whitespace-nowrap font-mono text-[12px] font-semibold">{vfCam.focal}mm · {effFocal(vfCam)}eq</span>
                  {[24, 35, 50, 85].filter((f) => f >= lensById(vfCam.lensId).minF && f <= lensById(vfCam.lensId).maxF).map((f) => (
                    <button key={f} type="button"
                      className={`rounded-[3px] px-2.5 py-1 text-[12px] font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${vfCam.focal === f
                        ? "text-[var(--on-accent)] bg-[#96450a]"
                        : "bg-[var(--surface2)] text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)]"}`}
                      aria-label={`Set lens to ${f} millimetres`}
                      onClick={() => updateItem(vfCam.id, { focal: f })}>{f}</button>
                  ))}
                </div>
              )}
              {vfCam && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 py-1 text-[12.5px]">
                  <span className="shrink-0 font-bold text-[var(--dim)]">Angle</span>
                  {([["Low", 2], ["Eye-level", 5.2], ["High", 9], ["Top-down", 16]] as const).map(([label, h]) => (
                    <button key={label} type="button"
                      className={`rounded-[3px] px-2.5 py-1 text-[12px] font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${Math.abs(vfCam.height - h) < 0.6
                        ? "text-[var(--on-accent)] bg-[#96450a]"
                        : "bg-[var(--surface2)] text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)]"}`}
                      aria-label={`Set camera angle to ${label.toLowerCase()} at ${h} feet`}
                      onClick={() => updateItem(vfCam.id, { height: h })}>{label}</button>
                  ))}
                  <span className="ml-auto shrink-0 whitespace-nowrap font-mono text-[12px] font-semibold">
                    {vfCam.height.toFixed(1)} ft high</span>
                </div>
              )}
              {vfCam && (
                <div className="flex flex-wrap items-center gap-2 px-1 pb-1 pt-0.5">
                  <span className="font-mono text-[11.5px] text-[var(--dim)]">
                    {bodyById(vfCam.bodyId).name} · f/{vfCam.aperture} · ISO {vfCam.iso} · 1/{vfCam.shutter}s
                  </span>
                  <span className="ml-auto inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 text-[11px] font-bold ring-1"
                    style={{
                      color: Math.abs(exposureStops(vfCam)) <= 1 ? "#047857" : "#b45309",
                      background: Math.abs(exposureStops(vfCam)) <= 1 ? "#ecfdf5" : "#fff7e6",
                      ["--tw-ring-color" as string]: Math.abs(exposureStops(vfCam)) <= 1 ? "#a7f3d0" : "#f3d9a4",
                    }}>
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full"
                      style={{ background: Math.abs(exposureStops(vfCam)) <= 1 ? "#059669" : "#d97706" }} />
                    {exposureStops(vfCam) > 0 ? "+" : ""}{exposureStops(vfCam)} stops
                    {Math.abs(exposureStops(vfCam)) <= 1 ? " · balanced" : exposureStops(vfCam) > 0 ? " · over" : " · under"}
                  </span>
                </div>
              )}
              </>)}
            </div>
          </div>

          {/* mobile Frame panel: set summary fills the space under the preview */}
          <div className={`${mobilePanel === "frame" ? "block" : "hidden"} mx-3.5 mb-4 mt-3.5 shrink-0 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-4 lg:hidden`}>
            <div className={panelTitle}>Set summary</div>
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              {([[String(cameras.length), "Cameras"], [String(cast.length), "Cast"],
                [String(lights.length), "Lights"], [String(shots.length), "Shots"]] as const).map(([n, label]) => (
                <div key={label} className="rounded-[4px] bg-[var(--surface2)] px-1 py-2.5 ring-1 ring-[var(--border)]">
                  <div className="font-display text-[20px] leading-none">{n}</div>
                  <div className="mt-1 text-[10.5px] font-bold uppercase tracking-[0.08em] text-[var(--dim)]">{label}</div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--dim)]">
              Room {ftToM(scene.roomL).toFixed(1)} × {ftToM(scene.roomW).toFixed(1)} m · ceiling {ftToM(scene.roomH).toFixed(1)} m · {scene.timeOfDay}
              <br />Rent/day {fmtINR(equipTotals.rent)} · budget {fmtINR(scene.budget)}
              {equipTotals.buy + equipTotals.rent > scene.budget ? " · over budget" : " · within budget"}
            </p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <button type="button" className={btnActive} onClick={() => setModal("storyboard")}>Storyboard</button>
              <button type="button" className="rounded-[3px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-[13px] font-bold"
                onClick={() => setMobilePanel("details")}>Edit details</button>
              <button type="button" className="rounded-[3px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-[13px] font-bold"
                onClick={() => setMobilePanel("library")}>Add gear</button>
            </div>
          </div>

          <div className={`${mobilePanel === "frame" ? "hidden" : "flex"} shrink-0 flex-col lg:flex`}>
            <div className="sticky top-3 z-10 mx-3.5 mt-3.5 flex rounded-[3px] border border-[var(--border)] bg-[var(--surface2)] p-1 shadow-[inset_0_1px_3px_rgba(90,64,20,0.08)]" role="tablist" aria-label="Inspector">
              {([["details", "Details"], ["studio", "Studio"], ["shots", `Shots ${shots.length}`], ["checks", "Checks"]] as [RightTab, string][]).map(([t, label]) => (
                <button key={t} type="button" role="tab" aria-selected={rightTab === t}
                  aria-label={t === "shots" ? `Shot List ${shots.length}` : label}
                  className={`flex-1 rounded-[3px] px-2 py-2 text-[12.5px] font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${rightTab === t
                    ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                  onClick={() => setRightTab(t)}>{label}</button>
              ))}
            </div>
            <div className="p-3.5">
              {rightTab === "details" && (selected ? (
                <div>
                  <h2 className="font-display text-[21px] tracking-[0.03em]">{selected.label}</h2>
                  <p className="mb-3.5 mt-0.5 inline-flex rounded-[3px] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--accent)]">{selected.kind}</p>
                  <div className="grid grid-cols-2 gap-2.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12.5px] font-medium">
                    <label className="col-span-2">Name
                      <input aria-label="Item name" className="mt-0.5 w-full" value={selected.label}
                        onChange={(e) => updateItem(selected.id, { label: e.target.value })} /></label>
                    {showAdvanced && (<>
                    <label>X ({scene.units})
                      <input aria-label="X position" type="number" step="0.5" className="mt-0.5 w-full"
                        value={scene.units === "ft" ? selected.x : +(selected.x * 0.3048).toFixed(2)}
                        onChange={(e) => updateItem(selected.id, { x: scene.units === "ft" ? Number(e.target.value) : Number(e.target.value) / 0.3048 })} /></label>
                    <label>Y ({scene.units})
                      <input aria-label="Y position" type="number" step="0.5" className="mt-0.5 w-full"
                        value={scene.units === "ft" ? -selected.y : +(-selected.y * 0.3048).toFixed(2)}
                        onChange={(e) => updateItem(selected.id, { y: -(scene.units === "ft" ? Number(e.target.value) : Number(e.target.value) / 0.3048) })} /></label>
                    <label>Rotation °
                      <input aria-label="Rotation in degrees" type="number" step="5" className="mt-0.5 w-full"
                        value={selected.rot}
                        onChange={(e) => updateItem(selected.id, { rot: ((Number(e.target.value) % 360) + 360) % 360 })} /></label>
                    <label>Colour
                      <input aria-label="Item colour" type="color" className="mt-0.5 h-8 w-full cursor-pointer rounded bg-transparent"
                        value={selected.color} onChange={(e) => updateItem(selected.id, { color: e.target.value })} /></label>
                    <label>Width (ft)
                      <input aria-label="Width in feet" type="number" step="0.5" min="0.5" className="mt-0.5 w-full"
                        value={selected.w} onChange={(e) => updateItem(selected.id, { w: Math.max(0.5, Number(e.target.value)) })} /></label>
                    <label>Depth (ft)
                      <input aria-label="Depth in feet" type="number" step="0.5" min="0.5" className="mt-0.5 w-full"
                        value={selected.h} onChange={(e) => updateItem(selected.id, { h: Math.max(0.5, Number(e.target.value)) })} /></label>
                    <label>Height (ft)
                      <input aria-label="Height in feet" type="number" step="0.1" min="0.5" className="mt-0.5 w-full"
                        value={selected.height} onChange={(e) => updateItem(selected.id, { height: Math.max(0.5, Number(e.target.value)) })} /></label>
                    </>)}
                  </div>
                  {selected.kind === "camera" && (() => {
                    const body = bodyById(selected.bodyId);
                    const lens = lensById(selected.lensId);
                    const fit = lensFit(body, lens);
                    const compat = compatibleLenses(body);
                    const apertureOptions = [...new Set([lens.maxAp,
                      ...[1.2, 1.4, 1.8, 2, 2.8, 4, 5.6, 8, 11, 16].filter((a) => a >= lens.maxAp)])].sort((a, b) => a - b);
                    const isoOptions = [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 102400]
                      .filter((v) => v <= body.maxIso);
                    return (
                    <div className="mt-3.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12.5px]">
                      <div className={panelTitle}>Camera &amp; lens</div>
                      <div className={`${panelTitle} mt-3 !text-[var(--dim)]`}>Camera body</div>
                      <div className="mt-1">
                        <GearDropdown ariaLabel="Camera body model"
                          triggerLabel={body.name}
                          triggerSecondary={`${body.sensor} · ${body.mount} mount`}
                          groups={bodyGroups()} selectedId={body.id}
                          onSelect={(id) => attachBody(selected, id)}
                          searchLabel="Search camera bodies"
                          searchPlaceholder="Search bodies — Sony, RF, full frame…"
                          emptyText="No camera body matches — try a brand or mount."
                          footer={`${BODIES.length} bodies, grouped by brand — specs are manufacturer figures; India buy/rent are approx. estimates, editable in Equipment. Your lens stays on if the mount fits.`}
                          disabled={!canEdit} />
                      </div>
                      <p className="mt-1.5 leading-snug text-[var(--dim)]">
                        {body.note}
                        <br />{BODY_EXTRA[body.id]?.video ?? ""} · {BODY_EXTRA[body.id]?.iso ?? `max ISO ${body.maxIso.toLocaleString("en-IN")}`} · {BODY_EXTRA[body.id]?.weight ?? ""}
                        <br />{body.crop}× crop · buy {fmtINR(selected.bodyPrice)} · rent {fmtINR(selected.bodyRent)}/day (editable in Equipment)
                      </p>

                      <div className={`${panelTitle} mt-4 !text-[var(--dim)]`}>Lens · {compat.length} fit this body</div>
                      <div className="mt-1">
                        <GearDropdown ariaLabel="Lens"
                          triggerLabel={lens.name}
                          triggerSecondary={`${focalRange(lens)} · f/${lens.maxAp} · ${lens.mounts.join(" / ")} mount`}
                          triggerBadge={fit === "native" ? "Native" : "Adapter"}
                          triggerBadgeTone={fit === "adapter" ? "adapter" : "native"}
                          groups={lensGroups(body)} selectedId={lens.id}
                          onSelect={(id) => attachLens(selected, id)}
                          searchLabel="Search lenses"
                          searchPlaceholder="Search lenses — 85mm, macro, Sigma…"
                          emptyText="No compatible lens matches — clear the search."
                          footer={`${compat.length} of ${LENSES.length} lenses fit the ${body.name}, grouped by type — incompatible mounts are hidden. India buy/rent are approx. estimates.`}
                          disabled={!canEdit} />
                      </div>
                      {(
                        <p className="mt-1.5 leading-snug text-[var(--dim)]">
                          {fit === "adapter" && <>Needs a {lens.mounts.join("/")} → {body.mount} adapter. </>}
                          {lens.coverage > body.crop && <>{camCrop(selected).toFixed(2)}× crop mode on this body. </>}
                          <>{lensFocusType(lens)}{LENS_EXTRA[lens.id] ? ` · ${LENS_EXTRA[lens.id]!.weight} · min focus ${LENS_EXTRA[lens.id]!.minFocus}` : ""} · {lens.types.join(" · ")} · buy {fmtINR(selected.lensPrice)} · rent {fmtINR(selected.lensRent)}/day</>
                        </p>
                      )}

                      <label htmlFor="d-focal" className="mt-4 block font-medium">
                        Focal length — {selected.focal}mm <span className="font-normal text-[var(--dim)]">({effFocal(selected)}mm equiv · {Math.round(fovDeg(selected))}° FOV)</span>
                      </label>
                      <input id="d-focal" type="range" min={lens.minF} max={lens.maxF} value={selected.focal} className="w-full"
                        disabled={lens.minF === lens.maxF}
                        aria-label="Focal length" onChange={(e) => updateItem(selected.id, { focal: Number(e.target.value) })} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>{lens.minF}mm</span>
                        <span>{lens.minF === lens.maxF ? "prime — fixed focal" : `zoom range ${lens.minF}–${lens.maxF}mm`}</span>
                        <span>{lens.maxF}mm</span>
                      </div>
                      {showAdvanced && (
                        <p className="mt-1 font-mono text-[11.5px] text-[var(--dim)]">
                          FOV = 2 × arctan(sensor width / (2 × focal)) = 2 × arctan({sensorWidthMm(selected).toFixed(1)} / (2 × {selected.focal})) = {fovDeg(selected).toFixed(1)}°
                        </p>
                      )}
                      <label htmlFor="d-cam-height" className="mt-3 block font-medium">
                        Camera height — {selected.height.toFixed(1)} ft
                        <span className="font-normal text-[var(--dim)]">
                          {" "}({selected.height < 3.2 ? "low angle" : selected.height > 12 ? "top-down / aerial"
                            : selected.height > 7 ? "high angle" : "eye-level"} — preview tilts to frame the subject)
                        </span>
                      </label>
                      <input id="d-cam-height" type="range" min={1} max={20} step={0.5}
                        value={selected.height} className="w-full"
                        aria-label="Camera height in feet"
                        onChange={(e) => updateItem(selected.id, { height: Number(e.target.value) })} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>1 ft · low</span><span>5 ft · eye</span>
                        <span>9 ft · high</span><span>16 ft+ · top-down</span>
                      </div>
                      <p className="mt-1 text-[var(--dim)]">
                        {cast.filter((c) => inFrame(selected, c)).length
                          ? `${shotSize(selected, cast.filter((c) => inFrame(selected, c))[0]!)} on ${cast.filter((c) => inFrame(selected, c)).map((c) => c.label).join(", ")}`
                          : "No cast in frame at this lens."}
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        <label>Aperture
                          <select aria-label="Aperture" className="mt-0.5 w-full" value={selected.aperture}
                            onChange={(e) => updateItem(selected.id, { aperture: Number(e.target.value) })}>
                            {apertureOptions.map((a) => <option key={a} value={a}>f/{a}</option>)}
                          </select></label>
                        <label>ISO
                          <select aria-label="ISO" className="mt-0.5 w-full" value={selected.iso}
                            onChange={(e) => updateItem(selected.id, { iso: Number(e.target.value) })}>
                            {isoOptions.map((a) => <option key={a} value={a}>{a}</option>)}
                          </select></label>
                        <label>Shutter
                          <select aria-label="Shutter speed" className="mt-0.5 w-full" value={selected.shutter}
                            onChange={(e) => updateItem(selected.id, { shutter: Number(e.target.value) })}>
                            {[25, 50, 100, 200, 500, 1000].map((a) => <option key={a} value={a}>1/{a}</option>)}
                          </select></label>
                      </div>
                      <p className="mt-2 text-[12px] text-[var(--dim)]">
                        Exposure {exposureStops(selected) > 0 ? "+" : ""}{exposureStops(selected)} stops
                        {Math.abs(exposureStops(selected)) <= 1 ? " — balanced" : exposureStops(selected) > 0 ? " — overexposed, stop down / add ND" : " — underexposed, open up / add light"}
                        {subject && <> · ≈{Math.round(activeLights.reduce((a, l) => a + lightLux(l, subject), 0)).toLocaleString("en-IN")} lux on {subject.label} from {activeLights.length} light(s){anySolo ? " (solo)" : ""}</>}
                      </p>
                      {subject && (() => {
                        const focusM = Math.max(0.3, ftToM(dist(selected, subject)));
                        const f = selected.focal, N = selected.aperture, coc = 0.03 / camCrop(selected);
                        const H = (f * f) / (N * coc) / 1000 + f / 1000;
                        const near = focusM * (H - f / 1000) / (H + focusM - 2 * f / 1000);
                        const far = focusM >= H ? Infinity : focusM * (H - f / 1000) / (H - focusM);
                        return <p className="mt-1 font-mono text-[11.5px] text-[var(--dim)]">
                          Focus {focusM.toFixed(1)} m · depth of field ≈ {near.toFixed(1)} m – {far === Infinity ? "∞" : `${far.toFixed(1)} m`} at f/{N}
                        </p>;
                      })()}
                      <button type="button" className={`${btnActive} mt-2`}
                        onClick={() => {
                          setDoc((d) => ({ ...d, shots: [...d.shots, { id: nid(), cameraId: selected.id, name: `${d.shots.length + 1}. ${selected.label}`, notes: "", status: "planned" }] }));
                          setRightTab("shots"); flash("Shot added to the shot list.");
                        }}>Add to Shot List</button>
                    </div>
                    );
                  })()}
                  {selected.kind === "light" && (() => {
                    const def = lightById(selected.gearId);
                    const luxHere = subject ? lightLux(selected, subject) : 0;
                    const totalLux = subject ? activeLights.reduce((a, l) => a + lightLux(l, subject), 0) : 0;
                    const stopsFromFull = selected.intensity > 0 ? Math.log2(selected.intensity / 100) : -Infinity;
                    const gel = gelById(selected.gel);
                    const mode = selected.lightMode ?? "continuous";
                    const flashStops = selected.flashStops ?? 2;
                    const effK = effTempK(selected);
                    const mutedBySolo = anySolo && !selected.solo;
                    const role = inferRole(selected);
                    const powerStops = mode === "flash" ? -flashStops
                      : selected.intensity > 0 ? Math.log2(selected.intensity / 100) : -8;
                    /* Polar position around the actor: Direction 0° is the
                       camera side, ±90° is side light, 180° is backlight. */
                    const dirDeg = subject
                      ? Math.round(Math.atan2(selected.x - subject.x, selected.y - subject.y) / D2R) : 0;
                    const floorDistFt = subject ? dist(selected, subject) : 0;
                    const dzFt = selected.height - (subject ? Math.min(subject.height, 5.7) * 0.92 : 5);
                    const toFaceM = ftToM(Math.hypot(floorDistFt, dzFt));
                    const setLightPolar = (dir: number, distFt: number) => {
                      if (!subject) return;
                      const a = dir * D2R;
                      const nx = subject.x + Math.sin(a) * distFt;
                      const ny = subject.y + Math.cos(a) * distFt;
                      updateItem(selected.id, { x: nx, y: ny,
                        rot: Math.round(bearing(nx, ny, subject.x, subject.y)) });
                    };
                    return (
                    <div className="mt-3.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12.5px] font-medium">
                      <div className={`${panelTitle} mb-2`}>Light — real model</div>
                      <GearDropdown ariaLabel="Light model"
                        triggerLabel={def.name}
                        triggerSecondary={`${def.watts}W · ${def.lux1m.toLocaleString("en-IN")} lux @1m bare · CRI ${def.cri} / TLCI ${def.tlci}`}
                        groups={lightGroups()} selectedId={def.id}
                        onSelect={(id) => attachLightModel(selected, id)}
                        searchLabel="Search lights" searchPlaceholder="Search lights — Aputure, Godox, bi-colour…"
                        emptyText="No light matches — try a brand."
                        footer={`${LIGHTS.length} fixtures with published lux. ${GEAR_SOURCE_NOTE}`}
                        disabled={!canEdit} />
                      <p className="mt-1.5 leading-snug text-[var(--dim)]">{def.note}</p>
                      <label className="mt-3 block">Modifier
                        <select aria-label="Light modifier" className="mt-0.5 w-full" value={selected.modifier ?? "bare"}
                          onChange={(e) => updateItem(selected.id, { modifier: e.target.value })}>
                          {[...def.modifiers, ...["beauty", "stripbox", "octabox", "umbrella", "snoot", "flag", "negative", "diffusion", "bounce"].filter((m) => !def.modifiers.includes(m))].map((m) => <option key={m} value={m}>{MODIFIERS[m]!.label} — {MODIFIERS[m]!.note}</option>)}
                        </select></label>
                      <div className="mt-3 grid grid-cols-[110px_1fr] items-end gap-2">
                        <label className="block">Role
                          <select aria-label="Light role" className="mt-0.5 w-full" value={role}
                            onChange={(e) => updateItem(selected.id, { role: e.target.value })}>
                            {LIGHT_ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select></label>
                        <label className="block">Motivation
                          <input aria-label="Light motivation note" className="mt-0.5 w-full"
                            placeholder={MOTIVATION_DEFAULT[role]}
                            value={selected.motivation ?? ""}
                            onChange={(e) => updateItem(selected.id, { motivation: e.target.value })} /></label>
                      </div>
                      <p className="mt-1 text-[11.5px] font-normal leading-snug text-[var(--dim)]">
                        Why this source exists in {envById(scene.environment).label.toLowerCase()} —
                        {" "}{envById(scene.environment).motivated}
                      </p>
                      <div className={`${panelTitle} mt-4 !text-[var(--dim)]`}>Lighting Lab · setup {activeSlot}</div>
                      <div className="mt-1.5 flex rounded-[3px] bg-[var(--surface2)] p-1" role="group" aria-label="Light mode">
                        {([["continuous", "Continuous"], ["flash", "Flash"]] as const).map(([v, l]) => (
                          <button key={v} type="button" aria-pressed={mode === v} disabled={!canEdit}
                            aria-label={`${l} mode for ${selected.label}`}
                            className={`flex-1 rounded-[3px] px-2 py-1.5 text-[12.5px] font-bold disabled:opacity-45 ${mode === v
                              ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                            onClick={() => updateItem(selected.id, v === "flash"
                              ? { lightMode: "flash", flashStops: selected.intensity > 0
                                  ? Math.min(8, Math.round(-Math.log2(selected.intensity / 100) * 3) / 3) : 8 }
                              : { lightMode: "continuous",
                                  intensity: Math.round(100 * Math.pow(2, -flashStops)) })}>{l}</button>
                        ))}
                      </div>
                      <div className="mt-2 flex gap-2">
                        <button type="button" aria-pressed={!!selected.solo} disabled={!canEdit}
                          aria-label={`Solo ${selected.label}`}
                          className={`flex-1 rounded-[3px] px-3 py-1.5 text-[12.5px] font-bold ring-1 disabled:opacity-45 ${selected.solo
                            ? "bg-[#96450a] text-[#fff7e8] ring-transparent"
                            : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                          onClick={() => updateItem(selected.id, { solo: !selected.solo })}>
                          {selected.solo ? "Solo on" : "Solo"}</button>
                        <button type="button" aria-pressed={!!selected.lightOff} disabled={!canEdit}
                          aria-label={selected.lightOff ? `Turn on ${selected.label}` : `Turn off ${selected.label}`}
                          className={`flex-1 rounded-[3px] px-3 py-1.5 text-[12.5px] font-bold ring-1 disabled:opacity-45 ${selected.lightOff
                            ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
                            : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                          onClick={() => updateItem(selected.id, { lightOff: !selected.lightOff })}>
                          {selected.lightOff ? "Off — tap to turn on" : "Turn off"}</button>
                      </div>
                      {(selected.lightOff || mutedBySolo) && (
                        <p className="mt-1.5 text-[12px] font-semibold text-[var(--accent)]">
                          {selected.lightOff ? "This light is off — it adds no lux until turned on."
                            : "Muted by solo — another light is soloed, so this one is not contributing."}
                        </p>)}
                      <label htmlFor="d-power-stops" className="mt-3 block">
                        Power — {powerStops.toFixed(1)} stops
                        <span className="font-normal text-[var(--dim)]"> · {flashLabel(-powerStops)} of full · {mode}</span>
                      </label>
                      <input id="d-power-stops" type="range" min={-8} max={0} step={1 / 3}
                        value={Math.max(-8, powerStops)} className="w-full"
                        aria-label="Light power in stops"
                        onChange={(e) => {
                          const st = -Number(e.target.value);
                          updateItem(selected.id, mode === "flash"
                            ? { flashStops: st, intensity: Math.round(100 * Math.pow(2, -st)) }
                            : { intensity: Math.round(100 * Math.pow(2, -st)) });
                        }} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>−8 · 1/256</span><span>−4 · 1/16</span><span>−1 · half</span><span>0 · full</span>
                      </div>
                      {mode === "continuous" ? (<>
                      <label htmlFor="d-int" className="mt-3 block">Intensity (dimmer) — {selected.intensity}%
                        <span className="font-normal text-[var(--dim)]"> ({selected.intensity === 0 ? "off" : `${stopsFromFull.toFixed(1)} stops from full`})</span></label>
                      <input id="d-int" type="range" min={0} max={100} value={selected.intensity} className="w-full"
                        aria-label="Light intensity" onChange={(e) => updateItem(selected.id, { intensity: Number(e.target.value) })} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>0% off</span><span>50% = −1 stop</span><span>100% full</span>
                      </div>
                      </>) : (<>
                      <label htmlFor="d-flash" className="mt-3 block">Flash power — {flashLabel(flashStops)}
                        <span className="font-normal text-[var(--dim)]"> ({flashStops.toFixed(1)} stops below full · ⅓-stop steps)</span></label>
                      <input id="d-flash" type="range" min={0} max={8} step={1 / 3} value={flashStops} className="w-full"
                        aria-label="Flash power in stops" onChange={(e) => {
                          const st = Number(e.target.value);
                          updateItem(selected.id, { flashStops: st,
                            intensity: Math.round(100 * Math.pow(2, -st)) });
                        }} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>1/1 full</span><span>1/8</span><span>1/64</span><span>1/256</span>
                      </div>
                      <p className="mt-1 text-[12px] font-normal leading-snug text-[var(--dim)]">
                        Flash fraction drives the same lux / stops / exposure estimate as the dimmer
                        (fraction of full output). On a real shoot, flash exposure is set by aperture,
                        ISO and distance — shutter only needs to stay at or below sync speed.
                      </p>
                      </>)}
                      <label htmlFor="d-temp" className="mt-3 block">Colour temperature — {selected.tempK}K
                        <span className="font-normal text-[var(--dim)]">
                          {def.cctMin === def.cctMax ? ` (fixed on the ${def.name})` : ` (range ${def.cctMin}–${def.cctMax}K)`}
                          {selected.tempK < 4000 ? " · warm tungsten" : selected.tempK > 6000 ? " · cool daylight" : " · daylight"}
                          {gel && gel.mired !== 0 ? ` · ${gel.short} gel → ≈${effK.toLocaleString("en-IN")}K effective` : ""}
                        </span></label>
                      <input id="d-temp" type="range" min={def.cctMin} max={def.cctMax} step={100}
                        value={Math.min(def.cctMax, Math.max(def.cctMin, selected.tempK))} className="w-full"
                        disabled={def.cctMin === def.cctMax}
                        aria-label="Colour temperature in kelvin" onChange={(e) => updateItem(selected.id, { tempK: Number(e.target.value) })} />
                      <div className="mt-3 font-medium">Colour gel
                        <span className="font-normal text-[var(--dim)]">
                          {gel ? ` — ${gel.label} · transmits ≈${Math.round(gel.transmission * 100)}% (−${(-Math.log2(gel.transmission)).toFixed(1)} stops, estimate)`
                            : " — none fitted"}
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-7" role="group" aria-label="Colour gel">
                        <button type="button" aria-pressed={!gel} disabled={!canEdit}
                          aria-label="No gel" title="No gel fitted"
                          className="flex flex-col items-center gap-1 rounded-[3px] px-1 py-1.5 disabled:opacity-45"
                          onClick={() => updateItem(selected.id, { gel: undefined })}>
                          <span aria-hidden className={`grid h-8 w-8 place-items-center rounded-full bg-[var(--surface2)] text-[13px] font-bold text-[var(--dim)] ring-2 ring-offset-1 ${!gel ? "ring-[#96450a]" : "ring-black/15"}`}>∅</span>
                          <span className="text-[10.5px] font-bold leading-none">None</span>
                        </button>
                        {GELS.map((g) => (
                          <button key={g.id} type="button" aria-pressed={gel?.id === g.id} disabled={!canEdit}
                            aria-label={`Gel ${g.label}`} title={g.label}
                            className="flex flex-col items-center gap-1 rounded-[3px] px-1 py-1.5 disabled:opacity-45"
                            onClick={() => updateItem(selected.id, { gel: g.id })}>
                            <span aria-hidden className={`h-8 w-8 rounded-full ring-2 ring-offset-1 ${gel?.id === g.id ? "ring-[#96450a]" : "ring-black/15"}`}
                              style={{ background: g.color }} />
                            <span className="text-[10.5px] font-bold leading-none">{g.short}</span>
                          </button>
                        ))}
                      </div>
                      <label htmlFor="d-angle" className="mt-2 block">Aim angle — {selected.rot}°
                        <span className="font-normal text-[var(--dim)]"> · beam {lightBeamDeg(selected)}°</span></label>
                      <input id="d-angle" type="range" min={0} max={359} step={5} value={selected.rot} className="w-full"
                        aria-label="Light angle in degrees" onChange={(e) => updateItem(selected.id, { rot: Number(e.target.value) })} />
                      <div className={`${panelTitle} mt-4 !text-[var(--dim)]`}>Position{subject ? ` · around ${subject.label}` : ""}</div>
                      {subject ? (<>
                      <label htmlFor="d-direction" className="mt-2 block">
                        Direction — {dirDeg}°
                        <span className="font-normal text-[var(--dim)]">
                          {" "}({Math.abs(dirDeg) < 25 ? "front / camera side" : Math.abs(dirDeg) > 155 ? "backlight"
                            : Math.abs(dirDeg) > 65 && Math.abs(dirDeg) < 115 ? "side light" : dirDeg < 0 ? "front-left" : "front-right"})
                        </span>
                      </label>
                      <input id="d-direction" type="range" min={-180} max={180} step={1} value={dirDeg} className="w-full"
                        aria-label="Light direction around the actor in degrees"
                        onChange={(e) => setLightPolar(Number(e.target.value), floorDistFt)} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>−180 back</span><span>−90 side</span><span>0 front</span><span>90 side</span><span>180 back</span>
                      </div>
                      <label htmlFor="d-floor-dist" className="mt-2 block">
                        Floor distance — {ftToM(floorDistFt).toFixed(2)} m
                      </label>
                      <input id="d-floor-dist" type="range" min={0.5} max={8} step={0.05}
                        value={Math.min(8, Math.max(0.5, ftToM(floorDistFt)))} className="w-full"
                        aria-label="Light floor distance from the actor in metres"
                        onChange={(e) => setLightPolar(dirDeg, mToFt(Number(e.target.value)))} />
                      </>) : (
                        <p className="mt-1.5 text-[12px] font-normal text-[var(--dim)]">
                          Add an actor to unlock direction / distance position sliders.
                        </p>
                      )}
                      <label htmlFor="d-light-height" className="mt-2 block">
                        Height — {ftToM(selected.height).toFixed(2)} m
                        <span className="font-normal text-[var(--dim)]"> ({selected.height.toFixed(1)} ft stand)</span>
                      </label>
                      <input id="d-light-height" type="range" min={1} max={14} step={0.5} value={selected.height} className="w-full"
                        aria-label="Light height in feet" onChange={(e) => updateItem(selected.id, { height: Number(e.target.value) })} />
                      {subject && (<>
                      <label htmlFor="d-to-face" className="mt-2 block">
                        To the face — {toFaceM.toFixed(2)} m
                        <span className="font-normal text-[var(--dim)]"> (3D distance, height included)</span>
                      </label>
                      <input id="d-to-face" type="range" min={0.5} max={9} step={0.05}
                        value={Math.min(9, Math.max(0.5, toFaceM))} className="w-full"
                        aria-label="Light distance to the actor face in metres"
                        onChange={(e) => {
                          const targetFt = mToFt(Number(e.target.value));
                          const floorFt = Math.sqrt(Math.max(0.81, targetFt * targetFt - dzFt * dzFt));
                          setLightPolar(dirDeg, floorFt);
                        }} />
                      <p className="mt-1 text-[11.5px] font-normal leading-snug text-[var(--dim)]">
                        Position sliders keep the light aimed at the face.
                        Exact coordinates live under Advanced below.
                      </p>
                      </>)}
                      <div className="mt-3 border-t border-[var(--border)] pt-2.5 leading-snug">
                        {subject ? <>
                          <p><strong>{Math.round(luxHere).toLocaleString("en-IN")} lux</strong> on {subject.label} from this light
                            <span className="text-[var(--dim)]"> · {ftToM(dist(selected, subject)).toFixed(1)} m away · {Math.round(lightLux1m(selected) * lightPower01(selected)).toLocaleString("en-IN")} lux @1m at {lightPowerLabel(selected)}{gel ? ` through ${gel.short}` : ""}</span></p>
                          <p className="mt-1 text-[var(--dim)]">All lights together: {Math.round(totalLux).toLocaleString("en-IN")} lux on subject
                            {cameras[0] && <> · {cameras[0].label} exposure {exposureStops(cameras[0]) > 0 ? "+" : ""}{exposureStops(cameras[0])} stops at f/{cameras[0].aperture} ISO {cameras[0].iso} 1/{cameras[0].shutter}</>}</p>
                          <p className="mt-1 font-mono text-[11.5px] text-[var(--dim)]">lux = {lightLux1m(selected).toLocaleString("en-IN")} @1m × {mode === "flash" ? flashLabel(flashStops) : `${selected.intensity}%`}{gel ? ` × ${Math.round(gel.transmission * 100)}% gel` : ""} × beam factor ÷ distance(m)²</p>
                        </> : <p className="text-[var(--dim)]">Add a subject (cast) to see lux at the subject.</p>}
                        <p className="mt-1.5 text-[var(--dim)]">{def.watts}W · CRI {def.cri} · TLCI {def.tlci} · buy {fmtINR(selected.price)} · rent {fmtINR(selected.rentPrice)}/day (editable in Equipment)</p>
                      </div>
                    </div>
                    );
                  })()}
                  {selected.kind === "mic" && (() => {
                    const def = micById(selected.gearId);
                    const pick = micPickup(selected, cast, acoustics.rt60);
                    const gain = selected.gain ?? def.recGain;
                    const meterPct = Math.max(0, Math.min(100, (pick.levelDbfs + 60) / 60 * 100));
                    return (
                    <div className="mt-3.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12.5px] font-medium">
                      <div className={`${panelTitle} mb-2`}>Microphone — real model</div>
                      <GearDropdown ariaLabel="Microphone model"
                        triggerLabel={def.name}
                        triggerSecondary={`${patternLabel(selected.pattern)} · ${def.freq} · ${def.connector}`}
                        groups={micGroups()} selectedId={def.id}
                        onSelect={(id) => attachMicModel(selected, id)}
                        searchLabel="Search microphones" searchPlaceholder="Search mics — Shure, Rode, wireless, boom…"
                        emptyText="No microphone matches — try a brand."
                        footer={`${MICS.length} mics with published specs. ${GEAR_SOURCE_NOTE}`}
                        disabled={!canEdit} />
                      <p className="mt-1.5 leading-snug text-[var(--dim)]">{def.note}</p>
                      {def.switchable ? (
                        <label className="mt-3 block">Pickup pattern (switchable on this mic)
                          <select aria-label="Mic pickup pattern" className="mt-0.5 w-full" value={selected.pattern}
                            onChange={(e) => updateItem(selected.id, { pattern: e.target.value })}>
                            <option value="cardioid">Cardioid — front only, rejects room</option>
                            <option value="omni">Omnidirectional — all directions</option>
                            <option value="figure-8">Figure-8 — front + back, null at sides</option>
                          </select></label>
                      ) : (
                        <p className="mt-3">Pickup pattern: <strong>{patternLabel(def.pattern)}</strong>
                          <span className="text-[var(--dim)]"> (fixed on the {def.name} — change model to change pattern)</span></p>
                      )}
                      <label htmlFor="d-gain" className="mt-3 block">Preamp gain — {gain} dB
                        <span className="font-normal text-[var(--dim)]"> (recommended ≈{def.recGain} dB for this mic)</span></label>
                      <input id="d-gain" type="range" min={0} max={def.maxGain} step={1} value={gain} className="w-full"
                        aria-label="Microphone gain in decibels" onChange={(e) => updateItem(selected.id, { gain: Number(e.target.value) })} />
                      <div className="flex justify-between font-mono text-[11px] text-[var(--dim)]">
                        <span>0 dB</span><span>rec. {def.recGain} dB</span><span>{def.maxGain} dB</span>
                      </div>
                      <label className="mt-2.5 flex items-center gap-2">
                        <input type="checkbox" aria-label="Low cut filter" checked={!!selected.lowCut}
                          onChange={(e) => updateItem(selected.id, { lowCut: e.target.checked })} />
                        Low-cut / high-pass filter <span className="font-normal text-[var(--dim)]">(cuts rumble &amp; room boom)</span>
                      </label>
                      <label htmlFor="d-mic-angle" className="mt-2 block">Aim angle — {selected.rot}°
                        <span className="font-normal text-[var(--dim)]"> · off-axis {Math.round(pick.offAxis)}° ({pick.attenDb.toFixed(0)} dB)</span></label>
                      <input id="d-mic-angle" type="range" min={0} max={359} step={5} value={selected.rot} className="w-full"
                        aria-label="Microphone aim angle in degrees" onChange={(e) => updateItem(selected.id, { rot: Number(e.target.value) })} />
                      <div className="mt-3 border-t border-[var(--border)] pt-2.5">
                        <div className="flex items-baseline justify-between">
                          <span>Record level</span>
                          <span className="font-mono text-[13px]" style={{ color: pick.levelDbfs > -3 ? "#b3352b" : pick.levelDbfs < -32 ? "#b45309" : "#047857" }}>
                            {pick.levelDbfs.toFixed(0)} dBFS{pick.levelDbfs > -3 ? " · CLIP" : ""}
                          </span>
                        </div>
                        <div className="mt-1 h-3 overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface2)]" role="meter" aria-label="Microphone record level" aria-valuenow={Math.round(pick.levelDbfs)} aria-valuemin={-60} aria-valuemax={0}>
                          <div className="h-full transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out" style={{ width: `${meterPct}%`, background: pick.levelDbfs > -3 ? "#b3352b" : pick.levelDbfs > -12 ? "#d97706" : "#2e7d4f" }} />
                        </div>
                        <div className="flex justify-between font-mono text-[10.5px] text-[var(--dim)]"><span>−60</span><span>−18 target</span><span>0 clip</span></div>
                        <p className="mt-2 leading-snug">
                          {pick.speaker
                            ? <>{pick.distM.toFixed(2)} m from {pick.speaker.label} · voice ≈{pick.splAtMic.toFixed(0)} dB SPL at capsule · voice {pick.directToRoomDb.toFixed(0)} dB above room (RT60 {acoustics.rt60.toFixed(2)}s) · pickup quality <strong>{pick.quality}/100</strong></>
                            : "Add a speaker (cast) to simulate pickup."}
                        </p>
                        <p className="mt-1 leading-snug text-[var(--dim)]">{pick.verdict}</p>
                        <p className="mt-1.5 leading-snug text-[var(--dim)]">
                          {def.type} · sensitivity {def.sensLabel} · max SPL {def.maxSpl} · {def.noise} · {def.connector}
                          <br />Buy {fmtINR(selected.price)} · rent {fmtINR(selected.rentPrice)}/day (editable in Equipment)
                        </p>
                      </div>
                    </div>
                    );
                  })()}
                  {selected.kind === "cast" && selected.label !== "Dog" && !selected.label.includes("Crowd") && (() => {
                    const look = personLook(selected);
                    const swatches = (label: string, colors: string[], value: string,
                      apply: (c: string) => void) => (
                      <div className="mt-2.5">
                        <div className="font-medium">{label}</div>
                        <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label={label}>
                          {colors.map((c) => (
                            <button key={c} type="button" aria-label={`${label} ${c}`}
                              aria-pressed={value === c} title={c}
                              className={`h-7 w-7 !min-h-7 rounded-[3px] ring-2 ring-offset-1 transition-transform hover:scale-110 ${value === c ? "ring-[var(--accent)]" : "ring-black/10"}`}
                              style={{ background: c }} onClick={() => apply(c)} />
                          ))}
                        </div>
                      </div>
                    );
                    return (
                    <div className="mt-3.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12.5px]">
                      <div className={panelTitle}>Model look</div>
                      <p className="mt-1 leading-snug text-[var(--dim)]">
                        Face, hair and wardrobe for {selected.label} — check it in the Frame preview, close-up included.
                      </p>
                      <div className="mt-3 font-medium">Pose</div>
                      <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Model pose">
                        {POSES.map(([v, l, hint]) => (
                          <button key={v} type="button" aria-pressed={(selected.pose ?? "auto") === v}
                            disabled={!canEdit} aria-label={`Pose ${l}`} title={hint}
                            className={`rounded-[3px] px-2.5 py-1.5 text-[12.5px] font-bold ring-1 disabled:opacity-45 ${(selected.pose ?? "auto") === v
                              ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
                              : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                            onClick={() => updateItem(selected.id, { pose: v })}>{l}</button>
                        ))}
                      </div>
                      <p className="mt-1 text-[12px] leading-snug text-[var(--dim)]">
                        {POSES.find(([v]) => v === (selected.pose ?? "auto"))?.[2]}.
                        Pose shows in the Frame, floor plan and 3D orbit; look and seating stay as set.
                      </p>
                      {swatches("Skin tone", SKIN_TONES, look.skin,
                        (c) => updateItem(selected.id, { skinTone: c }))}
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <label className="font-medium">Hair style
                          <select aria-label="Hair style" className="mt-0.5 w-full" value={look.hairStyle}
                            onChange={(e) => updateItem(selected.id, { hairStyle: e.target.value })}>
                            {HAIR_STYLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select></label>
                        <label className="font-medium">Outfit style
                          <select aria-label="Outfit style" className="mt-0.5 w-full" value={look.outfitStyle}
                            onChange={(e) => updateItem(selected.id, { outfitStyle: e.target.value })}>
                            {OUTFIT_STYLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select></label>
                      </div>
                      {swatches("Hair colour", HAIR_COLORS, look.hair,
                        (c) => updateItem(selected.id, { hairColor: c }))}
                      {swatches("Outfit colour", OUTFIT_COLORS, look.outfit,
                        (c) => updateItem(selected.id, { outfitColor: c }))}
                      <div className="mt-3 font-medium">Expression</div>
                      <div className="mt-1 flex rounded-[3px] bg-[var(--surface2)] p-1" role="group" aria-label="Expression">
                        {EXPRESSIONS.map(([v, l]) => (
                          <button key={v} type="button" aria-pressed={look.expression === v}
                            className={`flex-1 rounded-[3px] px-2 py-1.5 text-[12.5px] font-bold ${look.expression === v
                              ? "bg-gradient-to-r from-[#2c1a33] to-[#571f3d] text-[#ffd98a] shadow-[0_4px_12px_rgba(60,24,60,0.35)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                            onClick={() => updateItem(selected.id, { expression: v })}>{l}</button>
                        ))}
                      </div>
                      <label className="mt-3 flex cursor-pointer items-center gap-2 font-medium">
                        <input type="checkbox" checked={look.beard}
                          aria-label="Beard"
                          onChange={(e) => updateItem(selected.id, { beard: e.target.checked })} />
                        Beard
                      </label>
                    </div>
                    );
                  })()}
                  <div className="mt-5 flex flex-wrap items-center gap-1 border-t border-[var(--border)] pt-3">
                    <button type="button" className={btn} onClick={() => setKey(selected)}>Set key @ {time.toFixed(1)}s</button>
                    <button type="button" className={btn} onClick={() => duplicateItem(selected)}>Duplicate</button>
                    <button type="button" className={`${btn} hover:!text-red-600`} onClick={() => deleteItem(selected.id)}>Delete</button>
                    <button type="button" aria-expanded={showAdvanced} aria-label="Toggle advanced settings"
                      className={`${btn} ml-auto`} onClick={() => setShowAdvanced(!showAdvanced)}>
                      Advanced {showAdvanced ? "▾" : "▸"}</button>
                  </div>
                  {(keys[selected.id]?.length ?? 0) > 0 && (
                    <p className="mt-2 text-[12px] text-[var(--dim)]">
                      {keys[selected.id]!.length} keyframe(s): {keys[selected.id]!.map((k) => `${k.t.toFixed(1)}s`).join(", ")}
                      <button type="button" className={`${btn} ml-1`}
                        onClick={() => setDoc((d) => ({ ...d, keys: { ...d.keys, [selected.id]: [] } }))}>Clear keys</button>
                    </p>
                  )}
                </div>
              ) : (
                <div>
                  <h2 className="font-display mb-3 text-[21px] tracking-[0.03em]">Scene</h2>
                  <div className="space-y-3 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12.5px] font-medium">
                    <label className="block">Scene
                      <input {...FIELDS.saveScene.name} aria-label="Scene name in details" className="mt-0.5 w-full" value={scene.name}
                        onChange={(e) => updateScene({ name: e.target.value })} /></label>
                    <div>
                      <div className={panelTitle}>Room · metres</div>
                      <div className="mt-1 grid grid-cols-3 gap-2">
                        <label>Length m<input aria-label="Room length in metres, 2 to 30" type="number" min={2} max={30} step={0.1} className="mt-0.5 w-full"
                          value={+ftToM(scene.roomL).toFixed(1)} onChange={(e) => updateScene({ roomL: mToFt(Math.min(30, Math.max(2, Number(e.target.value) || 2))) })} /></label>
                        <label>Width m<input aria-label="Room width in metres, 2 to 30" type="number" min={2} max={30} step={0.1} className="mt-0.5 w-full"
                          value={+ftToM(scene.roomW).toFixed(1)} onChange={(e) => updateScene({ roomW: mToFt(Math.min(30, Math.max(2, Number(e.target.value) || 2))) })} /></label>
                        <label>Height m<input aria-label="Room height in metres, 2 to 6" type="number" min={2} max={6} step={0.1} className="mt-0.5 w-full"
                          value={+ftToM(scene.roomH).toFixed(1)} onChange={(e) => updateScene({ roomH: mToFt(Math.min(6, Math.max(2, Number(e.target.value) || 2))) })} /></label>
                      </div>
                      <p className="mt-1.5 text-[11.5px] text-[var(--dim)]">Length &amp; width 2–30 m, height 2–6 m — objects stay inside the room.</p>
                    </div>
                    {showAdvanced && (
                    <label className="block">Length (seconds)
                      <input aria-label="Scene length in seconds" type="number" min={2} max={120} className="mt-0.5 w-full"
                        value={scene.length} onChange={(e) => updateScene({ length: Math.max(2, Number(e.target.value)) })} /></label>
                    )}
                    <label className="block">Time of day
                      <select aria-label="Time of day quick" className="mt-0.5 w-full" value={scene.timeOfDay}
                        onChange={(e) => updateScene({ timeOfDay: e.target.value })}>
                        {["Day", "Golden Hour", "Dusk", "Night"].map((t) => <option key={t}>{t}</option>)}
                      </select></label>
                    {showAdvanced && (<>
                    <div>
                      <div className={panelTitle}>180° line</div>
                      <label className="mt-1 flex items-center gap-2">
                        <input type="checkbox" checked={scene.showAxis} onChange={(e) => updateScene({ showAxis: e.target.checked })} />
                        Show axis between first two cast members
                      </label>
                      <p className="mt-1 text-[var(--dim)]">{cast.length >= 2
                        ? `Between ${cast[0]!.label} and ${cast[1]!.label} (auto). Keep cameras on one side.`
                        : "Add two cast members to draw the axis automatically."}</p>
                    </div>
                    <div>
                      <div className={panelTitle}>Outside the set</div>
                      <label className="mt-1.5 block">Time of Day
                        <select aria-label="Time of day" className="mt-0.5 w-full" value={scene.timeOfDay}
                          onChange={(e) => updateScene({ timeOfDay: e.target.value })}>
                          {["Day", "Golden Hour", "Dusk", "Night"].map((t) => <option key={t}>{t}</option>)}
                        </select></label>
                      <label className="mt-1.5 flex items-center gap-2">
                        <input type="checkbox" checked={scene.houseLights} onChange={(e) => updateScene({ houseLights: e.target.checked })} />
                        House Lights <span className="text-[var(--dim)]">(even light inside)</span>
                      </label>
                      {([["Sun Direction", "sunDir", 0, 360, "°"], ["Sun Height", "sunHeight", 0, 90, "°"], ["Sun Intensity", "sunIntensity", 0, 100, "%"]] as const).map(([label, key, min, max, unit]) => (
                        <div key={key} className="mt-1.5 flex items-center gap-2">
                          <label htmlFor={`sun-${key}`} className="w-24 text-[var(--dim)]">{label}</label>
                          <input id={`sun-${key}`} type="range" min={min} max={max} value={scene[key]} className="flex-1"
                            aria-label={label} onChange={(e) => updateScene({ [key]: Number(e.target.value) })} />
                          <span className="w-10 text-right font-mono">{scene[key]}{unit}</span>
                        </div>
                      ))}
                    </div>
                    <div>
                      <div className={panelTitle}>Set finishes</div>
                      <label className="mt-1.5 block">Default Floor
                        <select aria-label="Default floor" className="mt-0.5 w-full" value={scene.floor}
                          onChange={(e) => updateScene({ floor: e.target.value })}>
                          {["Wood Planks", "Concrete", "Asphalt / Street", "Grass", "Forest Floor", "Sand", "Stage Boards", "Tile"].map((f) => <option key={f}>{f}</option>)}
                        </select></label>
                      <label className="mt-1.5 flex items-center justify-between">Wall Colour
                        <input aria-label="Wall colour" type="color" value={scene.wallColor}
                          className="h-8 w-20 cursor-pointer rounded bg-transparent"
                          onChange={(e) => updateScene({ wallColor: e.target.value })} /></label>
                      <label className="mt-1.5 flex items-center gap-2">
                        <input type="checkbox" checked={scene.ceiling} onChange={(e) => updateScene({ ceiling: e.target.checked })} />
                        Show Ceiling in Viewfinder
                      </label>
                    </div>
                    </>)}
                    <p className="pt-1 text-[12px] leading-snug text-[var(--dim)]">
                      Select anything on the plan to edit it here.
                    </p>
                    <div className="border-t border-[var(--border)] pt-2">
                      <button type="button" aria-expanded={showAdvanced} aria-label="Toggle advanced settings"
                        className={btn} onClick={() => setShowAdvanced(!showAdvanced)}>
                        Advanced {showAdvanced ? "▾" : "▸"}</button>
                    </div>
                  </div>
                </div>
              ))}

              {rightTab === "studio" && (
                <div className="space-y-3.5 text-[13px]">
                  <section className="relative overflow-hidden rounded-[3px] border border-[#453a26] bg-[#171310] p-3.5 text-[#fff7e8]">
                    <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#f5b95e]">Next Level · Future Scope demo</div>
                    <div className="mt-2.5 grid grid-cols-3 gap-2">
                      <StatCounterMemo dark value={lightingScore} label="Lighting" sub="/ 100" />
                      <StatCounterMemo dark value={echoScore} label="Echo" sub="/ 100" />
                      <StatCounterMemo dark value={anglesCovered} label="Angles" sub={`of ${cameras.length} cams`} />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <button type="button" aria-label="Present to class from Studio tab"
                        className="flex items-center gap-1.5 rounded-[3px] px-4 py-2 text-[12.5px] font-bold text-[#fff7e8] bg-[#96450a] hover:bg-[#7e3a08]"
                        onClick={openPresentation}><IconMemo name="present" size={15} /> Present</button>
                      <button type="button" className="rounded-[3px] border border-[#f5b95e]/50 px-4 py-2 text-[12.5px] font-bold text-[#eec27a] hover:bg-[#2e2617]"
                        onClick={() => setModal("wow")}>3D · AI · Moves</button>
                      <button type="button" className="rounded-[3px] border border-[#f5b95e]/50 px-4 py-2 text-[12.5px] font-bold text-[#eec27a] hover:bg-[#2e2617]"
                        onClick={downloadPosterPDF}>Poster PDF</button>
                    </div>
                  </section>
                  <section className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5" aria-label="Cinema — environments, looks and atmosphere">
                    <div className={panelTitle}>Cinema · any location, any light</div>
                    <p className="mt-1 text-[var(--dim)]">
                      Not just a photoshoot studio — block the scene wherever it lives.
                      <span className="font-semibold text-[var(--accent)]"> {curEnv.label}:</span> {curEnv.motivated}
                    </p>
                    <div className="mt-2.5 grid grid-cols-2 gap-1.5" role="group" aria-label="Cinematic environments">
                      {ENVIRONMENTS.map((e) => (
                        <button key={e.id} type="button" disabled={!canEdit} aria-pressed={curEnv.id === e.id}
                          aria-label={`Switch environment to ${e.label}`}
                          className={`overflow-hidden rounded-[10px] text-left ring-1 transition-all disabled:opacity-45 ${curEnv.id === e.id
                            ? "bg-gradient-to-br from-[#2c1a33] to-[#571f3d] text-[#fff7e8] shadow-[0_8px_18px_rgba(60,24,60,0.35)] ring-2 ring-[#ffb340]"
                            : "bg-[var(--surface2)] text-[var(--text)] ring-[var(--border)] hover:ring-[var(--accent-bright)]"}`}
                          onClick={() => applyEnvironment(e)}>
                          <span aria-hidden className="block h-11 overflow-hidden"><EnvArt id={e.id} /></span>
                          <span className="block px-2.5 pb-2 pt-1.5">
                            <span className="block text-[12.5px] font-bold leading-tight">{e.label}</span>
                            <span className={`mt-0.5 block text-[11px] leading-snug ${curEnv.id === e.id ? "text-[#e8dcc2]" : "text-[var(--dim)]"}`}>{e.desc}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="mt-3">
                      <div className="flex items-baseline justify-between">
                        <label htmlFor="tod-hour" className="font-bold">Time of day</label>
                        <span className="font-mono text-[12px] font-semibold">{hourLabel(scene.todHour ?? curEnv.hour)} · {scene.timeOfDay}</span>
                      </div>
                      <input id="tod-hour" type="range" min={0} max={24} step={0.25} disabled={!canEdit}
                        aria-label="Time of day in hours" className="w-full"
                        value={scene.todHour ?? curEnv.hour}
                        onChange={(ev) => {
                          const h = Number(ev.target.value);
                          const tod = todFromHour(h);
                          updateScene({ todHour: h, timeOfDay: tod,
                            sunHeight: Math.round(clampN(Math.sin((h - 6) / 12 * Math.PI) * 62, 2, 68)),
                            sunIntensity: tod === "Night" ? 0 : tod === "Golden Hour" ? 88 : tod === "Dusk" ? 34 : 86 });
                        }} />
                      <div className="flex justify-between font-mono text-[10.5px] text-[var(--dim)]">
                        <span>12 AM</span><span>sunrise</span><span>noon</span><span>golden</span><span>midnight</span>
                      </div>
                    </div>
                    <div className="mt-3 space-y-1.5">
                      {([["fog", "Fog / haze"], ["rain", "Rain"], ["dust", "Dust in the air"]] as const).map(([key, label]) => (
                        <div key={key} className="flex items-center gap-2">
                          <label htmlFor={`atmo-${key}`} className="w-28 shrink-0 font-medium text-[var(--dim)]">{label}</label>
                          <input id={`atmo-${key}`} type="range" min={0} max={100} step={1} disabled={!canEdit}
                            aria-label={`${label} amount`} className="min-w-0 flex-1"
                            value={scene[key] ?? 0}
                            onChange={(ev) => updateScene({ [key]: Number(ev.target.value) })} />
                          <span className="w-10 shrink-0 text-right font-mono text-[12px] font-semibold">{scene[key] ?? 0}%</span>
                        </div>
                      ))}
                    </div>
                    <div className={`${panelTitle} mt-4`}>Cinematic Looks</div>
                    <p className="mt-1 text-[var(--dim)]">One click re-rigs key/fill/rim, gels, atmosphere and grade around {subject ? subject.label : "your actor"}.</p>
                    <div className="mt-2 grid grid-cols-2 gap-1.5" role="group" aria-label="Cinematic looks presets">
                      {CINE_LOOKS.map((look) => (
                        <button key={look.id} type="button" disabled={!canEdit}
                          aria-pressed={scene.lookId === look.id}
                          aria-label={`Apply ${look.name} cinematic look`}
                          className={`rounded-[3px] px-2.5 py-2 text-left ring-1 transition-colors disabled:opacity-45 ${scene.lookId === look.id
                            ? "bg-[#96450a] text-[#fff7e8] ring-transparent"
                            : "bg-[var(--accent-soft)] text-[var(--text)] ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] hover:bg-[#fbe3ba]"}`}
                          onClick={() => applyLook(look)}>
                          <span className="flex items-center gap-1.5 text-[12.5px] font-bold leading-tight">
                            <span aria-hidden className="h-3 w-3 shrink-0 rounded-[2px] ring-1 ring-black/25" style={{ background: look.tint }} />
                            {look.name}</span>
                          <span className={`mt-0.5 block text-[11px] leading-snug ${scene.lookId === look.id ? "text-[#ffe9cf]" : "text-[var(--dim)]"}`}>{look.desc}</span>
                        </button>
                      ))}
                    </div>
                    {scene.lookId && (
                      <button type="button" className={`${btn} mt-2 !px-0`} disabled={!canEdit}
                        aria-label="Clear the cinematic look grade"
                        onClick={() => updateScene({ lookId: "" })}>Clear look grade</button>
                    )}
                    <div className={`${panelTitle} mt-4`}>Camera movement</div>
                    <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Camera movement presets in Studio tab">
                      {([["dolly", "Dolly-in"], ["pan", "Pan"], ["orbit", "Orbit"], ["tracking", "Tracking"],
                        ["handheld", "Handheld"], ["crane", "Crane"], ["walk", "Actor walk"]] as const).map(([kind, label]) => (
                        <button key={kind} type="button" disabled={!canEdit}
                          aria-label={`Apply ${label.toLowerCase()} camera movement and play`}
                          className="rounded-[3px] bg-[var(--accent-soft)] px-3 py-1.5 text-[12.5px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] hover:bg-[#fbe3ba] disabled:opacity-45"
                          onClick={() => applyMovePreset(kind)}>{label}</button>
                      ))}
                    </div>
                    <p className="mt-2 text-[12px] leading-snug text-[var(--dim)]">
                      Actor T-marks and the 180° line are drawn on the plan — keep cameras on one
                      side of the axis. Environments &amp; Looks are a Next Level extension;
                      Chapter 1 FR-01–FR-05 are unchanged.
                    </p>
                  </section>
                  <section className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                    <div className={panelTitle}>AI Lighting Assistant · Future Scope demo</div>
                    <p className="mt-1 text-[var(--dim)]">One click suggests and animates the best lighting for the job, using the Chapter 1 inverse-square estimate.</p>
                    <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="AI lighting goal">
                      {([["portrait", "Portrait"], ["podcast", "Podcast"], ["product", "Product"]] as const).map(([goal, label]) => (
                        <button key={goal} type="button" disabled={aiBusy || !canEdit}
                          aria-label={`Apply AI lighting for ${label.toLowerCase()}`}
                          className={`rounded-[3px] px-3.5 py-1.5 text-[12.5px] font-bold ring-1 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out disabled:opacity-45 ${aiGoal === goal && aiNote
                            ? "text-[var(--on-accent)] ring-transparent bg-[#96450a]"
                            : "bg-[var(--accent-soft)] text-[var(--accent)] ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] hover:bg-[#fbe3ba]"}`}
                          onClick={() => applyAiLighting(goal)}>{aiBusy && aiGoal === goal ? "Lighting…" : `${label}`}</button>
                      ))}
                    </div>
                    {aiNote && <p className="ss-pop mt-2.5 rounded-[4px] bg-[var(--accent-soft)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#7c4a12] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)]">{aiNote}</p>}
                    <div className="mt-3">
                      <BeforeAfterMemo cam={vfCam ? (renderedItems.find((i) => i.id === vfCam.id) ?? vfCam) : null}
                        items={renderedItems} scene={scene} exposure={vfCam ? exposureStops(vfCam) : undefined} movingIds={movingIds} />
                      <p className="mt-1 text-[12px] text-[var(--dim)]">Before / after — drag the slider. Same camera, lights off vs your design.</p>
                    </div>
                  </section>
                  <section className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5" aria-label="Lighting Lab">
                    <div className={panelTitle}>Lighting Lab · gels, flash, A/B, solo</div>
                    <p className="mt-1 text-[var(--dim)]">
                      Two setups over the same set — switch instantly and compare in the Frame.
                      Edits stay in their slot; first open of B copies A.
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <div className="flex overflow-hidden rounded-[3px] bg-[var(--surface2)] p-1" role="group" aria-label="Lighting setup A or B in Lighting Lab">
                        {(["A", "B"] as const).map((slot) => (
                          <button key={slot} type="button" aria-pressed={activeSlot === slot} disabled={!canEdit}
                            aria-label={`Switch to lighting setup ${slot}`}
                            className={`rounded-[3px] px-5 py-1.5 font-mono text-[14px] font-bold disabled:opacity-45 ${activeSlot === slot
                              ? "bg-[#96450a] text-[#fff7e8]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                            onClick={() => switchSlot(slot)}>
                            {slot}{activeSlot === slot ? " · live" : ""}</button>
                        ))}
                      </div>
                      <button type="button" className={btn} disabled={!canEdit}
                        aria-label={`Copy setup ${activeSlot} over setup ${activeSlot === "A" ? "B" : "A"}`}
                        onClick={copySlotToOther}>
                        Copy {activeSlot} → {activeSlot === "A" ? "B" : "A"}</button>
                    </div>
                    {lights.length === 0 ? (
                      <p className="mt-2.5 text-[var(--dim)]">No lights on the plan yet — add one from the Library, then gel it, flash it or solo it here.</p>
                    ) : (
                      <ul className="mt-2.5 divide-y divide-[var(--border)]">
                        {lights.map((l) => {
                          const gel = gelById(l.gel);
                          const muted = anySolo && !l.solo;
                          return (
                            <li key={l.id} className={`flex items-center gap-2 py-2 ${muted || l.lightOff ? "opacity-55" : ""}`}>
                              <span aria-hidden className="h-4 w-4 shrink-0 rounded-[2px] ring-1 ring-black/25"
                                style={{ background: gel ? gel.color : tempColor(effTempK(l)) }} />
                              <button type="button" className="min-w-0 flex-1 text-left"
                                aria-label={`Edit ${l.label} in the inspector`}
                                onClick={() => { setSelectedId(l.id); setRightTab("details"); setMobilePanel("details"); }}>
                                <span className="block truncate text-[13px] font-bold">{l.label}</span>
                                <span className="block truncate font-mono text-[11px] text-[var(--dim)]">
                                  {lightPowerLabel(l)}{gel ? ` · ${gel.short} gel` : ""} · ≈{effTempK(l).toLocaleString("en-IN")}K
                                  {subject ? ` · ${Math.round(muted ? 0 : lightLux(l, subject)).toLocaleString("en-IN")} lux on ${subject.label}` : ""}
                                  {l.solo ? " · SOLO" : muted ? " · muted by solo" : ""}
                                </span>
                              </button>
                              <button type="button" aria-pressed={!!l.solo} disabled={!canEdit}
                                aria-label={`Solo ${l.label} in Lighting Lab`}
                                className={`shrink-0 rounded-[3px] px-2.5 py-1 text-[12px] font-bold ring-1 disabled:opacity-45 ${l.solo
                                  ? "bg-[#96450a] text-[#fff7e8] ring-transparent"
                                  : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                                onClick={() => updateItem(l.id, { solo: !l.solo })}>Solo</button>
                              <button type="button" aria-pressed={!!l.lightOff} disabled={!canEdit}
                                aria-label={l.lightOff ? `Turn on ${l.label} in Lighting Lab` : `Turn off ${l.label} in Lighting Lab`}
                                className={`shrink-0 rounded-[3px] px-2.5 py-1 text-[12px] font-bold ring-1 disabled:opacity-45 ${l.lightOff
                                  ? "bg-[#2c2618] text-[#fff7e8] ring-transparent"
                                  : "bg-[var(--surface)] text-[var(--dim)] ring-[var(--border)] hover:text-[var(--text)]"}`}
                                onClick={() => updateItem(l.id, { lightOff: !l.lightOff })}>
                                {l.lightOff ? "Off" : "On"}</button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <p className="mt-2 text-[12px] leading-snug text-[var(--dim)]">
                      Select a light to fit a gel (¼/½/full CTO &amp; CTB + creative colours) or
                      switch continuous % ↔ flash 1/1–1/256. Gel transmission and mired shift
                      feed lux, stops and the Frame tint. Select a model to change its pose.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button type="button" className={btn} aria-label="Export camera frame as PNG from Lighting Lab"
                        onClick={exportFramePNG}>Export Frame PNG ↓</button>
                      <button type="button" className={btn} aria-label="Export floor plan as SVG from Lighting Lab"
                        onClick={exportPlanSVG}>Export Plan SVG ↓</button>
                    </div>
                  </section>
                  <section className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                    <div className={panelTitle}>Lighting presets</div>
                    <p className="mt-1 text-[var(--dim)]">Arranges key, fill and rim around {subject ? subject.label : "your subject"} with power and colour temperature.</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {["Rembrandt", "Butterfly", "Loop", "Split", "Three-Point"].map((preset) => (
                        <button key={preset} type="button"
                          className="rounded-[3px] bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12.5px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out hover:bg-[#fbe3ba]"
                          onClick={() => applyLightPreset(preset)}>{preset}</button>
                      ))}
                    </div>
                    <button type="button" className={`${btn} mt-2 !px-0`} onClick={() => setModal("recipes")}>
                      Open the lighting recipe library →</button>
                    <p className="mt-2.5 text-[12px] text-[var(--dim)]">
                      {lights.length} lights · brightness at subject ≈ {lightAtSubject.toFixed(1)} units (estimate)
                      {lights.length >= 2 && Math.max(...lights.map((l) => l.power)) / Math.max(1, Math.min(...lights.map((l) => l.power))) > 4
                        ? " · unbalanced past 4:1" : ""}
                    </p>
                    <p className="mt-1 text-[12px] text-[var(--dim)]">
                      Estimate: lux at subject = published lux @1m (model + modifier) × output (dimmer % or flash fraction, × gel transmission) × beam factor ÷ distance(m)² — inverse-square law.
                    </p>
                  </section>
                  <section className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                    <div className={panelTitle}>Podcast acoustics</div>
                    <div className="mt-2 flex items-center gap-3">
                      <span className="text-[34px] font-semibold tracking-tight" style={{ color: echoScore >= 70 ? "#059669" : echoScore >= 45 ? "#b45309" : "#dc2626" }}>{echoScore}</span>
                      <span className="text-[var(--dim)]">echo / noise score (estimate)<br />(100 = clean, treated room)</span>
                    </div>
                    <p className="mt-1 font-mono text-[11.5px] text-[var(--dim)]">
                      RT60 = 0.161 × V / A = 0.161 × {acoustics.volume.toFixed(0)} m³ / {acoustics.absorption.toFixed(1)} sabins = {acoustics.rt60.toFixed(2)} s
                      {acoustics.rt60 <= 0.4 ? " — dry, podcast-ready" : acoustics.rt60 <= 0.8 ? " — some room sound" : " — echoey"}
                    </p>
                    {mics.length > 0 && (
                      <ul className="mt-2 space-y-1.5">
                        {mics.map((m, i) => {
                          const pk = acoustics.pickups[i]!;
                          return (
                            <li key={m.id} className="flex items-baseline justify-between gap-2 border-b border-[var(--border)] pb-1">
                              <span>{m.label} <span className="text-[var(--dim)]">· {micById(m.gearId).name} · {patternLabel(m.pattern)}</span></span>
                              <span className="font-mono text-[11.5px]" style={{ color: pk.levelDbfs > -3 ? "#b3352b" : "#047857" }}>
                                {pk.levelDbfs.toFixed(0)} dBFS · {pk.distM.toFixed(2)}m · {pk.quality}/100
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-[var(--dim)]">
                      {echoScore < 70 && <li>Add acoustic panels or curtains behind the speakers.</li>}
                      {ftToM(scene.roomH) > 3.6 && <li>High ceiling ({ftToM(scene.roomH).toFixed(1)} m) adds reverb — hang a cloud panel or lower mics.</li>}
                      {mics.length === 0 && <li>Add a cardioid podcast mic 1–2 ft from each speaker.</li>}
                      {mics.some((m) => m.pattern === "omni") && <li>Omni mics pick up the whole room — cardioid rejects echo better, unless the omni is clipped close to the mouth.</li>}
                      {acoustics.pickups.some((pk) => pk.levelDbfs > -3) && <li>A mic is clipping — lower its gain in the mic panel.</li>}
                      {acoustics.pickups.some((pk) => pk.levelDbfs < -32) && <li>A mic is too quiet — raise gain or move it closer to the speaker.</li>}
                      <li>Room {ftToM(scene.roomL).toFixed(1)}×{ftToM(scene.roomW).toFixed(1)}×{ftToM(scene.roomH).toFixed(1)} m · {mics.length} mic(s) · keep AC/fans off while recording.</li>
                    </ul>
                    <button type="button" className={`${btnActive} mt-2`} onClick={addAngleSuggestions}>
                      Suggest multi-camera angles
                    </button>
                    <p className="mt-1 text-[var(--dim)]">Adds wide two-shot, host/guest close-ups and an over-shoulder camera.</p>
                  </section>
                  <section className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                    <div className={panelTitle}>Budget</div>
                    <p className="mt-1.5 text-[12.5px]">
                      Buy ₹{equipTotals.buy.toLocaleString("en-IN")} · Rent/day ₹{equipTotals.rent.toLocaleString("en-IN")} · Budget ₹{scene.budget.toLocaleString("en-IN")}
                    </p>
                    {equipTotals.buy + equipTotals.rent > scene.budget
                      ? <p className="mt-1 font-semibold text-amber-700">Over budget by ₹{(equipTotals.buy + equipTotals.rent - scene.budget).toLocaleString("en-IN")} — rent instead of buying, or raise the budget in Equipment.</p>
                      : <p className="mt-1 text-emerald-600">Within budget.</p>}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button type="button" className={btn} onClick={() => setModal("equipment")}>Rent vs buy chart</button>
                      <button type="button" className={btn} onClick={() => setModal("compare")}>Compare gear</button>
                      <button type="button" className={btn} onClick={() => setModal("callsheet")}>Call sheet</button>
                      <button type="button" className={btn} onClick={() => setModal("review")}>Client review</button>
                    </div>
                  </section>
                </div>
              )}

              {rightTab === "shots" && (
                <fieldset disabled={!canEdit} className="min-w-0">
                  {shots.length === 0 && <p className="text-[13px] text-[var(--dim)]">
                    No shots yet. Select a camera and choose “Add to Shot List”, or add every camera at once:</p>}
                  {cameras.length > 0 && (
                    <button type="button" className={`${btnActive} mb-3 mt-1`}
                      onClick={() => setDoc((d) => ({
                        ...d, shots: cameras.map((c, i) => ({ id: nid(), cameraId: c.id, name: `${i + 1}. ${c.label}`, notes: "", status: "planned" })),
                      }))}>Build from all cameras</button>
                  )}
                  <ol className="space-y-2">
                    {shots.map((s, idx) => {
                      const cam = items.find((i) => i.id === s.cameraId);
                      if (!cam) return null;
                      const subs = cast.filter((c) => inFrame(cam, c));
                      return (
                        <li key={s.id} className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                          <div className="flex items-center gap-1">
                            <input aria-label={`Shot ${idx + 1} name`} value={s.name} className="min-w-0 flex-1 font-semibold"
                              onChange={(e) => setDoc((d) => ({ ...d, shots: d.shots.map((x) => x.id === s.id ? { ...x, name: e.target.value } : x) }))} />
                            <button type="button" className={btn} aria-label={`Move shot ${idx + 1} up`} disabled={idx === 0}
                              onClick={() => setDoc((d) => { const a = [...d.shots]; [a[idx - 1], a[idx]] = [a[idx]!, a[idx - 1]!]; return { ...d, shots: a }; })}>↑</button>
                            <button type="button" className={btn} aria-label={`Move shot ${idx + 1} down`} disabled={idx === shots.length - 1}
                              onClick={() => setDoc((d) => { const a = [...d.shots]; [a[idx + 1], a[idx]] = [a[idx]!, a[idx + 1]!]; return { ...d, shots: a }; })}>↓</button>
                            <button type="button" className={btn} aria-label={`Remove shot ${idx + 1}`}
                              onClick={() => setDoc((d) => ({ ...d, shots: d.shots.filter((x) => x.id !== s.id) }))}>✕</button>
                          </div>
                          <p className="mt-1 text-[12.5px] text-[var(--dim)]">
                            {bodyById(cam.bodyId).name} + {lensById(cam.lensId).short} @ {cam.focal}mm ({effFocal(cam)} equiv) f/{cam.aperture} · {subs[0] ? shotSize(cam, subs[0]) : "no subject"} · {subs.map((c) => c.label).join(", ") || "empty frame"}
                          </p>
                          <input aria-label={`Shot ${idx + 1} notes`} placeholder="Notes — movement, dialogue, lens change…"
                            value={s.notes} className="mt-1.5 w-full"
                            onChange={(e) => setDoc((d) => ({ ...d, shots: d.shots.map((x) => x.id === s.id ? { ...x, notes: e.target.value } : x) }))} />
                          <div className="mt-1 flex items-center gap-2">
                            <select aria-label={`Shot ${idx + 1} status`} value={s.status}
                              onChange={(e) => setDoc((d) => ({ ...d, shots: d.shots.map((x) => x.id === s.id ? { ...x, status: e.target.value } : x) }))}>
                              <option value="planned">Planned</option>
                              <option value="done">Done</option>
                              <option value="skipped">Skipped</option>
                            </select>
                            <button type="button" className={btn}
                              onClick={() => { setVfCamId(cam.id); setSelectedId(cam.id); setMobilePanel("frame"); }}>Preview in viewfinder</button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {shots.length > 0 && <button type="button" className={`${btn} mt-2`} onClick={exportCSV}>Download shot list (CSV)</button>}
                </fieldset>
              )}

              {rightTab === "checks" && (
                <ul className="space-y-2">
                  {checks.map((c, i) => (
                    <li key={i} className="flex gap-2.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[13px] font-medium leading-snug">
                      <span aria-hidden className="mt-0.5 shrink-0 font-bold"
                        style={{ color: c.level === "ok" ? "#059669" : c.level === "warn" ? "#b45309" : "#dc2626" }}>
                        {c.level === "ok" ? "✓" : c.level === "warn" ? "!" : "✕"}
                      </span>{c.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </aside>
      </div>
      </div>

      {/* timeline */}
      <footer className="border-t border-[var(--border)] bg-[var(--surface)] px-3 pb-2.5 pt-2 lg:px-4">
        <div className="flex items-center gap-2">
          <button type="button" className="grid h-10 w-10 shrink-0 place-items-center rounded-[3px] text-[12px] text-[var(--on-accent)] hover:brightness-105 bg-[#96450a]"
            aria-label={playing ? "Pause animation" : "Play animation"}
            onClick={() => { if (!playing && time >= scene.length) setTime(0); setPlaying(!playing); }}>
            <span aria-hidden>{playing ? "❚❚" : "▶"}</span>
          </button>
          <span className="flex shrink-0 items-center gap-1.5 rounded-[3px] bg-[#2c2618] px-2.5 py-1 font-mono text-[12px] font-semibold text-[#eec27a]"
            title="Timecode (hours:minutes:seconds:frames)">
            <span aria-hidden className={`h-2 w-2 rounded-full bg-[#ff3b30] ${playing ? "ss-rec" : "opacity-35"}`} />
            {fmtTC(time)}</span>
          <span className="hidden shrink-0 items-center gap-1 xl:flex" role="group" aria-label="Camera movement presets">
            {([["dolly", "Dolly-in"], ["pan", "Pan"], ["orbit", "Orbit"], ["tracking", "Tracking"], ["handheld", "Handheld"], ["crane", "Crane"], ["walk", "Actor walk"]] as const).map(([kind, label]) => (
              <button key={kind} type="button" disabled={!canEdit}
                aria-label={`Apply ${label.toLowerCase()} camera movement preset and play`}
                title={`${label} — one-click camera move, plays live (Future Scope demo)`}
                className="rounded-[3px] bg-[var(--accent-soft)] px-3 py-1.5 text-[12px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out hover:bg-[#fbe3ba] disabled:opacity-40"
                onClick={() => applyMovePreset(kind)}>{label}</button>
            ))}
          </span>
          <input type="range" min={0} max={scene.length} step={0.1} value={time}
            aria-label="Scrub timeline" className="min-w-0 flex-1" onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} />
          <span className="hidden font-mono text-[12px] font-semibold text-[var(--dim)] sm:block">{scene.length}s</span>
          <button type="button" className="flex shrink-0 items-center gap-1.5 rounded-[3px] border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] font-bold text-[var(--text)] hover:border-[var(--accent-bright)] hover:text-[var(--accent)] disabled:opacity-35" disabled={!selected}
            title={selected ? `Set a keyframe for ${selected.label} at ${time.toFixed(1)}s` : "Select an item to set a keyframe"}
            onClick={() => selected && setKey(selected)}><span aria-hidden className="text-[var(--accent-bright)]">◆</span>Set Key</button>
          <label className="hidden items-center gap-1.5 text-[12.5px] text-[var(--dim)] sm:flex">
            <input type="checkbox" aria-label="Loop animation" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop
          </label>
          <button type="button" aria-expanded={timelineOpen} title="Animation tracks — keyframes for moving items"
            className={`${btn} hidden lg:block`} onClick={() => setTimelineOpen(!timelineOpen)}>
            Tracks {timelineOpen ? "▾" : "▸"}</button>
        </div>
        {timelineOpen && (
        <div className="mt-1 hidden max-h-16 overflow-y-auto overscroll-contain lg:block">
          {Object.entries(keys).filter(([, ks]) => ks.length > 0).length === 0 ? (
            <p className="pb-1 text-[12px] text-[var(--dim)]">
              <span className="mr-3 font-bold tracking-[0.14em]">TRACKS</span>
              Add an actor, camera, light or car to get a track here — select it, Set Key, move it, scrub, Set Key again.</p>
          ) : Object.entries(keys).filter(([, ks]) => ks.length > 0).map(([id, ks]) => {
            const it = items.find((i) => i.id === id); if (!it) return null;
            return (
              <div key={id} className="flex items-center gap-2 py-0.5 text-[12px]">
                <span className="w-36 truncate text-[var(--dim)]">{it.label}</span>
                <div className="relative h-3.5 flex-1 rounded-[3px] bg-[var(--surface2)] ring-1 ring-[var(--border)]">
                  {ks.map((k, i) => (
                    <button key={i} type="button" aria-label={`Key for ${it.label} at ${k.t} seconds`}
                      className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] bg-[var(--accent-bright)] shadow ring-1 ring-white"
                      style={{ left: `${(k.t / scene.length) * 100}%` }}
                      onClick={() => { setPlaying(false); setTime(k.t); setSelectedId(id); }} />
                  ))}
                  <span aria-hidden className="absolute top-0 h-full w-[2px] rounded bg-[#2c2618]" style={{ left: `${(time / scene.length) * 100}%` }} />
                </div>
              </div>
            );
          })}
        </div>
        )}
      </footer>

      {/* mobile panel tabs */}
      <nav className="grid grid-cols-4 border-t border-[var(--border)] bg-[var(--surface)] px-2 pb-safe pt-1.5 lg:hidden" aria-label="Panels">
        {([["plan", "plan", "Plan"], ["library", "plus", "Add"], ["frame", "frame", "Frame"], ["details", "details", "Details"]] as [MobilePanel, string, string][]).map(([p, icon, label]) => (
          <button key={p} type="button" aria-pressed={mobilePanel === p}
            className={`relative flex flex-col items-center gap-0.5 rounded-[4px] py-2 text-[12px] font-bold transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${mobilePanel === p
              ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "text-[var(--dim)]"}`}
            onClick={() => setMobilePanel(p)}>
            {mobilePanel === p && <span aria-hidden className="absolute -top-1.5 h-[3px] w-8 rounded-[3px] bg-[var(--accent-bright)]" />}
            <IconMemo name={icon} size={21} strokeWidth={mobilePanel === p ? 2.1 : 1.7} />
            {label}
          </button>
        ))}
      </nav>

      </>)}
      {/* modals */}
      {modal && (
        <div className="ss-backdrop fixed inset-0 z-50 flex items-end justify-center bg-[#241a0c]/50 p-3 sm:items-center"
          role="dialog" aria-modal="true" aria-label={modal}
          onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className={`ss-rise ss-modal-panel max-h-[88dvh] w-full overflow-y-auto overscroll-contain rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[7px_7px_0_rgba(29,25,18,0.14)] sm:p-7 ${modal === "project" || modal === "wow" || modal === "report" ? "max-w-5xl" : modal === "storyboard" || modal === "compare" || modal === "recipes" ? "max-w-3xl" : "max-w-xl"}`}>
            <div className="mb-3 flex items-start justify-between gap-3">
              <h2 className="font-display text-[23px] tracking-[0.03em]">
                {modal === "templates" ? "Start a scene" : modal === "help" ? "How StudioSim works"
                  : modal === "storyboard" ? "Storyboard" : modal === "saved" ? "Saved sets"
                  : modal === "equipment" ? "Equipment list" : modal === "callsheet" ? "Call sheet"
                  : modal === "review" ? "Share & client review"
                  : modal === "project" ? "StudioSim — Chapter 1 project"
                  : modal === "admin" ? "Administrator — users & gear catalog"
                  : modal === "compare" ? "Compare gear — side by side"
                  : modal === "recipes" ? "Lighting recipes library"
                  : modal === "report" ? "Project report — print view"
                  : modal === "history" ? "Undo history"
                  : modal === "wow" ? "Next Level Studio" : "Export & file"}
              </h2>
              <button type="button" className="grid h-9 w-9 shrink-0 place-items-center rounded-[3px] bg-[var(--surface2)] font-bold text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)]" aria-label="Close dialog" onClick={() => setModal(null)}>✕</button>
            </div>

            {modal === "templates" && (
              <div>
                <p className="mb-3 text-[13.5px] leading-snug text-[var(--dim)]">
                  StudioSim — a virtual photography shoot & podcast studio simulator by Dhyey V. Seta (KU ID ku2407u1042, B.Tech CSE Cybersecurity). Set room dimensions (2–30 m), block cast/cameras/lights/mics, preview the viewfinder, then export shot lists and call sheets. A new user can build a basic set in under 10 minutes — start with a template.
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {TEMPLATES.map((t, i) => (
                    <button key={t.name} type="button"
                      className="card-lift group rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-left hover:border-[var(--accent-bright)]"
                      onClick={() => { loadDoc(templateDoc(t.name), null); flash(`${t.name} loaded.`); }}>
                      <span className="flex items-center gap-2">
                        <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-[3px] bg-[var(--accent-soft)] font-mono text-[11px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)]">
                          {String(i + 1).padStart(2, "0")}</span>
                        <span className="text-[14.5px] font-bold leading-tight">{t.name}</span>
                      </span>
                      <span className="mt-1.5 block text-[12.5px] leading-snug text-[var(--dim)]">{t.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {modal === "file" && (
              <div className="space-y-2">
                {[
                  ["New scene…", () => setModal("templates")],
                  ["Save scene", () => { if (canEdit) saveMut.mutate({}); setModal(null); }],
                  ["Open saved scene…", () => setModal("saved")],
                  ["Export camera Frame (PNG, clean)", () => { exportFramePNG(); setModal(null); }],
                  ["Export floor plan (SVG)", () => { exportPlanSVG(); setModal(null); }],
                  ["Export floor plan (PNG)", () => { exportPNG(); setModal(null); }],
                  ["Export shot list (CSV)", () => { exportCSV(); setModal(null); }],
                  ["Storyboard poster (PDF)", () => { downloadPosterPDF(); setModal(null); }],
                  ["Copy presentation summary", () => { void copySummary(); setModal(null); }],
                  ["Export scene (JSON)", () => {
                    download(`${scene.name.replace(/\s+/g, "-")}.json`,
                      new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
                    flash("Scene JSON exported — import it later to restore this exact set.");
                    setModal(null);
                  }],
                  ["Import scene (JSON)…", () => importRef.current?.click()],
                ].map(([label, fn]) => (
                  <button key={label as string} type="button"
                    className="card-lift block w-full rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-[14px] font-semibold hover:border-[var(--accent-bright)]"
                    onClick={fn as () => void}>{label as string}</button>
                ))}
                <input ref={importRef} type="file" accept="application/json" className="hidden" aria-label="Import scene JSON file"
                  onChange={(e) => {
                    const f = e.target.files?.[0]; if (!f) return;
                    if (f.size > 2_000_000) {
                      flash("That file is too large to be a scene JSON (over 2 MB) — your current set is unchanged.");
                      e.target.value = ""; return;
                    }
                    f.text().then((txt) => {
                      try {
                        /* Validate the whole doc before loadDoc — a malformed
                           file is rejected here, never partially loaded. */
                        const parsed = validateSceneDoc(JSON.parse(txt) as unknown);
                        loadDoc(parsed, null);
                        flash("Scene imported.");
                      } catch (err) {
                        const reason = err instanceof Error && err.message.startsWith("bad file: ")
                          ? err.message.slice("bad file: ".length) : "it is not valid scene JSON";
                        flash(`Import rejected — ${reason}. Your current set is unchanged.`);
                      }
                    }).catch(() => flash("That file could not be read — your current set is unchanged."));
                    e.target.value = "";
                  }} />
              </div>
            )}

            {modal === "saved" && (
              <div>
                {role === "reviewer" && <p className="text-[13.5px] text-[var(--dim)]">Reviewers open shared sets with a share code (Share / client review) — saved-set management is Owner/Admin only.</p>}
                {role !== "reviewer" && scenesQuery.isPending && <p className="text-[13.5px] text-[var(--dim)]">Loading saved scenes…</p>}
                {scenesQuery.error && <p className="text-[13.5px] text-red-600">Could not load saved scenes. Try again in a moment.</p>}
                {scenesQuery.data?.scenes.length === 0 && (
                  <p className="text-[13.5px] text-[var(--dim)]">No saved scenes yet — press Save and your plan will be kept here.</p>)}
                <div className="space-y-2">
                  {scenesQuery.data?.scenes.map((s) => (
                    <div key={s.id} className="flex items-center gap-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3">
                      <button type="button" className="min-w-0 flex-1 text-left" aria-label={`Open saved scene ${s.name}`}
                        onClick={() => {
                          try { loadDoc(JSON.parse(s.data) as Doc, s.id); flash(`Opened “${s.name}”.`); }
                          catch { flash("That saved scene could not be read."); }
                        }}>
                        <span className="block truncate text-[14.5px] font-bold">{s.name}</span>
                        <span className="block text-[12px] text-[var(--dim)]">
                          Updated {new Date(s.updated_at).toLocaleString()}</span>
                      </button>
                      <input {...FIELDS.saveScene.name} aria-label={`Rename ${s.name}`} placeholder="Rename…" className="w-28"
                        value={renameDraft[s.id] ?? ""}
                        onChange={(e) => setRenameDraft((r) => ({ ...r, [s.id]: e.target.value }))} />
                      <button type="button" className={btn} aria-label={`Save rename for ${s.name}`}
                        disabled={!canEdit || !renameDraft[s.id]?.trim()}
                        onClick={async () => {
                          const name = renameDraft[s.id]!.trim();
                          const renamedData = docDataWithName(s.data, name);
                          if (!renamedData) { flash("That saved set could not be read, so it was not renamed."); return; }
                          try {
                            await api.saveScene({ id: s.id, name, data: renamedData, authToken });
                            /* If this set is open, rename it in the editor too —
                               otherwise the next autosave reverts the rename. */
                            if (savedId === s.id) updateScene({ name });
                            rememberRecent(s.id, name);
                            setRenameDraft((r) => ({ ...r, [s.id]: "" }));
                            queryClient.invalidateQueries({ queryKey: ["scenes"] });
                            flash(`Renamed to “${name}”.`);
                          } catch (err) { flash(`Could not rename that set: ${errText(err, "try again")}`); }
                        }}>Rename</button>
                      <button type="button" className={btn} disabled={!canEdit} aria-label={`Copy saved scene ${s.name}`}
                        onClick={async () => {
                          const copyName = `${s.name} copy`;
                          const copyData = docDataWithName(s.data, copyName);
                          if (!copyData) { flash("That saved set could not be read, so it was not copied."); return; }
                          try {
                            await api.saveScene({ id: null, name: copyName, data: copyData, authToken });
                            queryClient.invalidateQueries({ queryKey: ["scenes"] });
                            flash(`Copied as “${copyName}”.`);
                          } catch (err) { flash(`Could not copy that set: ${errText(err, "try again")}`); }
                        }}>Copy</button>
                      <button type="button" className={btn} disabled={!canEdit} aria-label={`Delete saved scene ${s.name}`}
                        onClick={() => deleteSceneMut.mutate(s.id)}>Delete</button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {modal === "storyboard" && (
              <div>
                {cameras.length === 0 && <p className="text-[13.5px] text-[var(--dim)]">Add a camera to storyboard its frame.</p>}
                <div className="grid gap-3 sm:grid-cols-2">
                  {(shots.length ? shots : cameras.map((c) => ({ id: c.id, cameraId: c.id, name: c.label, notes: "", status: "planned" }))).map((s) => {
                    const cam = items.find((i) => i.id === s.cameraId); if (!cam) return null;
                    const subs = cast.filter((c) => inFrame(cam, c));
                    return (
                      <figure key={s.id} className="overflow-hidden rounded-[4px] border border-[var(--border)] bg-[var(--surface)]">
                        <ViewfinderMemo cam={cam} items={renderedItems} scene={scene} dof={dof} guides={false} grain={grain} exposure={exposureStops(cam)} />
                        <figcaption className="bg-[var(--surface)] px-3.5 py-3 text-[12.5px]">
                          <span className="font-display text-[15px] tracking-[0.03em]">{s.name}</span>
                          <div className="mt-1.5 space-y-1.5">
                            <GearDropdown compact ariaLabel={`Camera body for ${s.name}`}
                              triggerLabel={bodyById(cam.bodyId).name}
                              triggerSecondary={`${bodyById(cam.bodyId).sensor} · ${bodyById(cam.bodyId).mount} mount`}
                              groups={bodyGroups()} selectedId={cam.bodyId}
                              onSelect={(id) => attachBody(cam, id)}
                              searchLabel={`Search camera bodies for ${s.name}`}
                              searchPlaceholder="Search bodies — Sony, RF, full frame…"
                              emptyText="No camera body matches — try a brand or mount."
                              footer={`${BODIES.length} bodies, grouped by brand.`}
                              disabled={!canEdit} />
                            <GearDropdown compact ariaLabel={`Lens for ${s.name}`}
                              triggerLabel={lensById(cam.lensId).name}
                              triggerSecondary={`${focalRange(lensById(cam.lensId))} · f/${lensById(cam.lensId).maxAp} · ${lensById(cam.lensId).mounts.join(" / ")} mount`}
                              triggerBadge={lensFit(bodyById(cam.bodyId), lensById(cam.lensId)) === "adapter" ? "Adapter" : "Native"}
                              triggerBadgeTone={lensFit(bodyById(cam.bodyId), lensById(cam.lensId)) === "adapter" ? "adapter" : "native"}
                              groups={lensGroups(bodyById(cam.bodyId))} selectedId={cam.lensId}
                              onSelect={(id) => attachLens(cam, id)}
                              searchLabel={`Search lenses for ${s.name}`}
                              searchPlaceholder="Search lenses — 85mm, macro, Sigma…"
                              emptyText="No compatible lens matches — clear the search."
                              footer={`Only lenses that fit the ${bodyById(cam.bodyId).name}, grouped by type.`}
                              disabled={!canEdit} />
                          </div>
                          <span className="mt-1.5 block text-[var(--dim)]">@ {cam.focal}mm ({effFocal(cam)} equiv) · {subs[0] ? shotSize(cam, subs[0]) : "empty frame"}
                            {s.notes ? ` · ${s.notes}` : ""}</span>
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
              </div>
            )}

            {modal === "equipment" && (
              <div className="text-[13px]">
                <label className="mb-3 flex items-center gap-2">Budget ₹
                  <input aria-label="Equipment budget in rupees" type="number" min={0} step={1000} className="w-32"
                    value={scene.budget} onChange={(e) => updateScene({ budget: Math.max(0, Number(e.target.value)) })} />
                </label>
                {equipRows.length > 0 && (() => {
                  const buyAll = equipRows.reduce((a, r) => a + r.price, 0);
                  const rentAll = equipRows.reduce((a, r) => a + r.rent, 0);
                  const rentTotal = rentAll * shootDays;
                  const maxBar = Math.max(buyAll, rentTotal, 1);
                  const breakEven = rentAll > 0 ? Math.ceil(buyAll / rentAll) : null;
                  const top = [...equipRows].sort((a, b) => b.price - a.price).slice(0, 6);
                  const topMax = Math.max(...top.map((r) => Math.max(r.price, r.rent * shootDays)), 1);
                  return (
                    <section aria-label="Rent versus buy chart" className="mb-4 border border-[var(--border-strong)] bg-[var(--surface2)]/50 p-4">
                      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                        <h3 className="font-display text-[18px] font-semibold">Rent vs buy</h3>
                        <span className="font-mono text-[11px] text-[var(--dim)]">
                          {breakEven ? `break-even ≈ ${breakEven} shoot days` : "no rental prices set"}</span>
                        <label className="ml-auto flex items-center gap-2 text-[12.5px] font-semibold">
                          Shoot days: {shootDays}
                          <input aria-label="Shoot days for rent versus buy" type="range" min={1} max={30} step={1}
                            className="w-32" value={shootDays} onChange={(e) => setShootDays(Number(e.target.value))} />
                        </label>
                      </div>
                      <div className="mt-3 space-y-2" role="img"
                        aria-label={`Buying everything costs ${fmtINR(buyAll)}. Renting everything for ${shootDays} days costs ${fmtINR(rentTotal)}.`}>
                        {([["Buy everything", buyAll, "var(--ink)"], [`Rent everything × ${shootDays}d`, rentTotal, "var(--accent-bright)"]] as [string, number, string][]).map(([label, val, color]) => (
                          <div key={label} className="flex items-center gap-3">
                            <span className="w-28 shrink-0 text-[12px] font-semibold sm:w-36">{label}</span>
                            <span className="h-5 min-w-0 flex-1 bg-[var(--surface)] ring-1 ring-[var(--border)]">
                              <span className="block h-full transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out duration-300" style={{ width: `${Math.max(1.5, (val / maxBar) * 100)}%`, background: color }} />
                            </span>
                            <span className="shrink-0 text-right font-mono text-[12px] font-semibold sm:w-28">{fmtINR(val)}</span>
                          </div>
                        ))}
                      </div>
                      <p className="mt-2.5 text-[12.5px] leading-relaxed text-[var(--dim)]">
                        {rentTotal < buyAll
                          ? <>For a {shootDays}-day shoot, <strong className="text-[var(--text)]">renting saves {fmtINR(buyAll - rentTotal)}</strong> against buying this kit outright.</>
                          : <>At {shootDays} days, <strong className="text-[var(--text)]">buying is {fmtINR(rentTotal - buyAll)} cheaper</strong> than renting this kit.</>}
                        {" "}Budget {fmtINR(scene.budget)} · current plan buy {fmtINR(equipTotals.buy)} + rent/day {fmtINR(equipTotals.rent)}.
                      </p>
                      <div className="mt-3 border-t border-[var(--border)] pt-3">
                        <p className="ss-kicker !text-[10px] text-[var(--dim)]">Biggest items — buy (ink) vs rent × {shootDays}d (amber)</p>
                        <div className="mt-2 space-y-1.5">
                          {top.map((r) => (
                            <div key={r.key} className="flex items-center gap-2 sm:gap-3">
                              <span className="w-24 shrink-0 truncate text-[11.5px] font-medium sm:w-44" title={r.name}>{r.name}</span>
                              <span className="min-w-0 flex-1 space-y-0.5">
                                <span className="block h-2 bg-[var(--ink)]" style={{ width: `${Math.max(1, (r.price / topMax) * 100)}%` }} />
                                <span className="block h-2 bg-[var(--accent-bright)]" style={{ width: `${Math.max(1, ((r.rent * shootDays) / topMax) * 100)}%` }} />
                              </span>
                              <span className="shrink-0 text-right font-mono text-[10.5px] text-[var(--dim)] sm:w-36 sm:text-[11px]">
                                {fmtINR(r.price)} · {fmtINR(r.rent * shootDays)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <button type="button" className={`${btn} mt-2 !px-0`} onClick={() => setModal("compare")}>
                        Compare two camera + lens combos →</button>
                    </section>
                  );
                })()}
                <div className="max-h-[42vh] space-y-1.5 overflow-y-auto overscroll-contain">
                  {equipRows.map((row) => (
                    <div key={row.key} className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                      <span className="min-w-32 flex-1 font-medium">{row.name}</span>
                      <select aria-label={`Buy or rent ${row.name}`} value={row.ownRent}
                        onChange={(e) => row.set({ [row.fields[0]]: e.target.value })}>
                        <option value="rent">Rent</option><option value="buy">Buy</option><option value="own">Own</option>
                      </select>
                      <label>Buy ₹<input aria-label={`Buy price ${row.name}`} type="number" min={0} className="ml-1 w-24"
                        value={row.price} onChange={(e) => row.set({ [row.fields[1]]: Math.max(0, Number(e.target.value)) })} /></label>
                      <label>Rent ₹<input aria-label={`Rent price ${row.name}`} type="number" min={0} className="ml-1 w-20"
                        value={row.rent} onChange={(e) => row.set({ [row.fields[2]]: Math.max(0, Number(e.target.value)) })} /></label>
                    </div>
                  ))}
                  {items.every((i) => i.kind === "cast" || i.kind === "wall" || i.kind === "road") &&
                    <p className="text-[var(--dim)]">No equipment on the plan yet — add cameras, lights or mics.</p>}
                </div>
                <p className="mt-3 font-mono">
                  Buy total ₹{equipTotals.buy.toLocaleString("en-IN")} · Rent/day ₹{equipTotals.rent.toLocaleString("en-IN")} ·
                  Combined ₹{(equipTotals.buy + equipTotals.rent).toLocaleString("en-IN")}
                </p>
                {equipTotals.buy + equipTotals.rent > scene.budget
                  ? <p className="mt-1 font-semibold text-amber-700">Over the ₹{scene.budget.toLocaleString("en-IN")} budget by ₹{(equipTotals.buy + equipTotals.rent - scene.budget).toLocaleString("en-IN")}.</p>
                  : <p className="mt-1 text-emerald-600">Within budget.</p>}
                <button type="button" className={`${btn} mt-2`} onClick={() => {
                  const rows = [["Item", "Type", "Buy (INR)", "Rent/day (INR)", "Decision"],
                    ...items.filter((i) => i.kind !== "cast" && i.kind !== "wall" && i.kind !== "road")
                      .flatMap((i) => i.kind === "camera" ? [
                        [`${i.label} — ${bodyById(i.bodyId).name}`, "camera body", String(i.bodyPrice), String(i.bodyRent), i.bodyOwnRent],
                        [`${i.label} — ${lensById(i.lensId).name}`, "lens", String(i.lensPrice), String(i.lensRent), i.lensOwnRent],
                      ] : [[i.label, i.kind, String(i.price), String(i.rentPrice), i.ownRent]])];
                  download(`${scene.name.replace(/\s+/g, "-")}-equipment.csv`,
                    new Blob([toCsv(rows)], { type: "text/csv" }));
                }}>Download equipment CSV</button>
              </div>
            )}

            {modal === "callsheet" && (
              <div className="space-y-2.5 text-[13px]">
                <div className="grid gap-2 sm:grid-cols-2">
                  <label>Shoot date<input aria-label="Shoot date" type="date" className="mt-0.5 w-full"
                    value={scene.callDate} onChange={(e) => updateScene({ callDate: e.target.value })} /></label>
                  <label>Location<input aria-label="Shoot location" className="mt-0.5 w-full"
                    value={scene.callLocation} onChange={(e) => updateScene({ callLocation: e.target.value })} /></label>
                </div>
                <label className="block">Crew<textarea aria-label="Crew list" rows={4} className="mt-0.5 w-full"
                  value={scene.crew} onChange={(e) => updateScene({ crew: e.target.value })} /></label>
                <label className="block">Schedule<textarea aria-label="Shoot schedule" rows={5} className="mt-0.5 w-full"
                  value={scene.schedule} onChange={(e) => updateScene({ schedule: e.target.value })} /></label>
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[13px] leading-relaxed">
                  <h3 className="font-display text-[20px] tracking-[0.05em]">CALL SHEET — {scene.name}</h3>
                  <p><strong>Date:</strong> {scene.callDate || "TBD"} · <strong>Location:</strong> {scene.callLocation}</p>
                  <p><strong>Room:</strong> {ftToM(scene.roomL).toFixed(1)}×{ftToM(scene.roomW).toFixed(1)}×{ftToM(scene.roomH).toFixed(1)} m · {scene.timeOfDay}</p>
                  <p className="mt-2 whitespace-pre-line"><strong>Crew</strong>{"\n"}{scene.crew}</p>
                  <p className="mt-2 whitespace-pre-line"><strong>Schedule</strong>{"\n"}{scene.schedule}</p>
                  <p className="mt-2"><strong>Gear:</strong> {items.filter((i) => i.kind !== "cast" && i.kind !== "wall" && i.kind !== "road").map((i) => i.kind === "camera" ? `${i.label}: ${bodyById(i.bodyId).name} + ${lensById(i.lensId).name}` : i.label).join("; ") || "—"}</p>
                  <p><strong>Shots:</strong> {shots.length ? shots.map((sh) => `${sh.name} (${sh.status})`).join(" · ") : "See shot list"}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={btnActive} onClick={downloadCallSheetPDF}>
                    Download call sheet PDF</button>
                  <button type="button" className={btn} onClick={() => {
                    void navigator.clipboard?.writeText(`CALL SHEET — ${scene.name}\nDate: ${scene.callDate || "TBD"}\nLocation: ${scene.callLocation}\nCrew:\n${scene.crew}\nSchedule:\n${scene.schedule}`);
                    flash("Call sheet copied as text.");
                  }}>Copy as text</button>
                </div>
              </div>
            )}

            {modal === "review" && (
              <div className="space-y-3 text-[13.5px]">
                <p className="text-[var(--dim)]">
                  Owner shares, Reviewer (client or studio owner) views, comments and approves —
                  only the owner edits in the workflow, and simultaneous editing is excluded in v1. Share codes are
                  128-bit random values (hard to guess) and can be revoked; a revoked code no longer
                  opens the set. Login and roles are implemented as a local prototype — accounts in this Space's database, salted PBKDF2 passwords, random session tokens and role checks in the server actions, with public demo accounts for the class demo. Demo sessions are isolated to sets created by demo accounts — never legacy or registered users' sets — and the demo Administrator cannot manage real users or the shared catalog, and registered Owners see only their own sets. Production authentication (bcrypt/Argon2, email verification, rate limiting) is future work.
                </p>
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">Share codes for “{scene.name}”</span>
                    <button type="button" className={btnActive} disabled={!canEdit || createShareMut.isPending}
                      onClick={() => {
                        if (savedId == null) { flash("Save this set first — share codes point at a saved set."); return; }
                        createShareMut.mutate();
                      }}>Create share code</button>
                  </div>
                  {(role === "reviewer" || clientViewOnly) && (
                    <p className="mt-1.5 text-[12.5px] font-semibold text-[var(--accent)]">
                      Reviewers cannot create or revoke share codes — that stays with the Owner. Paste a code below to open a shared set.</p>
                  )}
                  <p className="mt-1.5 text-[12.5px] text-[var(--dim)]">
                    A code opens this saved set for a reviewer, and keeps working if you rename the set.
                    In the local/offline version, codes only work in the same browser on the same computer —
                    for a class demo, open the code on this machine.
                  </p>
                  {savedId == null && <p className="mt-1 text-[12.5px] font-semibold text-[var(--accent)]">This set is not saved yet — press Save, then create a code.</p>}
                  {shareLinksQuery.data?.links.length === 0 &&
                    <p className="mt-1 text-[var(--dim)]">No share codes yet. Save the set, then create one for your reviewer.</p>}
                  <div className="mt-2 space-y-1.5">
                    {shareLinksQuery.data?.links.map((l) => (
                      <div key={l.id} className="flex flex-wrap items-center gap-2">
                        <code className={`break-all rounded bg-[var(--surface)] px-2 py-1 font-mono text-[12px] ${l.revoked ? "text-[var(--dim)] line-through" : ""}`}>{l.token}</code>
                        <span className="text-[12px] text-[var(--dim)]">{l.revoked ? "Revoked — no longer opens" : `Created ${new Date(l.created_at).toLocaleString()}`}</span>
                        {!l.revoked && (
                          <button type="button" className={btn} aria-label={`Revoke share code ${l.token.slice(0, 8)}`}
                            disabled={!canEdit}
                            onClick={async () => {
                              try {
                                await api.revokeShareLink({ id: l.id, authToken });
                                queryClient.invalidateQueries({ queryKey: ["shareLinks", savedId] });
                                flash("Share code revoked — it no longer opens this set.");
                              } catch (err) { flash(`Could not revoke that code: ${errText(err, "try again")}`); }
                            }}>Revoke</button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input {...FIELDS.resolveShareLink.token} aria-label="Open with a share code" placeholder="Paste a share code to open as Reviewer…"
                      className="min-w-56 flex-1 font-mono" value={shareCodeInput}
                      onChange={(e) => setShareCodeInput(e.target.value)} />
                    <button type="button" className={btn} disabled={shareCodeInput.trim().length < 8 || resolveShareMut.isPending}
                      onClick={() => resolveShareMut.mutate()}>Open with code</button>
                  </div>
                </div>
                <button type="button" className={clientViewOnly ? btnActive : btn}
                  onClick={() => { setClientViewOnly(!clientViewOnly); setModal(null); }}>
                  {clientViewOnly ? "Exit client view-only mode" : "Enter client view-only mode"}
                </button>
                <div className="grid gap-2 sm:grid-cols-[160px_1fr]">
                  <input {...FIELDS.addReview.author} aria-label="Reviewer name" value={reviewAuthor} placeholder="Your name"
                    onChange={(e) => setReviewAuthor(e.target.value)} />
                  <input {...FIELDS.addReview.text} aria-label="Review comment" value={reviewText} placeholder="Comment for the team…"
                    onChange={(e) => setReviewText(e.target.value)} />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={btn} disabled={!reviewText.trim() || reviewMut.isPending}
                    onClick={() => reviewMut.mutate("comment")}>Post comment</button>
                  <button type="button" className={btnActive} disabled={reviewMut.isPending}
                    onClick={() => reviewMut.mutate("approved")}>Approve layout</button>
                  <button type="button" className={btn} disabled={reviewMut.isPending}
                    onClick={() => reviewMut.mutate("changes")}>Request changes</button>
                </div>
                <div className="max-h-[36vh] space-y-2 overflow-y-auto overscroll-contain">
                  {reviewsQuery.isPending && <p className="text-[var(--dim)]">Loading reviews…</p>}
                  {reviewsQuery.data?.reviews.length === 0 && <p className="text-[var(--dim)]">No client comments yet.</p>}
                  {reviewsQuery.data?.reviews.map((r) => (
                    <div key={r.id} className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                      <span className="font-bold" style={{ color: r.status === "approved" ? "#059669" : r.status === "changes" ? "#b45309" : "var(--text)" }}>
                        {r.status === "approved" ? "✓ Approved" : r.status === "changes" ? "Changes requested" : "Comment"}
                      </span>
                      <span className="text-[var(--dim)]"> · {r.author} · {new Date(r.created_at).toLocaleString()}</span>
                      <p className="mt-0.5">{r.text}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {modal === "project" && (
              <div className="space-y-5 text-[13.5px] leading-relaxed">
                <div>
                  <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--dim)]">Chapter 1 · Software Development Approach for StudioSim</p>
                  <h3 className="font-display mt-1 text-[24px] tracking-[0.03em]">StudioSim — virtual photography &amp; podcast studio simulator</h3>
                  <p className="text-[var(--dim)]">Dhyey V. Seta · KU ID ku2407u1042 · B.Tech CSE Cybersecurity, Karnavati University.
                    This website is the working product described in the chapter: plan a studio set on a 2D canvas, preview
                    lighting and camera field of view, plan a podcast layout, and produce shot lists, call sheets and a
                    buy-vs-rent budget.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={btnActive} onClick={() => setModal("templates")}>Open the set builder</button>
                    <button type="button" className={btn} onClick={() => setModal("review")}>Share &amp; client review</button>
                    <button type="button" className={btn} onClick={() => setModal("admin")}>Administrator</button>
                  </div>
                </div>

                <section>
                  <h4 className="font-display text-[17px] tracking-[0.03em]">1.1 SDLC model — Agile Scrum with Prototyping</h4>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12.5px] font-medium">
                    {["Requirements & user stories", "Prototype (UI, canvas, lighting)", "Feedback — users & guide",
                      "Product backlog (High/Med/Low)", "Sprint planning", "Design → Build → Test → Review",
                      "Working increment", "Staged release with rollback"].map((step, i, arr) => (
                      <span key={step} className="flex items-center gap-1.5">
                        <span className="rounded-[4px] bg-[var(--surface2)] px-2.5 py-1.5">{step}</span>
                        {i < arr.length - 1 && <span aria-hidden className="text-[var(--dim)]">→</span>}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-[var(--dim)]">Umbrella activities run throughout: tracking &amp; control, risk management,
                    quality assurance, configuration management. <em>Figure 1.1 of the chapter.</em></p>
                  <ol className="mt-2 list-decimal space-y-1 pl-5">
                    <li><strong>Requirements may change after feedback</strong> — a visual simulator evolves once photographers and podcasters see the canvas, lighting preview and field of view.</li>
                    <li><strong>The main risk is usability and visual realism</strong> — a prototype validates the 2D canvas and previews early.</li>
                    <li><strong>Useful increments</strong> — set builder, lighting, camera, podcast, shot list, call sheet and budget are separable modules.</li>
                    <li><strong>Low-priority features can be postponed</strong> — 3D preview, studio booking and AI lighting suggestions wait.</li>
                    <li><strong>Regular testing</strong> each sprint reduces late-stage failure.</li>
                  </ol>
                  <p className="mt-2"><strong>Why not Waterfall?</strong> Requirements would be frozen before users see the prototype; late changes are expensive.
                    <strong> Why not Spiral?</strong> Its risk-analysis overhead suits very large projects, not a solo academic build.
                    No single model covers everything, so the approach is <strong>hybrid</strong>: Agile Scrum + prototyping, with SRS
                    documentation, models, test planning and risk management for traceability.</p>
                </section>

                <section>
                  <h4 className="font-display text-[17px] tracking-[0.03em]">1.2 Requirements — and where each one lives in this site</h4>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[12.5px] [overflow-wrap:anywhere]">
                      <thead><tr className="border-b border-[var(--border)]"><th className="py-1.5 pr-2">ID</th><th className="py-1.5 pr-2">Requirement</th><th className="py-1.5 pr-2">Priority</th><th className="py-1.5">In this website</th></tr></thead>
                      <tbody>
                        {[
                          ["FR-01", "Create a virtual set: room length/width/height; place lights, cameras, mics, backdrops, chairs, tables, props on a 2D canvas", "High", "Catalog + canvas; room 2–30 m × 2–30 m, height 2–6 m; objects kept inside the boundary"],
                          ["FR-02", "Drag, move, rotate, duplicate, delete, with undo/redo", "High", "Canvas drag + ↻ handle, toolbar Undo/Redo, Ctrl/⌘+Z, Ctrl/⌘+D, R, arrow keys"],
                          ["FR-03", "Lighting simulator: Rembrandt, butterfly, loop, split, three-point; power, angle, colour temperature", "High", "Studio tab presets; per-light power/angle/temperature; brightness estimate updates live"],
                          ["FR-04", "Camera simulator: select body + lens, focal length, aperture, ISO, shutter, field of view", "High", `${BODIES.length} bodies, ${LENSES.length} attachable lenses; FOV cone from sensor width & focal length`],
                          ["FR-05", "Shot list + call sheet (date, location, crew, schedule, equipment) with PDF export", "Medium", "Shot List tab; Call sheet downloads a real PDF with every entered detail"],
                          ["NFR-01", "Drag response ≤100 ms with up to 50 objects", "High", "Checks tab counts objects against the 50-object target"],
                          ["NFR-02", "New user creates a basic set within 10 minutes, no training", "Medium", "3-step quick start, templates, search, collapsible panels"],
                          ["NFR-03", "Autosave every 30 seconds; browser recovery copy, restore if newer than server", "High", "30-second autosave; recovery prompt on reopening"],
                          ["NFR-04", "Login + roles; share codes hard to guess and revocable; prototype password hashing", "High", "Login page + demo accounts, sessions, role checks in actions; 128-bit codes, revoke stops them opening; passwords salted PBKDF2 — production auth (bcrypt/Argon2) is future work"],
                        ].map(([id, req, pri, where]) => (
                          <tr key={id} className="border-b border-[var(--border)]/60 align-top">
                            <td className="py-1.5 pr-2 font-mono font-bold">{id}</td><td className="py-1.5 pr-2">{req}</td>
                            <td className="py-1.5 pr-2">{pri}</td><td className="py-1.5 text-[var(--dim)]">{where}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2"><strong>Roles.</strong> Owner — create, edit, delete, share, revoke. Reviewer (client / studio owner) —
                    view shared sets, comment, approve. Administrator — manage user accounts and the gear catalog.
                    Only the Owner (and Administrator) edits; simultaneous editing is excluded from v1. Sign in from the Login page — demo accounts for all three roles are one tap. Login and roles are implemented as a local prototype — accounts in this Space's database, salted PBKDF2 passwords, random session tokens and role checks in the server actions, with public demo accounts for the class demo. Demo sessions are isolated to sets created by demo accounts — never legacy or registered users' sets — and the demo Administrator cannot manage real users or the shared catalog, and registered Owners see only their own sets. Production authentication (bcrypt/Argon2, email verification, rate limiting) is future work.</p>
                  <p className="mt-1 text-[var(--dim)]"><strong>Clarified ambiguities:</strong> the lighting preview is an approximate
                    estimate, not physically accurate; podcast angle suggestions add wide/close/over-shoulder cameras for the
                    placed speakers; lighting is flagged unbalanced past a 4:1 ratio.</p>
                </section>

                <section>
                  <h4 className="font-display text-[17px] tracking-[0.03em]">1.3 Process framework &amp; sprint plan (solo project, 14 weeks)</h4>
                  <p className="mt-1 text-[var(--dim)]">Communication (interviews, questionnaire, prototype feedback) → Planning →
                    Modelling (SRS, use case, DFD 0/1/2, ER, class, sequence, activity, architecture, wireframes) → Construction →
                    Deployment (staged, with backup and rollback). One developer performs every role — planner, analyst/designer,
                    developer, tester, release manager — with the guide and sample users reviewing each sprint.</p>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[12.5px] [overflow-wrap:anywhere]">
                      <thead><tr className="border-b border-[var(--border)]"><th className="py-1.5 pr-2">Sprint</th><th className="py-1.5 pr-2">Weeks</th><th className="py-1.5 pr-2">Work</th><th className="py-1.5">Deliverable</th></tr></thead>
                      <tbody>
                        {[
                          ["1", "1–2", "Login, roles, database, gear catalog", "Login page + role workflow + catalog"],
                          ["2", "3–4", "2D set builder, drag-and-drop, templates, save/open/autosave", "Usable set builder"],
                          ["3", "5–6", "Lighting presets, camera body/lens, field of view", "Lighting & camera preview"],
                          ["4", "7–8", "Podcast mode, mic patterns, echo score", "Podcast layout with score"],
                          ["5", "9–10", "Shot list, call sheet, PDF export, equipment & budget", "Exportable call sheet & budget"],
                          ["6", "11–12", "Sharing, comments, approval, final testing, deployment", "Release version"],
                          ["Buffer", "13–14", "Delays, examinations, remaining defects", "Stable final submission"],
                        ].map(([sp, wk, work, del]) => (
                          <tr key={sp} className="border-b border-[var(--border)]/60 align-top">
                            <td className="py-1.5 pr-2 font-bold">{sp}</td><td className="py-1.5 pr-2">{wk}</td>
                            <td className="py-1.5 pr-2">{work}</td><td className="py-1.5 text-[var(--dim)]">{del}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-[var(--dim)]">
                    <li><strong className="text-[var(--text)]">Field of view:</strong> horizontal angle = 2 × arctan(sensor width / (2 × focal length))</li>
                    <li><strong className="text-[var(--text)]">Lighting:</strong> approximate brightness from intensity and distance (inverse-square law), adjusted for light angle — labelled an estimate</li>
                    <li><strong className="text-[var(--text)]">Echo:</strong> RT60 = 0.161 × room volume / total absorption (SI units)</li>
                    <li><strong className="text-[var(--text)]">Stack:</strong> React + TypeScript client, typed server actions, relational database, numbered migrations</li>
                  </ul>
                </section>

                <section>
                  <h4 className="font-display text-[17px] tracking-[0.03em]">1.4 Umbrella activities</h4>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    <li><strong>Tracking &amp; control:</strong> sprint backlog and task board; delayed high-priority work moves to the next sprint or buffer, low-priority work is postponed.</li>
                    <li><strong>Risk management:</strong> unrealistic lighting preview, field-of-view errors, slow canvas, scope creep, data loss, exams, illness — each with probability, impact, mitigation and contingency, reviewed every sprint.</li>
                    <li><strong>Quality assurance:</strong> coding standards, self-review checklist, unit/integration/system/user-acceptance testing; pass criteria include 4 of 5 users building a set in 10 minutes and drag ≤100 ms at 50 objects.</li>
                    <li><strong>Configuration management:</strong> Git with main/develop/feature branches, release tags (v1.0.0), numbered database migrations, documents versioned with the code.</li>
                  </ul>
                </section>

                <section>
                  <h4 className="font-display text-[17px] tracking-[0.03em]">1.5 Scope, feasibility &amp; conclusion</h4>
                  <p className="mt-1"><strong>Included:</strong> set builder, lighting &amp; camera simulators, podcast mode, shot list,
                    call sheet, budget estimator, sharing &amp; comments. <strong>Excluded from v1 (future scope):</strong> 3D preview,
                    studio booking, AI lighting suggestions, simultaneous editing, production authentication (bcrypt/Argon2, email verification).</p>
                  <p className="mt-1 text-[var(--dim)]"><strong className="text-[var(--text)]">Future-scope prototype (demo):</strong> the
                    Next Level Studio and Present mode prototype that future scope — 3D orbit preview, AI lighting
                    suggestions, camera-movement playback and a cinematic class presentation — clearly labelled
                    “Future Scope demo” so the Chapter 1 scope above stays exactly as written for viva.</p>
                  <p className="mt-1 text-[var(--dim)]">Technically feasible with established web technologies (simulation is approximate);
                    economically light (open-source tools); operationally simple (a modern laptop browser). Constraints: one developer,
                    14 weeks, no physically accurate lighting. Agile Scrum with prototyping, plus documentation, modelling, testing,
                    risk and configuration management, gives the best balance of flexibility, quality and timely delivery.</p>
                </section>
              </div>
            )}

            {modal === "admin" && (
              <div className="space-y-5 text-[13.5px]">
                {role !== "admin" && (
                  <div className="rounded-[4px] bg-amber-50 p-3 text-amber-900">
                    <p>You are signed in as <strong>{session ? `${session.user.name} (${ROLE_LABEL[session.user.role]})` : "a guest"}</strong>.
                    User management and the gear catalog are Administrator-only, enforced in the server actions —
                    sign in as the Admin demo to manage accounts.</p>
                    <button type="button" className={`${btnActive} mt-2`}
                      onClick={() => { setModal(null); demoSignIn(DEMO_ACCOUNTS.find((a) => a.role === "admin")!, "editor"); }}>
                      Sign in as Admin demo</button>
                  </div>
                )}
                <section>
                  <h3 className="font-display text-[17px] tracking-[0.03em]">User accounts &amp; roles</h3>
                  <p className="mt-1 text-[var(--dim)]">Project owner: Dhyey V. Seta (ku2407u1042). Login is live as a local
                    prototype: passwords are stored only as salted PBKDF2 hashes (never shown), sessions are random
                    tokens, and role checks run in the server actions. Owner edits and shares; Reviewer views, comments
                    and approves; Administrator manages users and the catalog. Production authentication
                    (bcrypt/Argon2, email verification, rate limiting) is future work.</p>
                  <div className="mt-2 space-y-1.5">
                    {role === "admin" && usersQuery.isPending && <p className="text-[var(--dim)]">Loading users…</p>}
                    {usersQuery.data?.users.length === 0 && <p className="text-[var(--dim)]">No managed users yet — add a reviewer or administrator below.</p>}
                    {usersQuery.data?.users.map((u) => (
                      <div key={u.id} className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                        <span className="min-w-40 flex-1"><strong>{u.name}</strong> <span className="text-[var(--dim)]">{u.email}</span>
                          {session?.user.id === u.id && <span className="ml-2 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--accent)]">you</span>}
                          {!u.active && <span className="ml-2 rounded-[2px] bg-red-100 px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] text-red-800">deactivated</span>}</span>
                        <select aria-label={`Role for ${u.name}`} value={u.role} disabled={role !== "admin" || session?.user.id === u.id}
                          onChange={async (e) => {
                            const nextRole = e.target.value as "owner" | "reviewer" | "admin";
                            try {
                              await api.updateUserRole({ id: u.id, role: nextRole, authToken });
                              queryClient.invalidateQueries({ queryKey: ["users"] }); flash(`${u.name} is now ${nextRole}.`);
                            } catch (err) {
                              queryClient.invalidateQueries({ queryKey: ["users"] });
                              flash(`Could not change ${u.name}'s role: ${errText(err, "try again")}`);
                            }
                          }}>
                          <option value="owner">Owner</option><option value="reviewer">Reviewer</option><option value="admin">Administrator</option>
                        </select>
                        <button type="button" className={btn} disabled={role !== "admin" || session?.user.id === u.id}
                          aria-label={`${u.active ? "Deactivate" : "Reactivate"} user ${u.name}`}
                          onClick={async () => {
                            try {
                              await api.setUserActive({ id: u.id, active: !u.active, authToken });
                              queryClient.invalidateQueries({ queryKey: ["users"] });
                              flash(u.active ? `${u.name} deactivated — sign-in blocked, sessions revoked.` : `${u.name} reactivated — they can sign in again.`);
                            } catch (err) { flash(`Could not ${u.active ? "deactivate" : "reactivate"} ${u.name}: ${errText(err, "try again")}`); }
                          }}>{u.active ? "Deactivate" : "Reactivate"}</button>
                        <button type="button" className={btn} disabled={role !== "admin" || session?.user.id === u.id} aria-label={`Remove user ${u.name}`}
                          onClick={async () => {
                            try {
                              await api.deleteUser({ id: u.id, authToken });
                              queryClient.invalidateQueries({ queryKey: ["users"] }); flash(`Removed ${u.name}.`);
                            } catch (err) { flash(`Could not remove ${u.name}: ${errText(err, "try again")}`); }
                          }}>Remove</button>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <input {...FIELDS.addUser.name} aria-label="New user name" placeholder="Name" value={newUser.name}
                      onChange={(e) => setNewUser({ ...newUser, name: e.target.value })} />
                    <input {...FIELDS.addUser.email} aria-label="New user email" placeholder="Email" value={newUser.email}
                      onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} />
                    <select aria-label="New user role" value={newUser.role}
                      onChange={(e) => setNewUser({ ...newUser, role: e.target.value as "owner" | "reviewer" | "admin" })}>
                      <option value="owner">Owner</option><option value="reviewer">Reviewer</option><option value="admin">Administrator</option>
                    </select>
                    <input {...FIELDS.addUser.password} aria-label="New user password" type="password" placeholder="Password (min 8 chars, salted PBKDF2 prototype hash)"
                      value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} />
                  </div>
                  <button type="button" className={`${btnActive} mt-2`}
                    disabled={role !== "admin" || !newUser.name.trim() || !newUser.email.trim() || newUser.password.length < 8 || addUserMut.isPending}
                    onClick={() => addUserMut.mutate()}>Add user</button>
                  <div className="mt-4 border-t border-[var(--border)] pt-3">
                    <p className="font-semibold">Check a stored password</p>
                    <p className="mt-0.5 text-[12.5px] text-[var(--dim)]">The same salted-PBKDF2 check login uses; upgrades any legacy
                      unsalted hash on success. Checking creates no session.</p>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <input {...FIELDS.verifyUserPassword.email} aria-label="Email for password check" placeholder="Email"
                        value={verifyPw.email} onChange={(e) => setVerifyPw({ ...verifyPw, email: e.target.value })} />
                      <input {...FIELDS.verifyUserPassword.password} aria-label="Password to check" type="password" placeholder="Password to check"
                        value={verifyPw.password} onChange={(e) => setVerifyPw({ ...verifyPw, password: e.target.value })} />
                    </div>
                    <button type="button" className={`${btn} mt-2`}
                      disabled={role !== "admin" || !verifyPw.email.trim() || !verifyPw.password}
                      onClick={async () => {
                        try {
                          const r = await api.verifyUserPassword({ email: verifyPw.email.trim(), password: verifyPw.password, authToken });
                          setVerifyPw({ email: verifyPw.email, password: "" });
                          flash(r.message);
                        } catch (err) { flash(`Password check failed: ${errText(err, "try again")}`); }
                      }}>Check password</button>
                  </div>
                </section>
                <section>
                  <h3 className="font-display text-[17px] tracking-[0.03em]">Gear catalog</h3>
                  <p className="mt-1 text-[var(--dim)]">Administrator-added items appear in the library under “Admin catalog”,
                    alongside the built-in cast, cameras, lenses, lights, mics, backdrops, furniture and props.</p>
                  <div className="mt-2 space-y-1.5">
                    {adminCatalogQuery.data?.items.length === 0 && <p className="text-[var(--dim)]">No administrator-added items yet.</p>}
                    {adminCatalogQuery.data?.items.map((ci) => (
                      <div key={ci.id} className="flex items-center gap-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                        <span className="flex-1"><strong>{ci.name}</strong> <span className="text-[var(--dim)]">{ci.kind} · {ci.widthFt}×{ci.depthFt} ft</span></span>
                        <button type="button" className={btn} disabled={role !== "admin"} aria-label={`Remove catalog item ${ci.name}`}
                          onClick={async () => {
                            try {
                              await api.deleteCatalogItem({ id: ci.id, authToken });
                              queryClient.invalidateQueries({ queryKey: ["catalog"] }); flash(`Removed ${ci.name} from the catalog.`);
                            } catch (err) { flash(`Could not remove ${ci.name}: ${errText(err, "try again")}`); }
                          }}>Remove</button>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <input {...FIELDS.addCatalogItem.name} aria-label="Catalog item name" placeholder="Item name — e.g. LED Tube 4ft"
                      value={newCatalog.name} onChange={(e) => setNewCatalog({ ...newCatalog, name: e.target.value })} />
                    <select aria-label="Catalog item type" value={newCatalog.kind}
                      onChange={(e) => setNewCatalog({ ...newCatalog, kind: e.target.value as Kind })}>
                      {["cast", "camera", "light", "grip", "set", "prop", "mic", "backdrop"].map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                    <label className="text-[12.5px] text-[var(--dim)]">Width ft
                      <input {...FIELDS.addCatalogItem.widthFt} aria-label="Catalog item width in feet" step={0.5} className="mt-0.5 w-full"
                        value={newCatalog.widthFt} onChange={(e) => setNewCatalog({ ...newCatalog, widthFt: Number(e.target.value) })} /></label>
                    <label className="text-[12.5px] text-[var(--dim)]">Depth ft
                      <input {...FIELDS.addCatalogItem.depthFt} aria-label="Catalog item depth in feet" step={0.5} className="mt-0.5 w-full"
                        value={newCatalog.depthFt} onChange={(e) => setNewCatalog({ ...newCatalog, depthFt: Number(e.target.value) })} /></label>
                  </div>
                  <button type="button" className={`${btnActive} mt-2`}
                    disabled={role !== "admin" || !newCatalog.name.trim() || addCatalogMut.isPending}
                    onClick={() => addCatalogMut.mutate()}>Add to catalog</button>
                </section>
              </div>
            )}

            {modal === "wow" && (
              <div className="space-y-5">
                <div className="relative overflow-hidden rounded-[3px] border border-[#453a26] bg-[#171310] px-5 py-5 text-[#fff7e8]">
                  <div className="relative flex flex-wrap items-center gap-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#f5b95e]">Future Scope demo · prototyped</p>
                      <p className="mt-1 max-w-lg text-[13.5px] leading-relaxed text-[#e8dcc2]">
                        Chapter 1 lists 3D preview and AI lighting as future scope. This studio prototypes
                        that future — presentation tour, camera-movement playback, 3D orbit, AI lighting
                        suggestions, before/after and a storyboard poster — on top of the unchanged core.
                      </p>
                    </div>
                    <button type="button" aria-label="Present to class from Next Level Studio"
                      className=" flex items-center gap-2 rounded-[3px] px-6 py-3 text-[14px] font-bold text-[#fff7e8] bg-[#96450a] hover:bg-[#7e3a08]"
                      onClick={openPresentation}><IconMemo name="present" size={17} /> Present to Class</button>
                  </div>
                  <div className="relative mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                    <StatCounterMemo dark value={anglesCovered} label="Angles on cast" sub={`of ${cameras.length} cameras`} />
                    <StatCounterMemo dark value={lightingScore} label="Lighting score" sub="of 100" />
                    <StatCounterMemo dark value={echoScore} label="Echo score" sub={`RT60 ${acoustics.rt60.toFixed(2)}s`} />
                    <StatCounterMemo dark value={shotCount} label="Shots planned" />
                    <StatCounterMemo dark value={budgetUsed} label="Gear cost" format={(n) => fmtINR(Math.round(n))} sub={`${budgetPct}% of budget`} />
                    <StatCounterMemo dark value={items.length} label="Objects" sub="on the plan" />
                  </div>
                </div>

                <section aria-label="Camera movement playback">
                  <h3 className="font-display text-[19px] tracking-[0.03em]">Camera movement playback</h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-[var(--dim)]">
                    One click writes the keyframes and rolls: the preview, floor plan and timecode move
                    together like a real shoot. {vfCam ? <>Preview camera: <strong className="text-[var(--text)]">{vfCam.label}</strong>.</> : "Add a camera to roll."}
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5" role="group" aria-label="Camera movement presets in Next Level Studio">
                    {([["dolly", "Dolly-in"], ["pan", "Pan sweep"], ["orbit", "Orbit arc"], ["walk", "Actor walk + track"]] as const).map(([kind, label]) => (
                      <button key={kind} type="button" disabled={!canEdit}
                        aria-label={`Apply ${label.replace("", "").toLowerCase()} movement and play`}
                        className="rounded-[3px] bg-[var(--accent-soft)] px-4 py-2 text-[13px] font-bold text-[var(--accent)] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out hover:bg-[#fbe3ba] disabled:opacity-40"
                        onClick={() => applyMovePreset(kind)}>{label}</button>
                    ))}
                  </div>
                  <div className="mt-3 overflow-hidden rounded-[4px] bg-black shadow-[7px_7px_0_rgba(29,25,18,0.18)] ring-1 ring-black/40">
                    <ViewfinderMemo cam={vfCam ? (renderedItems.find((i) => i.id === vfCam.id) ?? vfCam) : null}
                      items={renderedItems} scene={scene} dof={dof} guides={guides} grain={grain}
                      exposure={vfCam ? exposureStops(vfCam) : undefined} movingIds={movingIds} />
                  </div>
                  <div className="mt-2.5">
                    <RecBar playing={playing} time={time} length={scene.length} moveLabel={moveLabel}
                      onToggle={() => { if (!playing && time >= scene.length) setTime(0); setPlaying(!playing); }} />
                  </div>
                  <input type="range" min={0} max={scene.length} step={0.1} value={time}
                    aria-label="Scrub camera movement timeline" className="mt-1 w-full"
                    onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} />
                </section>

                <section aria-label="3D orbit preview">
                  <h3 className="font-display text-[19px] tracking-[0.03em]">3D orbit preview <span className="text-[12px] font-sans font-bold uppercase tracking-[0.12em] text-[var(--accent)]">Future Scope</span></h3>
                  <p className="mb-2.5 mt-1 text-[13px] leading-relaxed text-[var(--dim)]">
                    Your floor plan, standing up in space. Drag to orbit the set — walls, furniture,
                    people, camera cones and light cones all in 3D.
                  </p>
                  <Orbit3DMemo items={renderedItems} scene={scene} autoSpin movingIds={movingIds} />
                </section>

                <section aria-label="AI lighting assistant and before after">
                  <h3 className="font-display text-[19px] tracking-[0.03em]">AI Lighting Assistant <span className="text-[12px] font-sans font-bold uppercase tracking-[0.12em] text-[var(--accent)]">Future Scope</span></h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-[var(--dim)]">
                    Pick the job — lights glide into place with the reasoning, driven by the Chapter 1
                    inverse-square estimate. Then drag the before/after slider to prove it.
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5" role="group" aria-label="AI lighting goal in Next Level Studio">
                    {([["portrait", "Portrait"], ["podcast", "Podcast"], ["product", "Product"]] as const).map(([goal, label]) => (
                      <button key={goal} type="button" disabled={aiBusy || !canEdit}
                        aria-label={`Apply AI lighting for ${goal} in Next Level Studio`}
                        className={`rounded-[3px] px-4 py-2 text-[13px] font-bold ring-1 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out disabled:opacity-45 ${aiGoal === goal && aiNote
                          ? "text-[var(--on-accent)] ring-transparent bg-[#96450a]"
                          : "bg-[var(--accent-soft)] text-[var(--accent)] ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)] hover:bg-[#fbe3ba]"}`}
                        onClick={() => applyAiLighting(goal)}>{aiBusy && aiGoal === goal ? "Lighting…" : label}</button>
                    ))}
                  </div>
                  {aiNote && <p className="ss-pop mt-2.5 rounded-[4px] bg-[var(--accent-soft)] px-4 py-3 text-[13px] leading-relaxed text-[#7c4a12] ring-1 ring-[color-mix(in_srgb,var(--accent-bright)_30%,transparent)]">{aiNote}</p>}
                  <div className="mt-3">
                    <BeforeAfterMemo cam={vfCam ? (renderedItems.find((i) => i.id === vfCam.id) ?? vfCam) : null}
                      items={renderedItems} scene={scene} exposure={vfCam ? exposureStops(vfCam) : undefined} movingIds={movingIds} />
                  </div>
                </section>

                <section aria-label="Export poster and summary" className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <h3 className="font-display text-[19px] tracking-[0.03em]">Take it to class</h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-[var(--dim)]">
                    A designed storyboard poster for your slides or printout, and a shareable summary
                    of the whole set — coverage, scores, budget and call details.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={btnActive} onClick={downloadPosterPDF}>Storyboard poster PDF</button>
                    <button type="button" className="rounded-[3px] border border-[var(--border-strong)] bg-[var(--surface)] px-5 py-2 text-[13px] font-bold hover:border-[var(--accent-bright)] hover:text-[var(--accent)]"
                      onClick={() => void copySummary()}>Copy presentation summary</button>
                    <button type="button" className="rounded-[3px] border border-[var(--border-strong)] bg-[var(--surface)] px-5 py-2 text-[13px] font-bold hover:border-[var(--accent-bright)] hover:text-[var(--accent)]"
                      onClick={() => { downloadCallSheetPDF(); }}>Call sheet PDF</button>
                  </div>
                </section>
              </div>
            )}

            {modal === "compare" && (() => {
              const side = (cfg: typeof cmpA, setCfg: typeof setCmpA, tag: string) => {
                const body = bodyById(cfg.bodyId);
                const lens = lensById(cfg.lensId);
                const focal = Math.min(lens.maxF, Math.max(lens.minF, cfg.focal));
                const crop = Math.max(body.crop, lens.coverage);
                const fov = 2 * Math.atan(body.sensorW / crop / (2 * focal)) / D2R;
                return { body, lens, focal, crop, fov, setCfg, tag,
                  buy: body.price + lens.price, rent: body.rent + lens.rent };
              };
              const A = side(cmpA, setCmpA, "A"), B = side(cmpB, setCmpB, "B");
              const rows: [string, string, string][] = [
                ["Sensor", A.body.sensor, B.body.sensor],
                ["Mount / fit", `${A.body.mount} · ${lensFit(A.body, A.lens) ?? "no fit"}`, `${B.body.mount} · ${lensFit(B.body, B.lens) ?? "no fit"}`],
                ["Lens range", `${focalRange(A.lens)} · f/${A.lens.maxAp}`, `${focalRange(B.lens)} · f/${B.lens.maxAp}`],
                ["At focal", `${A.focal}mm → ${Math.round(A.focal * A.crop)}mm equiv`, `${B.focal}mm → ${Math.round(B.focal * B.crop)}mm equiv`],
                ["Field of view", `${A.fov.toFixed(1)}° horizontal`, `${B.fov.toFixed(1)}° horizontal`],
                ["Crop factor", `${A.crop.toFixed(2)}×`, `${B.crop.toFixed(2)}×`],
                ["Max ISO", A.body.maxIso.toLocaleString("en-IN"), B.body.maxIso.toLocaleString("en-IN")],
                ["Note", A.body.note, B.body.note],
                ["Buy (body + lens)", fmtINR(A.buy), fmtINR(B.buy)],
                ["Rent / day", fmtINR(A.rent), fmtINR(B.rent)],
                [`Rent × ${shootDays} days`, fmtINR(A.rent * shootDays), fmtINR(B.rent * shootDays)],
              ];
              const picker = (cfg: typeof cmpA, setCfg: typeof setCmpA, tag: string) => {
                const body = bodyById(cfg.bodyId);
                const lens = lensById(cfg.lensId);
                const focal = Math.min(lens.maxF, Math.max(lens.minF, cfg.focal));
                return (
                  <div className="border border-[var(--border-strong)] bg-[var(--surface)] p-4">
                    <p className="ss-kicker text-[var(--accent)]">Combo {tag}</p>
                    <label className="mt-3 block text-[12px] font-bold text-[var(--dim)]">Camera body
                      <select aria-label={`Compare combo ${tag} camera body`} className="mt-1 w-full" value={cfg.bodyId}
                        onChange={(e) => {
                          const nb = bodyById(e.target.value);
                          const keep = lensFit(nb, lens) !== null;
                          setCfg({ bodyId: nb.id, lensId: keep ? lens.id : nb.defaultLens,
                            focal: keep ? focal : Math.min(lensById(nb.defaultLens).maxF, Math.max(lensById(nb.defaultLens).minF, focal)) });
                        }}>
                        {BODY_BRAND_ORDER.map((brand) => (
                          <optgroup key={brand} label={brand}>
                            {BODIES.filter((b) => b.brand === brand).map((b) => (
                              <option key={b.id} value={b.id}>{b.name}</option>))}
                          </optgroup>
                        ))}
                      </select></label>
                    <label className="mt-3 block text-[12px] font-bold text-[var(--dim)]">Lens (compatible only)
                      <select aria-label={`Compare combo ${tag} lens`} className="mt-1 w-full" value={cfg.lensId}
                        onChange={(e) => {
                          const nl = lensById(e.target.value);
                          setCfg({ ...cfg, lensId: nl.id, focal: Math.min(nl.maxF, Math.max(nl.minF, focal)) });
                        }}>
                        {compatibleLenses(body).map(({ lens: l, fit }) => (
                          <option key={l.id} value={l.id}>{l.name}{fit === "adapter" ? " (adapter)" : ""}</option>))}
                      </select></label>
                    <label className="mt-3 block text-[12px] font-bold text-[var(--dim)]">
                      Focal length — {focal}mm
                      <input aria-label={`Compare combo ${tag} focal length`} type="range"
                        min={lens.minF} max={lens.maxF} step={1} className="w-full" value={focal}
                        disabled={lens.minF === lens.maxF}
                        onChange={(e) => setCfg({ ...cfg, focal: Number(e.target.value) })} />
                    </label>
                    {vfCam && canEdit && (
                      <button type="button" className={`${btn} !px-0`} aria-label={`Attach combo ${tag} to ${vfCam.label}`}
                        onClick={() => { attachBody(vfCam, cfg.bodyId); attachLens(vfCam, cfg.lensId); setModal(null); setScreen("editor"); }}>
                        Attach to {vfCam.label} →</button>
                    )}
                  </div>
                );
              };
              return (
                <div className="text-[13.5px]">
                  <p className="leading-relaxed text-[var(--dim)]">
                    Two real body + lens combinations, same maths as the simulator — crop, field of view and
                    India buy/rent reference prices. Drag the focal sliders and watch the frame change.</p>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    {picker(cmpA, setCmpA, "A")}
                    {picker(cmpB, setCmpB, "B")}
                  </div>
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full min-w-[520px] border-collapse text-left text-[13px]">
                      <thead>
                        <tr className="border-b-2 border-[var(--ink)]">
                          <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--dim)]">Measure</th>
                          <th className="py-2 pr-3">A · {A.body.name}<span className="block font-normal text-[var(--dim)]">{A.lens.short} @ {A.focal}mm</span></th>
                          <th className="py-2">B · {B.body.name}<span className="block font-normal text-[var(--dim)]">{B.lens.short} @ {B.focal}mm</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(([label, a, b]) => (
                          <tr key={label} className="border-b border-[var(--border)]">
                            <th className="py-2 pr-3 font-semibold text-[var(--dim)]">{label}</th>
                            <td className="py-2 pr-3">{a}</td><td className="py-2">{b}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-3 border-l-2 border-[var(--accent-bright)] pl-3.5 leading-relaxed text-[var(--dim)]">
                    <strong className="text-[var(--text)]">Reading it:</strong>{" "}
                    {A.fov > B.fov
                      ? `Combo A sees wider (${A.fov.toFixed(0)}° vs ${B.fov.toFixed(0)}°) — better in a small room; combo B isolates the subject more.`
                      : B.fov > A.fov
                        ? `Combo B sees wider (${B.fov.toFixed(0)}° vs ${A.fov.toFixed(0)}°) — better in a small room; combo A isolates the subject more.`
                        : "Both combos frame almost identically at these focal lengths — decide on price, ISO and mount."}{" "}
                    {A.rent === B.rent ? "Rent is identical per day."
                      : `${A.rent < B.rent ? "A" : "B"} rents for ${fmtINR(Math.abs(A.rent - B.rent))}/day less.`}
                  </p>
                </div>
              );
            })()}

            {modal === "recipes" && (
              <div className="text-[13.5px]">
                <p className="leading-relaxed text-[var(--dim)]">
                  Named lighting looks with real positions, power and colour temperature.
                  One click arranges them around {subject ? <strong className="text-[var(--text)]">{subject.label}</strong> : "your subject"}
                  {" "}— one undo step (Ctrl/⌘+Z) brings your old rig back.</p>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {LIGHT_RECIPES.map((r, i) => (
                    <article key={r.name} className="card-lift flex flex-col border border-[var(--border-strong)] bg-[var(--surface)] p-4 hover:border-[var(--ink)]">
                      <p className="flex items-baseline gap-2.5">
                        <span aria-hidden className="font-mono text-[11px] font-semibold text-[var(--accent)]">R.{String(i + 1).padStart(2, "0")}</span>
                        <span className="font-display text-[18px] font-semibold leading-tight">{r.name}</span>
                      </p>
                      <p className="mt-0.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-[var(--faint)]">{r.mood} · {r.ratio}</p>
                      {/* top-down recipe diagram: subject centre, camera below */}
                      <svg viewBox="-10 -10 20 20" className="mx-auto mt-2 h-24 w-24" role="img"
                        aria-label={`${r.name} light positions around the subject`}>
                        <rect x="-10" y="-10" width="20" height="20" fill="#f3ead6" />
                        {r.lights.map((l) => (
                          <g key={l.label}>
                            <line x1={l.dx} y1={-l.dy} x2="0" y2="0" stroke="#bc5c0d" strokeOpacity="0.45" strokeWidth="0.35" />
                            <circle cx={l.dx} cy={-l.dy} r={0.9 + l.power / 320}
                              fill={l.tempK > 6200 ? "#7aa2d6" : "#e8a33d"} stroke="#1d1912" strokeWidth="0.25" />
                          </g>
                        ))}
                        <circle cx="0" cy="0" r="1.5" fill="#b3352b" stroke="#1d1912" strokeWidth="0.25" />
                        <path d="M-1.6 9.2 L0 7.2 L1.6 9.2 Z" fill="#2f5aa8" />
                      </svg>
                      <p className="mt-1 flex-1 leading-relaxed text-[var(--dim)]">{r.desc}</p>
                      <p className="mt-2 font-mono text-[11px] leading-relaxed text-[var(--dim)]">
                        {r.lights.map((l) => `${l.label} ${l.power}W ${l.tempK}K`).join(" · ")}
                      </p>
                      <button type="button" className={`${btnActive} mt-3 self-start`} disabled={!canEdit}
                        aria-label={`Apply ${r.name} lighting recipe`} onClick={() => applyRecipe(r)}>
                        Apply recipe</button>
                    </article>
                  ))}
                </div>
              </div>
            )}

            {modal === "report" && (
              <div className="text-[13.5px]">
                <div className="flex flex-wrap items-center gap-3">
                  <p className="min-w-0 flex-1 leading-relaxed text-[var(--dim)]">
                    The full project story on paper: Chapter 1 summary, this set's live numbers,
                    plan and frame, and FR-01–FR-05 traceability. Download it for the professor,
                    or read the print view below.</p>
                  <button type="button" className={btnActive} onClick={downloadReportPDF}>
                    <span className="flex items-center gap-2"><IconMemo name="download" size={15} /> Download report PDF</span>
                  </button>
                </div>
                <div className="mt-5 border border-[var(--border-strong)] bg-[#fffdf4] p-5 text-[#1d1912] shadow-[7px_7px_0_rgba(29,25,18,0.12)] sm:p-7">
                  <p className="ss-kicker text-[var(--accent)]">StudioSim · Project report</p>
                  <h3 className="font-display mt-2 text-[30px] font-semibold leading-tight">{scene.name}</h3>
                  <p className="mt-1 font-mono text-[11.5px] text-[#6e6350]">
                    Dhyey V. Seta · ku2407u1042 · B.Tech CSE Cybersecurity, Karnavati University<br />
                    Software Engineering — Chapter 1: Software Development Approach for StudioSim</p>
                  <div className="ss-rule-double mt-4" aria-hidden />
                  <div className="mt-5 grid gap-5 lg:grid-cols-2">
                    <figure>
                      <span className="ss-filmstrip block" aria-hidden />
                      <span className="block aspect-[16/10] overflow-hidden border-x border-[var(--border)]">
                        <MiniPlanMemo doc={doc} /></span>
                      <span className="ss-filmstrip block" aria-hidden />
                      <figcaption className="pt-2 font-mono text-[11px] text-[#6e6350]">
                        Fig. 1 — Floor plan: {items.length} objects, room {ftToM(scene.roomL).toFixed(1)} × {ftToM(scene.roomW).toFixed(1)} m</figcaption>
                    </figure>
                    <figure>
                      <span className="block aspect-[16/10] overflow-hidden border border-[var(--border)] bg-[#171310]">
                        <ViewfinderMemo cam={vfCam} items={renderedItems} scene={scene} dof={dof} guides={guides}
                          exposure={vfCam ? exposureStops(vfCam) : undefined} grain={false} /></span>
                      <figcaption className="pt-2 font-mono text-[11px] text-[#6e6350]">
                        Fig. 2 — {vfCam ? `${vfCam.label}: ${bodyById(vfCam.bodyId).name} + ${lensById(vfCam.lensId).name} @ ${vfCam.focal}mm, FOV ${fovDeg(vfCam).toFixed(1)}°` : "Add a camera to render its frame"}</figcaption>
                    </figure>
                  </div>
                  <div className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
                    <StatCounterMemo value={anglesCovered} label="Angles on cast" sub={`of ${cameras.length} cameras`} />
                    <StatCounterMemo value={lightingScore} label="Lighting score" sub="of 100" />
                    <StatCounterMemo value={echoScore} label="Echo score" sub={`RT60 ${acoustics.rt60.toFixed(2)}s`} />
                    <StatCounterMemo value={budgetPct} label="Budget used" format={(n) => `${Math.round(n)}%`} sub={fmtINR(budgetUsed)} />
                  </div>
                  <h4 className="font-display mt-7 text-[20px] font-semibold">The point of the project</h4>
                  <p className="mt-1.5 leading-relaxed text-[#4a4234]">
                    Plan the shoot before you roll. StudioSim moves the expensive mistakes off the set and
                    onto the screen, where they are free — block cast, cameras and lights, preview the exact
                    frame, check lighting and podcast echo, then walk on set with a shot list and call sheet.
                    Built with Agile Scrum + Prototyping over six sprints plus a buffer, because requirements
                    for a visual tool change once users see the prototype.</p>
                  <h4 className="font-display mt-6 text-[20px] font-semibold">Requirement traceability</h4>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[560px] border-collapse text-left text-[12.5px]">
                      <thead><tr className="border-b-2 border-[#1d1912]">
                        <th className="py-1.5 pr-3">ID</th><th className="py-1.5 pr-3">Requirement</th><th className="py-1.5">Where it lives</th>
                      </tr></thead>
                      <tbody>
                        {FR_TRACE.map(([id, what, where]) => (
                          <tr key={id} className="border-b border-[#ddd1b6]">
                            <td className="py-1.5 pr-3 font-mono font-semibold text-[var(--accent)]">{id}</td>
                            <td className="py-1.5 pr-3">{what}</td><td className="py-1.5 text-[#6e6350]">{where}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <h4 className="font-display mt-6 text-[20px] font-semibold">Formulas</h4>
                  <p className="mt-1.5 font-mono text-[12px] leading-relaxed text-[#4a4234]">
                    FOV = 2 · atan(sensor width / 2 · focal) · Lighting ≈ power × intensity × cos(aim) / distance² ·
                    RT60 = 0.161 × volume / absorption</p>
                  <p className="mt-6 border-t border-[#ddd1b6] pt-3 font-mono text-[11px] text-[#6e6350]">
                    Generated by StudioSim — plan the shoot before you roll.</p>
                </div>
              </div>
            )}

            {modal === "history" && (
              <div className="text-[13.5px]">
                <p className="leading-relaxed text-[var(--dim)]">
                  Every meaningful edit, newest first. Jump straight back to any state —
                  redo (Ctrl/⌘+Shift+Z) still brings you forward.</p>
                {past.length === 0 && future.length === 0 && (
                  <div className="mt-4 border border-dashed border-[var(--border-strong)] px-5 py-6">
                    <p className="font-display text-[18px] font-semibold">Nothing to undo yet</p>
                    <p className="mt-1 text-[var(--dim)]">Move a light, attach a lens or apply a recipe — each step will be listed here.</p>
                  </div>
                )}
                {past.length > 0 && (
                  <ol className="mt-4" aria-label="Undo history, newest first">
                    {[...past].reverse().map((entry, ri) => {
                      const index = past.length - 1 - ri;
                      return (
                        <li key={`${entry.at}-${index}`} className="flex items-center gap-3 border-t border-[var(--border)] py-2 last:border-b">
                          <span aria-hidden className="w-8 shrink-0 font-mono text-[11px] font-semibold text-[var(--faint)]">
                            {String(ri + 1).padStart(2, "0")}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-semibold">{entry.label}</span>
                            <span className="block font-mono text-[10.5px] text-[var(--dim)]">
                              {new Date(entry.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>
                          </span>
                          <button type="button" className={btn} aria-label={`Jump back to before ${entry.label}`}
                            onClick={() => { jumpHistory(index); }}>
                            Jump here</button>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {future.length > 0 && (
                  <p className="mt-3 text-[12.5px] text-[var(--dim)]">
                    {future.length} undone step{future.length === 1 ? "" : "s"} available to redo: {future.map((f) => f.label).join(" · ")}</p>
                )}
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" className={btn} disabled={!past.length} onClick={undo}>↩ Undo last</button>
                  <button type="button" className={btn} disabled={!future.length} onClick={redo}>↪ Redo</button>
                  <button type="button" className={btn} onClick={() => setModal("help")}>All shortcuts (?)</button>
                </div>
              </div>
            )}

            {modal === "help" && (
              <div className="space-y-3 text-[13.5px] leading-relaxed text-[var(--dim)]">
                <p><strong className="text-[var(--text)]">1. Block the scene.</strong> Click cast, cameras and lights in the Library (or drag them onto the grid), then drag them into place. The ↻ handle rotates; cones show what each camera sees and where each light falls.</p>
                <p><strong className="text-[var(--text)]">2. Build the space.</strong> Use the Wall and Road tools to drag-draw the set, or drop in sofas, doors, windows and cars from Set. Templates give you a room, a street, a dialogue triangle or a stage.</p>
                <p><strong className="text-[var(--text)]">3. Check the frame.</strong> The Viewfinder renders the selected camera’s shot — select a camera and pick its body and lens from the grouped dropdowns (bodies by brand, lenses by type, with search inside — Canon R5, Sony FX3, ARRI ALEXA Mini LF…); mount compatibility, crop factor and focal range drive the cone, frame and exposure. Checks flags crossed 180° lines, empty frames and mis-aimed lights.</p>
                <p><strong className="text-[var(--text)]">4. Animate it.</strong> Select an actor or camera, press Set Key, scrub the timeline, move it, Set Key again — then Play to preview the move as an animatic.</p>
                <p><strong className="text-[var(--text)]">5. Take it to set.</strong> Build the Shot List, preview the Storyboard, download the call sheet PDF, and export the floor plan as PNG, the shot list as CSV, or the whole scene as JSON. Autosave runs every 30 seconds; Save keeps named scenes for later.</p>
                <p><strong className="text-[var(--text)]">Roles &amp; sharing.</strong> Owner edits and shares, Reviewer views/comments/approves read-only, Administrator manages users and the gear catalog. Sign in on the Login page — Owner, Reviewer and Admin demo accounts are one tap. Share codes are hard to guess and revocable. Login and roles are implemented as a local prototype — accounts in this Space's database, salted PBKDF2 passwords, random session tokens and role checks in the server actions, with public demo accounts for the class demo. Demo sessions are isolated to sets created by demo accounts — never legacy or registered users' sets — and the demo Administrator cannot manage real users or the shared catalog, and registered Owners see only their own sets. Production authentication (bcrypt/Argon2, email verification, rate limiting) is future work. Room length/width run 2–30 m and height 2–6 m, and objects stay inside the room. See <strong className="text-[var(--text)]">Project</strong> for the Chapter 1 approach behind StudioSim.</p>
                <p><strong className="text-[var(--text)]">Next Level (Future Scope demo).</strong> Chapter 1 keeps 3D preview and AI lighting in future scope — the <strong className="text-[var(--text)]">Present</strong> button tours the whole product full-screen for a projector (problem → solution → FR-01–FR-05 demo → SDLC → future scope; ←/→ or Space to move, N for speaker notes, F fullscreen, Esc exit), and <strong className="text-[var(--text)]">Next Level Studio</strong> prototypes camera-movement playback (dolly/pan/orbit/actor-walk with REC timecode), a drag-to-orbit 3D preview, an AI lighting assistant for portrait/podcast/product, a before/after lighting slider, live stats and a storyboard poster PDF.</p>
                <div>
                  <p className="ss-kicker text-[var(--accent)]">Keyboard shortcuts</p>
                  <dl className="mt-2">
                    {SHORTCUTS.map(([keys, what]) => (
                      <div key={keys} className="flex items-baseline gap-4 border-t border-[var(--border)] py-1.5 last:border-b">
                        <dt className="w-44 shrink-0"><span className="ss-kbd text-[var(--text)]">{keys}</span></dt>
                        <dd className="text-[13px]">{what}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2.5 text-[12.5px]">Scroll zooms to the cursor, right-drag (or middle-drag) pans, and the side panels resize by dragging their inner edge.</p>
                  <button type="button" className={`${btn} mt-1 !px-0`} onClick={() => setModal("history")}>
                    Open undo history ({past.length} step{past.length === 1 ? "" : "s"} back, {future.length} forward) →</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== Global search palette (Ctrl/⌘+K) ===== */}
      {searchOpen && (
        <div className="ss-backdrop fixed inset-0 z-[70] flex items-start justify-center bg-[#241a0c]/55 p-3 pt-[8vh] sm:p-6 sm:pt-[10vh]"
          role="dialog" aria-modal="true" aria-label="Search StudioSim"
          onClick={(e) => { if (e.target === e.currentTarget) setSearchOpen(false); }}>
          <div className="ss-rise w-full max-w-2xl border border-[var(--ink)] bg-[var(--surface)] shadow-[8px_8px_0_rgba(29,25,18,0.25)]">
            <div className="flex items-center gap-3 border-b-2 border-[var(--ink)] px-4 py-3">
              <span className="text-[var(--accent)]"><IconMemo name="search" size={20} /></span>
              <input aria-label="Search sets, templates, gear, camera bodies and lenses"
                type="text" autoFocus value={searchQuery} placeholder="Search sets, templates, gear, Canon R5, 85mm…"
                className="min-w-0 flex-1 !border-transparent !bg-transparent text-[16px] font-medium shadow-none focus:shadow-none"
                onChange={(e) => { setSearchQuery(e.target.value); setSearchIdx(0); }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setSearchIdx((i) => Math.min(searchHits.length - 1, i + 1)); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setSearchIdx((i) => Math.max(0, i - 1)); }
                  else if (e.key === "Enter") { const hit = searchHits[searchIdx]; if (hit) runSearchHit(hit); }
                  else if (e.key === "Escape") setSearchOpen(false);
                }} />
              <span aria-hidden className="ss-kbd text-[var(--dim)]">Esc</span>
              <button type="button" aria-label="Close search" onClick={() => setSearchOpen(false)}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-[3px] bg-[var(--surface2)] font-bold text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)]">✕</button>
            </div>
            <div className="max-h-[58vh] overflow-y-auto overscroll-contain" role="listbox" aria-label="Search results">
              {searchHits.length === 0 && (
                <div className="px-5 py-8 text-center">
                  <p className="font-display text-[19px] font-semibold">Nothing matches “{searchQuery}”</p>
                  <p className="mt-1 text-[13px] text-[var(--dim)]">Try a set name, a template, “softbox”, “Canon”, or “85mm”.</p>
                </div>
              )}
              {searchHits.map((hit, i) => (
                <div key={hit.key}>
                  {(i === 0 || searchHits[i - 1]!.group !== hit.group) && (
                    <p className="ss-kicker sticky top-0 bg-[var(--surface2)] px-4 py-1.5 !text-[10px] text-[var(--accent)]">{hit.group}</p>
                  )}
                  <button type="button" role="option" aria-selected={i === searchIdx}
                    aria-label={`${hit.title} — ${hit.sub}`}
                    className={`flex w-full items-baseline gap-3 px-4 py-2.5 text-left ${i === searchIdx ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface2)]"}`}
                    onMouseEnter={() => setSearchIdx(i)}
                    onClick={() => runSearchHit(hit)}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-bold">{hit.title}</span>
                      <span className="block truncate text-[12px] text-[var(--dim)]">{hit.sub}</span>
                    </span>
                    {i === searchIdx && <span aria-hidden className="shrink-0 font-mono text-[11px] font-semibold text-[var(--accent)]">Enter ↵</span>}
                  </button>
                </div>
              ))}
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-[var(--border)] px-4 py-2.5 font-mono text-[10.5px] text-[var(--dim)]">
              <span>↑↓ move</span><span>Enter open / add / attach</span><span>Esc close</span>
              <span className="ml-auto">{searchHits.length} result{searchHits.length === 1 ? "" : "s"}</span>
            </p>
          </div>
        </div>
      )}

      {/* ===== Cinematic Presentation Mode (Future Scope demo) ===== */}
      {presentOpen && (() => {
        const meta = presentMeta[presentStep] ?? presentMeta[0]!;
        const isIntro = presentStep === 0;
        const isFinale = presentStep === PRESENT_STEPS - 1;
        const vfRendered = vfCam ? (renderedItems.find((i) => i.id === vfCam.id) ?? vfCam) : null;
        const frameShots = (shots.length ? shots
          : cameras.map((c) => ({ id: c.id, cameraId: c.id, name: c.label, notes: "", status: "planned" }))).slice(0, 4);
        const chipBtn = "rounded-[3px] border border-[#57492e] bg-transparent px-4 py-2 text-[13px] font-bold text-[#eec27a] hover:border-[#f5b95e] hover:bg-[#2a2216] disabled:opacity-40";
        const card = "rounded-[3px] border border-[#453a26] bg-[#1e1810] p-5";
        const planVisual = (
          <figure className="border border-[#57492e] bg-[#f3efe3] p-2 pb-0 shadow-[8px_8px_0_rgba(0,0,0,0.35)]">
            <span className="ss-filmstrip block" aria-hidden />
            <div className="aspect-[16/10] overflow-hidden"><MiniPlanMemo doc={{ ...doc, items: renderedItems }} /></div>
            <span className="ss-filmstrip block" aria-hidden />
            <figcaption className="flex flex-wrap items-baseline gap-x-3 px-1.5 py-3 text-[#1d1912]">
              <span className="font-display text-[17px] font-semibold">{scene.name}</span>
              <span className="font-mono text-[11px] text-[#6e6350]">{items.length} objects · {cameras.length} cameras · {cast.length} cast · {lights.length} lights · {mics.length} mics</span>
            </figcaption>
          </figure>
        );
        const visual = (() => {
          switch (presentStep) {
            case 1: /* The problem — where the money leaks */
              return (
                <div className={card}>
                  <p className="ss-kicker text-[#f5b95e]">The expensive way — today</p>
                  <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[13px] font-bold">
                    {["Book studio ₹", "Rig lights", "Discover wrong lens / flat light", "Re-rig everything", "Overtime ₹₹"].map((s, i, arr) => (
                      <span key={s} className="flex items-center gap-1.5">
                        <span className={`rounded-[2px] border px-3 py-2 ${i >= 2 ? "border-[#8a3a32] bg-[#2e1a16] text-[#ffb4ab]" : "border-[#453a26] bg-[#2a2216] text-[#f0e3c4]"}`}>{s}</span>
                        {i < arr.length - 1 && <span aria-hidden className="text-[#cbbd9d]">→</span>}
                      </span>
                    ))}
                  </div>
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    {([["clock", "Time", "Booked hours burn while re-rigging"], ["chart", "Money", "Rentals + overtime for preventable fixes"],
                      ["camera", "Wrong lens", "Frame doesn't fit the room — found too late"], ["sun", "Lighting guess", "Flat or harsh, discovered on the monitor"],
                      ["eye", "Blind approval", "Client can't picture the set beforehand"], ["volume", "Podcast echo", "Room sound + angles guessed until record"]] as const).map(([icon, t, d]) => (
                      <div key={t} className="border-t border-[#453a26] py-3.5 pr-3">
                        <p className="flex items-center gap-2 text-[15px] font-bold text-[#fff7e8]">
                          <span className="text-[#f5b95e]"><IconMemo name={icon} size={17} strokeWidth={1.5} /></span>{t}</p>
                        <p className="mt-1 text-[12.5px] leading-relaxed text-[#cbbd9d]">{d}</p>
                      </div>
                    ))}
                  </div>
                  <p className="font-display mt-2 border-l-2 border-[#b3352b] pl-4 text-[17px] italic text-[#ffb4ab]">
                    Every mistake is found at the most expensive possible moment.</p>
                </div>
              );
            case 2: /* Who it's for — personas */
              return (
                <div className="grid gap-3 sm:grid-cols-2">
                  {([["camera", "Photographer", "Owner", "“Will this lens and lighting work in that room?”", "Builds, lights and frames the set virtually"],
                    ["mic", "Podcaster", "Owner", "“Will it echo? Do the angles cover both of us?”", "Mic placement, echo score, angle suggestions"],
                    ["users", "Client", "Reviewer", "“What am I actually paying for?”", "Opens the share link, comments, approves"],
                    ["building", "Studio owner", "Reviewer", "“Does their layout fit my space?”", "Checks the plan against the real room"]] as const).map(([icon, who, role, q, gets], i) => (
                    <div key={who} className={`${card} ss-fade-up`} style={{ animationDelay: `${i * 120}ms` }}>
                      <p className="flex items-center gap-2.5 text-[#fff7e8]">
                        <span className="text-[#f5b95e]"><IconMemo name={icon} size={20} strokeWidth={1.5} /></span>
                        <span className="font-display text-[20px] font-semibold">{who}</span>
                        <span className="ml-auto rounded-[2px] border border-[#f5b95e]/50 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#eec27a]">{role}</span></p>
                      <p className="font-display mt-2.5 text-[16px] italic leading-relaxed text-[#eec27a]">{q}</p>
                      <p className="mt-1.5 text-[13px] leading-relaxed text-[#cbbd9d]">{gets}</p>
                    </div>
                  ))}
                  <p className="text-[13px] font-semibold text-[#cbbd9d] sm:col-span-2">
                    + Administrator manages users, roles and the gear catalog. Login and roles run as a local prototype with public demo accounts; production authentication is future work.</p>
                </div>
              );
            case 3: /* Solution flow */
              return (
                <div className={card}>
                  <p className="ss-kicker text-[#f5b95e]">One flow — virtual rehearsal → confident shoot</p>
                  <ol className="mt-3">
                    {[["1", "Build", "Room, cast, cameras, lights, mics on a 2D plan", "FR-01 · FR-02"],
                      ["2", "Light & frame", "Lighting presets + real body/lens field of view", "FR-03 · FR-04"],
                      ["3", "Check", "Lighting score, echo score, angle coverage, budget", "Scores"],
                      ["4", "Share & approve", "Revocable link — client comments and approves", "Roles"],
                      ["5", "Shoot", "Shot list + call sheet PDF in the crew's hands", "FR-05"]].map(([n, t, d, tag], i) => (
                      <li key={n} className="ss-fade-up flex items-baseline gap-4 border-t border-[#453a26] py-3"
                        style={{ animationDelay: `${i * 130}ms` }}>
                        <span aria-hidden className="font-display w-7 shrink-0 text-[24px] font-medium leading-none text-[#f5b95e]">{n}</span>
                        <span className="min-w-0 flex-1">
                          <span className="font-display block text-[18px] font-semibold leading-tight text-[#fff7e8]">{t}</span>
                          <span className="block text-[13px] text-[#cbbd9d]">{d}</span></span>
                        <span className="shrink-0 font-mono text-[11px] font-semibold text-[#eec27a]">{tag}</span>
                      </li>
                    ))}
                  </ol>
                  <p className="font-display mt-3 border-t border-[#453a26] pt-3 text-[17px] italic text-[#9dc98f]">Mistakes happen on screen — where they are free.</p>
                </div>
              );
            case 4: /* Objectives & scope in/out */
              return (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-[3px] border border-[#3f5a34] bg-[#1a2114] p-5">
                    <p className="text-[12px] font-bold uppercase tracking-[0.18em] text-[#9dc98f]">✓ In scope — v1</p>
                    <ul className="mt-3 space-y-2 text-[14px] font-semibold text-[#eafff3]">
                      {["2D set builder + editing", "Lighting simulator + presets", "Camera body/lens simulator", "Podcast mode + echo score", "Shot list + call sheet PDF", "Budget estimator", "Sharing, comments, approval"].map((s) => (
                        <li key={s} className="flex gap-2"><span aria-hidden className="text-[#9dc98f]">✓</span>{s}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="rounded-[3px] border border-[#453a26] bg-[#1e1810] p-5">
                    <p className="text-[12px] font-bold uppercase tracking-[0.18em] text-[#f5b95e]">Future scope — not v1</p>
                    <ul className="mt-3 space-y-2 text-[14px] font-semibold text-[#f0e3c4]">
                      {["3D preview", "AI lighting suggestions", "Studio booking", "Simultaneous editing", "Physically accurate lighting"].map((s) => (
                        <li key={s} className="flex gap-2"><span aria-hidden className="text-[#f5b95e]">→</span>{s}</li>
                      ))}
                    </ul>
                    <p className="mt-4 text-[12.5px] leading-relaxed text-[#cbbd9d]">
                      Prototyped in the Next Level demo (slide 15) — labelled, never claimed as v1.</p>
                  </div>
                  <p className="border-t border-[#453a26] px-1 pt-3 font-mono text-[12px] text-[#eec27a] sm:col-span-2">
                    1 developer · 14 weeks · modern laptop browser · open-source stack</p>
                </div>
              );
            case 5: /* FR-01 set builder */
              return planVisual;
            case 6: /* FR-02 editing — live undo/redo */
              return (
                <div>
                  {planVisual}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <button type="button" disabled={past.length === 0} aria-label="Undo last edit in presentation"
                      className={chipBtn} onClick={() => { setPresentAuto(false); undo(); }}>↩ Undo</button>
                    <button type="button" disabled={future.length === 0} aria-label="Redo edit in presentation"
                      className={chipBtn} onClick={() => { setPresentAuto(false); redo(); }}>↪ Redo</button>
                    {["Drag to move", "↻ Rotate", "Ctrl/⌘+D Duplicate", "Delete", "Arrow keys nudge", "Snap + guides"].map((s) => (
                      <span key={s} className="rounded-[3px] bg-[#241d13] px-3.5 py-2 text-[12.5px] font-bold text-[#f0e3c4] ring-1 ring-[#403622]">{s}</span>
                    ))}
                  </div>
                  <p className="mt-2.5 text-[13px] font-semibold text-[#cbbd9d]">
                    {past.length > 0 ? `${past.length} edit(s) in history — undo is live, try it.` : "Make an edit in the editor first, then undo/redo it live from here."}</p>
                </div>
              );
            case 7: /* FR-03 lighting */
              return (
                <div>
                  <BeforeAfterMemo cam={vfRendered} items={renderedItems} scene={scene}
                    exposure={vfCam ? exposureStops(vfCam) : undefined} />
                  <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Lighting presets in presentation">
                    {["Rembrandt", "Butterfly", "Loop", "Split", "Three-Point"].map((preset) => (
                      <button key={preset} type="button" disabled={!canEdit}
                        aria-label={`Apply ${preset} lighting preset in presentation`}
                        className={chipBtn}
                        onClick={() => { setPresentAuto(false); applyLightPreset(preset); }}>{preset}</button>
                    ))}
                  </div>
                  <p className="mt-2.5 text-[13px] font-semibold text-[#cbbd9d]">
                    Drag the slider: lights off vs designed · score {lightingScore}/100 · unbalanced past 4:1 is flagged.</p>
                </div>
              );
            case 8: /* FR-04 camera & lens — live focal switch */
              return (
                <div>
                  <div className="overflow-hidden rounded-[4px] bg-black shadow-[8px_8px_0_rgba(0,0,0,0.4)] ring-1 ring-[#f5b95e]/40">
                    <ViewfinderMemo cam={vfRendered} items={renderedItems} scene={scene}
                      dof={dof} guides={guides} grain={grain}
                      exposure={vfCam ? exposureStops(vfCam) : undefined} movingIds={movingIds} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Focal length in presentation">
                    {[24, 35, 50, 85].map((f) => (
                      <button key={f} type="button" disabled={!canEdit || !vfCam || f < lensById(vfCam.lensId).minF || f > lensById(vfCam.lensId).maxF}
                        title={vfCam && (f < lensById(vfCam.lensId).minF || f > lensById(vfCam.lensId).maxF) ? `${lensById(vfCam.lensId).name} covers ${lensById(vfCam.lensId).minF}–${lensById(vfCam.lensId).maxF}mm` : undefined}
                        aria-label={`Set focal length to ${f} millimetres in presentation`}
                        aria-pressed={vfCam?.focal === f}
                        className={`${chipBtn} ${vfCam?.focal === f ? "!bg-[#96450a] !text-[#fff7e8]" : ""}`}
                        onClick={() => {
                          setPresentAuto(false);
                          if (!vfCam) return;
                          const lens = lensById(vfCam.lensId);
                          updateItem(vfCam.id, { focal: Math.min(lens.maxF, Math.max(lens.minF, f)) });
                        }}>{f}mm</button>
                    ))}
                    <span className="ml-1 text-[13px] font-bold text-[#eec27a]">
                      {vfCam ? `${bodyById(vfCam.bodyId).name} + ${lensById(vfCam.lensId).name} · ${vfCam.focal}mm (${effFocal(vfCam)}mm equiv) · f/${vfCam.aperture} · ISO ${vfCam.iso}` : "Add a camera to demo the frame"}</span>
                  </div>
                </div>
              );
            case 9: /* FR-05 deliverables */
              return (
                <div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {frameShots.slice(0, 2).map((s, i) => {
                      const cam = renderedItems.find((it) => it.id === s.cameraId);
                      if (!cam) return null;
                      return (
                        <figure key={s.id} className="ss-fade-up overflow-hidden rounded-[4px] bg-black shadow-[6px_6px_0_rgba(0,0,0,0.35)] ring-1 ring-[#f5b95e]/35"
                          style={{ animationDelay: `${i * 130}ms` }}>
                          <ViewfinderMemo cam={cam} items={renderedItems} scene={scene}
                            dof={dof} guides={false} grain={grain} exposure={exposureStops(cam)} movingIds={movingIds} />
                          <figcaption className="flex items-center gap-2 bg-[#2c2618] px-3.5 py-2.5 text-[12.5px] font-bold text-[#eec27a]">
                            <span className="truncate">{s.name}</span>
                            <span className="ml-auto shrink-0 font-mono text-[11.5px] text-[#cbbd9d]">{cam.focal}mm f/{cam.aperture}</span>
                          </figcaption>
                        </figure>
                      );
                    })}
                    {frameShots.length === 0 && (
                      <p className={`${card} text-[14px] text-[#f0e3c4] sm:col-span-2`}>Add a camera and its storyboard frame appears here automatically.</p>
                    )}
                  </div>
                  <div className="mt-3 rounded-[4px] bg-[#fffdf7] p-5 text-[#211c14] shadow-[8px_8px_0_rgba(0,0,0,0.35)]">
                    <div className="flex flex-wrap items-baseline gap-x-3">
                      <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">Call sheet</p>
                      <h3 className="font-display text-[21px] tracking-[0.03em]">{scene.name}</h3>
                      <span className="text-[13px] font-semibold text-[var(--dim)]">
                        {scene.callDate || "Date TBD"} · {scene.callLocation} · {cameras.length} cameras · {lights.length} lights · {shotCount} shots</span>
                    </div>
                    <div className="mt-3.5 flex flex-wrap items-center gap-2">
                      <button type="button" className={btnActive} onClick={downloadCallSheetPDF}>Download call sheet PDF</button>
                      <span className="text-[13px] font-bold text-[var(--dim)]">
                        Buy {fmtINR(equipTotals.buy)} · Rent/day {fmtINR(equipTotals.rent)} · {budgetPct}% of {fmtINR(scene.budget)} budget</span>
                    </div>
                  </div>
                </div>
              );
            case 10: /* NFRs — big numbers */
              return (
                <div className="grid gap-3 sm:grid-cols-2">
                  {[["≤100", "ms", "NFR-01 · Performance", "Drag response with up to 50 objects on the plan"],
                    ["10", "min", "NFR-02 · Usability", "New user builds a basic set, no training — templates + quick start"],
                    ["30", "sec", "NFR-03 · Reliability", "Autosave + browser recovery copy, restored if newer"],
                    ["128", "-bit", "NFR-04 · Security", "Random share codes, revocable instantly · login + roles, PBKDF2 hashing"]].map(([big, unit, t, d], i) => (
                    <div key={t} className={`${card} ss-fade-up`} style={{ animationDelay: `${i * 120}ms` }}>
                      <p className="font-display text-[54px] leading-none text-[#eec27a]">{big}<span className="text-[24px] text-[#f5b95e]">{unit}</span></p>
                      <p className="mt-2.5 text-[13px] font-bold uppercase tracking-[0.12em] text-[#f5b95e]">{t}</p>
                      <p className="mt-1 text-[13.5px] leading-relaxed text-[#f0e3c4]">{d}</p>
                    </div>
                  ))}
                </div>
              );
            case 11: /* SDLC — sprint timeline + rejected models */
              return (
                <div className={card}>
                  <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#f5b95e]">6 sprints + buffer · 14 weeks · solo, every role</p>
                  <div className="mt-4 space-y-1.5">
                    {[["S1", "Wk 1–2", "Roles demo, database, catalog", 14], ["S2", "Wk 3–4", "2D set builder, drag-drop, autosave", 28],
                      ["S3", "Wk 5–6", "Lighting presets, camera/lens, FOV", 42], ["S4", "Wk 7–8", "Podcast mode, mic patterns, echo", 57],
                      ["S5", "Wk 9–10", "Shot list, call sheet, budget", 71], ["S6", "Wk 11–12", "Sharing, approval, testing, release", 86],
                      ["Buffer", "Wk 13–14", "Delays, exams, remaining defects", 100]].map(([sp, wk, work, pct], i) => (
                      <div key={sp as string} className="ss-fade-up flex items-center gap-3" style={{ animationDelay: `${i * 90}ms` }}>
                        <span className={`w-14 shrink-0 rounded-[3px] px-2 py-1.5 text-center text-[12px] font-bold ring-1 ${sp === "Buffer" ? "bg-[#2a2216] text-[#cbbd9d] ring-[#453a26]" : "bg-[#96450a] text-[#fff7e8] ring-[#f5b95e]/40"}`}>{sp}</span>
                        <span className="relative h-8 min-w-0 flex-1 overflow-hidden rounded-[3px] bg-[#211a11] ring-1 ring-[#3d3322]">
                          <span className="absolute inset-y-0 left-0 rounded-[3px] bg-[#c2610c]/45" style={{ width: `${pct}%` }} />
                          <span className="relative flex h-full items-center px-3 text-[12.5px] font-bold text-[#fff7e8]">{work}</span>
                        </span>
                        <span className="w-16 shrink-0 text-right font-mono text-[11.5px] font-bold text-[#cbbd9d]">{wk}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                    <p className="rounded-[4px] bg-[#dc2626]/12 px-4 py-3 text-[13px] leading-relaxed text-[#f0e3c4] ring-1 ring-[#dc2626]/25">
                      <strong className="text-[#ffb4ab]">Why not Waterfall?</strong> Requirements freeze before users see the prototype; late change is expensive.</p>
                    <p className="rounded-[4px] bg-[#dc2626]/12 px-4 py-3 text-[13px] leading-relaxed text-[#f0e3c4] ring-1 ring-[#dc2626]/25">
                      <strong className="text-[#ffb4ab]">Why not Spiral?</strong> Risk-analysis overhead suits very large projects, not a solo academic build.</p>
                  </div>
                </div>
              );
            case 12: /* Architecture + formulas */
              return (
                <div>
                  <div className={card}>
                    <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#f5b95e]">Architecture — one typed boundary</p>
                    <div className="mt-3.5 flex flex-wrap items-center gap-1.5 text-[13px] font-bold">
                      {["React + TypeScript client", "Typed server actions", "Relational database", "Numbered migrations"].map((s, i, arr) => (
                        <span key={s} className="flex items-center gap-1.5">
                          <span className="rounded-[4px] bg-[#2a2216] px-3 py-2 text-[#f0e3c4] ring-1 ring-[#453a26]">{s}</span>
                          {i < arr.length - 1 && <span aria-hidden className="text-[#f5b95e]">→</span>}
                        </span>
                      ))}
                    </div>
                    <p className="mt-3 text-[13px] leading-relaxed text-[#cbbd9d]">
                      Owner / Reviewer / Administrator authority is checked on the server for every action — hiding a button is never the security.</p>
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    {[["Field of view", "2 × arctan(sensor ÷ 2f)", vfCam ? `${vfCam.focal}mm → ${effFocal(vfCam)}mm equiv` : "Sensor width + focal length"],
                      ["Lighting", "brightness ∝ power ÷ distance²", `Score ${lightingScore}/100 · inverse-square`],
                      ["Echo RT60", "0.161 × V ÷ absorption", `${acoustics.rt60.toFixed(2)}s · score ${echoScore}/100`]].map(([t, f, live]) => (
                      <div key={t} className={card}>
                        <p className="text-[12px] font-bold uppercase tracking-[0.14em] text-[#f5b95e]">{t}</p>
                        <p className="mt-2 font-mono text-[14.5px] font-bold leading-snug text-[#fff7e8]">{f}</p>
                        <p className="mt-1.5 text-[12.5px] font-semibold text-[#9dc98f]">{live}</p>
                      </div>
                    ))}
                  </div>
                </div>
              );
            case 13: /* Risks & mitigation */
              return (
                <div className={`${card} !p-0 overflow-hidden`}>
                  {[["Preview looks unrealistic", "Prototype early; estimates labelled; scores, not promises"],
                    ["Field-of-view errors", "Formula from sensor + focal; mount/crop checks; unit tests"],
                    ["Slow canvas at scale", "50-object / ≤100 ms target, counted live in Checks"],
                    ["Scope creep", "Prioritised backlog — low priority postponed to future scope"],
                    ["Data loss", "30-second autosave + recovery copy + server save"],
                    ["Exams / illness", "Buffer weeks 13–14 already in the sprint plan"]].map(([risk, fix], i) => (
                    <div key={risk} className={`ss-fade-up grid gap-1 px-5 py-3.5 sm:grid-cols-[0.9fr_1.4fr] sm:gap-4 ${i > 0 ? "border-t border-white/10" : ""}`}
                      style={{ animationDelay: `${i * 90}ms` }}>
                      <p className="text-[14px] font-bold text-[#ffb4ab]">{risk}</p>
                      <p className="text-[13.5px] leading-relaxed text-[#f0e3c4]"><span aria-hidden className="mr-1.5 font-bold text-[#9dc98f]">→</span>{fix}</p>
                    </div>
                  ))}
                </div>
              );
            case 14: /* Future scope demo */
              return (
                <div>
                  <Orbit3DMemo items={renderedItems} scene={scene} autoSpin tall movingIds={movingIds} />
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {([["portrait", "AI Portrait"], ["podcast", "AI Podcast"], ["product", "AI Product"]] as const).map(([goal, label]) => (
                      <button key={goal} type="button" disabled={aiBusy || !canEdit}
                        aria-label={`Apply AI lighting for ${goal} in presentation`}
                        className={chipBtn}
                        onClick={() => { setPresentAuto(false); applyAiLighting(goal); }}>{label}</button>
                    ))}
                    {([["dolly", "Dolly-in"], ["pan", "Pan"], ["orbit", "Orbit move"]] as const).map(([kind, label]) => (
                      <button key={kind} type="button" disabled={!canEdit}
                        aria-label={`Apply ${label.replace("", "").toLowerCase()} movement in presentation`}
                        className={chipBtn}
                        onClick={() => { setPresentAuto(false); applyMovePreset(kind); }}>{label}</button>
                    ))}
                  </div>
                  <div className="mt-2.5">
                    <RecBar playing={playing} time={time} length={scene.length} moveLabel={moveLabel}
                      onToggle={() => { if (!playing && time >= scene.length) setTime(0); setPlaying(!playing); }} />
                  </div>
                  {aiNote && <p className="ss-pop mt-2.5 rounded-[4px] bg-[#262017] px-4 py-3 text-[13px] leading-relaxed text-[#f0e3c4] ring-1 ring-[#453a26]">{aiNote}</p>}
                </div>
              );
            default:
              return null;
          }
        })();
        return (
          <div role="dialog" aria-modal="true" aria-label="StudioSim presentation mode"
            className="ss-present-bg fixed inset-0 z-[80] flex flex-col overflow-hidden text-[#fff7e8]">
            {/* progress segments */}
            <div className="relative flex gap-1 px-5 sm:px-8" style={{ paddingTop: "calc(1.25rem + env(safe-area-inset-top, 0px))" }} aria-hidden>
              {presentMeta.map((_, i) => (
                <span key={i} className="relative h-[3px] flex-1 overflow-hidden bg-[#332a1b]">
                  {i < presentStep && <span className="absolute inset-0 bg-[#f5b95e]" />}
                  {i === presentStep && (presentAuto && !isFinale
                    ? <span key={`p-${presentStep}`} className="ss-progress absolute inset-0 bg-[#c2610c]" />
                    : <span className="absolute inset-0 bg-[#f5b95e]" />)}
                </span>
              ))}
            </div>
            <header className="relative flex items-center gap-2 px-4 py-4 sm:gap-3 sm:px-8">
              <LogoMark size={38} />
              <span className="leading-none">
                <span className="font-display hidden text-[22px] font-semibold min-[480px]:block">StudioSim</span>
                <span className="ss-kicker mt-1 hidden !text-[8.5px] text-[#f5b95e] sm:block">Software Engineering · Chapter 1</span>
              </span>
              <span className="ml-auto flex items-center gap-2">
                <span className="hidden font-mono text-[13px] text-[#cbbd9d] sm:block">
                  <span className="text-[#fff7e8]">{pad2(presentStep + 1)}</span> / {pad2(PRESENT_STEPS)}</span>
                <span className="hidden items-center gap-2 rounded-[3px] border border-[#57492e] px-3 py-2 font-mono text-[12px] text-[#eec27a] md:flex"
                  role="timer" aria-label={`Talk time ${Math.floor(presentSecs / 60)} minutes ${presentSecs % 60} seconds, ${slideSecs} seconds on this slide`}>
                  <IconMemo name="clock" size={14} />
                  {pad2(Math.floor(presentSecs / 60))}:{pad2(presentSecs % 60)}
                  <span className="text-[#a8977a]">· slide {slideSecs}s</span>
                </span>
                <button type="button" aria-pressed={presentNotes} aria-label="Toggle speaker notes"
                  title="Speaker notes — what to say on this slide (N)"
                  className={`shrink-0 whitespace-nowrap rounded-[3px] border px-3.5 py-2 text-[12.5px] font-bold sm:px-4 ${presentNotes ? "border-[#f5b95e] bg-[#96450a] text-[#fff7e8]" : "border-[#57492e] text-[#eec27a] hover:border-[#f5b95e]"}`}
                  onClick={() => { if (!presentNotes) setPresentAuto(false); setPresentNotes(!presentNotes); }}>Notes</button>
                <button type="button" aria-pressed={presentAuto} aria-label="Toggle presentation auto-play"
                  className="shrink-0 whitespace-nowrap rounded-[3px] border border-[#57492e] px-3.5 py-2 text-[12.5px] font-bold text-[#eec27a] hover:border-[#f5b95e] sm:px-4"
                  onClick={() => setPresentAuto(!presentAuto)}><span className="sm:hidden">{presentAuto ? "❚❚ Auto" : "▶ Auto"}</span><span className="hidden sm:inline">{presentAuto ? "❚❚ Auto-play on" : "▶ Auto-play"}</span></button>
                <button type="button" aria-label="Exit presentation mode"
                  className="grid h-10 w-10 place-items-center rounded-[3px] border border-[#57492e] font-bold text-[#fff7e8] hover:border-[#f5b95e]"
                  onClick={closePresentation}>✕</button>
              </span>
            </header>

            <main className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
              onTouchStart={(e) => { presentTouchRef.current = { x: e.touches[0]?.clientX ?? 0, y: e.touches[0]?.clientY ?? 0 }; }}
              onTouchEnd={(e) => {
                const t0 = presentTouchRef.current; presentTouchRef.current = null;
                const t = e.changedTouches[0]; if (!t0 || !t) return;
                const dx = t.clientX - t0.x, dy = t.clientY - t0.y;
                if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
                setPresentAuto(false);
                setPresentStep((st) => dx < 0
                  ? Math.min(PRESENT_STEPS - 1, st + 1)
                  : Math.max(0, st - 1));
              }}>
              <div key={presentStep} className="ss-slide-in mx-auto flex min-h-full w-full max-w-6xl flex-col justify-center px-4 py-6 sm:px-6">
                {isIntro || isFinale ? (
                  <div>
                    <div className="grid items-center gap-10 lg:grid-cols-[1.25fr_0.75fr]">
                      <div>
                        <p className="ss-kicker flex items-center gap-3 text-[#f5b95e]">
                          <span>{meta.kicker}</span>
                          <span aria-hidden className="h-px w-20 bg-[#f5b95e]/40" />
                          {meta.tag && <span className="text-[#cbbd9d]">{meta.tag}</span>}
                        </p>
                        <h2 className="font-display mt-5 text-[clamp(38px,11vw,110px)] font-medium leading-[0.98]">{meta.title}</h2>
                        <p className="ss-caption-in font-display mt-6 max-w-2xl text-[clamp(19px,2.2vw,26px)] italic leading-snug text-[#f0e3c4]">{meta.caption}</p>
                        <ul className="mt-8 max-w-xl">
                          {meta.points.map((p, i) => (
                            <li key={p} className="flex items-baseline gap-4 border-t border-[#453a26] py-2.5 text-[15px] font-semibold text-[#fff7e8] last:border-b">
                              <span aria-hidden className="font-mono text-[11px] text-[#f5b95e]">{pad2(i + 1)}</span>{p}
                            </li>
                          ))}
                        </ul>
                        {isIntro && (
                          <p className="mt-7 text-[13px] text-[#cbbd9d]">
                            <span className="ss-kbd">→</span> next · <span className="ss-kbd">←</span> back · <span className="ss-kbd">N</span> speaker notes · <span className="ss-kbd">F</span> fullscreen · <span className="ss-kbd">Esc</span> exit
                          </p>
                        )}
                      </div>
                      <div className="relative hidden justify-self-center lg:block">
                        <ApertureHero size={isIntro ? 300 : 240} />
                        <p aria-hidden className="font-hand absolute -bottom-10 left-2 rotate-[-2deg] text-[24px] text-[#f5b95e]">
                          {isIntro ? "the whole project in one line ↑" : "questions welcome"}
                        </p>
                      </div>
                    </div>
                    {isFinale && (
                      <div className="mt-12 grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
                        <StatCounterMemo dark value={anglesCovered} label="Angles on cast" sub={`of ${cameras.length} cameras`} />
                        <StatCounterMemo dark value={lightingScore} label="Lighting score" sub="of 100" />
                        <StatCounterMemo dark value={echoScore} label="Echo score" sub="of 100" />
                        <StatCounterMemo dark value={shotCount} label="Shots planned" />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="grid items-center gap-7 lg:grid-cols-[0.92fr_1.25fr] lg:gap-10">
                    <div>
                      <p className="ss-kicker flex flex-wrap items-center gap-3 text-[#f5b95e]">
                        <span>{meta.kicker}</span>
                        <span aria-hidden className="h-px w-14 bg-[#f5b95e]/40" />
                        {meta.tag && <span className="text-[#cbbd9d]">{meta.tag}</span>}
                      </p>
                      <h2 className="font-display mt-4 text-[clamp(32px,4.2vw,50px)] font-medium leading-[1.04]">{meta.title}</h2>
                      <p className="ss-caption-in mt-4 max-w-xl text-[clamp(15.5px,1.7vw,19px)] leading-relaxed text-[#f0e3c4]">{meta.caption}</p>
                      <ul className="mt-6">
                        {meta.points.map((p, i) => (
                          <li key={p} className="ss-fade-up flex items-baseline gap-4 border-t border-[#453a26] py-2.5 text-[15.5px] font-semibold leading-relaxed text-[#fff7e8] last:border-b"
                            style={{ animationDelay: `${180 + i * 120}ms` }}>
                            <span aria-hidden className="shrink-0 font-mono text-[11px] text-[#f5b95e]">{pad2(i + 1)}</span>{p}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="min-w-0">{visual}</div>
                  </div>
                )}
              </div>
            </main>

            {presentNotes && (
              <aside aria-label="Speaker notes for this slide" className="ss-pop relative mx-5 mb-3 border border-[#b7a982] bg-[#fbf8ee] px-5 py-4 text-[#1d1912] shadow-[6px_6px_0_rgba(0,0,0,0.35)] sm:mx-8">
                <span aria-hidden className="ss-tape -top-2.5 left-10 -rotate-3" />
                <p className="flex flex-wrap items-baseline gap-x-3">
                  <span className="ss-kicker text-[#96450a]">Say this · ≈25 seconds</span>
                  <span className="font-mono text-[11.5px] text-[#6e6350]">Slide {presentStep + 1} of {PRESENT_STEPS} — {meta.title}</span>
                  {!isFinale && <span className="ml-auto font-mono text-[11.5px] text-[#6e6350]">Next: {(presentMeta[presentStep + 1]?.title ?? "")}</span>}
                </p>
                <p className="font-display mt-2 text-[18px] leading-relaxed">{meta.note}</p>
              </aside>
            )}
            <footer className="relative flex items-center gap-3 px-4 pb-6 pt-2 pb-safe sm:px-8">
              <button type="button" aria-label="Previous presentation slide" disabled={presentStep === 0}
                className="h-[60px] shrink-0 whitespace-nowrap rounded-[3px] border border-[#57492e] px-6 text-[16px] font-bold text-[#fff7e8] hover:border-[#f5b95e] active:bg-[#2a2216] disabled:opacity-35 sm:px-9"
                onClick={() => setPresentStep((s) => Math.max(0, s - 1))}>← Prev</button>
              <span className="mx-auto hidden items-center gap-1 sm:flex" role="group" aria-label="Presentation slides">
                {presentMeta.map((m, i) => (
                  <button key={m.kicker} type="button" aria-label={`Go to slide ${i + 1}: ${m.title}`}
                    aria-current={i === presentStep || undefined}
                    className="group flex h-6 items-center px-0.5"
                    onClick={() => setPresentStep(i)}>
                    <span aria-hidden className={`block h-[3px] transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 ease-out ${i === presentStep ? "w-9 bg-[#f5b95e]" : "w-4 bg-[#4a3d28] group-hover:bg-[#6b5836]"}`} />
                  </button>
                ))}
              </span>
              <span className="mx-auto text-center text-[12px] font-semibold text-[#cbbd9d] sm:hidden">
                {meta.kicker}<span className="block font-mono text-[11px] text-[#a8977a]">
                  {pad2(presentStep + 1)}/{pad2(PRESENT_STEPS)} · {pad2(Math.floor(presentSecs / 60))}:{pad2(presentSecs % 60)}</span></span>
              {isFinale ? (
                <button type="button" aria-label="Finish presentation and return to StudioSim"
                  className="h-[60px] shrink-0 whitespace-nowrap rounded-[3px] border border-[#f5b95e] bg-[#96450a] px-8 text-[16px] font-bold text-[#fff7e8] hover:bg-[#7e3a08] active:bg-[#6d3206] sm:px-11"
                  onClick={closePresentation}>Finish</button>
              ) : (
                <button type="button" aria-label="Next presentation slide"
                  className="h-[60px] shrink-0 whitespace-nowrap rounded-[3px] border border-[#f5b95e] bg-[#96450a] px-8 text-[16px] font-bold text-[#fff7e8] hover:bg-[#7e3a08] active:bg-[#6d3206] sm:px-11"
                  onClick={() => setPresentStep((s) => Math.min(PRESENT_STEPS - 1, s + 1))}>Next →</button>
              )}
            </footer>
          </div>
        );
      })()}
      {authTransition && (
        <div role="status" className="ss-auth-fade pointer-events-none fixed left-1/2 top-20 z-[90] -translate-x-1/2 rounded-[4px] bg-[#171310] px-5 py-3 text-center text-[13.5px] font-semibold text-[#fff7e8] shadow-[0_12px_32px_rgba(29,25,18,0.30)]">
          {authTransition}
        </div>
      )}
    </div>
  );
}
