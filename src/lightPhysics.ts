/* ------------------------------------------------------------------ *
 * StudioSim light-physics engine — one shared model for the floor
 * plan, 3D orbit, camera Frame, exposure meter, histogram and looks.
 *
 * Honest scope: this is a cinematographer's estimate, not a spectral
 * renderer. It implements the real laws that decide a lighting setup
 * on set — inverse-square falloff, cosine incidence, beam profile,
 * modifier transmission / apparent source size, gel mired shift and
 * transmission, Planckian colour temperature, sun/moon curve,
 * atmospheric attenuation, shadow geometry and the exposure triangle
 * (flash vs continuous) — with labelled estimates where a fixture's
 * published data runs out (modifier losses, gel transmission, albedo).
 *
 * Note on the library that prompted this: @parity/light.js
 * (openethereum/js-libs) is an Ethereum *light-client* reactive
 * library — "light" there means a lightweight blockchain client, not
 * optics — so it is deliberately NOT used here. The physics below is
 * implemented directly.
 * ------------------------------------------------------------------ */

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const clampN = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const D2R = Math.PI / 180;

/* ---------------- inverse-square + stops ---------------- */

/** Illuminance at distance d from a source rated luxAtRef at refM:
 *  E = E_ref · (ref/d)². Doubling the distance quarters the light. */
export function inverseSquareLux(luxAtRef: number, refM: number, distM: number): number {
  const d = Math.max(0.05, distM);
  return luxAtRef * (refM / d) ** 2;
}
/** Stop difference between two lux values: log2(a/b). +1 = twice as bright. */
export const stopsBetween = (aLux: number, bLux: number) =>
  Math.log2(Math.max(1e-6, aLux) / Math.max(1e-6, bLux));
/** Incident EV at ISO 100 from lux (C = 250): EV = log2(lux / 2.5). */
export const luxToEv100 = (lux: number) => Math.log2(Math.max(0.01, lux) / 2.5);
export const ev100ToLux = (ev: number) => 2.5 * 2 ** ev;

/* ---------------- beam profile + cosine incidence ---------------- */

/** Beam factor at aim angle off the beam axis. Beam angle is defined
 *  the way manufacturers define it: the full angle where intensity
 *  has fallen to 50% of centre. Profile is cos^n with n chosen so
 *  factor(halfBeam) = 0.5; a softer modifier (diffusion, softbox)
 *  lowers n for a gentler edge and more wrap, a hard modifier
 *  (snoot, grid, Fresnel spot) raises n and kills spill. `spill01`
 *  is the small ambient bounce floor far off-axis (bare bulb and
 *  umbrella spill; grid/snoot/flag ≈ 0). */
export function beamFactor(
  aimDeg: number, beamDeg: number, softness01 = 0.3, spill01 = 0.05,
): number {
  const aim = Math.abs(aimDeg);
  if (aim >= 179) return 0;
  const half = clampN(beamDeg / 2, 3, 89);
  /* Logistic edge centred on the half-intensity angle: factor(half)
     = 0.5 by definition, edge width grows with modifier softness
     (snoot/grid cut hard, softbox/diffusion roll off gently). */
  const edge = Math.max(0.8, beamDeg * (0.07 + clamp01(softness01) * 0.18));
  const logistic = (a: number) => 1 / (1 + Math.exp((a - half) / edge));
  const direct = logistic(aim) / logistic(0);
  const spill = clamp01(spill01) * Math.exp(-Math.max(0, aim - half) / 55) * clamp01((aim - half) / 40);
  return clamp01(direct + spill * (1 - direct));
}

/** Cosine law: a surface receives E·cos(incidence). A large soft
 *  source wraps around a curved face, so `wrap01` (apparent source
 *  size) softens the terminator: effective = cos^(1 − 0.55·wrap).
 *  wrap = 0 is the pure point-source law (45° → 0.707). */
export function cosineFactor(incidenceDeg: number, wrap01 = 0): number {
  const c = Math.max(0, Math.cos(clampN(incidenceDeg, 0, 180) * D2R));
  if (c < 1e-9) return 0;
  return c ** (1 - clamp01(wrap01) * 0.55);
}

