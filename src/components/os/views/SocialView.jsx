/**
 * Social — the week the founder schedules against.
 *
 * docs/SOCIAL-SUPER-AGENT.md §5. The whole product for daily use is four
 * gestures: what, when, optional photo, Schedule. There is deliberately no
 * Approve button, no review column, and no draft lane on the happy path — the
 * time the user writes IS the approval (§4), so a second yes would be a screen
 * asking them to agree with themselves.
 *
 * What this surface will NOT claim: that anything published. Until an account
 * is connected and an adapter returns an id and a URL, a card says Scheduled.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildWeek,
  defaultSlot,
  dropOnDay,
  postHeadline,
  postStatusLabel,
  isOverdue,
  shiftWeek,
  STATUS_LABEL,
  toLocalInput,
  weekStart,
} from "../../../lib/social-calendar.js";
import { SOCIAL_ROLE_TITLE, httpsPermalink } from "../../../lib/social-presentation.js";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/* A drag that started on one of THIS page's cards carries this type, naming
 * the card. A day cell acts on nothing else: dropping a card here schedules
 * it, and scheduling is the approval (§4), so a Finder file, a link, or a drop
 * long after the card was let go must never be read as one. */
const CARD_DRAG = "application/x-social-post";

function isCardDrag(e) {
  return Array.from(e?.dataTransfer?.types || []).includes(CARD_DRAG);
}

const NETWORKS = [
  { id: "linkedin", label: "LinkedIn" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "x", label: "X" },
];

function dayLabel(iso) {
  const d = new Date(iso);
  return `${DAY_NAMES[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()}`;
}

