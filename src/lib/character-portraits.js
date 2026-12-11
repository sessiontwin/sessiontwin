/**
 * Clear-line portrait layer — maps agent ids to WebP files in
 * /characters/clearline/. Visual only: does not change names, departments, or missions.
 *
 * WebP since 2026-09-17. The static lane converted every portrait when it took
 * the landing from 17.23 MB to 0.76 MB; the app went on requesting the PNGs
 * beside them — the heaviest is 2.9 MB, and the login door loads one before a
 * founder has typed anything. Every name below has a `.webp` on disk, asserted
 * by a-portrait-the-app-asks-for-exists.test.js rather than assumed. The PNGs
 * stay in the repository: they are the source the WebP was made from, and
 * deleting them is a separate decision.
 *
 * Each VISION_EMPLOYEE_ORDER id has a unique cast file. Original lineup (9) stays
 * for executors and as a stable hash pool for unmapped hires.
 */

export const CLEARLINE_FILES = [
  "clearline-cast-sarah.webp",
  "clearline-cast-maya.webp",
  "clearline-cast-david.webp",
  "clearline-cast-emma.webp",
  "clearline-cast-alex.webp",
  "clearline-cast-james.webp",
  "clearline-cast-elena.webp",
  "clearline-cast-casey.webp",
  "clearline-cast-taylor.webp",
  "clearline-cast-riley.webp",
  "clearline-cast-jordan.webp",
  "clearline-cast-morgan.webp",
  "clearline-cast-quinn.webp",
  "clearline-cast-blake.webp",
  "clearline-cast-nina.webp",
  "clearline-cast-marcus.webp",
  "clearline-cast-priya.webp",
  "clearline-cast-olivia.webp",
  "clearline-cast-kai.webp",
  "clearline-cast-sam.webp",
  "clearline-maya.webp",
  "clearline-noa.webp",
  "clearline-yoni.webp",
  "clearline-dana.webp",
  "clearline-tom.webp",
  "clearline-rachel.webp",
  "clearline-nitzan.webp",
  "clearline-efrat.webp",
  "clearline-ido.webp",
];

export const CLEARLINE_PORTRAITS = {
  // VISION_EMPLOYEE_ORDER — one unique person per employee
  sarah: "clearline-cast-sarah.webp",
  maya: "clearline-cast-maya.webp",
  david: "clearline-cast-david.webp",
  emma: "clearline-cast-emma.webp",
  alex: "clearline-cast-alex.webp",
  james: "clearline-cast-james.webp",
  elena: "clearline-cast-elena.webp",
  casey: "clearline-cast-casey.webp",
  taylor: "clearline-cast-taylor.webp",
  riley: "clearline-cast-riley.webp",
  jordan: "clearline-cast-jordan.webp",
  morgan: "clearline-cast-morgan.webp",
  quinn: "clearline-cast-quinn.webp",
  blake: "clearline-cast-blake.webp",
  nina: "clearline-cast-nina.webp",
  marcus: "clearline-cast-marcus.webp",
  priya: "clearline-cast-priya.webp",
  olivia: "clearline-cast-olivia.webp",
  kai: "clearline-cast-kai.webp",
  sam: "clearline-cast-sam.webp",

  // EXECUTOR_ROLES — original lineup (not the named cast)
  secretary: "clearline-maya.webp",
  email: "clearline-noa.webp",
  cursor: "clearline-dana.webp",
  "claude-code": "clearline-tom.webp",
  claude: "clearline-tom.webp",
  codex: "clearline-tom.webp",
  gemini: "clearline-ido.webp",
  worker: "clearline-tom.webp",
};

export const PORTRAIT_BASE = "/characters/clearline/";
export const PORTRAIT_VERSION = "?v=clearline-v2";

function hashId(id) {
  const s = String(id ?? "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

function normalizeKey(id) {
  return String(id ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "");
}

function mappedFile(id) {
  const key = normalizeKey(id);
  if (!key) return null;
  if (CLEARLINE_PORTRAITS[key]) return CLEARLINE_PORTRAITS[key];

  const first = String(id ?? "").toLowerCase().split(/[\s._]+/)[0].replace(/[^a-z0-9-]/g, "");
  if (first && CLEARLINE_PORTRAITS[first]) return CLEARLINE_PORTRAITS[first];

  for (const k of Object.keys(CLEARLINE_PORTRAITS)) {
    if (key.startsWith(`${k}-`) || key.endsWith(`-${k}`)) return CLEARLINE_PORTRAITS[k];
    const parts = key.split(/[^a-z0-9]+/).filter(Boolean);
    if (parts.includes(k)) return CLEARLINE_PORTRAITS[k];
  }
  return null;
}

export function portraitSrc(file) {
  return `${PORTRAIT_BASE}${file}${PORTRAIT_VERSION}`;
}

/**
 * @param {string|null|undefined} id
 * @param {string|null|undefined} [name]
 * @returns {{ file: string, src: string, mapped: boolean }}
 */
export function portraitForAgent(id, name) {
  const file = mappedFile(id) || mappedFile(name);
  if (file) return { file, src: portraitSrc(file), mapped: true };
  const fallback = CLEARLINE_FILES[hashId(id ?? name) % CLEARLINE_FILES.length];
  return { file: fallback, src: portraitSrc(fallback), mapped: false };
}
