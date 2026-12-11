import { useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { FOUNDER_HOME } from "../lib/founder-home.js";
import "../styles/shell.css";
import "../styles/app.css";
import "../styles/lost-room.css";

/**
 * A room that does not exist, said in the office's own voice.
 *
 * Every unknown path used to `window.location.replace("/")` — a founder who
 * mistyped `/os/brief`, or followed a stale link, landed on the marketing
 * page with no word about what happened. This is a real 404: the address
 * the user typed, the sentence, and the one door that always opens.
 */
export default function NotFound() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = "Not found — sessiontwin";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#f3eee3");
  }, []);
  return (
    <main className="lost-room" data-status="404">
      <header className="lost-room-bar">
        <Link className="lost-room-brand" to="/">
          <img src="/brand/mark.svg" alt="" />
          <b>sessiontwin</b>
        </Link>
      </header>
      <section className="lost-room-body">
        <p className="lost-room-kicker">404</p>
        <h1>This room does not exist.</h1>
        <p className="lost-room-path">
          <code>{pathname}</code> is not a door in this office.
        </p>
        <p className="lost-room-lead">
          Nothing is wrong with your company. The address is the only thing that is off.
        </p>
        <Link className="btn btn-primary lost-room-door" to={FOUNDER_HOME}>
          Go to the office
        </Link>
      </section>
    </main>
  );
}