/* ---------------- modifiers: source size, softness, albedo ---------------- */

export interface ModifierPhysics {
  /** Apparent emitting size (m) — drives shadow penumbra + face wrap. */
  sourceSizeM: number;
  /** 0 = hard point source, 1 = huge soft source. */
  softness01: number;
  /** Off-axis spill floor (grid/snoot/flag cut it, bare/umbrella spill). */
  spill01: number;
  /** Bounce surfaces only: fraction of incident light returned. */
  albedo?: number;
  /** Subtractive modifiers emit nothing — they block ambient/bounce. */
  subtractive?: boolean;
  note: string;
}

/* Transmission multipliers themselves live with the gear table in
   App.tsx (MODIFIERS.mult, labelled estimates); this table adds the
   geometry each modifier implies. */
export const MODIFIER_PHYSICS: Record<string, ModifierPhysics> = {
  bare:      { sourceSizeM: 0.18, softness01: 0.15, spill01: 0.22, note: "Small hard source, spills everywhere" },
  reflector: { sourceSizeM: 0.25, softness01: 0.22, spill01: 0.1,  note: "Focused, still a hard shadow edge" },
  softbox:   { sourceSizeM: 1.2,  softness01: 0.9,  spill01: 0.14, note: "Large apparent source — soft penumbra, wraps the face" },
  fresnel:   { sourceSizeM: 0.3,  softness01: 0.1,  spill01: 0.03, note: "Focused spot, hard edge, little spill" },
  grid:      { sourceSizeM: 0.35, softness01: 0.25, spill01: 0.01, note: "Narrows the beam and cuts spill" },
  flag:      { sourceSizeM: 0.4,  softness01: 0.3,  spill01: 0,    note: "Cutter — blocks spill off walls/background" },
  negative:  { sourceSizeM: 1.4,  softness01: 0.85, spill01: 0, subtractive: true, albedo: 0.04, note: "Black solid: absorbs bounce, deepens the shadow side" },
  diffusion: { sourceSizeM: 1.5,  softness01: 0.95, spill01: 0.2,  note: "Frame of 216/250 — window-sized source" },
  bounce:    { sourceSizeM: 1.6,  softness01: 0.95, spill01: 0.24, albedo: 0.85, note: "Ultrabounce/beadboard returns ≈85% as soft fill" },
  beauty:    { sourceSizeM: 0.55, softness01: 0.55, spill01: 0.08, note: "Crisp wrap, defined shadow edge" },
  stripbox:  { sourceSizeM: 0.9,  softness01: 0.8,  spill01: 0.06, note: "Narrow soft source — controlled edge light" },
  octabox:   { sourceSizeM: 1.4,  softness01: 0.95, spill01: 0.16, note: "Very large round source, round catchlight" },
  umbrella:  { sourceSizeM: 1.1,  softness01: 0.85, spill01: 0.3,  note: "Broad soft spread with real spill" },
  snoot:     { sourceSizeM: 0.12, softness01: 0.05, spill01: 0,    note: "Tight hard pool, no spill" },
};
export const modifierPhysics = (id?: string): ModifierPhysics =>
  MODIFIER_PHYSICS[id ?? "bare"] ?? MODIFIER_PHYSICS.bare!;

/** How much a face wraps for this source at this distance: the source's
 *  angular size as seen by the subject, 0..1. A 1.2 m softbox at 1.5 m
 *  wraps a lot; the same box at 6 m is nearly a point. */
export function wrapFactor(sourceSizeM: number, distM: number): number {
  const angular = 2 * Math.atan(sourceSizeM / 2 / Math.max(0.2, distM)); // rad
  return clamp01(angular / 0.85);
}

/* ---------------- atmosphere ---------------- */

/** Extinction coefficient σ (per metre) from the atmosphere sliders.
 *  Fog/haze dominates; rain and dust add a little. */
