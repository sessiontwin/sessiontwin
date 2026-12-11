// AgentCharacter — Clear-line PNG portraits, with Rive + SVG as fallback.

import { useEffect, useRef, useState } from "react";
import { ACTIVITY_LABELS } from "../lib/departments.js";
import { characterActivity } from "../lib/os-presentation.js";
import { portraitForAgent } from "../lib/character-portraits.js";
import { ACT_MOOD, RIVE_SRC, visionRiveConfig } from "../lib/vision-hq.js";

/*
 * The Rive canvas runtime (~199 kB minified) only draws when a Clear-line
 * portrait is missing or preferPortrait is off, so it is loaded on demand and
 * lands in its own chunk instead of the first-paint bundle. One promise per
 * page; a failed load is forgotten so the next character can try again, and
 * until then the SVG fallback is what shows — exactly as before when Rive
 * could not load. Pinned by test/the-office-does-not-ship-every-room-on-first-paint.
 */
/*
 * THE WASM COMES FROM THIS ORIGIN (security audit 2026-11-13, SEC-39). Left
 * alone, @rive-app/canvas fetches rive.wasm from unpkg.com at runtime and then
 * falls back to cdn.jsdelivr.net — two third-party origins the CSP
 * (connect-src 'self' …) refuses, so the fetch could only fail. The `?url`
 * import makes Vite emit the package's own rive.wasm into dist/assets/ and
 * hands back its same-origin URL; setWasmUrl points the runtime at it before
 * the first Rive instance asks. Pinned by
 * test/the-rive-runtime-is-served-from-this-origin.test.js.
 */
let riveRuntime = null;
function loadRive() {
  if (!riveRuntime) {
    riveRuntime = Promise.all([
      import("@rive-app/canvas"),
      import("@rive-app/canvas/rive.wasm?url"),
    ]).then(([rive, wasm]) => {
      rive.RuntimeLoader.setWasmUrl(wasm.default);
      return rive;
    }).catch((err) => {
      riveRuntime = null;
      throw err;
    });
  }
  return riveRuntime;
}

