import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./fonts/font.css";
import "./styles.css";
import { loadLocal, newId, queueAll, queueDelete, queuePut, saveLocal, shrinkPhoto } from "./offline.js";

const rupees = (value) => `₹${Math.round(Number(value) || 0).toLocaleString("en-IN")}`;
const monthName = (label) => {
  const date = new Date(`${label}-01T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(label ?? "") : date.toLocaleString("en-IN", { month: "short" });
};
const isPhone = () => window.matchMedia("(max-width: 760px)").matches;

// The login is kept on the phone, so the app still knows the rep after a reload without signal.
const savedSession = loadLocal("beat.session", null);
let authToken = savedSession?.token || "";

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), "X-Token": authToken },
    });
  } catch {
    const offline = new Error("No internet connection.");
    offline.offline = true;
    throw offline;
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    /* response was not JSON */
  }
  if (!response.ok) {
    const failure = new Error(data.error || `Request failed (${response.status})`);
    failure.status = response.status;
    // The server forgot this login (for example after a restart): ask the rep to log in again.
    if (response.status === 401 && data.error === "Please log in" && authToken) window.dispatchEvent(new Event("beat:session-ended"));
    throw failure;
  }
  return data;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function Tick() {
  return <svg className="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>;
}

const OUTCOMES = ["Met the owner", "Met staff / manager", "Owner not available", "Shop closed"];
const TALKED = ["Met the owner", "Met staff / manager"]; // someone at the shop: blocker, collection and order are asked
const BLOCKERS = ["Nothing", "Competitor offer", "Margin", "Stock", "Credit", "Low demand", "Display", "Other"];
const PAYMENT_MODES = ["Cash", "UPI", "Cheque"];
const MAX_TEXT = 500;
const isoDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const daysFromToday = (days) => { const date = new Date(); date.setDate(date.getDate() + days); return isoDay(date); };

function App() {
  const [view, setView] = useState("visits");
  const [pin, setPin] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [loggedIn, setLoggedIn] = useState(!!savedSession);
  const [loginPin, setLoginPin] = useState("");
  const [bdms, setBdms] = useState(() => loadLocal("beat.bdms", []));
  const [bdmCode, setBdmCode] = useState(savedSession?.bdm || "");
  const [options, setOptions] = useState([]);
  const [territory, setTerritory] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [selectedCode, setSelectedCode] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [outlet, setOutlet] = useState(null);
  const [checkIn, setCheckIn] = useState(null);
  const [gps, setGps] = useState({ distance: null, gps_ok: false, no_saved_location: false });
  const [qrOk, setQrOk] = useState(false);
  const [outcome, setOutcome] = useState("Met the owner");
  const [answers, setAnswers] = useState({});
  const [blocker, setBlocker] = useState("Nothing");
  const [helpText, setHelpText] = useState("");
  const [blockerOther, setBlockerOther] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  const [notes, setNotes] = useState("");
  const [nextVisit, setNextVisit] = useState("");
  const [collected, setCollected] = useState(0);
  const [units, setUnits] = useState(0);
  const [otpInfo, setOtpInfo] = useState(null);
  const [enteredOtp, setEnteredOtp] = useState("");
  const [verified, setVerified] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [manager, setManager] = useState({ visits: [], proofs: [] });
  // Offline
  const [online, setOnline] = useState(navigator.onLine);
  const [pack, setPack] = useState(() => (savedSession ? loadLocal(`beat.pack.${savedSession.bdm}`, null) : null));
  const [pending, setPending] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("");
  const [checkInOffline, setCheckInOffline] = useState(false);
  const [qrPhoto, setQrPhoto] = useState(null);
  const [qrSaved, setQrSaved] = useState(false);
  const [qrNote, setQrNote] = useState(null); // shown on the QR button: { tone, text }
  const syncingRef = useRef(false);
  const lastQueryRef = useRef(null);
  const [managerVersion, setManagerVersion] = useState(0);
  const [inbox, setInbox] = useState(() => (savedSession ? loadLocal(`beat.inbox.${savedSession.bdm}`, null) : null));
  const detailRef = useRef(null);
  const listRef = useRef(null);

  // Load BDM list once
  useEffect(() => {
    let ignore = false;
    api("/api/bdms")
      .then((rows) => {
        if (ignore) return;
        setBdms(rows);
        saveLocal("beat.bdms", rows);
        if (rows.length) setBdmCode((current) => current || rows[0]["BDM Code"]);
      })
      .catch((err) => {
        if (ignore) return;
        if (err.offline && loadLocal("beat.bdms", []).length) {
          setBdmCode((current) => current || loadLocal("beat.bdms", [])[0]["BDM Code"]);
        } else setError(err.message);
      });
    return () => { ignore = true; };
  }, []);

  // Online / offline
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);

  // The server forgot the login: log out here, but keep visits waiting to send
  useEffect(() => {
    const ended = () => {
      logout();
      setError("Your login has ended. Log in again to continue. Visits waiting on this phone are kept.");
    };
    window.addEventListener("beat:session-ended", ended);
    return () => window.removeEventListener("beat:session-ended", ended);
  });

  useEffect(() => { refreshPending(); }, []);

  // When online, keep a copy of the rep's shops on the phone for use without signal
  useEffect(() => {
    if (!loggedIn || !bdmCode) return;
    setPack((current) => (current?.bdm === bdmCode ? current : loadLocal(`beat.pack.${bdmCode}`, null)));
    if (!online) return;
    let ignore = false;
    api("/api/offline-pack")
      .then((data) => {
        if (ignore) return;
        saveLocal(`beat.pack.${bdmCode}`, data);
        setPack(data);
      })
      .catch(() => { /* keep the copy already on the phone */ });
    api("/api/my-visits")
      .then((data) => { if (!ignore) saveLocal(`beat.mine.${bdmCode}`, data); })
      .catch(() => {});
    return () => { ignore = true; };
  }, [loggedIn, bdmCode, online]);

  // Send waiting visits when back online, and every minute while some are waiting
  useEffect(() => {
    if (!loggedIn || !online) return;
    syncNow();
    const timer = setInterval(() => { if (navigator.onLine) syncNow(); }, 60000);
    return () => clearInterval(timer);
  }, [loggedIn, online]);

  // Manager data
  useEffect(() => {
    if (view !== "manager" || !pin) return;
    let ignore = false;
    api(`/api/visits?pin=${encodeURIComponent(pin)}`)
      .then((data) => { if (!ignore) setManager(data); })
      .catch((err) => {
        if (ignore) return;
        setError(err.message);
        setPin("");
        setPinInput("");
      });
    return () => { ignore = true; };
  }, [view, pin, managerVersion]);

  // Messages from the manager: checked at login and every minute while online
  useEffect(() => {
    if (!loggedIn || !bdmCode) return;
    setInbox((current) => current || loadLocal(`beat.inbox.${bdmCode}`, null));
    if (!online) return;
    refreshInbox();
    const timer = setInterval(() => { if (navigator.onLine) refreshInbox(); }, 60000);
    return () => clearInterval(timer);
  }, [loggedIn, bdmCode, online]);

  // Wait until typing pauses before searching, so each keystroke is not a server call
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Outlet options for the logged-in BDM
  useEffect(() => {
    if (!bdmCode || !loggedIn) return;
    let ignore = false;
    // Only a new search moves the open shop; a list refresh (after a save or a sync) keeps it.
    const searched = lastQueryRef.current !== query;
    lastQueryRef.current = query;
    const pick = (list) => setSelectedCode((current) =>
      list.some((item) => item.code === current) || (current && !searched) ? current : list[0]?.code || "");
    api(`/api/visit-options?bdm=${encodeURIComponent(bdmCode)}&search=${encodeURIComponent(query)}`)
      .then((data) => {
        if (ignore) return;
        setTerritory(data.territory);
        setOptions(data.options);
        pick(data.options);
      })
      .catch((err) => {
        if (ignore) return;
        const saved = pack?.bdm === bdmCode ? pack : loadLocal(`beat.pack.${bdmCode}`, null);
        if (!err.offline || !saved) {
          setError(err.offline ? "No internet, and this phone has no saved shop list yet. Connect once to save it." : err.message);
          return;
        }
        // Without signal: the list saved on this phone
        const waiting = new Set(pending.map((item) => item.outlet));
        const words = query.toLowerCase();
        const list = words
          ? Object.values(saved.outlets).filter((item) => `${item.name} ${item.code}`.toLowerCase().includes(words)).slice(0, 50)
          : saved.ranked.filter((code) => !waiting.has(code) && saved.outlets[code]).slice(0, 8).map((code) => saved.outlets[code]);
        setTerritory(saved.territory);
        setOptions(list);
        pick(list);
      });
    return () => { ignore = true; };
  }, [bdmCode, query, loggedIn, online, pending.length]);

  // Selected outlet details (resets the whole visit form)
  useEffect(() => {
    if (!selectedCode) {
      setOutlet(null);
      return;
    }
    let ignore = false;
    const show = (row) => {
        setOutlet(row);
        setOutcome("Met the owner");
        setAnswers({});
        setBlocker("Nothing");
        setHelpText("");
        setBlockerOther("");
        setPaymentMode("");
        setNotes("");
        setNextVisit("");
        setCollected(0);
        setUnits(0);
        setCheckIn(null);
        setCheckInOffline(false);
        setGps({ distance: null, gps_ok: false, no_saved_location: false });
        setQrOk(false);
        setQrPhoto(null);
        setQrSaved(false);
        setQrNote(null);
        setEnteredOtp("");
        setOtpInfo(null);
        setVerified(false);
        setError("");
        setMessage("");
    };
    api(`/api/outlet/${encodeURIComponent(selectedCode)}`)
      .then((row) => { if (!ignore) show(row); })
      .catch((err) => {
        if (ignore) return;
        const saved = pack?.outlets?.[selectedCode] || loadLocal(`beat.pack.${bdmCode}`, null)?.outlets?.[selectedCode];
        if (err.offline && saved) show(saved);
        else setError(err.message);
      });
    return () => { ignore = true; };
  }, [selectedCode]);

  // Verify the owner's code
  useEffect(() => {
    if (!otpInfo || enteredOtp.length !== 4) {
      setVerified(false);
      return;
    }
    let ignore = false;
    api("/api/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bdm: bdmCode, outlet: selectedCode, code: enteredOtp }),
    })
      .then((r) => { if (!ignore) setVerified(!!r.verified); })
      .catch((err) => {
        if (ignore) return;
        setVerified(false);
        setError(err.message);
        setEnteredOtp("");
      });
    return () => { ignore = true; };
  }, [enteredOtp, otpInfo, bdmCode, selectedCode]);

  async function login(event) {
    event?.preventDefault();
    setError("");
    try {
      const r = await api("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bdm: bdmCode, pin: loginPin }),
      });
      authToken = r.token;
      saveLocal("beat.session", { token: r.token, bdm: bdmCode });
      setLoggedIn(true);
      setLoginPin("");
    } catch (err) { setError(err.message); }
  }

  function logout() {
    authToken = "";
    saveLocal("beat.session", null);
    setLoggedIn(false);
    setInbox(null);
    setView((current) => (current === "mine" || current === "inbox" ? "visits" : current));
    setOptions([]);
    setSelectedCode("");
    setDetailOpen(false);
    setOutlet(null);
    setSearch("");
    setQuery("");
    setMessage("");
    setError("");
  }

  function openOutlet(code) {
    setSelectedCode(code);
    setDetailOpen(true);
    if (isPhone()) requestAnimationFrame(() => detailRef.current?.focus());
  }

  function backToList() {
    setDetailOpen(false);
    requestAnimationFrame(() => {
      const button = listRef.current?.querySelector(`[data-code="${CSS.escape(selectedCode)}"]`) || listRef.current?.querySelector("button");
      button?.focus();
    });
  }

  async function checkInNow() {
    setError("");
    try {
      const r = await api("/api/check-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bdm: bdmCode, outlet: selectedCode }),
      });
      setCheckIn(r.check_in);
      setCheckInOffline(false);
    } catch (err) {
      if (!err.offline) { setError(err.message); return; }
      setCheckIn(new Date().toISOString()); // no signal: the phone's clock, marked as such
      setCheckInOffline(true);
    }
  }

  function shareLocationNow() {
    setError("");
    if (!navigator.geolocation) {
      setError("Location is not supported by this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const coords = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        try {
          const data = await api("/api/gps-check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              bdm: bdmCode,
              outlet: selectedCode,
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            }),
          });
          setGps({ ...data, accuracy: position.coords.accuracy, coords });
        } catch (err) {
          if (!err.offline) { setError(err.message); return; }
          // No signal: keep the position; the server measures the distance when the visit is sent
          setGps({ distance: null, gps_ok: false, no_saved_location: !!gps.no_saved_location, offline: true, accuracy: position.coords.accuracy, coords });
        }
      },
      () => setError("Location permission is needed to check GPS."),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function scanQr(file) {
    if (!file) return;
    setError("");
    setQrPhoto(file); // kept in case the visit has to be saved on the phone
    setQrOk(false);
    setQrNote({ tone: "busy", text: "Checking photo…" });
    const form = new FormData();
    form.append("outlet", selectedCode);
    form.append("bdm", bdmCode);
    form.append("photo", file);
    try {
      const data = await api("/api/qr-check", { method: "POST", body: form });
      setQrOk(!!data.qr_ok);
      setQrSaved(false);
      setQrNote(data.qr_ok ? null : {
        tone: "bad",
        text: data.found ? "Not this shop's QR sticker. Tap to try again." : "No QR code found. Tap and photograph the sticker closer.",
      });
    } catch (err) {
      if (err.offline) { setQrSaved(true); setQrNote(null); } // checked by the server when the visit is sent
      else setQrNote({ tone: "bad", text: `${err.message} Tap to try again.` });
    }
  }

  async function sendCode() {
    setError("");
    try {
      const data = await api("/api/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bdm: bdmCode, outlet: selectedCode }),
      });
      setOtpInfo(data);
      setEnteredOtp("");
    } catch (err) {
      setError(err.offline ? "The owner code needs internet. You can save without it: the visit will be marked not confirmed by the owner." : err.message);
    }
  }

  async function saveVisit() {
    if (saving) return;
    setError("");
    setMessage("");

    // Client-side sanity checks (the server must enforce these too)
    if (!checkIn) {
      setError("Check in before saving the visit.");
      return;
    }
    const metOwner = outcome === "Met the owner";
    const talked = TALKED.includes(outcome);
    if (metOwner && outlet.checklist.some((item) => !answers[item])) {
      setError("Answer every checklist question.");
      return;
    }
    if (talked && blocker === "Other" && !blockerOther.trim()) {
      setError("Say what else is holding them back.");
      return;
    }
    if (talked && Number(collected) > 0 && !paymentMode) {
      setError("Choose how the money was paid.");
      return;
    }

    const fields = {
      outlet: selectedCode,
      outcome,
      answers: metOwner ? answers : {},
      blocker: talked ? blocker : "",
      blocker_other: talked && blocker === "Other" ? blockerOther : "",
      help: talked ? helpText : "",
      collected: talked ? Number(collected) || 0 : 0,
      units: talked ? Number(units) || 0 : 0,
      payment_mode: talked && Number(collected) > 0 ? paymentMode : "",
      notes,
      next_visit: nextVisit,
    };
    const done = (text) => {
      setMessage(text);
      setCheckIn(null);
      setCheckInOffline(false);
      setOptions((items) => items.filter((item) => item.code !== selectedCode));
    };

    setSaving(true);
    try {
      // Proof gathered without signal can only be checked through the offline route.
      if (!checkInOffline && !gps.offline && !qrSaved) {
        try {
          const data = await api("/api/visits", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(fields),
          });
          done(`${data.message}. Time at shop: ${data.minutes} minutes.`);
          return;
        } catch (err) {
          if (!err.offline) { setError(err.message); return; }
        }
      }
      // No signal: keep the visit on this phone and send it later
      await queuePut({
        ...fields,
        offline_id: newId(),
        bdm: bdmCode,
        outlet_name: outlet.name,
        saved_at: new Date().toISOString(),
        check_in: checkIn,
        latitude: gps.coords?.latitude ?? null,
        longitude: gps.coords?.longitude ?? null,
        photo: qrPhoto ? await shrinkPhoto(qrPhoto) : null,
      });
      await refreshPending();
      done("Saved on this phone. It will be sent when you are back online.");
      if (navigator.onLine) syncNow();
    } catch (err) {
      setError(`Could not save on this phone: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  async function refreshInbox() {
    try {
      const data = await api("/api/my-messages");
      const me = loadLocal("beat.session", null);
      if (me) saveLocal(`beat.inbox.${me.bdm}`, data);
      setInbox(data);
      return data;
    } catch {
      return null; // offline: keep the copy on the phone
    }
  }

  async function refreshPending() {
    try {
      const items = await queueAll();
      setPending(items.map(({ photo, ...rest }) => ({ ...rest, has_photo: !!photo })).sort((a, b) => a.saved_at.localeCompare(b.saved_at)));
    } catch {
      setPending([]);
    }
  }

  async function discardPending(id) {
    if (!window.confirm("Delete this visit from the phone? It has not been sent.")) return;
    await queueDelete(id);
    refreshPending();
  }

  // Send visits saved on this phone. Stops at the first sign of no signal and tries again later.
  async function syncNow() {
    const me = loadLocal("beat.session", null);
    if (syncingRef.current || !me || !authToken) return;
    syncingRef.current = true;
    setSyncing(true);
    let sent = 0;
    let rejected = 0;
    try {
      const items = (await queueAll()).filter((item) => item.bdm === me.bdm);
      for (const item of items) {
        const { photo, error: _lastError, ...data } = item;
        const form = new FormData();
        form.append("outlet", item.outlet);
        form.append("data", JSON.stringify(data));
        if (photo) form.append("photo", photo, "qr.jpg");
        try {
          await api("/api/visits/offline", { method: "POST", body: form });
          await queueDelete(item.offline_id);
          sent += 1;
        } catch (err) {
          if (err.offline || err.status === 401 || err.status === 429 || err.status >= 500) break;
          await queuePut({ ...item, error: err.message }); // the server refused it: keep it and show why
          rejected += 1;
        }
      }
    } catch {
      /* storage not available */
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      await refreshPending();
      if (sent || rejected) {
        setSyncNote([sent && `${plural(sent, "visit")} sent.`, rejected && `${plural(rejected, "visit")} refused: see My visits.`].filter(Boolean).join(" "));
      }
    }
  }

  const currentBdm = bdms.find((item) => item["BDM Code"] === bdmCode);
  const metOwner = outcome === "Met the owner";
  const talked = TALKED.includes(outcome);
  const unanswered = outlet && metOwner ? outlet.checklist.filter((item) => !answers[item]).length : 0;
  const missing = [
    !checkIn && "check in",
    unanswered > 0 && `answer ${unanswered} checklist ${unanswered === 1 ? "question" : "questions"}`,
    talked && blocker === "Other" && !blockerOther.trim() && "say what else is holding them back",
    talked && Number(collected) > 0 && !paymentMode && "choose how the money was paid",
  ].filter(Boolean);
  const unproven = [!gps.gps_ok && !gps.offline && "GPS", !qrOk && !qrSaved && "QR"].filter(Boolean);
  const myPending = pending.filter((item) => item.bdm === bdmCode);

  function switchView(next) {
    setView(next);
    setError("");
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="wordmark">Beat</span>
        <nav aria-label="Views">
          <button type="button" aria-current={view === "visits" ? "page" : undefined} onClick={() => switchView("visits")}>Visits</button>
          {loggedIn && <button type="button" aria-current={view === "mine" ? "page" : undefined} onClick={() => switchView("mine")}>My visits</button>}
          {loggedIn && (
            <button type="button" aria-current={view === "inbox" ? "page" : undefined} onClick={() => switchView("inbox")}>
              Messages{inbox?.unread > 0 && <span className="badge" aria-label={`${inbox.unread} new`}>{inbox.unread}</span>}
            </button>
          )}
          <button type="button" aria-current={view === "manager" ? "page" : undefined} onClick={() => switchView("manager")}>Manager</button>
        </nav>
        {(view === "visits" || view === "mine" || view === "inbox") && loggedIn && currentBdm && (
          <div className="who">
            <span><b>{currentBdm.Name}</b> · {territory || currentBdm.Territory}</span>
            <button type="button" className="link" onClick={logout}>Log out</button>
          </div>
        )}
      </header>

      {(!online || myPending.length > 0 || syncNote) && (
        <div className="netbar" data-offline={!online || undefined} role="status">
          {!online && <span><b>You are offline.</b> Visits are saved on this phone and sent when you are back online.</span>}
          {myPending.length > 0 && (
            <span>
              {plural(myPending.length, "visit")} waiting to send{syncing ? "… sending" : ""}.
              {online && loggedIn && !syncing && <button type="button" className="link" onClick={syncNow}>Send now</button>}
              {!loggedIn && " Log in to send."}
            </span>
          )}
          {online && !myPending.length && syncNote && <span>{syncNote}</span>}
        </div>
      )}

      <main>
        {view === "visits" && !loggedIn ? (
          <form className="gate" onSubmit={login}>
            <GateHero line="Plan, prove and record every shop visit." screen="/assets/screen-rep.webp" badges={REP_BADGES}/>
            <h1 className="ts-title">Log in to plan today&apos;s visits</h1>
            <p className="lede">Beat ranks the outlets in your town by who needs a visit most.</p>
            {error && <p className="notice error" role="alert">{error}</p>}
            <label className="field">Your name
              <select value={bdmCode} onChange={(event) => setBdmCode(event.target.value)}>
                {bdms.map((person) => <option key={person["BDM Code"]} value={person["BDM Code"]}>{person.Name} · {person.Territory}</option>)}
              </select>
            </label>
            <label className="field">PIN
              <input type="password" inputMode="numeric" autoComplete="current-password" value={loginPin} onChange={(event) => setLoginPin(event.target.value)}/>
            </label>
            <button type="submit" className="primary">Log in</button>
          </form>
        ) : view === "visits" ? (
          <div className={`directory${detailOpen ? " is-open" : ""}`}>
            <section className="list-pane" aria-labelledby="list-title">
              <h1 id="list-title" className="ts-title">Who to see next{territory ? ` in ${territory}` : ""}</h1>
              <p className="hint">Ranked by monthly value, drop in billing and days since the last visit.</p>
              {inbox?.unread > 0 && (
                <button type="button" className="notice inbox-notice" onClick={() => switchView("inbox")}>
                  <b>{plural(inbox.unread, "new message")} from your manager.</b> <span>Open messages →</span>
                </button>
              )}
              <label className="field search">Find any outlet
                <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or outlet code"/>
              </label>
              {!outlet && error && <p className="notice error" role="alert">{error}</p>}
              <ol className="outlets" ref={listRef}>
                {options.map((item, index) => (
                  <li key={item.code}>
                    <button type="button" data-code={item.code} aria-current={item.code === selectedCode ? "true" : undefined} onClick={() => openOutlet(item.code)}>
                      <span className="rank">{index + 1}</span>
                      <span className="name"><b>{item.name}</b><small>{item.code} · {item.type}</small></span>
                      {item.now !== undefined && <span className="amount">{rupees(item.now)}<small>last month</small></span>}
                    </button>
                  </li>
                ))}
              </ol>
              {!options.length && <p className="empty">No outlet matches “{search}”. Try another name or code.</p>}
            </section>

            {outlet && (
              <section className="record" ref={detailRef} tabIndex={-1} aria-labelledby="outlet-title">
                <button type="button" className="back link" onClick={backToList}>← All outlets</button>
                <header className="record-head">
                  <h2 id="outlet-title">{outlet.name}</h2>
                  <p>{outlet.code} · {outlet.type} · Owner {outlet.owner}</p>
                </header>
                <Location outlet={outlet} online={online}/>

                {outlet.reason ? (
                  <div className="billing">
                    <dl className="figures">
                      <div><dt>Last month</dt><dd>{rupees(outlet.now)}</dd>
                        <dd className={outlet.now - outlet.prev < 0 ? "change down" : "change"}>{outlet.now - outlet.prev < 0 ? "−" : "+"}{rupees(Math.abs(outlet.now - outlet.prev))} on the month before</dd></div>
                      <div><dt>6-month average</dt><dd>{rupees(outlet.avg)}</dd></div>
                    </dl>
                    <MiniChart key={outlet.code} labels={outlet.monthLabels} values={outlet.months}/>
                    <p className="reason">{outlet.reason}</p>
                  </div>
                ) : <p className="notice warning">No billing in the last six months. Ask what stopped them.</p>}

                <section className="step" aria-labelledby="proof-title">
                  <h3 id="proof-title">1. Prove the visit</h3>
                  <div className="proofs">
                    <button type="button" className="proof" data-done={!!checkIn} onClick={checkInNow}>
                      <b>{checkIn ? <><Tick/> Checked in</> : "Check in"}</b>
                      <small>{checkIn ? `at ${new Date(checkIn).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${checkInOffline ? " · phone clock, no signal" : ""}` : "Records your arrival time"}</small>
                    </button>
                    <button type="button" className="proof" data-done={gps.gps_ok} onClick={shareLocationNow}>
                      <b>{gps.gps_ok ? <><Tick/> Location matches</> : gps.offline ? <><Tick/> Location saved</> : "Share location"}</b>
                      <small>{gps.offline ? "Checked when you are back online" : gps.no_saved_location ? "This shop has no saved location" : gps.distance !== null ? `${Math.round(gps.distance)} m from the shop` : "Must be within 100 m"}</small>
                    </button>
                    <label className="proof" data-done={qrOk} data-bad={qrNote?.tone === "bad" || undefined} aria-busy={qrNote?.tone === "busy" || undefined}>
                      <b>{qrOk ? <><Tick/> QR matches</> : qrSaved ? <><Tick/> Photo saved</> : qrNote?.tone === "bad" ? "QR not matched" : "Scan QR sticker"}</b>
                      <small aria-live="polite">{qrOk ? "Sticker belongs to this shop" : qrSaved ? "Checked when you are back online" : qrNote ? qrNote.text : "Take a photo of the sticker"}</small>
                      {/* value reset after each pick, so choosing the same photo again still runs the check */}
                      <input type="file" accept="image/*" capture="environment" onChange={(event) => { const file = event.target.files[0]; event.target.value = ""; scanQr(file); }}/>
                    </label>
                  </div>
                </section>

                <section className="step" aria-labelledby="details-title">
                  <h3 id="details-title">2. What happened</h3>
                  <div className="segmented" role="group" aria-label="Outcome">
                    {OUTCOMES.map((item) => <button type="button" key={item} aria-pressed={outcome === item} onClick={() => setOutcome(item)}>{item}</button>)}
                  </div>

                  {talked && (
                    <>
                      {metOwner && <ul className="checklist">
                        {outlet.checklist.map((item) => (
                          <li key={item}>
                            <span>{item}</span>
                            <span className="yes-no" role="group" aria-label={item}>
                              {["Yes", "No"].map((answer) => <button type="button" key={answer} aria-pressed={answers[item] === answer} onClick={() => setAnswers((old) => ({ ...old, [item]: answer }))}>{answer}</button>)}
                            </span>
                          </li>
                        ))}
                      </ul>}
                      {outcome === "Met staff / manager" && <p className="hint">Checklist and owner code are for the owner. Record what the staff told you.</p>}
                      <div className="form-grid">
                        <label className="field">What is holding them back?
                          <select value={blocker} onChange={(event) => setBlocker(event.target.value)}>
                            {BLOCKERS.map((item) => <option key={item}>{item}</option>)}
                          </select>
                        </label>
                        {blocker === "Other" && (
                          <label className="field">What else is holding them back?
                            <input value={blockerOther} maxLength={MAX_TEXT} onChange={(event) => setBlockerOther(event.target.value)} placeholder="In a few words"/>
                          </label>
                        )}
                        <label className="field">What will we do to help?
                          <input value={helpText} maxLength={MAX_TEXT} onChange={(event) => setHelpText(event.target.value)} placeholder="Next action"/>
                        </label>
                        <label className="field">Amount collected (₹)
                          <input type="number" inputMode="numeric" min="0" step="1000" value={collected} onChange={(event) => setCollected(Number(event.target.value))}/>
                        </label>
                        {Number(collected) > 0 && (
                          <label className="field">Paid by
                            <select value={paymentMode} onChange={(event) => setPaymentMode(event.target.value)}>
                              <option value="">Choose…</option>
                              {PAYMENT_MODES.map((item) => <option key={item}>{item}</option>)}
                            </select>
                          </label>
                        )}
                        <label className="field">Next order (units)
                          <input type="number" inputMode="numeric" min="0" value={units} onChange={(event) => setUnits(Number(event.target.value))}/>
                        </label>
                      </div>
                    </>
                  )}

                  <div className="form-grid">
                    <label className="field">Next visit
                      <input type="date" min={daysFromToday(0)} max={daysFromToday(90)} value={nextVisit} onChange={(event) => setNextVisit(event.target.value)}/>
                    </label>
                    <label className="field full">Notes
                      <textarea rows={3} maxLength={MAX_TEXT} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={talked ? "Anything else the manager should know" : "Why the visit did not happen, who you spoke to, when to come back"}/>
                    </label>
                  </div>
                </section>

                {metOwner && (
                  <section className="step" aria-labelledby="owner-title">
                    <h3 id="owner-title">3. Owner confirms</h3>
                    {outlet.phone ? (
                      <div className="owner">
                        <button type="button" className="secondary" onClick={sendCode}>{otpInfo ? "Send a new code" : "Send code to owner"}</button>
                        {otpInfo && (
                          <>
                            <p className="demo">Demo: no SMS is sent. Code for the phone ending {otpInfo.phone_ending} is <b>{otpInfo.otp}</b>.</p>
                            <label className="field">Code the owner reads out
                              <input inputMode="numeric" maxLength={4} autoComplete="one-time-code" value={enteredOtp} onChange={(event) => setEnteredOtp(event.target.value)}/>
                            </label>
                            {verified ? <p className="confirmed"><Tick/> Owner confirmed</p> : enteredOtp.length === 4 && <p className="hint">That code does not match.</p>}
                          </>
                        )}
                      </div>
                    ) : <p className="notice warning">No usable phone number. This visit will be saved as unconfirmed.</p>}
                  </section>
                )}

                <footer className="save-bar">
                  <div aria-live="polite">
                    {error && <p className="notice error" role="alert">{error}</p>}
                    {message && <p className="notice success">{message}</p>}
                    {!error && !message && (
                      missing.length
                        ? <p className="hint">To save: {missing.join(" and ")}.</p>
                        : <p className="hint">{unproven.length ? `No ${unproven.join(" or ")} proof yet. The visit will be marked not confirmed.` : "Ready to save."}</p>
                    )}
                  </div>
                  <button type="button" className="primary" onClick={saveVisit} disabled={saving}>{saving ? "Saving…" : "Save visit"}</button>
                </footer>
              </section>
            )}
          </div>
        ) : view === "inbox" ? (
          <RepMessages inbox={inbox} online={online} onRefresh={refreshInbox}/>
        ) : view === "mine" ? (
          <MyVisits name={currentBdm?.Name} bdm={bdmCode} pending={myPending} onDiscard={discardPending} onOpen={(code) => { switchView("visits"); openOutlet(code); }}/>
        ) : pin ? (
          <Manager manager={manager} pin={pin} onChanged={() => setManagerVersion((n) => n + 1)}/>
        ) : (
          <form className="gate" onSubmit={(event) => { event.preventDefault(); setError(""); setPin(pinInput); }}>
            <GateHero line="Every visit and its proof, in one place." screen="/assets/screen-manager.webp" badges={MANAGER_BADGES}/>
            <h1 className="ts-title">Review saved visits</h1>
            <p className="lede">Enter the manager PIN to see every visit and its proof.</p>
            {error && <p className="notice error" role="alert">{error}</p>}
            <label className="field">Manager PIN
              <input type="password" autoComplete="current-password" value={pinInput} onChange={(e) => setPinInput(e.target.value)}/>
            </label>
            <button type="submit" className="primary">Open</button>
          </form>
        )}
      </main>
    </div>
  );
}

// Banner on the two log-in cards: a phone showing a real Beat screen. Decorative, so screen readers skip it.
// Badges beside the phone: what Beat does, in three words each. Illustrations, not live data.
const HERO_ICONS = {
  ok: <path d="m4.5 10.5 3.5 3.5 7.5-8"/>,
  bad: <path d="M5 17V3.5h9l-1.8 3.5L14 10.5H5"/>,
  down: <path d="M10 3.5v12M4.5 10l5.5 5.5 5.5-5.5"/>,
  reply: <path d="M8 5 3.5 9.5 8 14M3.5 9.5H12a4.5 4.5 0 0 1 4.5 4.5v1.5"/>,
};
const REP_BADGES = [["ok", "Checked in 10:42"], ["ok", "33 m from the shop"], ["ok", "QR sticker matched"]];
const MANAGER_BADGES = [["down", "100 shops dropping"], ["bad", "Visit flagged: GPS far"], ["reply", "Rep replied"]];

function GateHero({ line, screen, badges = [] }) {
  return (
    <div className="gate-hero">
      <p className="gate-hero-text"><span className="gate-hero-mark">Beat</span>{line}</p>
      <div className="hero-phone" aria-hidden="true">
        <div className="hp-body">
          <i className="hp-btn hp-action"/><i className="hp-btn hp-vol-up"/><i className="hp-btn hp-vol-down"/><i className="hp-btn hp-power"/>
          <div className="hp-screen">
            <div className="hp-status">
              <span>9:41</span>
              <span className="hp-island"/>
              <span className="hp-icons">
                <svg viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>
                <svg viewBox="0 0 16 12"><path d="M8 11.5 5.6 9a3.4 3.4 0 0 1 4.8 0zM3.5 6.9a6.4 6.4 0 0 1 9 0l-1.4 1.4a4.4 4.4 0 0 0-6.2 0zM1.3 4.6a9.6 9.6 0 0 1 13.4 0l-1.4 1.4a7.6 7.6 0 0 0-10.6 0z"/></svg>
                <svg viewBox="0 0 27 12"><rect x=".5" y=".5" width="22" height="11" rx="3" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="17" height="8" rx="1.8"/><rect x="24" y="4" width="2" height="4" rx="1" opacity=".4"/></svg>
              </span>
            </div>
            <img src={screen} width="390" height="845" alt="" decoding="async" fetchPriority="high"/>
          </div>
        </div>
      </div>
      <ul className="hero-badges" aria-hidden="true">
        {badges.map(([tone, text]) => (
          <li key={text} data-tone={tone}>
            <svg viewBox="0 0 20 20">{HERO_ICONS[tone]}</svg>{text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function MyVisits({ name, bdm, pending, onDiscard, onOpen }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let ignore = false;
    api("/api/my-visits")
      .then((r) => {
        if (ignore) return;
        saveLocal(`beat.mine.${bdm}`, r);
        setData(r);
        setStale(false);
      })
      .catch((err) => {
        if (ignore) return;
        const saved = loadLocal(`beat.mine.${bdm}`, null);
        if (err.offline && saved) { setData(saved); setStale(true); }
        else if (err.offline) setData({ today: new Date().toISOString().slice(0, 10), upcoming: [], previous: [], total: 0, nothingSaved: true });
        else setError(err.message);
      });
    return () => { ignore = true; };
  }, [bdm, pending.length]);
  if (error) return <p className="notice error" role="alert">{error}</p>;
  if (!data) return <p className="hint">Loading your visits…</p>;
  const overdue = data.upcoming.filter((item) => item.overdue).length;
  return (
    <div className="ledger mine">
      <header className="ledger-head">
        <h1 className="ts-title">My visits{name ? `: ${name}` : ""}</h1>
      </header>
      <p className="scope">
        <span><b>{data.upcoming.length}</b> upcoming</span>
        {overdue > 0 && <span className="no"><b>{overdue}</b> overdue</span>}
        <span><b>{data.total}</b> {data.total === 1 ? "visit" : "visits"} saved</span>
        {pending.length > 0 && <span><b>{pending.length}</b> waiting to send</span>}
      </p>
      {stale && <p className="notice warning">No internet. This is the list from the last time you were online.</p>}
      {data.nothingSaved && <p className="notice warning">No internet. Your visit history shows once you are back online.</p>}

      {pending.length > 0 && (
        <section className="table-block" aria-labelledby="pending-title">
          <h2 id="pending-title">Waiting to send</h2>
          <p className="hint">Saved on this phone without signal. They are sent on their own when you are back online.</p>
          <ol className="visit-list">
            {pending.map((item) => (
              <li key={item.offline_id}>
                <div className="pending-row">
                  <span className="when">
                    {shortDate(item.saved_at)}
                    <small>{new Date(item.saved_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
                  </span>
                  <span className="what">
                    <b>{item.outlet_name || item.outlet}</b>
                    <small>{item.outcome}{item.has_photo ? " · QR photo" : ""}{item.latitude != null ? " · location" : ""}</small>
                    {item.error && <small className="no">Not accepted: {item.error}</small>}
                    {item.error && <button type="button" className="link" onClick={() => onDiscard(item.offline_id)}>Delete from phone</button>}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {!data.nothingSaved && <>
      <section className="table-block" aria-labelledby="upcoming-title">
        <h2 id="upcoming-title">Upcoming visits</h2>
        {!data.upcoming.length ? (
          <p className="empty">No upcoming visits. Set a next visit date when you save a visit, and it will show here.</p>
        ) : (
          <ol className="visit-list">
            {data.upcoming.map((item) => (
              <li key={item.code}>
                <button type="button" onClick={() => onOpen(item.code)}>
                  <span className="when" data-overdue={item.overdue || undefined}>
                    {item.date === data.today ? "Today" : shortDate(item.date)}
                    {item.overdue && <small>Overdue</small>}
                  </span>
                  <span className="what">
                    <b>{item.name}</b>
                    <small>{item.code}{item.type ? ` · ${item.type}` : ""} · last visit {shortDate(item.last_visit)}: {item.last_outcome}</small>
                    {item.notes && <small className="note">“{item.notes}”</small>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="table-block" aria-labelledby="previous-title">
        <h2 id="previous-title">Previous visits</h2>
        {!data.previous.length ? (
          <p className="empty">You haven&apos;t visited any shops yet. Visits you save in Beat will show here.</p>
        ) : (
          <>
            {data.total > data.previous.length && <p className="hint">Your latest {data.previous.length} of {data.total} visits.</p>}
            <ol className="visit-list">
              {data.previous.map((item) => {
                const talked = TALKED.includes(item.outcome);
                return (
                  <li key={`${item.saved_at}-${item.code}`}>
                    <button type="button" onClick={() => onOpen(item.code)}>
                      <span className="when">
                        {shortDate(item.saved_at)}
                        <small>{String(item.saved_at).slice(11, 16)}</small>
                      </span>
                      <span className="what">
                        <b>{item.name}</b>
                        <small>{item.outcome} · {item.proofs} of 4 proofs{item.minutes != null ? ` · ${Math.round(item.minutes)} min` : ""}{item.offline ? " · saved offline" : ""}</small>
                        {talked && (
                          <small>
                            {item.blocker && item.blocker !== "Nothing" ? `Holding back: ${item.blocker}. ` : ""}
                            {Number(item.collected) > 0 ? `Collected ${rupees(item.collected)}${item.payment_mode ? ` by ${item.payment_mode}` : ""}. ` : ""}
                            {Number(item.order) > 0 ? `Order ${item.order} units.` : ""}
                          </small>
                        )}
                        {item.notes && <small className="note">“{item.notes}”</small>}
                        {item.next_visit && <small>Next visit {shortDate(item.next_visit)}</small>}
                        {item.flag && <small className="no">Flagged by your manager: {item.flag}. See Messages.</small>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </section>
      </>}
    </div>
  );
}

function Location({ outlet, online }) {
  const lat = Number(outlet.latitude);
  const lng = Number(outlet.longitude);
  const saved = outlet.latitude != null && outlet.longitude != null && Number.isFinite(lat) && Number.isFinite(lng);
  if (!saved) {
    const query = encodeURIComponent(`${outlet.name}, ${outlet.town}, Tamil Nadu`);
    return (
      <div className="location">
        <p className="notice warning">This shop has no saved location, so GPS proof will not work here. The map search below uses the shop&apos;s name and town: check the result{outlet.phone ? ", or call the owner," : ""} before you go.</p>
        <div className="location-actions">
          <a className="secondary" href={`https://www.google.com/maps/search/?api=1&query=${query}`} target="_blank" rel="noreferrer">Search the map</a>
          {outlet.phone && <a className="secondary" href={`tel:+91${outlet.phone}`}>Call {outlet.owner || "the owner"}</a>}
        </div>
      </div>
    );
  }
  const point = `${lat},${lng}`;
  const span = 0.004; // about 450 m each way
  const bbox = [lng - span * 1.6, lat - span, lng + span * 1.6, lat + span].map((n) => n.toFixed(5)).join(",");
  return (
    <div className="location">
      {!online ? <p className="notice warning">The map needs internet. Get directions opens Google Maps, which works offline for areas you have downloaded.</p> : <iframe
        title={`Map showing ${outlet.name}`}
        loading="lazy"
        src={`https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${point}`}
      />}
      <div className="location-actions">
        <a className="secondary" href={`https://www.google.com/maps/dir/?api=1&destination=${point}`} target="_blank" rel="noreferrer">Get directions</a>
        <p className="hint">Opens Google Maps with a route from where you are now.</p>
      </div>
    </div>
  );
}

const fullMonth = (label) => {
  const date = new Date(`${label}-01T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(label ?? "") : date.toLocaleString("en-IN", { month: "long", year: "numeric" });
};
const signedRupees = (value) => `${value < 0 ? "−" : "+"}${rupees(Math.abs(value))}`;

function MiniChart({ labels = [], values = [] }) {
  const last = values.length - 1;
  const [active, setActive] = useState(last); // tapped, clicked or focused month; starts on the latest
  const [hover, setHover] = useState(null); // mouse hover previews without changing the choice
  const barsRef = useRef(null);
  if (!values.length) return null;
  const shown = hover ?? active;
  const max = Math.max(...values, 1);
  const change = shown > 0 ? values[shown] - values[shown - 1] : null;

  function onKey(event, index) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key];
    if (next === undefined || next < 0 || next > last) return;
    event.preventDefault();
    setActive(next);
    barsRef.current?.querySelectorAll("button")[next]?.focus();
  }

  return (
    <figure className="chart">
      <figcaption>Billing by month</figcaption>
      <p className="readout" aria-live="polite">
        <b>{rupees(values[shown])}</b>
        <span>{fullMonth(labels[shown])}</span>
        {change !== null && <span className={change < 0 ? "down" : undefined}>{signedRupees(change)} vs {monthName(labels[shown - 1])}</span>}
      </p>
      <div className="bars" ref={barsRef} role="group" aria-label="Choose a month" onPointerLeave={() => setHover(null)}>
        {values.map((value, index) => (
          <button
            type="button"
            key={labels[index] ?? index}
            aria-pressed={index === active}
            tabIndex={index === active ? 0 : -1}
            aria-label={`${fullMonth(labels[index])}: ${rupees(value)}`}
            data-shown={index === shown}
            onClick={() => setActive(index)}
            onFocus={() => setActive(index)}
            onPointerEnter={(event) => { if (event.pointerType === "mouse") setHover(index); }}
            onKeyDown={(event) => onKey(event, index)}
          >
            <span className="plot">{value > 0 && <span className="bar" style={{ height: `${Math.max(2, (value / max) * 100)}%` }}/>}</span>
            <small>{monthName(labels[index])}</small>
          </button>
        ))}
      </div>
      <details className="chart-table">
        <summary>All months as a table</summary>
        <table>
          <thead><tr><th scope="col">Month</th><th scope="col" data-number>Billing</th><th scope="col" data-number>Change</th></tr></thead>
          <tbody>
            {values.map((value, index) => (
              <tr key={labels[index] ?? index}>
                <th scope="row">{fullMonth(labels[index])}</th>
                <td data-number>{rupees(value)}</td>
                <td data-number>{index > 0 ? signedRupees(value - values[index - 1]) : <span className="missing">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function StickerPicker({ pin }) {
  const [list, setList] = useState([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [code, setCode] = useState("");
  const listRef = useRef(null);
  const previewRef = useRef(null);
  useEffect(() => {
    let ignore = false;
    api(`/api/outlets?pin=${encodeURIComponent(pin)}`)
      .then((r) => { if (!ignore) setList([...r].sort((a, b) => a.name.localeCompare(b.name) || a.town.localeCompare(b.town) || a.code.localeCompare(b.code))); })
      .catch((err) => { if (!ignore) setError(err.message); });
    return () => { ignore = true; };
  }, [pin]);

  // All shops by default, A to Z. Every typed word must appear in the shop's name, code or town: "balaji madurai" finds Sri Balaji shops in Madurai.
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length
    ? list.filter((x) => { const text = `${x.name} ${x.code} ${x.town}`.toLowerCase(); return words.every((w) => text.includes(w)); })
    : list;
  const shown = matches;
  const shop = list.find((x) => x.code === code);
  const stickerUrl = `/api/sticker/${encodeURIComponent(code)}?pin=${encodeURIComponent(pin)}`;

  function pick(next) {
    setCode(next);
    // On a phone the sticker sits below the long list: bring it into view.
    if (isPhone()) requestAnimationFrame(() => previewRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }

  function onSearchKey(event) {
    if (event.key === "Enter" && shown.length) {
      event.preventDefault();
      pick(shown[0].code);
    } else if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault();
      listRef.current?.querySelector("button")?.focus();
    }
  }
  function onResultKey(event, index) {
    const buttons = listRef.current?.querySelectorAll("button") || [];
    if (event.key === "ArrowDown") { event.preventDefault(); buttons[index + 1]?.focus(); }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (index === 0) document.getElementById("sticker-search")?.focus();
      else buttons[index - 1]?.focus();
    }
  }

  return (
    <section className="sticker" aria-labelledby="sticker-title">
      <div className="sticker-find">
        <h2 id="sticker-title">Print a shop QR sticker</h2>
        <p className="hint">Each shop gets one sticker. Reps photograph it to prove they were at the counter.</p>
        {error && <p className="notice error" role="alert">{error}</p>}
        <label className="field">Find a shop
          <input id="sticker-search" type="search" autoComplete="off" value={search}
            onChange={(e) => setSearch(e.target.value)} onKeyDown={onSearchKey}
            placeholder="Name, code or town, e.g. balaji madurai" aria-describedby="sticker-count"/>
        </label>
        <p id="sticker-count" className="hint" aria-live="polite">
          {!words.length ? `All ${list.length.toLocaleString("en-IN")} shops, A to Z. Scroll the list or type to search.`
            : !matches.length ? `No shop matches “${search.trim()}”. Check the spelling, or try the code or town.`
            : `${matches.length} of ${list.length.toLocaleString("en-IN")} ${matches.length === 1 ? "shop matches" : "shops match"}. Enter picks the first.`}
        </p>
        {shown.length > 0 && (
          <ul className="sticker-results" ref={listRef} aria-label="Shops">
            {shown.map((x, index) => (
              <li key={x.code}>
                <button type="button" aria-pressed={x.code === code} onClick={() => pick(x.code)} onKeyDown={(e) => onResultKey(e, index)}>
                  <b>{x.name}</b><small>{x.code} · {x.town}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="sticker-preview" ref={previewRef} aria-live="polite">
        {shop ? (
          <>
            <img src={stickerUrl} width="180" height="180" alt={`QR sticker for ${shop.name}`}/>
            <p><b>{shop.name}</b><br/><small>{shop.code} · {shop.town}</small></p>
            <a className="secondary" href={stickerUrl} download={`${shop.code}.png`}>Download sticker</a>
          </>
        ) : <p className="hint">Pick a shop to see its sticker.</p>}
      </div>
    </section>
  );
}

const LABELS = { saved_at: "Saved", rep: "Rep", shop: "Shop", town: "Town", outcome: "Outcome", blocker: "Holding back", help: "Help agreed", collected: "Collected (₹)", payment_mode: "Paid by", next_visit: "Next visit", notes: "Notes", order_units: "Order (units)", verified: "Owner confirmed", offline: "Saved offline", flag: "Flagged", map: "Map", checklist: "Checklist", check_in: "Check-in", check_out: "Check-out", minutes: "Minutes", distance_m: "Distance (m)", gps_ok: "GPS", qr_ok: "QR" };
const NUMBERS = ["collected", "order_units", "minutes", "distance_m"];
const FLAGS = ["verified", "gps_ok", "qr_ok", "offline"];

function cell(column, value) {
  if (value === null || value === undefined || value === "") return <span className="missing">—</span>;
  if (column === "map") return <a href={value} target="_blank" rel="noreferrer">Open map</a>;
  if (FLAGS.includes(column)) return Number(value) ? "Yes" : <span className="no">No</span>;
  if (["saved_at", "check_in", "check_out"].includes(column)) return String(value).replace("T", " ").slice(0, 16);
  if (column === "distance_m") return Math.round(value);
  if (column === "collected") return Number(value).toLocaleString("en-IN");
  return String(value);
}

const MANAGER_TABS = [["shops", "Shops"], ["visits", "Saved visits"], ["messages", "Messages"], ["stickers", "QR stickers"]];

function Manager({ manager, pin, onChanged }) {
  const [tab, setTab] = useState("shops");
  // Message types, flag reasons, reps and sent messages
  const [mail, setMail] = useState(null);
  const [mailVersion, setMailVersion] = useState(0);
  useEffect(() => {
    let ignore = false;
    api(`/api/manager/messages?pin=${encodeURIComponent(pin)}`)
      .then((data) => { if (!ignore) setMail(data); })
      .catch(() => {});
    return () => { ignore = true; };
  }, [pin, mailVersion, tab]);
  const sent = () => { setMailVersion((n) => n + 1); onChanged(); };
  return (
    <div className="ledger">
      <nav className="subnav" aria-label="Manager pages">
        {MANAGER_TABS.map(([key, label]) => (
          <button type="button" key={key} aria-current={tab === key ? "page" : undefined} onClick={() => setTab(key)}>{label}</button>
        ))}
      </nav>
      {tab === "shops" && <ShopOverview pin={pin}/>}
      {tab === "visits" && <SavedVisits manager={manager} pin={pin} mail={mail} onSent={sent}/>}
      {tab === "messages" && <ManagerMessages pin={pin} mail={mail} onSent={sent}/>}
      {tab === "stickers" && <StickerPicker pin={pin}/>}
    </div>
  );
}

function SavedVisits({ manager, pin, mail, onSent }) {
  const [rep, setRep] = useState("All");
  const [flagging, setFlagging] = useState(null);
  const flagRef = useRef(null);
  function startFlag(row) {
    setFlagging(row);
    requestAnimationFrame(() => flagRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }
  const reps = ["All", ...new Set(manager.visits.map((row) => row.rep).filter(Boolean))];
  const pick = (rows) => (rep === "All" ? rows : rows.filter((row) => row.rep === rep));
  const visits = pick(manager.visits);
  const proofs = pick(manager.proofs);
  const totalCollected = visits.reduce((sum, row) => sum + Number(row.collected || 0), 0);
  const confirmed = visits.filter((row) => Number(row.verified)).length;
  return (
    <>
      <header className="ledger-head">
        <h1 className="ts-title">Saved visits{rep !== "All" ? ` by ${rep}` : ""}</h1>
        <label className="field inline">Rep
          <select value={rep} onChange={(event) => setRep(event.target.value)}>
            {reps.map((name) => <option key={name}>{name}</option>)}
          </select>
        </label>
      </header>
      <p className="scope">
        <span><b>{visits.length}</b> {visits.length === 1 ? "visit" : "visits"}</span>
        <span><b>{confirmed}</b> of {visits.length} confirmed by the owner</span>
        <span><b>{rupees(totalCollected)}</b> collected</span>
        <span><b>{visits.filter((row) => row.flag).length}</b> flagged</span>
      </p>
      {flagging && (
        <div ref={flagRef}>
          <FlagForm key={flagging.id} visit={flagging} pin={pin} reasons={mail?.reasons || []}
            onDone={() => { setFlagging(null); onSent(); }} onCancel={() => setFlagging(null)}/>
        </div>
      )}
      <DataTable title="Visits" columns={["shop", "saved_at", "rep", "town", "outcome", "flag", "blocker", "help", "collected", "payment_mode", "order_units", "next_visit", "notes", "verified", "offline", "map", "checklist"]} rows={visits}
        action={(row) => <button type="button" className="secondary small" onClick={() => startFlag(row)}>{row.flag ? "Flag again" : "Flag"}</button>}/>
      <DataTable title="Proof of each visit: time, GPS and QR" columns={["shop", "saved_at", "rep", "town", "check_in", "check_out", "minutes", "distance_m", "gps_ok", "qr_ok", "map"]} rows={proofs}/>
    </>
  );
}

const when = (iso) => (iso ? `${shortDate(iso)}, ${String(iso).slice(11, 16)}` : "");

// Manager: flag one saved visit as doubtful and tell the rep why
function FlagForm({ visit, pin, reasons, onDone, onCancel }) {
  const [reason, setReason] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(event) {
    event.preventDefault();
    if (!reason) { setError("Choose why the visit looks doubtful."); return; }
    if (reason === "Other" && !body.trim()) { setError("Write what is wrong with the visit."); return; }
    setBusy(true);
    setError("");
    try {
      await api(`/api/manager/messages?pin=${encodeURIComponent(pin)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "Doubtful visit", visit_id: visit.id, reason, body }),
      });
      onDone();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <form className="panel flag-form" onSubmit={send}>
      <h2>Flag this visit</h2>
      <p>{visit.shop} · {visit.rep || visit.bdm} · {when(visit.saved_at)} · {visit.outcome}</p>
      <label className="field">Why does it look doubtful?
        <select value={reason} onChange={(event) => { setReason(event.target.value); setError(""); }}>
          <option value="">Choose…</option>
          {reasons.map((item) => <option key={item}>{item}</option>)}
        </select>
      </label>
      <label className="field">Message to {visit.rep || "the rep"}{reason === "Other" ? "" : " (optional)"}
        <textarea rows={3} maxLength={1000} value={body} onChange={(event) => setBody(event.target.value)} placeholder="What you noticed, and what you need from them"/>
      </label>
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? "Sending…" : "Flag and notify rep"}</button>
        <button type="button" className="link" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function MessageCard({ item, children, isNew }) {
  return (
    <li className="message" data-kind={item.kind === "Doubtful visit" ? "flag" : undefined}>
      <p className="message-head">
        <b>{item.kind}</b>
        {isNew && <span className="badge">New</span>}
        <span>{when(item.created_at)}</span>
      </p>
      {item.shop && <p className="message-visit">Visit: {item.shop} ({item.outlet}){item.visit_saved_at ? ` on ${when(item.visit_saved_at)}` : ""}</p>}
      {item.reason && <p className="message-reason">Reason: {item.reason}</p>}
      {item.body && <p className="message-body">{item.body}</p>}
      {children}
    </li>
  );
}

// Manager: write to a rep, and see what was read and answered
function ManagerMessages({ pin, mail, onSent }) {
  const [bdm, setBdm] = useState("");
  const [kind, setKind] = useState("Reminder");
  const [body, setBody] = useState("");
  const [filter, setFilter] = useState("All");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!mail) return <p className="hint">Loading messages…</p>;
  const kinds = mail.kinds.filter((item) => item !== "Doubtful visit");
  const shown = mail.messages.filter((item) => filter === "All" || item.bdm === filter);
  async function send(event) {
    event.preventDefault();
    if (!bdm) { setError("Choose a rep."); return; }
    if (!body.trim()) { setError("Write the message."); return; }
    setBusy(true);
    setError("");
    setNote("");
    try {
      const r = await api(`/api/manager/messages?pin=${encodeURIComponent(pin)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, bdm, body }),
      });
      setNote(r.message);
      setBody("");
      onSent();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <>
      <header className="ledger-head"><h1 className="ts-title">Messages to reps</h1></header>
      <form className="panel" onSubmit={send}>
        <h2>New message</h2>
        <div className="form-grid">
          <label className="field">To
            <select value={bdm} onChange={(event) => setBdm(event.target.value)}>
              <option value="">Choose a rep…</option>
              {mail.reps.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
            </select>
          </label>
          <label className="field">Type
            <select value={kind} onChange={(event) => setKind(event.target.value)}>
              {kinds.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
          <label className="field full">Message
            <textarea rows={3} maxLength={1000} value={body} onChange={(event) => setBody(event.target.value)} placeholder="For example: please add the next order for Lakshmi Enterprises"/>
          </label>
        </div>
        <p className="hint">To question a visit, use Flag in Saved visits: the message is then linked to that visit.</p>
        {error && <p className="notice error" role="alert">{error}</p>}
        {note && <p className="notice success">{note}</p>}
        <div className="form-actions"><button type="submit" className="primary" disabled={busy}>{busy ? "Sending…" : "Send"}</button></div>
      </form>

      <section className="table-block" aria-labelledby="sent-title">
        <div className="ledger-head">
          <h2 id="sent-title">Sent ({shown.length})</h2>
          <label className="field inline">Rep
            <select value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="All">All</option>
              {mail.reps.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
            </select>
          </label>
        </div>
        {!shown.length ? <p className="empty">No messages sent yet.</p> : (
          <ol className="messages">
            {shown.map((item) => (
              <MessageCard key={item.id} item={item}>
                <p className="message-status">
                  To {item.rep || item.bdm} · {item.read_at ? `Read ${when(item.read_at)}` : <span className="no">Not read yet</span>}
                </p>
                {item.reply && <blockquote className="message-reply"><b>{item.rep} replied</b> ({when(item.reply_at)}): {item.reply}</blockquote>}
              </MessageCard>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

// Rep: messages from the manager, with one reply each
function RepMessages({ inbox, online, onRefresh }) {
  const [newIds, setNewIds] = useState(() => new Set((inbox?.messages || []).filter((item) => !item.read_at).map((item) => item.id)));
  useEffect(() => {
    // Opening this page marks the messages as read; they keep the "New" mark until the page is left.
    if (!online || !inbox?.unread) return;
    setNewIds((current) => new Set([...current, ...inbox.messages.filter((item) => !item.read_at).map((item) => item.id)]));
    api("/api/my-messages/read", { method: "POST" }).then(onRefresh).catch(() => {});
  }, [online, inbox?.unread]);
  if (!inbox) return <p className="hint">{online ? "Loading messages…" : "No internet. Messages show once you are back online."}</p>;
  return (
    <div className="ledger">
      <header className="ledger-head"><h1 className="ts-title">Messages from your manager</h1></header>
      {!online && <p className="notice warning">No internet. These are the messages from the last time you were online. Replies need internet.</p>}
      {!inbox.messages.length ? <p className="empty">No messages yet. Notes from your manager about your visits will show here.</p> : (
        <ol className="messages">
          {inbox.messages.map((item) => (
            <MessageCard key={item.id} item={item} isNew={newIds.has(item.id)}>
              {item.reply
                ? <blockquote className="message-reply"><b>Your reply</b> ({when(item.reply_at)}): {item.reply}</blockquote>
                : <ReplyBox id={item.id} online={online} onSent={onRefresh} flagged={item.kind === "Doubtful visit"}/>}
            </MessageCard>
          ))}
        </ol>
      )}
    </div>
  );
}

function ReplyBox({ id, online, onSent, flagged }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(event) {
    event.preventDefault();
    if (!text.trim()) { setError("Write your reply."); return; }
    setBusy(true);
    setError("");
    try {
      await api(`/api/my-messages/${id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reply: text }),
      });
      await onSent();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <form className="reply" onSubmit={send}>
      <label className="field">{flagged ? "Explain this visit to your manager" : "Reply"}
        <textarea rows={2} maxLength={1000} value={text} onChange={(event) => setText(event.target.value)} placeholder={flagged ? "What happened at this visit" : "Your answer"}/>
      </label>
      {error && <p className="notice error" role="alert">{error}</p>}
      <button type="submit" className="secondary" disabled={busy || !online}>{!online ? "Reply needs internet" : busy ? "Sending…" : "Send reply"}</button>
    </form>
  );
}

const STATUS_LABEL = { dropping: "Dropping", quiet: "Quiet", billing: "Billing" };
const STATUS_ORDER = ["dropping", "quiet", "billing", "all"];
const PROOF_LABEL = { time: "Time at shop recorded", gps: "Within 100 m of the shop (GPS)", qr: "Shop's QR sticker scanned", owner: "Owner confirmed with a code" };
const shortDate = (iso) => {
  const date = new Date(`${String(iso).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
const proofScore = (proof) => Object.values(proof).filter(Boolean).length;

function StatusMark({ status }) {
  return <span className="status" data-status={status}><span className="dot" aria-hidden="true"/>{STATUS_LABEL[status]}</span>;
}

function ShopOverview({ pin }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("dropping");
  const [bdm, setBdm] = useState("All");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const tableRef = useRef(null);
  const panelRef = useRef(null);

  useEffect(() => {
    let ignore = false;
    api(`/api/manager/shops?pin=${encodeURIComponent(pin)}`)
      .then((result) => { if (!ignore) setData(result); })
      .catch((err) => { if (!ignore) setError(err.message); });
    return () => { ignore = true; };
  }, [pin]);

  if (error) return <p className="notice error" role="alert">{error}</p>;
  if (!data) return <p className="hint">Loading shops…</p>;

  const latestMonth = fullMonth(data.monthLabels.at(-1));
  const since = shortDate(data.since);
  const dropPercent = Math.round(data.dropShare * 100);
  const query = search.trim().toLowerCase();
  const inScope = data.shops.filter((shop) =>
    (bdm === "All" || (shop.bdm || "No BDM") === bdm) &&
    (!query || shop.name.toLowerCase().includes(query) || shop.code.toLowerCase().includes(query)));
  const counts = { all: inScope.length };
  for (const key of ["dropping", "quiet", "billing"]) counts[key] = inScope.filter((shop) => shop.status === key).length;
  const rows = (status === "all" ? inScope : inScope.filter((shop) => shop.status === status))
    .slice().sort((a, b) => b.gap - a.gap || b.avg - a.avg || a.name.localeCompare(b.name));
  const shortfall = rows.reduce((sum, shop) => sum + shop.gap, 0);
  const bdmNames = [...new Set(data.shops.map((shop) => shop.bdm).filter(Boolean))].sort();
  const hasUnowned = data.shops.some((shop) => !shop.bdm);
  const shop = data.shops.find((item) => item.code === selected);

  function openShop(code) {
    setSelected(code);
    requestAnimationFrame(() => panelRef.current?.focus());
  }
  function closeShop() {
    const code = selected;
    setSelected("");
    requestAnimationFrame(() => tableRef.current?.querySelector(`[data-code="${CSS.escape(code)}"]`)?.focus());
  }

  return (
    <>
      <header className="ledger-head">
        <h1 className="ts-title">Shops</h1>
      </header>
      <div className="filters">
        <div className="segmented" role="group" aria-label="Billing status">
          {STATUS_ORDER.map((key) => (
            <button type="button" key={key} aria-pressed={status === key} onClick={() => setStatus(key)}>
              {key === "all" ? "All" : STATUS_LABEL[key]} <span className="count">{counts[key]}</span>
            </button>
          ))}
        </div>
        <label className="field inline">BDM
          <select value={bdm} onChange={(event) => setBdm(event.target.value)}>
            <option>All</option>
            {bdmNames.map((name) => <option key={name}>{name}</option>)}
            {hasUnowned && <option>No BDM</option>}
          </select>
        </label>
        <label className="field inline grow">Find
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Shop name or code"/>
        </label>
      </div>
      <p className="scope-note">
        {status === "dropping" && `${latestMonth} at least ${dropPercent}% below the shop's 6-month average. `}
        {status === "quiet" && `Nothing billed in ${latestMonth}. `}
        {status === "billing" && `${latestMonth} within ${dropPercent}% of the 6-month average, or above it. `}
        <b>{rows.length}</b> {rows.length === 1 ? "shop" : "shops"}
        {shortfall > 0 && <>, <b>{rupees(shortfall)}</b> a month below their averages</>}. Biggest shortfall first.
      </p>

      <div className={`overview${shop ? " is-open" : ""}`}>
        <div className="table-wrap shops-table" ref={tableRef} tabIndex={0} role="region" aria-label="Shops">
          {!rows.length ? <p className="empty">No shops match these filters.</p> : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Shop</th>
                  <th scope="col" className="wide-only">BDM</th>
                  <th scope="col" className="wide-only">Status</th>
                  <th scope="col" data-number>{monthName(data.monthLabels.at(-1))} vs average</th>
                  <th scope="col" className="wide-only">Last visit</th>
                  <th scope="col" className="wide-only">Proof</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.code} aria-selected={row.code === selected} onClick={() => openShop(row.code)}>
                    <th scope="row">
                      <button type="button" className="row-open" data-code={row.code} onClick={(event) => { event.stopPropagation(); openShop(row.code); }}>{row.name}</button>
                      <small>{row.type} · {row.town}</small>
                      <small className="phone-only"><StatusMark status={row.status}/> · last visit {row.last ? shortDate(row.last.date) : "none"}</small>
                    </th>
                    <td className="wide-only">{row.bdm || <span className="no">No BDM</span>}</td>
                    <td className="wide-only"><StatusMark status={row.status}/></td>
                    <td data-number>
                      <span className="two">
                        <b>{rupees(row.latest)}</b>
                        <small className={row.status !== "billing" && row.gap > 0 ? "down" : undefined}>
                          {row.avg === 0 ? "No billing in 6 months" : row.gap > 0 ? `${rupees(row.gap)} below` : "At or above average"}
                        </small>
                      </span>
                    </td>
                    <td className="wide-only">
                      <span className="two">
                        {row.last ? <b>{shortDate(row.last.date)}</b> : <b className="no">None</b>}
                        <small className={row.visits_recent === 0 ? "no" : undefined}>{row.visits_recent} since {since}</small>
                      </span>
                    </td>
                    <td className="wide-only">{!row.last ? <span className="missing">—</span> : row.last.proof ? `${proofScore(row.last.proof)} of 4` : <span className="missing">Old log</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <aside className="inspector" ref={panelRef} tabIndex={-1} aria-labelledby={shop ? "shop-title" : undefined}>
          {!shop ? <p className="hint">Choose a shop to see its billing, last visit and what was agreed.</p> : (
            <ShopDetail shop={shop} data={data} since={since} latestMonth={latestMonth} dropPercent={dropPercent} onClose={closeShop}/>
          )}
        </aside>
      </div>
    </>
  );
}

function ShopDetail({ shop, data, since, latestMonth, dropPercent, onClose }) {
  const last = shop.last;
  const talked = TALKED.includes(last?.outcome);
  return (
    <>
      <div className="inspector-top">
        <button type="button" className="link" onClick={onClose}>← All shops</button>
      </div>
      <header className="inspector-head">
        <h2 id="shop-title">{shop.name}</h2>
        <p>{shop.code} · {shop.type} · {shop.town}</p>
        <p>BDM: {shop.bdm || <span className="no">no BDM covers “{shop.town}”</span>}</p>
      </header>

      <section className="inspector-part" aria-label="Billing">
        <p className="status-line">
          <StatusMark status={shop.status}/>
          <span>
            {shop.status === "quiet" && (shop.avg > 0 ? `Nothing billed in ${latestMonth}.` : "Nothing billed in the last 6 months.")}
            {shop.status === "dropping" && `${latestMonth} is ${Math.round((shop.gap / shop.avg) * 100)}% below average.`}
            {shop.status === "billing" && `${latestMonth} is within ${dropPercent}% of average or above it.`}
          </span>
        </p>
        <dl className="figures">
          <div><dt>{latestMonth}</dt><dd>{rupees(shop.latest)}</dd></div>
          <div><dt>6-month average</dt><dd>{rupees(shop.avg)}</dd></div>
          {shop.gap > 0 && <div><dt>Below average</dt><dd className="down">{rupees(shop.gap)}</dd></div>}
        </dl>
        {shop.avg > 0 && <MiniChart key={shop.code} labels={data.monthLabels} values={shop.months}/>}
      </section>

      <section className="inspector-part" aria-label="Last visit">
        <h3>Last visit</h3>
        {!last ? <p>No visit recorded. <span className="no">{shop.visits_recent} visits since {since}.</span></p> : (
          <>
            <p>{shortDate(last.date)} by {last.rep || "unknown rep"}. {shop.visits_recent} {shop.visits_recent === 1 ? "visit" : "visits"} since {since}.</p>
            {last.proof ? (
              <>
                <p className="proof-score"><b>{proofScore(last.proof)} of 4</b> proofs passed</p>
                {last.offline && <p className="hint">Saved offline on the rep&apos;s phone and sent later. Times come from the phone&apos;s clock; GPS and QR were checked by the server when it arrived.</p>}
                <ul className="proof-list">
                  {Object.entries(PROOF_LABEL).map(([key, label]) => (
                    <li key={key} data-ok={last.proof[key]}>
                      {last.proof[key] ? <Tick/> : <span className="cross" aria-hidden="true">✕</span>}
                      <span className="sr-only">{last.proof[key] ? "Passed: " : "Not passed: "}</span>{label}
                    </li>
                  ))}
                </ul>
                <dl className="facts">
                  <div><dt>Outcome</dt><dd>{last.outcome || "—"}</dd></div>
                  {talked ? (
                    <>
                      <div><dt>Holding them back</dt><dd>{last.blocker || "—"}</dd></div>
                      <div><dt>Help agreed</dt><dd>{last.help || <span className="missing">Nothing written</span>}</dd></div>
                      <div><dt>Collected</dt><dd>{rupees(last.collected)}{last.payment_mode ? ` by ${last.payment_mode}` : ""}</dd></div>
                      <div><dt>Next order</dt><dd>{Number(last.order || 0).toLocaleString("en-IN")} units</dd></div>
                    </>
                  ) : <div><dt>Details</dt><dd className="missing">Not asked, because nobody at the shop was met.</dd></div>}
                  {last.next_visit && <div><dt>Next visit</dt><dd>{shortDate(last.next_visit)}</dd></div>}
                  {last.notes && <div><dt>Notes</dt><dd>{last.notes}</dd></div>}
                </dl>
              </>
            ) : (
              <p className="hint">
                From the old visit log{last.purpose ? ` (${last.purpose})` : ""}{last.note ? `: “${last.note}”` : ""}.
                The log has no proof, blocker, help, collection or order, so these show once a rep saves a visit in Beat.
              </p>
            )}
          </>
        )}
      </section>
      {shop.map && <p className="inspector-part"><a href={shop.map} target="_blank" rel="noreferrer">Open the shop in Google Maps</a></p>}
    </>
  );
}

function DataTable({ title, columns, rows, action }) {
  return (
    <section className="table-block">
      <h2>{title}</h2>
      {!rows.length ? <p className="empty">No visits saved yet.</p> : (
        <div className="table-wrap" tabIndex={0} role="region" aria-label={title}>
          <table>
            <thead><tr>{columns.map((column, i) => <React.Fragment key={column}><th scope="col" data-number={NUMBERS.includes(column) || undefined}>{LABELS[column] || column}</th>{i === 0 && action && <th scope="col">Action</th>}</React.Fragment>)}</tr></thead>
            <tbody>{rows.map((row, index) => (
              <tr key={index}>
                {columns.map((column, i) => i === 0
                  ? <React.Fragment key={column}><th scope="row">{cell(column, row[column])}</th>{action && <td>{action(row)}</td>}</React.Fragment>
                  : <td key={column} data-number={NUMBERS.includes(column) || undefined}>{column === "flag" && row.flag ? <span className="no">{row.flag}</span> : cell(column, row[column])}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")).render(<App />);

// Keeps a copy of the app on the phone so it opens without signal (needs HTTPS or localhost).
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