export function atmosphereSigma(fogPct = 0, rainPct = 0, dustPct = 0): number {
  return clampN(fogPct, 0, 100) / 100 * 0.085
    + clampN(rainPct, 0, 100) / 100 * 0.012
    + clampN(dustPct, 0, 100) / 100 * 0.01;
}
/** Beer–Lambert transmittance over a path: T = exp(−σ·d). */
export const transmittance = (sigma: number, distM: number) =>
  Math.exp(-Math.max(0, sigma) * Math.max(0, distM));
/** Volumetric beam visibility: scattered light ∝ intensity × density,
 *  attenuated along the path — why haze makes beams visible. */
export function volumetricBeam01(luxAtSubject: number, fogPct: number, distM: number): number {
  const density = clampN(fogPct, 0, 100) / 100;
  if (density <= 0.01 || luxAtSubject <= 0) return 0;
  const scatter = density * Math.log10(1 + luxAtSubject / 60);
  return clamp01(scatter * transmittance(atmosphereSigma(fogPct), distM) * 0.9);
}

/* ---------------- the illuminance calculation ---------------- */

export interface IlluminanceBreakdown {
  /** Lux landing on the subject surface (cosine applied when facing known). */
  lux: number;
  /** Incident lux at the subject position, meter facing the light. */
  incidentLux: number;
  distanceM: number;
  beam: number;        // 0..1 beam-profile factor
  cosine: number;      // 0..1 incidence factor (1 when facing unknown)
  incidenceDeg: number | null;
  transmittance: number; // atmosphere
  wrap01: number;
  stopsFromFullAt1m: number;
}

/** E = (lux@1m · output · beam(aim) · cos(incidence) · exp(−σd)) / d².
 *  `luxAt1m` already includes modifier transmission; `power01` already
 *  includes dimmer/flash fraction and gel transmission. */
export function illuminance(opts: {
  luxAt1m: number;
  power01: number;
  distanceM: number;
  aimDeg: number;
  beamDeg: number;
  modifierId?: string;
  /** Angle between subject facing and direction to the light; omit for
   *  a bare point (walls, floor, meter facing the source). */
  incidenceDeg?: number | null;
  sigma?: number;
}): IlluminanceBreakdown {
  const mp = modifierPhysics(opts.modifierId);
  const d = Math.max(0.3, opts.distanceM);
  const beam = beamFactor(opts.aimDeg, opts.beamDeg, mp.softness01, mp.spill01);
  const wrap01 = wrapFactor(mp.sourceSizeM, d);
  const incidenceDeg = opts.incidenceDeg ?? null;
  const cosine = incidenceDeg == null ? 1 : cosineFactor(incidenceDeg, wrap01);
  const trans = transmittance(opts.sigma ?? 0, d);
  const incidentLux = inverseSquareLux(opts.luxAt1m * clamp01(opts.power01), 1, d) * beam * trans;
  const lux = incidentLux * cosine;
  return {
    lux, incidentLux, distanceM: d, beam, cosine, incidenceDeg,
    transmittance: trans, wrap01,
    stopsFromFullAt1m: stopsBetween(Math.max(0.01, lux), Math.max(1, opts.luxAt1m)),
  };
}

/* ---------------- colour: Planckian, gels, mixing ---------------- */

/** Kelvin → sRGB via the Planckian-locus approximation (Tanner Helland
 *  fit to CIE 1931 black-body chromaticities). 3200K tungsten is warm
 *  orange, 5600K daylight near-neutral, 7500K open shade blue. */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = clampN(kelvin, 1000, 12000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66
    ? 99.4708025861 * Math.log(t) - 161.1195681661
    : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [clampN(r, 0, 255), clampN(g, 0, 255), clampN(b, 0, 255)];
}
export const kelvinToCss = (kelvin: number): string => {
  const [r, g, b] = kelvinToRgb(kelvin);
  return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
};
/** Gel colour-temperature shift in mireds: K' = 10⁶ / (10⁶/K + mired).
 *  Full CTO (+159) takes 5600K daylight to ≈3200K tungsten. */
export function miredShiftKelvin(kelvin: number, mired: number): number {
  return Math.round(1_000_000 / (1_000_000 / Math.max(1000, kelvin) + mired));
}
/** Stops lost through a gel/filter of the given transmission. */
export const transmissionStops = (transmission: number) =>
  -Math.log2(clampN(transmission, 0.01, 1));