/* ─── Character looks (SVG fallback when Rive unavailable) ─── */
const CHAR_LOOKS = {
  sarah:{skin:'#f0c4a8',skinMid:'#e8b49a',skinShadow:'#c8907a',hair:'#2a1810',hairHi:'#4a3020',iris:'#3d5a9e',shirt:'#4f6df5',shirtDark:'#3a52c4',
    hairBack:'<path d="M14 42 C14 18 40 6 66 42 C70 58 64 68 58 72 C40 28 22 72 16 68 C10 58 11 48 14 42 Z" fill="#2a1810"/><path d="M18 44 C22 24 40 14 58 24 C62 36 58 48 40 38 C22 48 20 46 18 44 Z" fill="#4a3020" opacity=".35"/>',
    hairFront:'<path d="M20 34 Q40 16 60 34 L58 48 Q40 32 22 48 Z" fill="#2a1810"/><path d="M24 36 Q40 24 56 36" stroke="#4a3020" stroke-width="1" fill="none" opacity=".4"/>',
    browL:'M26 38 Q31 34 36 36',browR:'M44 36 Q49 34 54 38',smile:'M32 54 Q40 60 48 54',blush:'0.35',extra:''},
  maya:{skin:'#e8b898',skinMid:'#d4a088',skinShadow:'#b88068',hair:'#8b2252',hairHi:'#c43d7a',iris:'#2d8a5e',shirt:'#e84a8a',shirtDark:'#c42d6e',
    hairBack:'<path d="M12 40 C12 8 40 0 68 40 C72 62 62 74 54 76 C40 20 26 76 18 72 C8 60 9 48 12 40 Z" fill="#8b2252"/><ellipse cx="16" cy="52" rx="8" ry="14" fill="#a8326a"/>',
    hairFront:'<path d="M18 26 Q40 10 62 26 Q60 50 40 40 Q20 50 18 26" fill="#a8326a"/><circle cx="62" cy="44" r="3" fill="#c43d7a" opacity=".6"/>',
    browL:'M25 37 Q30 33 35 35',browR:'M45 35 Q50 33 55 37',smile:'M31 55 Q40 62 49 55',blush:'0.45',extra:'<circle cx="58" cy="50" r="2.5" fill="#d4a088" opacity=".5"/>'},
  david:{skin:'#d4a888',skinMid:'#c6866a',skinShadow:'#a86e52',hair:'#1a1a2e',hairHi:'#3a3a52',iris:'#5c4030',shirt:'#0d9488',shirtDark:'#0a766c',
    hairBack:'<path d="M16 38 C16 14 40 4 64 38 C68 52 62 62 56 66 C40 24 24 66 18 62 C12 52 13 44 16 38 Z" fill="#1a1a2e"/>',
    hairFront:'<path d="M22 30 Q40 18 58 30 L56 42 Q40 32 24 42 Z" fill="#1a1a2e"/>',
    browL:'M27 38 Q32 35 37 37',browR:'M43 37 Q48 35 53 38',smile:'M34 52 Q40 54 46 52',blush:'0.3',
    extra:'<g class="char-glasses"><rect x="22" y="36" width="14" height="10" rx="3" fill="none" stroke="#334" stroke-width="1.2"/><rect x="44" y="36" width="14" height="10" rx="3" fill="none" stroke="#334" stroke-width="1.2"/><line x1="36" y1="41" x2="44" y2="41" stroke="#334" stroke-width="1.2"/></g>'},
  emma:{skin:'#f5d4b0',skinMid:'#e8bf9a',skinShadow:'#caa07a',hair:'#5c3d2e',hairHi:'#7a5540',iris:'#8b6914',shirt:'#d97706',shirtDark:'#b45309',
    hairBack:'<path d="M14 40 C14 12 40 2 66 40 C70 56 64 68 58 72 C40 26 22 72 16 66 C10 54 11 46 14 40 Z" fill="#5c3d2e"/>',
    hairFront:'<path d="M24 28 Q40 18 56 28 Q54 46 40 38 Q26 46 24 28" fill="#5c3d2e"/><path d="M26 30 Q40 22 54 30" stroke="#7a5540" stroke-width="1" fill="none" opacity=".5"/>',
    browL:'M27 37 Q31 34 35 36',browR:'M45 36 Q49 34 53 37',smile:'M33 53 Q40 58 47 53',blush:'0.4',extra:''},
  alex:{skin:'#fad0b8',skinMid:'#f0c4a8',skinShadow:'#d4a088',hair:'#c2783a',hairHi:'#e8a050',iris:'#2080c0',shirt:'#0ea5e9',shirtDark:'#0284c7',
    hairBack:'<path d="M14 36 C14 6 40 -2 66 36 C70 52 64 64 58 68 C40 16 22 68 16 62 C10 50 11 42 14 36 Z" fill="#c2783a"/>',
    hairFront:'<path d="M20 26 Q40 12 60 26 L58 40 Q40 28 22 40 Z" fill="#d4884a"/><path d="M22 28 Q40 18 58 28" stroke="#e8a050" stroke-width="1.2" fill="none" opacity=".5"/>',
    browL:'M26 36 Q30 33 34 35',browR:'M46 35 Q50 33 54 36',smile:'M30 55 Q40 63 50 55',blush:'0.5',
    extra:'<circle cx="28" cy="50" r="1" fill="#d4a088" opacity=".5"/><circle cx="34" cy="52" r=".8" fill="#d4a088" opacity=".4"/><circle cx="52" cy="51" r="1" fill="#d4a088" opacity=".5"/>'},
  james:{skin:'#e0c0a8',skinMid:'#d4a890',skinShadow:'#b89078',hair:'#4a4a4a',hairHi:'#6a6a6a',iris:'#4a5568',shirt:'#64748b',shirtDark:'#475569',
    hairBack:'<path d="M18 34 C18 12 40 4 62 34 C66 48 60 58 54 62 C40 22 26 62 20 58 C14 48 15 40 18 34 Z" fill="#3d3d3d"/>',
    hairFront:'<path d="M24 26 Q40 16 56 26 L54 38 Q40 30 26 38 Z" fill="#525252"/><path d="M30 58 L50 58 L48 64 L32 64 Z" fill="#334155" opacity=".8"/>',
    browL:'M28 36 Q32 33 36 35',browR:'M44 35 Q48 33 52 36',smile:'M36 51 Q40 52 44 51',blush:'0.25',extra:''},
  elena:{skin:'#c4a07a',skinMid:'#a87858',skinShadow:'#8a5c40',hair:'#1a1210',hairHi:'#3a2820',iris:'#2d5a4a',shirt:'#6366f1',shirtDark:'#4f46e5',
    hairBack:'<path d="M16 36 C16 10 40 2 64 36 C68 54 60 66 54 70 C40 22 26 70 20 64 C12 52 13 42 16 36 Z" fill="#1a1210"/>',
    hairFront:'<path d="M22 28 Q40 14 58 28 L56 42 Q40 30 24 42 Z" fill="#1a1210"/><path d="M24 30 Q40 20 56 30" stroke="#3a2820" stroke-width="1" fill="none" opacity=".4"/>',
    browL:'M26 37 Q31 34 36 36',browR:'M44 36 Q49 34 54 37',smile:'M33 54 Q40 58 47 54',blush:'0.35',extra:''},
  jordan:{skin:'#f2d2b0',skinMid:'#e8c09a',skinShadow:'#c9a07a',hair:'#d4a017',hairHi:'#f0c040',iris:'#3d6b4f',shirt:'#16a34a',shirtDark:'#15803d',
    hairBack:'<path d="M14 38 C14 12 40 4 66 38 C70 56 62 68 56 72 C40 24 24 72 18 66 C10 54 11 44 14 38 Z" fill="#d4a017"/>',
    hairFront:'<path d="M20 28 Q40 14 60 28 L58 44 Q40 32 22 44 Z" fill="#e8b020"/>',
    browL:'M26 37 Q31 34 36 36',browR:'M44 36 Q49 34 54 37',smile:'M32 54 Q40 60 48 54',blush:'0.4',extra:''},
  sam:{skin:'#e8c4a0',skinMid:'#d4a880',skinShadow:'#b88860',hair:'#2a2a2a',hairHi:'#4a4a4a',iris:'#4a5568',shirt:'#f59e0b',shirtDark:'#d97706',
    hairBack:'<path d="M18 34 C18 14 40 6 62 34 C66 48 60 58 54 62 C40 22 26 62 20 58 C14 48 15 40 18 34 Z" fill="#2a2a2a"/>',
    hairFront:'<path d="M24 28 Q40 18 56 28 L54 40 Q40 30 26 40 Z" fill="#3a3a3a"/>',
    browL:'M27 37 Q32 34 37 36',browR:'M43 36 Q48 34 53 37',smile:'M34 53 Q40 56 46 53',blush:'0.3',
    extra:'<path d="M18 48 Q12 52 18 58" stroke="#2a2a2a" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M62 48 Q68 52 62 58" stroke="#2a2a2a" stroke-width="3" fill="none" stroke-linecap="round"/>'},
  blake:{skin:'#dcb898',skinMid:'#c89878',skinShadow:'#a87858',hair:'#1a1a1a',hairHi:'#333',iris:'#1e3a5f',shirt:'#2563eb',shirtDark:'#1d4ed8',
    hairBack:'<path d="M16 36 C16 12 40 4 64 36 C68 52 62 64 56 68 C40 22 24 68 18 62 C12 50 13 42 16 36 Z" fill="#1a1a1a"/>',
    hairFront:'<path d="M22 28 Q40 16 58 28 L56 40 Q40 28 24 40 Z" fill="#1a1a1a"/>',
    browL:'M26 37 Q31 34 36 36',browR:'M44 36 Q49 34 54 37',smile:'M33 54 Q40 58 47 54',blush:'0.3',extra:''},
  quinn:{skin:'#f0d0b8',skinMid:'#e0b898',skinShadow:'#c09878',hair:'#6b3a2a',hairHi:'#8b5a4a',iris:'#7c3aed',shirt:'#a855f7',shirtDark:'#9333ea',
    hairBack:'<path d="M14 40 C14 10 40 0 66 40 C70 58 62 72 54 76 C40 24 26 76 18 70 C10 58 11 46 14 40 Z" fill="#6b3a2a"/>',
    hairFront:'<path d="M20 28 Q40 12 60 28 Q58 48 40 38 Q22 48 20 28" fill="#7b4a3a"/>',
    browL:'M26 37 Q31 34 36 36',browR:'M44 36 Q49 34 54 37',smile:'M32 54 Q40 60 48 54',blush:'0.4',extra:''},
};

