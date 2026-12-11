import { useEffect } from "react";
import { wireLandingAuth } from "../lib/session.js";
import { LANDING_HTML } from "./landingHtml.js";
import "../styles/landing.css";

/**
 * Pixel-parity marketing landing — markup/CSS extracted from the original
 * Base44 site (legacy/html/index.landing.html), with clean /login routes.
 */
export default function Landing() {
  useEffect(() => {
    document.title = "sessiontwin — the company for the Claude and Cursor you already pay for";
    wireLandingAuth();
  }, []);

  return (
    <div
      className="landing-page"
      dangerouslySetInnerHTML={{ __html: LANDING_HTML }}
    />
  );
}
