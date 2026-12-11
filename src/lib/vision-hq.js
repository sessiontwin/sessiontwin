/**
 * Pixel-parity constants from public/vision/ultimate-vision-organized.html
 * (EMPLOYEES order, the zone pulse, the Rive character looks).
 */

/** Full EMPLOYEES id order — drives Rive artboard index (vision getCharRive). */
export const VISION_EMPLOYEE_ORDER = [
  "sarah", "maya", "david", "emma", "alex", "james", "elena", "casey",
  "taylor", "riley", "jordan", "morgan", "quinn", "blake", "nina",
  "marcus", "priya", "olivia", "kai", "sam",
];

// REMOVED 2026-09-28 (THE-COMPANY.md §38): VISION_FLOWS, ZONE_CENTERS,
// FLOW_COLORS, VISION_HQ_FLOOR and VISION_PRESENTATION were tables lifted from
// the vision mock — five "active" inter-department flows, a fixed HQ seating
// plan, and a per-character "healthy"/"critical" glow — and nothing imported
// them. A simulated company state kept exportable is one import away from
// being drawn as the real one, so they are gone rather than parked.
//
// REMOVED (THE-COMPANY.md §38): VISION_ZONE_HEALTH was a fixed table of
// department health scores (94/88/90/93/89/78) lifted from the vision mock.
// It coloured the HQ zone pulses ahead of — and instead of — the real derived
// department health, so a workspace with no missions still glowed "healthy".
// Zone pulse now comes only from buildDepartments()'s derived health, and is
// "idle" when a department is unstaffed or has no health to report.

export function visionZonePulse(health) {
  /* 2026-08-31: `Number(null) === 0`, which IS finite — so a `null` score (a
   * department whose health is explicitly NOT MEASURED, e.g. one holding an
   * `inconclusive` mission — see `deriveDepartmentHealth` in departments.js)
   * used to fall past the finite guard and read as h=0, the worst possible
   * score: "critical" for a zone this module's own comment says must be
   * "idle". `Number(undefined)` is already NaN and was never the problem.
   * Checked before the coercion so no numeric health value is affected. */
  if (health === null || health === undefined) return "idle";
  const h = Number(health);
  if (!Number.isFinite(h)) return "idle";
  return h >= 90 ? "healthy" : h >= 80 ? "active" : h >= 70 ? "blocked" : "critical";
}

/** Avatar Creator ranges (JcToon / CC BY) — combinatorial unique looks. */
export const RIVE_LOOK_RANGES = {
  hair: 11,      // numBodyHair 0..10
  eyes: 5,       // numBodyEyes 0..4
  color: 5,      // numBodyColor 0..4
  bg: 4,         // numBackgroundColor 0..3
  faceHair: 3,   // numBodyFaceHair 0..2
  size: 3,       // numBodySize 0..2
};

/** Hand-picked looks — maximize visual distance (color / bg / hair / face). */
const CURATED_RIVE_LOOKS = {
  sarah:  { hair: 1,  eyes: 0, color: 0, bg: 0, faceHair: 0, size: 1 }, // red body · bg0
  maya:   { hair: 7,  eyes: 2, color: 3, bg: 1, faceHair: 0, size: 1 }, // yellow · bg1
  david:  { hair: 3,  eyes: 1, color: 1, bg: 2, faceHair: 1, size: 1 }, // blue · face hair
  emma:   { hair: 9,  eyes: 3, color: 2, bg: 3, faceHair: 0, size: 1 }, // purple · bg3
  alex:   { hair: 5,  eyes: 0, color: 0, bg: 1, faceHair: 0, size: 1 }, // red · cloud hair
  james:  { hair: 2,  eyes: 4, color: 4, bg: 0, faceHair: 2, size: 1 }, // dark · beard
  elena:  { hair: 4,  eyes: 1, color: 2, bg: 2, faceHair: 0, size: 1 }, // purple · tall hair
  casey:  { hair: 6,  eyes: 2, color: 1, bg: 3, faceHair: 1, size: 1 },
  taylor: { hair: 8,  eyes: 3, color: 3, bg: 0, faceHair: 0, size: 1 },
  riley:  { hair: 0,  eyes: 1, color: 0, bg: 2, faceHair: 0, size: 1 },
  jordan: { hair: 10, eyes: 0, color: 3, bg: 2, faceHair: 0, size: 1 },
  morgan: { hair: 3,  eyes: 2, color: 4, bg: 1, faceHair: 1, size: 1 },
  quinn:  { hair: 7,  eyes: 4, color: 1, bg: 0, faceHair: 0, size: 1 },
  blake:  { hair: 1,  eyes: 1, color: 4, bg: 3, faceHair: 2, size: 1 },
  nina:   { hair: 9,  eyes: 2, color: 2, bg: 1, faceHair: 0, size: 1 },
  marcus: { hair: 4,  eyes: 0, color: 0, bg: 3, faceHair: 1, size: 1 },
  priya:  { hair: 6,  eyes: 3, color: 3, bg: 2, faceHair: 0, size: 1 },
  olivia: { hair: 8,  eyes: 1, color: 1, bg: 1, faceHair: 0, size: 1 },
  kai:    { hair: 2,  eyes: 4, color: 2, bg: 0, faceHair: 0, size: 1 },
  sam:    { hair: 0,  eyes: 2, color: 4, bg: 1, faceHair: 1, size: 1 }, // dark · mustache
};

function hashId(id) {
  const s = String(id || "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h >>> 0;
}

function lookFromIndex(idx) {
  const r = RIVE_LOOK_RANGES;
  let n = Math.max(0, idx) >>> 0;
  const hair = n % r.hair; n = Math.floor(n / r.hair);
  const eyes = n % r.eyes; n = Math.floor(n / r.eyes);
  const color = n % r.color; n = Math.floor(n / r.color);
  const bg = n % r.bg; n = Math.floor(n / r.bg);
  const faceHair = n % r.faceHair; n = Math.floor(n / r.faceHair);
  const size = n % r.size;
  return { hair, eyes, color, bg, faceHair, size };
}

function resolveNameKey(id) {
  const key = String(id || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  for (const name of VISION_EMPLOYEE_ORDER) {
    if (key === name || key.startsWith(`${name}-`) || key.includes(name)) return name;
  }
  const parts = key.split(/[^a-z0-9]+/).filter(Boolean);
  for (const name of VISION_EMPLOYEE_ORDER) {
    if (parts.includes(name)) return name;
  }
  return null;
}

/**
 * Unique Rive look per person via Avatar Creator inputs.
 * Pack: /avatar-creator.riv (artboard Avatar · State Machine 1).
 */
export function visionRiveConfig(id) {
  const name = resolveNameKey(id);
  const look = name && CURATED_RIVE_LOOKS[name]
    ? CURATED_RIVE_LOOKS[name]
    : lookFromIndex(hashId(id));
  return {
    artboard: "Avatar",
    sm: "State Machine 1",
    look,
    lookKey: `${look.hair}-${look.eyes}-${look.color}-${look.bg}-${look.faceHair}-${look.size}`,
    /** Stable CSS hue bucket so identical body meshes still read as different people. */
    tint: name
      ? (VISION_EMPLOYEE_ORDER.indexOf(name) % 12)
      : (hashId(id) % 12),
  };
}

/** Product character pack — combinatorial Avatar Creator (not the 3-face pack). */
export const RIVE_SRC = "/avatar-creator.riv";

export const ACT_MOOD = {
  idle: "idle",
  relaxed: "happy",
  typing: "happy",
  focused: "happy",
  reading: "idle",
  walking: "happy",
  waiting: "sad",
  "looking-founder": "sad",
};