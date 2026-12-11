import { useEffect } from "react";
import { Navigate, Routes, Route, useLocation } from "react-router-dom";
import Login from "./pages/Login.jsx";
import Magic from "./pages/Magic.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import Onboarding from "./pages/Onboarding.jsx";
import OnboardingSetup from "./pages/OnboardingSetup.jsx";
import Settings from "./pages/Settings.jsx";
import ApproveMac from "./pages/ApproveMac.jsx";
import BillingSuccess from "./pages/BillingSuccess.jsx";
import GmailCallback from "./pages/GmailCallback.jsx";
import GithubCallback from "./pages/GithubCallback.jsx";
import OS from "./pages/OS.jsx";
import Formation from "./pages/Formation.jsx";
import NotFound from "./pages/NotFound.jsx";
import { FOUNDER_HOME, legacySurfaceRedirect } from "./lib/founder-home.js";
import { isPairingSearch } from "./lib/approve-mac.js";

/** / is static original Base44 HTML — leave the SPA with a hard navigation. */
function HardNav({ to }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return null;
}

/** D2.2 / D5.5 — one home. Prototypes and vision HQ are not competing products. */
function LegacyToOs() {
  const loc = useLocation();
  return <Navigate to={legacySurfaceRedirect(loc.pathname, loc.search) || FOUNDER_HOME} replace />;
}

/**
 * /settings?pair=<code> is where a Mac running `morning connect` sends its
 * owner to approve it. It rides the /settings shell because every host already
 * serves that path; any other /settings load is the Settings page.
 */
function SettingsOrApproveMac() {
  const loc = useLocation();
  return isPairingSearch(loc.search) ? <ApproveMac /> : <Settings />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HardNav to="/" />} />
      <Route path="/login" element={<Login />} />
      <Route path="/magic" element={<Magic />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/onboarding" element={<Onboarding />} />
      <Route path="/onboarding/setup" element={<OnboardingSetup />} />
      <Route path="/formation" element={<Formation />} />
      <Route path="/dashboard" element={<LegacyToOs />} />
      {/* Canonical Company OS = React (organized vision design). */}
      <Route path="/os" element={<OS />} />
      <Route path="/os/live" element={<Navigate to="/os" replace />} />
      <Route path="/settings" element={<SettingsOrApproveMac />} />
      <Route path="/billing-success" element={<BillingSuccess />} />
      <Route path="/gmail/callback" element={<GmailCallback />} />
      <Route path="/github/callback" element={<GithubCallback />} />
      <Route path="/app" element={<LegacyToOs />} />
      {/* D5.5 — vision HQ / orphan HTML must not look like the live company. */}
      <Route path="/vision" element={<LegacyToOs />} />
      <Route path="/vision/*" element={<LegacyToOs />} />
      <Route path="/company-os-cursor-grade.html" element={<LegacyToOs />} />
      <Route path="/formation-v4.html" element={<LegacyToOs />} />
      {/* The landing's price anchor. /pricing was one of the unknown routes
        * that bounced to "/" and lost the fragment. */}
      <Route path="/pricing" element={<HardNav to="/#bill" />} />
      {/* A real 404 in the office's look — not a silent bounce to the landing. */}
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
