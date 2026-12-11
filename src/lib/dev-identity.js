/**
 * Local-preview identity constants, alone, with no imports.
 *
 * `session.js` runs on every page and needs these two strings. Importing them
 * from `dev-state.js` also imports the demo company — the fabricated cast that
 * a 2026-08-16 audit found in the production bundle. Two strings do not
 * justify bundling a fake staffed company, so they live here instead.
 *
 * See `dev-bypass.js` for the same split applied to the gate.
 */
export const DEV_EMAIL = "dev@localhost";
export const DEV_WS_ID = "ws-sessiontwin";