const LOOK_KEYS = Object.keys(CHAR_LOOKS);

function hashId(id) {
  const s = String(id ?? "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

export function getCharLook(id) {
  const key = String(id ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  for (const k of LOOK_KEYS) {
    if (key === k || key.startsWith(`${k}-`) || key.endsWith(`-${k}`)) return CHAR_LOOKS[k];
    const parts = key.split(/[^a-z0-9]+/).filter(Boolean);
    if (parts.includes(k)) return CHAR_LOOKS[k];
  }
  return CHAR_LOOKS[LOOK_KEYS[hashId(id) % LOOK_KEYS.length]] || CHAR_LOOKS.sarah;
}

function sanitizeId(id) {
  return String(id ?? "agent").toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

/** Vision: needsYou → critical (rose). */
export function glowForCard(card) {
  if (card?.glow) return card.glow;
  if (card?.needs_founder) return "critical";
  if (card?.status === "failed" || card?.status === "refused") return "critical";
  return "idle";
}

/** Honest animation activity — delegates to employeeState-derived mapping. */
export function activityOf(card) {
  return characterActivity(card);
}

function applyRiveLook(riveInst, smName, look) {
  if (!riveInst || !smName || !look) return;
  try {
    const inputs = riveInst.stateMachineInputs(smName) || [];
    const setNum = (name, value) => {
      const input = inputs.find((i) => i.name === name);
      if (input) input.value = Number(value) || 0;
    };
    setNum("numBodyHair", look.hair);
    setNum("numBodyEyes", look.eyes);
    setNum("numBodyColor", look.color);
    setNum("numBackgroundColor", look.bg);
    setNum("numBodyFaceHair", look.faceHair);
    setNum("numBodySize", look.size);
    const fireChanges = () => {
      const changes = inputs.find((i) => i.name === "changes");
      if (changes && typeof changes.fire === "function") changes.fire();
    };
    fireChanges();
    // Avatar Creator applies combo looks on the next tick after `changes`.
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(fireChanges);
    }
    if (typeof setTimeout === "function") {
      setTimeout(fireChanges, 40);
    }
  } catch {
    /* ignore */
  }
}

function applyRiveMood(riveInst, smName, activity) {
  if (!riveInst || !smName) return;
  try {
    const inputs = riveInst.stateMachineInputs(smName) || [];
    const happy = inputs.find((i) => i.name === "isHappy");
    const sad = inputs.find((i) => i.name === "isSad");
    if (!happy && !sad) return; // Avatar Creator has no mood inputs
    const mood = ACT_MOOD[activity] || "idle";
    if (happy) happy.value = mood === "happy";
    if (sad) sad.value = mood === "sad";
  } catch {
    /* ignore */
  }
}

function sizeToPx(size) {
  if (size === "sm") return { w: 56, h: 78 };
  if (size === "lg") return { w: 108, h: 150 };
  return { w: 82, h: 114 };
}

function renderCharacterSvg(uid, L) {
  return `<ellipse class="char-shadow" cx="40" cy="106" rx="20" ry="3.5" fill="rgba(0,0,0,.14)"/>
      <g class="char-rig">
        ${L.hairBack}
        <g class="char-body">
          <path d="M16 76 Q40 68 64 76 L70 100 Q40 108 10 100 Z" fill="url(#shirt-${uid})"/>
          <ellipse cx="40" cy="74" rx="20" ry="7" fill="url(#shirt-${uid})"/>
        </g>
        <rect x="37" y="58" width="6" height="10" rx="2" fill="${L.skinMid}"/>
        <g class="char-head-group">
          <ellipse cx="40" cy="44" rx="24" ry="26" fill="url(#skin-${uid})"/>
          <ellipse cx="28" cy="52" rx="5" ry="3" fill="#e88888" opacity="${L.blush}"/>
          <ellipse cx="52" cy="52" rx="5" ry="3" fill="#e88888" opacity="${L.blush}"/>
          <g class="char-eyes">
            <g transform="translate(28,42)"><ellipse cx="0" cy="0" rx="8" ry="9.5" fill="#fff"/><circle cx="0" cy="2" r="5" fill="${L.iris}"/><g class="char-pupils"><circle cx="0.5" cy="2.5" r="3" fill="#1a1a2e"/></g><path class="char-lid" d="M-8 -2 Q0 -6 8 -2 L8 10 Q0 12 -8 10 Z" fill="${L.skinShadow}" opacity=".92"/></g>
            <g transform="translate(52,42)"><ellipse cx="0" cy="0" rx="8" ry="9.5" fill="#fff"/><circle cx="0" cy="2" r="5" fill="${L.iris}"/><g class="char-pupils"><circle cx="-0.5" cy="2.5" r="3" fill="#1a1a2e"/></g><path class="char-lid" d="M-8 -2 Q0 -6 8 -2 L8 10 Q0 12 -8 10 Z" fill="${L.skinShadow}" opacity=".92"/></g>
          </g>
          <path class="char-brow" d="${L.browL}" stroke="${L.hair}" stroke-width="2" fill="none" stroke-linecap="round"/>
          <path class="char-brow" d="${L.browR}" stroke="${L.hair}" stroke-width="2" fill="none" stroke-linecap="round"/>
          <path class="char-mouth" d="${L.smile}" stroke="#c07060" stroke-width="2" fill="none" stroke-linecap="round"/>
          ${L.extra || ""}${L.hairFront}
        </g>
      </g>`;
}

function svgInner(uid, L) {
  return `<defs>
        <radialGradient id="skin-${uid}" cx="42%" cy="32%" r="58%">
          <stop offset="0%" stop-color="${L.skin}"/><stop offset="55%" stop-color="${L.skinMid}"/><stop offset="100%" stop-color="${L.skinShadow}"/>
        </radialGradient>
        <linearGradient id="shirt-${uid}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${L.shirt}"/><stop offset="100%" stop-color="${L.shirtDark}"/>
        </linearGradient>
      </defs>
      ${renderCharacterSvg(uid, L)}`;
}

/** Product characters: Clear-line PNG by default. Rive + SVG stay as fallback. */
export function AgentCharacter({
  agent,
  size = "md",
  showLabel = true,
  onActivate,
  preferSvg = false,
  preferPortrait = true,
}) {
  const id = agent?.id ?? agent?.name ?? "agent";
  const name = agent?.name ?? "";
  // Prefer caller-supplied honest activity (from characterActivity / activityOf).
  const act = agent?.activity || characterActivity(agent) || "idle";
  const glow = agent?.glow || "idle";
  const sid = sanitizeId(id);
  const uid = `${sid}-${size}`;
  const L = getCharLook(name || id);
  const portrait = preferPortrait ? portraitForAgent(id, name) : null;
  // Call sites set activity via activityOf(fullCard); don't re-derive from thin agent props.
  const label = ACTIVITY_LABELS[act] || act;
  const canvasRef = useRef(null);
  const riveRef = useRef(null);
  const [useRive, setUseRive] = useState(false);
  const [portraitFailed, setPortraitFailed] = useState(false);
  const rv = visionRiveConfig(name || id);
  const usePortrait = Boolean(portrait && !portraitFailed);

  useEffect(() => {
    setPortraitFailed(false);
  }, [portrait?.src]);

  useEffect(() => {
    if (usePortrait || preferSvg) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let cancelled = false;
    let r = null;
    loadRive().then(({ Alignment, Fit, Layout, Rive }) => {
      if (cancelled || typeof Rive !== "function") return;
      const { w, h } = sizeToPx(size);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;

      r = new Rive({
        src: RIVE_SRC,
        canvas,
        artboard: rv.artboard,
        stateMachines: rv.sm,
        autoplay: true,
        layout: new Layout({ fit: Fit.Contain, alignment: Alignment.Center }),
        onLoad: () => {
          if (cancelled) return;
          try { r.resizeDrawingSurfaceToCanvas(); } catch { /* ignore */ }
          applyRiveLook(r, rv.sm, rv.look);
          applyRiveMood(r, rv.sm, act);
          riveRef.current = r;
          setUseRive(true);
        },
        onLoadError: () => {
          if (cancelled) return;
          setUseRive(false);
        },
      });
    }).catch(() => {
      // The runtime chunk did not load: the SVG fallback stays, as it always did.
      if (!cancelled) setUseRive(false);
    });
    return () => {
      cancelled = true;
      try { r?.cleanup(); } catch { /* ignore */ }
      riveRef.current = null;
      setUseRive(false);
    };
    // Re-init when identity / look / size changes — mood updates separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, rv.artboard, rv.sm, rv.lookKey, preferSvg, preferPortrait, usePortrait, size]);

  useEffect(() => {
    if (usePortrait || preferSvg) {
      setUseRive(false);
      return;
    }
    if (riveRef.current) applyRiveMood(riveRef.current, rv.sm, act);
  }, [act, rv.sm, preferSvg, usePortrait]);

  const className = [
    "character",
    `char-${sid}`,
    `act-${act}`,
    `glow-${glow}`,
    `size-${size}`,
    `tint-${rv.tint ?? 0}`,
    usePortrait ? "use-portrait" : "",
    useRive ? "use-rive" : "",
  ].filter(Boolean).join(" ");

  const activate = (e) => {
    e?.stopPropagation?.();
    onActivate?.(agent);
  };

  return (
    <div
      className={className}
      data-id={id}
      data-size={size}
      data-sm={rv.sm}
      title={label}
      role={onActivate ? "button" : undefined}
      tabIndex={onActivate ? 0 : undefined}
      onClick={onActivate ? activate : undefined}
      onKeyDown={onActivate ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate(e);
        }
      } : undefined}
    >
      <div className="char-glow" />
      <div className="char-stage">
        {usePortrait && (
          <img
            className="char-portrait"
            src={portrait.src}
            alt={name || label}
            onError={() => setPortraitFailed(true)}
          />
        )}
        <canvas className="char-canvas" ref={canvasRef} aria-label={name || label} />
        <div className="char-svg-fallback">
          <svg
            viewBox="0 0 80 110"
            className="char-svg"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: svgInner(uid, L) }}
          />
        </div>
      </div>
      {showLabel && <div className="char-name">{name}</div>}
      {showLabel && <div className="char-state">{label}</div>}
    </div>
  );
}

export default AgentCharacter;