/** Mixed-light colour temperature: lux-weighted mean in mired space
 *  (the perceptually linear space), not in Kelvin. */
export function mixedKelvin(parts: { kelvin: number; lux: number }[]): number {
  let wSum = 0, miredSum = 0;
  for (const p of parts) {
    if (p.lux <= 0 || p.kelvin <= 0) continue;
    wSum += p.lux;
    miredSum += p.lux * (1_000_000 / p.kelvin);
  }
  return wSum > 0 ? Math.round(1_000_000 / (miredSum / wSum)) : 5600;
}

/* ---------------- sun / moon curve ---------------- */

export interface SunState {
  elevationDeg: number;
  kelvin: number;
  /** Clear-sky illuminance on a surface facing the sun/moon (lux). */
  lux: number;
  intensity01: number;
  phase: "Night" | "Golden Hour" | "Day" | "Dusk";
}
/** Time-of-day sun model: elevation follows a sine arc (06:00–18:00),
 *  colour warms and intensity falls with air mass near the horizon —
 *  golden hour ≈3200–3800K and a few thousand lux, noon ≈5600K and
 *  ~90,000 lux, moonlight ≈0.2 lux of cool reflected light. */
export function sunAtHour(hour: number): SunState {
  const h = ((hour % 24) + 24) % 24;
  const elevationDeg = Math.sin((h - 5.5) / 13.3 * Math.PI) * 62;
  if (elevationDeg <= 0.5) {
    const dusk = elevationDeg > -7 && h > 12;
    return {
      elevationDeg, kelvin: dusk ? 3400 : 4100,
      lux: dusk ? 120 : 0.22, intensity01: dusk ? 0.06 : 0.004,
      phase: dusk ? "Dusk" : "Night",
    };
  }
  const sinEl = Math.sin(elevationDeg * D2R);
  const lux = 95_000 * sinEl ** 1.6;
  const kelvin = Math.round(3000 + 2600 * clamp01(sinEl ** 0.85));
  return {
    elevationDeg, kelvin, lux,
    intensity01: clamp01(lux / 90_000),
    phase: elevationDeg < 16 ? "Golden Hour" : "Day",
  };
}

/* ---------------- flash + exposure triangle ---------------- */

/** Flash power fraction for a stop setting: 0 → 1/1, 3 → 1/8, 8 → 1/256. */
export const flashFraction = (stops: number) => 2 ** -clampN(stops, 0, 8);
/** Guide number (m, ISO 100) implied by an aperture at a distance:
 *  GN = f-number × distance. Shown so flash setups read like a strobe. */
export const guideNumber = (aperture: number, distM: number) => aperture * distM;

export interface ExposureResult {
  /** + = overexposed, − = underexposed, 0 = balanced. */
  stops: number;
  evScene100: number;
  continuousStops: number;
  flashStops: number;
  /** True when shutter is faster than sync — flash starts to band/cut. */
  aboveSync: boolean;
}
/** Exposure from first principles, flash and continuous separated:
 *  continuous exposure scales with shutter time; flash exposure does
 *  not (below sync speed) — it is set by aperture, ISO, power and
 *  distance. Reference shutter 1/50 (video) keeps the two comparable:
 *  effective lux = continuous·(50/shutter) + flash·syncFactor, metered
 *  against EV = log2(lux/2.5) and the aperture/ISO setting. */