function timeLabel(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/**
 * @param {object} p
 * @param {object[]} p.posts        rows from `social_post_list`
 * @param {object|null} p.lead      the hired Social Super Agent, or null
 * @param {string} p.now            ISO — injected so the grid is testable
 * @param {(draft: object) => Promise<any>} p.onSchedule
 * @param {(postId: string, whenIso: string) => Promise<any>} p.onReschedule
 */
export default function SocialView({
  posts = [],
  lead = null,
  now = new Date().toISOString(),
  timezone = "UTC",
  onSchedule,
  onReschedule,
  onHireSocial,
  onConnect,
  onDisconnect,
  onUpload,
  onAddSlot,
  onRetireSlot,
  accounts = [],
  slots = [],
  busy = false,
  error = "",
}) {
  const [anchor, setAnchor] = useState(() => weekStart(now));
  const [sheet, setSheet] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [slotDraft, setSlotDraft] = useState({ weekday: 1, hour: 9, minute: 0 });
  const sheetRef = useRef(null);

  const connectedCount = accounts.filter((a) => a.status === "connected").length;
  /* Whether anything went out is a fact about POSTS, not accounts. An account
   * that disconnected after publishing, or an account list that was never
   * read (it arrives here as []), says nothing about the cards below — and
   * "Nothing here has gone out" printed over a Live card with "Open the post"
   * was a false absence about posts under their own name (§38). */
  const postRows = Array.isArray(posts) ? posts : [];
  const liveCount = postRows.filter((p) => p?.status === "live").length;
  const sentUnconfirmedCount = postRows.filter(
    (p) => p?.status === "unknown" || p?.status === "publishing",
  ).length;
  const noConnectionLine = liveCount > 0
    ? `Publishing is paused until an account is reconnected. ${liveCount === 1
      ? "The 1 post already live stays up."
      : `The ${liveCount} posts already live stay up.`}`
    : sentUnconfirmedCount > 0
      ? `Publishing needs a connected account. ${sentUnconfirmedCount === 1
        ? "1 post was sent with no confirmation back — whether it went out is unknown."
        : `${sentUnconfirmedCount} posts were sent with no confirmation back — whether they went out is unknown.`}`
      : "Publishing needs a connected account. Nothing here has gone out.";
  const activeSlots = slots.filter((sl) => sl.active);

  const week = useMemo(
    () => buildWeek({ posts, weekStartIso: anchor, now }),
    [posts, anchor, now],
  );

  useEffect(() => {
    if (sheet) sheetRef.current?.querySelector("textarea")?.focus();
  }, [sheet]);

  function openSheet(dayIso) {
    const at = dayIso ? dropOnDay({ scheduled_at: null }, dayIso) : defaultSlot(now);
    setSheet({
      body: "",
      scheduled_at: toLocalInput(at),
      networks: [],
      media: [],
      // "Next fixed hour" is only offered when the user has some. An option that
      // cannot work is not a choice.
      useNextSlot: false,
    });
  }

  async function submit() {
    if (!sheet?.body.trim()) return;
    if (!sheet.useNextSlot && !sheet.scheduled_at) return;
    await onSchedule?.({
      body: sheet.body.trim(),
      ...(sheet.useNextSlot
        ? { use_next_slot: true }
        : { scheduled_at: new Date(`${sheet.scheduled_at}:00Z`).toISOString() }),
      timezone,
      networks: sheet.networks,
      media_ids: sheet.media.map((m) => m.id),
    });
    setSheet(null);
  }

  async function attach(files) {
    if (!files?.length || !onUpload) return;
    setUploading(true);
    try {
      for (const file of files) {
        const res = await onUpload(file);
        // A failed upload is reported and NOT attached. Silently continuing
        // would produce a post scheduled against a file that is not there.
        if (res?.error) continue;
        setSheet((cur) => (cur ? { ...cur, media: [...cur.media, res.media] } : cur));
      }
    } finally {
      setUploading(false);
    }
  }

  function startDrag(e, post) {
    e?.dataTransfer?.setData?.(CARD_DRAG, post.id);
    if (e?.dataTransfer) e.dataTransfer.effectAllowed = "move";
    setDragging(post);
  }

  async function drop(e, dayIso) {
    if (!isCardDrag(e)) return;
    e.preventDefault();
    const post = dragging;
    setDragging(null);
    if (!post || e.dataTransfer.getData(CARD_DRAG) !== post.id) return;
    const when = dropOnDay(post, dayIso);
    if (!when || when === post.scheduled_at) return;
    await onReschedule?.(post.id, when);
  }

  return (
    <div className="social-view">
      <p className="page-kicker">Work · Social</p>
      <h1 className="page-title">Publish.</h1>
      <p className="page-sub">
        The Social Super Agent is a hire. Founder: what + when + media. Schedule is approval.
      </p>
      <div className="section-head">
        <h2 className="section-title">This week</h2>
        <span className="section-count">
          {lead ? `${lead.display_name} · ${lead.role_title || SOCIAL_ROLE_TITLE}` : "Not staffed"}
        </span>
      </div>

      {!lead && (
        <div className="panel empty-state">
          <p>
            Nobody runs Social yet. Hire the {SOCIAL_ROLE_TITLE} — you set what and when,
            they publish.
          </p>
          {onHireSocial && (
            <button type="button" className="btn btn-gold" onClick={onHireSocial}>
              {`Hire ${SOCIAL_ROLE_TITLE}`}
            </button>
          )}
        </div>
      )}

      {/*
        §5.3 — four buttons, and each says what is actually true of it. A
        network this deployment has no credentials for is Blocked BY NAME; it
        is never shown as Connect, because a button that cannot finish is worse
        than one that says why.
      */}
      <div className="panel">
        <h3>Accounts</h3>
        <div className="decision-pills">
          {/* A STATUS, NOT A VERB — and not a control at all.
            *
            * These were buttons whose onClick passed `a.network` to `onConnect`,
            * whose single parameter is the publisher API KEY. So clicking the
            * pill that said "linkedin · Connect" posted `api_key: "linkedin"`,
            * the publisher rejected it, and the founder read "The publisher did
            * not accept that key." — about a key the user had never typed, on a
            * screen that was simultaneously showing them the empty Publisher key
            * field. The user goes looking for a bad key that does not exist.
            *
            * Connecting is not a per-network operation here: one publisher key
            * connects whatever accounts it actually reaches, and the field that
            * takes it is directly below. Disconnecting has its own row of pills.
            * So there was never an action for this control to perform — which is
            * why the word "Connect" on it was the whole defect. It reads "Not
            * connected" now, because that is what it was always saying. */}
          {accounts.map((a) => (
            <span
              key={a.network}
              className={`btn btn-sm ${a.status === "connected" ? "btn-line" : "btn-ghost"} is-status`}
              title={a.blocked_reason || a.disconnected_reason || ""}
            >
              {a.network}
              {" · "}
              {!a.configured
                ? "Blocked"
                : a.status === "connected"
                  ? "Connected"
                  : a.status === "needs_reconnect"
                    ? "Needs reconnect"
                    : "Not connected"}
            </span>
          ))}
        </div>
        {/*
          Said before anything is scheduled rather than after a card sits there
          looking ready: a calendar with no connected account accepts posts and
          sends nothing (§2).
        */}
        {!connectedCount && (
          <p className="blurb">{noConnectionLine}</p>
        )}
        {accounts.filter((a) => a.blocked_reason).map((a) => (
          <p className="blurb" key={`why-${a.network}`}>{a.blocked_reason}</p>
        ))}
        {!connectedCount && onConnect && (
          <div className="hire-field">
            <label htmlFor="social-key">Publisher key</label>
            <input
              id="social-key"
              type="password"
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder="Paste the key from your publisher account"
            />
            <p className="hire-hint" style={{ opacity: 0.75, fontSize: 13 }}>
              Link your pages with the publisher first. We check the key and connect
              only the accounts it actually reaches — your networks stay on your own
              publisher account, not ours.
            </p>
            <button
              type="button"
              className="btn btn-gold btn-sm"
              disabled={busy || !keyDraft.trim()}
              onClick={async () => { await onConnect(keyDraft.trim()); setKeyDraft(""); }}
            >
              {busy ? "Checking…" : "Connect accounts"}
            </button>
          </div>
        )}
        {connectedCount > 0 && onDisconnect && (
          <div className="decision-pills">
            {accounts.filter((a) => a.status === "connected").map((a) => (
              <button
                type="button"
                key={`off-${a.network}`}
                className="btn btn-ghost btn-sm"
                onClick={() => onDisconnect(a.network)}
              >
                {`Disconnect ${a.network}`}
              </button>
            ))}
          </div>
        )}
      </div>

      {/*
        §3 — standing defaults. A fixed hour carries no words: it decides WHEN
        the next thing the user writes goes out, never what it says.
      */}
      <div className="panel">
        <h3>Fixed hours</h3>
        <p className="blurb">
          {slots.length
            ? "Anything you write can drop into the next free one of these."
            : "Add the hours you want to publish at, then write posts without picking a date each time."}
        </p>
        <div className="decision-pills">
          {slots.filter((sl) => sl.active).map((sl) => (
            <button
              type="button"
              key={sl.id}
              className="btn btn-line btn-sm"
              onClick={() => onRetireSlot?.(sl.id)}
              title="Remove this fixed hour — posts already in it keep their time"
            >
              {`${sl.label} ×`}
            </button>
          ))}
        </div>
        {onAddSlot && (
          <div className="decision-pills" style={{ marginTop: 8 }}>
            <select
              aria-label="Day"
              value={slotDraft.weekday}
              onChange={(e) => setSlotDraft({ ...slotDraft, weekday: Number(e.target.value) })}
            >
              {DAY_NAMES.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
            <input
              aria-label="Time"
              type="time"
              value={`${String(slotDraft.hour).padStart(2, "0")}:${String(slotDraft.minute).padStart(2, "0")}`}
              onChange={(e) => {
                const [h, m] = e.target.value.split(":");
                setSlotDraft({ ...slotDraft, hour: Number(h), minute: Number(m) });
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => onAddSlot({ ...slotDraft, timezone })}
            >
              Add fixed hour
            </button>
            <span className="blurb">{timezone}</span>
          </div>
        )}
      </div>

      {error && <div className="panel error-state" role="alert">{error}</div>}

      <div className="section-head">
        <div className="decision-pills">
          <button type="button" className="btn btn-sm" onClick={() => setAnchor(shiftWeek(anchor, -1))}>
            ← Previous
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setAnchor(weekStart(now))}>
            This week
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setAnchor(shiftWeek(anchor, 1))}>
            Next →
          </button>
        </div>
        <button type="button" className="btn btn-gold" onClick={() => openSheet(null)} disabled={busy}>
          New post
        </button>
      </div>

      <div className="social-week">
        {week.days.map((day) => (
          <div
            key={day.iso}
            className={`social-day${day.isToday ? " today" : ""}${dragging ? " droppable" : ""}`}
            onDragOver={(e) => { if (dragging && isCardDrag(e)) e.preventDefault(); }}
            onDrop={(e) => drop(e, day.iso)}
          >
            <div className="social-day-head">
              <strong>{dayLabel(day.iso)}</strong>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label={`New post on ${dayLabel(day.iso)}`}
                onClick={() => openSheet(day.iso)}
              >
                +
              </button>
            </div>
            {day.posts.map((post) => (
              <div
                key={post.id}
                className={`social-card st-${post.status}`}
                draggable={post.status === "scheduled" || post.status === "blocked"}
                onDragStart={(e) => startDrag(e, post)}
                onDragEnd={() => setDragging(null)}
              >
                <div className="social-card-top">
                  <span className="social-time">{timeLabel(post.scheduled_at)}</span>
                  {/* `postStatusLabel`, not the raw map: "Scheduled" is true of
                    * an hour ahead and an hour gone, and this pill sits beside
                    * the time it has already passed. */}
                  <span className={`st ${isOverdue(post) ? "overdue" : post.status}`}>
                    <i />{postStatusLabel(post)}
                  </span>
                </div>
                <p className="social-body">{post.body}</p>
                <p className="blurb">{postHeadline(post)}</p>
                {/* Linked only for an https address (D4): see `httpsPermalink`. */}
                {post.status === "live" && httpsPermalink(post.permalink) && (
                  <a href={httpsPermalink(post.permalink)} target="_blank" rel="noreferrer" className="btn btn-sm btn-secondary">
                    Open the post
                  </a>
                )}
                {post.status === "live" && post.permalink && !httpsPermalink(post.permalink) && (
                  <p className="blurb">The address recorded for this post is not an https link, so it is not opened from here.</p>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>

      {week.undated.length > 0 && (
        <div className="panel">
          <h3>No time set</h3>
          <p className="blurb">
            These are not on the calendar and will not go out. Give one a time to schedule it.
          </p>
          {week.undated.map((post) => (
            <div
              key={post.id}
              className="social-card st-blocked"
              draggable
              onDragStart={(e) => startDrag(e, post)}
              onDragEnd={() => setDragging(null)}
            >
              <p className="social-body">{post.body}</p>
              <p className="blurb">{postHeadline(post)}</p>
            </div>
          ))}
        </div>
      )}

      {sheet && (
        <div className="hire-panel open" role="dialog" aria-modal="true" aria-label="New post">
        {/* The upload error rendered in ordinary page flow at the top of this
          * view, while every upload starts from inside THIS sheet — which is
          * position:fixed, inset:0, z-index 650 with a blurred scrim. So the
          * reason painted underneath the thing covering it: "Uploading…"
          * vanished, no attachment appeared, and nothing on screen said why.
          * Instagram will not take a post without media, so the user scheduled a
          * post the user believed had a photo. */}
        {error && <div className="panel error-state" role="alert">{error}</div>}          <div className="hire-sheet" ref={sheetRef}>
            <button type="button" className="hire-close" onClick={() => setSheet(null)} aria-label="Close">×</button>
            <div className="hire-head">
              <h2>New post</h2>
              <p>{`Times are ${timezone}. Scheduling it is the approval — there is no second step.`}</p>
            </div>
            <div className="hire-body">
              <div className="hire-field">
                <label htmlFor="social-what">What</label>
                <textarea
                  id="social-what"
                  rows={4}
                  value={sheet.body}
                  onChange={(e) => setSheet({ ...sheet, body: e.target.value })}
                  placeholder="Say the thing."
                />
              </div>
              <div className="hire-field">
                <label htmlFor="social-media">Photo or video</label>
                <input
                  id="social-media"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"
                  multiple
                  disabled={uploading}
                  onChange={(e) => attach([...e.target.files])}
                />
                {uploading && <p className="blurb">Uploading…</p>}
                {sheet.media.length > 0 && (
                  <p className="blurb">
                    {sheet.media.map((m) => `${m.kind} attached`).join(" · ")}
                  </p>
                )}
                <p className="hire-hint" style={{ opacity: 0.75, fontSize: 13 }}>
                  Instagram will not take a post without one.
                </p>
              </div>
              <div className="hire-field">
                <label htmlFor="social-when">When</label>
                {activeSlots.length > 0 && (
                  <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <input
                      type="checkbox"
                      checked={sheet.useNextSlot}
                      onChange={(e) => setSheet({ ...sheet, useNextSlot: e.target.checked })}
                    />
                    <span>{`Next fixed hour (${activeSlots.map((sl) => sl.label).join(", ")})`}</span>
                  </label>
                )}
                <input
                  id="social-when"
                  type="datetime-local"
                  value={sheet.scheduled_at}
                  disabled={sheet.useNextSlot}
                  onChange={(e) => setSheet({ ...sheet, scheduled_at: e.target.value })}
                />
              </div>
              <div className="hire-field">
                <span>Networks</span>
                <div className="decision-pills">
                  {NETWORKS.map((n) => (
                    <button
                      type="button"
                      key={n.id}
                      className={`btn btn-sm ${sheet.networks.includes(n.id) ? "btn-line" : "btn-ghost"}`}
                      onClick={() => setSheet({
                        ...sheet,
                        networks: sheet.networks.includes(n.id)
                          ? sheet.networks.filter((x) => x !== n.id)
                          : [...sheet.networks, n.id],
                      })}
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="hire-actions">
                <button type="button" className="btn" onClick={() => setSheet(null)}>Cancel</button>
                <button
                  type="button"
                  className="btn btn-gold"
                  disabled={
                    busy
                    || uploading
                    || !sheet.body.trim()
                    || (!sheet.useNextSlot && !sheet.scheduled_at)
                  }
                  onClick={submit}
                >
                  {busy ? "Saving…" : "Schedule"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
