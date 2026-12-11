import { Link } from "react-router-dom";

/** Shared V4 chrome for the live onboarding door. */
export default function FormationChrome({ step, extra }) {
  return (
    <header className="f4-chrome">
      <Link className="f4-brand" to="/os">
        <img src="/brand/mark.svg" alt="" />
        <span>sessiontwin</span>
      </Link>
      {step ? <div className="f4-step">{step}</div> : null}
      {extra}
    </header>
  );
}