export function exposureFromLux(opts: {
  continuousLux: number;
  flashLux: number;
  aperture: number;
  iso: number;
  shutterDenom: number; // 50 = 1/50 s
  syncDenom?: number;   // default 1/200
}): ExposureResult {
  const sync = opts.syncDenom ?? 200;
  const shutter = Math.max(1, opts.shutterDenom);
  const aboveSync = shutter > sync;
  const flashFactor = aboveSync ? sync / shutter : 1;
  const effLux = Math.max(0, opts.continuousLux) * (50 / shutter)
    + Math.max(0, opts.flashLux) * flashFactor;
  const evScene100 = luxToEv100(Math.max(0.05, effLux));
  const evSetting100 = Math.log2(Math.max(0.5, opts.aperture) ** 2 * 50)
    - Math.log2(Math.max(10, opts.iso) / 100);
  const stops = evScene100 - evSetting100;
  const part = (lux: number, factor: number) => lux <= 0 ? -Infinity
    : luxToEv100(lux * factor) - evSetting100;
  return {
    stops, evScene100,
    continuousStops: part(opts.continuousLux, 50 / shutter),
    flashStops: part(opts.flashLux, flashFactor),
    aboveSync,
  };
}

/* ---------------- shadows ---------------- */

export interface ShadowGeometry {
  /** Floor offset (ft) from subject base to shadow tip of its top. */
  dxFt: number; dyFt: number;
  lengthFt: number;
  /** Bearing of the shadow on the plan, degrees (0 = up/north). */
  directionDeg: number;
  /** Penumbra width (ft) — grows with source size and shadow throw. */
  penumbraFt: number;
  softness01: number;
  /** How dark this light's shadow reads, from its share of total lux. */
  darkness01: number;
}
/** Shadow cast by a subject of height H from a light at height Lh:
 *  the ray through the subject's top hits the floor at
 *  throw = H · planDist / (Lh − H), pointing away from the light.
 *  A low light throws a long shadow; a top light drops it underfoot.
 *  Penumbra width ≈ sourceSize · throw / lightDistance (similar
 *  triangles) — big softbox close = soft edge, bare bulb far = hard. */
export function shadowGeometry(opts: {
  lightX: number; lightY: number; lightHeightFt: number;
  subjectX: number; subjectY: number; subjectHeightFt: number;
  sourceSizeM: number;
  luxShare01: number;
}): ShadowGeometry {
  const dx = opts.subjectX - opts.lightX;
  const dy = opts.subjectY - opts.lightY;
  const planDist = Math.max(0.4, Math.hypot(dx, dy));
  const ux = dx / planDist, uy = dy / planDist;
  const H = Math.max(0.4, opts.subjectHeightFt);
  const drop = opts.lightHeightFt - H;
  const lengthFt = drop > 0.35
    ? clampN(H * planDist / drop, 0.3, 26)
    : 26; // light at/below subject top: shadow runs up the wall — cap it
  const lightDistFt = Math.hypot(planDist, opts.lightHeightFt - H * 0.6);
  const penumbraFt = clampN(
    (opts.sourceSizeM * 3.28084) * (lengthFt + H * 0.4) / Math.max(1, lightDistFt),
    0.03, 4,
  );
  return {
    dxFt: ux * lengthFt, dyFt: uy * lengthFt, lengthFt,
    directionDeg: (Math.atan2(ux, -uy) / D2R + 360) % 360,
    penumbraFt,
    softness01: clamp01(penumbraFt / 2.6),
    darkness01: clamp01(opts.luxShare01),
  };
}

/* ---------------- key : fill ratio ---------------- */

export interface KeyFill {
  ratio: number;       // key:fill as a number, e.g. 4 means 4:1
  stops: number;       // log2(ratio)
  label: string;       // "4:1 · 2.0 stops"
  verdict: string;
}
/** Lighting ratio the way a gaffer reads it: key+fill vs fill alone is
 *  the classic convention; here key side vs fill side lux at the face,
 *  which is what the camera sees as the face split. */
export function keyFillRatio(keyLux: number, fillLux: number): KeyFill {
  const ratio = Math.max(1, Math.max(0, keyLux) / Math.max(1, fillLux));
  const stops = Math.log2(ratio);
  const verdict = ratio < 1.6 ? "flat — almost no modelling"
    : ratio < 3 ? "gentle modelling"
    : ratio < 5 ? "classic portrait contrast"
    : ratio < 9 ? "dramatic — shadow side holds detail"
    : "low-key — shadow side near black";
  return { ratio, stops, label: `${ratio.toFixed(1)}:1 · ${stops.toFixed(1)} stops`, verdict };
}
