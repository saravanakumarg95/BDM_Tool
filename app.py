import io
import json
import mimetypes
import os
import random
import sqlite3
import datetime as dt
import hashlib
import hmac
import secrets
import time
from functools import wraps

import pandas as pd
from flask import Flask, g, jsonify, request, send_file, send_from_directory

from ratelimit import limit, limiter, too_many
from proof import RADIUS_M, distance_m, read_qr, sticker, token
from clean import load
from rank import rank_outlets, reason

CHECKLISTS = {
    "General Trade": ["Stock of fast-moving models checked", "Sales vs last month discussed", "Current scheme explained", "Dues discussed"],
    "Mobile Specialist": ["Model-wise stock gaps checked", "Sales vs last month discussed", "Finance / EMI offers working", "Demo unit on display", "Dues discussed"],
    "Premium Reseller": ["Display meets norms", "Demo units working", "Sales vs last month discussed", "Staff know new offers", "Dues discussed"],
    "Multi-Yard": ["Stock across counters checked", "Sales vs last month discussed", "Display meets norms", "Bulk order plan agreed", "Dues discussed"],
}

OUTCOMES = ["Met the owner", "Met staff / manager", "Owner not available", "Shop closed"]
TALKED = {"Met the owner", "Met staff / manager"}  # someone at the shop: blocker, collection and order are asked
BLOCKERS = ["Nothing", "Competitor offer", "Margin", "Stock", "Credit", "Low demand", "Display", "Other"]
PAYMENT_MODES = ["Cash", "UPI", "Cheque"]
MAX_TEXT = 500  # characters for help, notes and the "Other" blocker
MAX_NEXT_VISIT_DAYS = 90

MANAGER_PIN = os.environ.get("MANAGER_PIN", "1234")  # demo default; set your own

# ---- rate limits: (requests, seconds). In memory, so they reset when the app restarts. ----
LIMITS = {
    "api": (120, 60),           # every /api/ call, per logged-in session or per IP
    "login": (10, 60),          # login attempts per IP (each rep also locks after 5 wrong PINs)
    "manager_fail": (5, 300),   # wrong manager PINs per IP, then 5 minutes locked
    "send_code": (5, 600),      # owner codes sent per session
    "message": (30, 60),        # manager messages sent per IP
    "reply": (20, 60),          # rep replies per session
    "code_tries": 5,            # wrong owner codes before the code is cancelled
    "qr": (10, 60),             # QR photos checked per session
    "save": (20, 60),           # visits saved per session
    "sync": (60, 60),           # visits sent from a phone's offline queue per session
}
MAX_UPLOAD_MB = 16


def client_ip():
    return request.remote_addr or "unknown"


def manager_denied():
    """None if the manager PIN is right; else the error response. Locks an IP after repeated wrong PINs."""
    key = f"manager_fail:{client_ip()}"
    count, window = LIMITS["manager_fail"]
    wait = limiter.blocked(key, count, window)
    if wait:  # refuse even the right PIN while locked, so guessing gains nothing
        return too_many(wait, "Too many wrong PINs")
    if not hmac.compare_digest(str(request.args.get("pin", "")), MANAGER_PIN):
        limiter.hit(key, count, window)
        return jsonify({"error": "Manager PIN required"}), 401
    return None


STATE = {}  # server-side proof per (bdm, outlet): the browser cannot set these


def proof(bdm, code):
    return STATE.setdefault((bdm, code), {})


# Windows can map .js to text/plain from the registry; browsers then refuse the service worker.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/svg+xml", ".svg")

app = Flask(__name__, static_folder="frontend/dist", static_url_path="")
if os.environ.get("BEHIND_PROXY") == "1":
    # Hosted (e.g. Render): every request comes through the host's proxy. Read the visitor's address from the
    # one X-Forwarded-For hop the proxy adds, or all visitors share one IP and one lockout. Off locally,
    # where that header could be faked.
    from werkzeug.middleware.proxy_fix import ProxyFix
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_MB * 1024 * 1024


@app.before_request
def api_rate_limit():
    if request.path.startswith("/api/"):
        count, window = LIMITS["api"]
        wait = limiter.hit(f"api:{request.headers.get('X-Token') or client_ip()}", count, window)
        if wait:
            return too_many(wait)


@app.errorhandler(413)
def too_large(_error):
    return jsonify({"error": f"File is too large. The limit is {MAX_UPLOAD_MB} MB."}), 413
o, b, v, d = load()
info = o.set_index("Outlet Code")


# ---- per-rep login (demo PINs 1001, 1002, ... in bdms.csv order; a real system stores PINs set by the manager) ----
def pin_hash(pin):
    return hashlib.sha256(("beat:" + str(pin)).encode()).hexdigest()


PIN_HASHES = {code: pin_hash(1001 + i) for i, code in enumerate(d["BDM Code"])}
BDM_TERRITORY = dict(zip(d["BDM Code"], d["Territory"]))
SESSIONS, FAILS, LOCKED_UNTIL = {}, {}, {}


def rep_check(code=None):
    me = SESSIONS.get(request.headers.get("X-Token", ""))
    if not me:
        return jsonify({"error": "Please log in"}), 401
    g.bdm = me
    if code in info.index and info.at[code, "Town"] != BDM_TERRITORY[me]:
        return jsonify({"error": "That outlet is not in your territory"}), 403


def rep_only(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        data = request.get_json(silent=True) or {}
        err = rep_check(kwargs.get("code") or data.get("outlet") or request.form.get("outlet"))
        return err if err else fn(*args, **kwargs)
    return wrapper


@app.route("/api/login", methods=["POST"])
@limit("login", *LIMITS["login"], key=client_ip, message="Too many login attempts")
def login():
    data = request.get_json(silent=True) or {}
    bdm = data.get("bdm")
    if bdm not in PIN_HASHES:
        return jsonify({"error": "Wrong PIN"}), 401
    if time.time() < LOCKED_UNTIL.get(bdm, 0):
        return jsonify({"error": "Too many tries. Wait a minute."}), 429
    if not hmac.compare_digest(pin_hash(data.get("pin", "")), PIN_HASHES[bdm]):
        FAILS[bdm] = FAILS.get(bdm, 0) + 1
        if FAILS[bdm] >= 5:
            LOCKED_UNTIL[bdm], FAILS[bdm] = time.time() + 60, 0
        return jsonify({"error": "Wrong PIN"}), 401
    FAILS[bdm] = 0
    session = secrets.token_hex(16)
    SESSIONS[session] = bdm
    return jsonify({"token": session, "bdm": bdm, "territory": BDM_TERRITORY[bdm]})


db = sqlite3.connect("visits.db", check_same_thread=False)
db.execute("""CREATE TABLE IF NOT EXISTS visits(saved_at TEXT, bdm TEXT, outlet TEXT, outcome TEXT,
 checklist TEXT, blocker TEXT, help TEXT, collected REAL, order_units INTEGER, verified INTEGER)""")
db.execute("""CREATE TABLE IF NOT EXISTS proofs(saved_at TEXT, outlet TEXT, check_in TEXT, check_out TEXT,
 minutes REAL, distance_m REAL, gps_ok INTEGER, qr_ok INTEGER)""")
# Columns added later: add them to an older visits.db without touching its rows.
_have = {row[1] for row in db.execute("PRAGMA table_info(visits)")}
for _column in ("notes TEXT", "next_visit TEXT", "payment_mode TEXT",
                "offline INTEGER", "offline_id TEXT", "synced_at TEXT", "flag TEXT"):
    if _column.split()[0] not in _have:
        db.execute(f"ALTER TABLE visits ADD COLUMN {_column}")
# A visit sent twice from a phone's offline queue is stored once.
db.execute("CREATE UNIQUE INDEX IF NOT EXISTS visits_offline_id ON visits(offline_id) WHERE offline_id IS NOT NULL")
# Manager -> rep messages. visit_id links a "Doubtful visit" message to the visit (visits.rowid).
db.execute("""CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, bdm TEXT,
 kind TEXT, reason TEXT, body TEXT, visit_id INTEGER, outlet TEXT, visit_saved_at TEXT,
 read_at TEXT, reply TEXT, reply_at TEXT)""")
db.commit()


def public_outlet(code):
    row = info.loc[code]
    result = {key: row[key] for key in row.index}
    for key, value in list(result.items()):
        if pd.isna(value):
            result[key] = None
    return result


def map_link(code):
    if code not in info.index or pd.isna(info.at[code, "Latitude"]):
        return None
    return f"https://www.google.com/maps?q={info.at[code, 'Latitude']},{info.at[code, 'Longitude']}"


@app.route("/api/bdms")
def bdms():
    return jsonify(json.loads(d.to_json(orient="records")))


@app.route("/api/visit-options")
@rep_only
def visit_options():
    bdm_code = g.bdm
    search = request.args.get("search", "").strip()
    me = d[d["BDM Code"] == bdm_code]
    if me.empty:
        return jsonify({"error": "Unknown BDM"}), 404
    territory = me.iloc[0]["Territory"]
    ranked, p = rank_outlets(o, b, v, territory)
    saved = pd.read_sql("SELECT * FROM visits", db)
    done = saved.loc[
        (saved["bdm"] == bdm_code)
        & saved["saved_at"].str.startswith(dt.date.today().isoformat()),
        "outlet",
    ]
    territory_outlets = info[info["Town"] == territory]
    if search:
        hit = territory_outlets["Outlet Name"].str.contains(search, case=False, regex=False) | territory_outlets.index.str.contains(search.upper(), regex=False)
        codes = list(territory_outlets[hit].index)
    else:
        todo = ranked.drop(index=done, errors="ignore")
        codes = list(todo.head(8).index)
    options = []
    for code in codes:
        row = public_outlet(code)
        item = {
            "code": code,
            "name": row["Outlet Name"],
            "type": row["Type"],
            "town": row["Town"],
            "owner": row["Owner Name"],
            "phone": row["Phone"],
        }
        if code in ranked.index:
            r = ranked.loc[code]
            item.update({
                "reason": reason(r),
                "now": float(r["now"]),
                "prev": float(r["prev"]),
                "avg": float(r["avg"]),
                "months": [float(value) for value in p.loc[code].tolist()],
                "monthLabels": [str(value) for value in p.columns.tolist()],
            })
        options.append(item)
    return jsonify({"territory": territory, "options": options})


def outlet_item(code, ranked, p):
    row = public_outlet(code)
    item = {
        "code": code,
        "name": row["Outlet Name"],
        "type": row["Type"],
        "town": row["Town"],
        "owner": row["Owner Name"],
        "phone": row["Phone"],
        "latitude": row["Latitude"],
        "longitude": row["Longitude"],
        "checklist": CHECKLISTS.get(row["Type"], []),
    }
    if code in ranked.index:
        r = ranked.loc[code]
        item.update({
            "reason": reason(r),
            "now": float(r["now"]),
            "prev": float(r["prev"]),
            "avg": float(r["avg"]),
            "months": [float(value) for value in p.loc[code].tolist()],
            "monthLabels": [str(value) for value in p.columns.tolist()],
        })
    return item


@app.route("/api/outlet/<code>")
@rep_only
def outlet(code):
    if code not in info.index:
        return jsonify({"error": "Unknown outlet"}), 404
    ranked, p = rank_outlets(o, b, v, info.at[code, "Town"])
    return jsonify(outlet_item(code, ranked, p))


@app.route("/api/offline-pack")
@rep_only
def offline_pack():
    """Everything the rep's phone needs to work without signal: every outlet in their town, ranked order first."""
    territory = BDM_TERRITORY[g.bdm]
    ranked, p = rank_outlets(o, b, v, territory)
    codes = list(info[info["Town"] == territory].index)
    return jsonify({
        "bdm": g.bdm, "territory": territory, "made_at": dt.datetime.now().isoformat(timespec="seconds"),
        "ranked": [c for c in ranked.index if c in info.index],
        "outlets": {c: outlet_item(c, ranked, p) for c in codes},
    })


@app.route("/api/gps-check", methods=["POST"])
@rep_only
def gps_check():
    data = request.get_json(silent=True) or {}
    code = data.get("outlet")
    bdm = g.bdm
    latitude = data.get("latitude")
    longitude = data.get("longitude")
    if code not in info.index:
        return jsonify({"error": "Unknown outlet"}), 404
    row = info.loc[code]
    if pd.isna(row["Latitude"]) or pd.isna(row["Longitude"]):
        return jsonify({"distance": None, "gps_ok": False, "no_saved_location": True})
    dist = distance_m(float(latitude), float(longitude), float(row["Latitude"]), float(row["Longitude"]))
    proof(bdm, code).update(distance=dist, gps_ok=dist <= RADIUS_M)
    return jsonify({"distance": dist, "gps_ok": dist <= RADIUS_M, "no_saved_location": False})


@app.route("/api/qr-check", methods=["POST"])
@limit("qr", *LIMITS["qr"], message="Too many QR checks")
@rep_only
def qr_check():
    code = request.form.get("outlet")
    photo = request.files.get("photo")
    if not code or not photo:
        return jsonify({"error": "Outlet and photo are required"}), 400
    text = read_qr(photo.read())
    if text is None:
        return jsonify({"error": "That file can't be read as a photo. Take the photo again."}), 400
    qr_ok = text == token(code)
    proof(g.bdm, code)["qr_ok"] = qr_ok
    # found: a QR code was read but it is not this shop's (for example the shop next door)
    return jsonify({"qr_ok": qr_ok, "found": bool(text)})


@app.route("/api/send-code", methods=["POST"])
@limit("send_code", *LIMITS["send_code"], message="Too many codes sent")
@rep_only
def send_code():
    data = request.get_json(silent=True) or {}
    code = data.get("outlet")
    if code not in info.index:
        return jsonify({"error": "Unknown outlet"}), 404
    phone = info.loc[code]["Phone"]
    if not phone:
        return jsonify({"error": "No usable phone number"}), 400
    otp = str(random.randint(1000, 9999))
    proof(g.bdm, code).update(otp=otp, verified=False, tries=0)
    return jsonify({"otp": otp, "phone_ending": str(phone)[-4:]})


@app.route("/api/check-in", methods=["POST"])
@rep_only
def check_in():
    data = request.get_json(silent=True) or {}
    STATE[(g.bdm, data.get("outlet"))] = {"check_in": dt.datetime.now()}  # server clock
    return jsonify({"check_in": STATE[(g.bdm, data.get("outlet"))]["check_in"].isoformat()})


@app.route("/api/verify-code", methods=["POST"])
@rep_only
def verify_code():
    data = request.get_json(silent=True) or {}
    p = proof(g.bdm, data.get("outlet"))
    if not p.get("otp"):
        p["verified"] = False
        return jsonify({"error": "Send a code to the owner first."}), 400
    p["verified"] = hmac.compare_digest(str(data.get("code")), p["otp"])
    if not p["verified"]:
        p["tries"] = p.get("tries", 0) + 1
        if p["tries"] >= LIMITS["code_tries"]:
            p.pop("otp", None)  # a 4-digit code must not be guessable: cancel it after a few misses
            return jsonify({"error": "Too many wrong codes. Send a new code to the owner."}), 429
    return jsonify({"verified": p["verified"]})


@app.route("/api/outlets")
def outlet_list():
    denied = manager_denied()
    if denied:
        return denied
    return jsonify([{"code": c, "name": r["Outlet Name"], "town": r["Town"]} for c, r in info.iterrows()])


def visit_fields(data, today=None):
    """Check the 'What happened' answers. Returns (fields to save, None) or (None, error message).
    today: the day the visit happened (an offline visit can be sent days later)."""
    outcome = data.get("outcome")
    if outcome not in OUTCOMES:
        return None, "Choose what happened at the shop."
    text = lambda key: str(data.get(key) or "").strip()
    notes = text("notes")
    if len(notes) > MAX_TEXT:
        return None, f"Notes can be at most {MAX_TEXT} characters."

    next_visit = text("next_visit")
    if next_visit:
        try:
            day = dt.date.fromisoformat(next_visit)
        except ValueError:
            return None, "Next visit date is not a valid date."
        today = today or dt.date.today()
        if not today <= day <= today + dt.timedelta(days=MAX_NEXT_VISIT_DAYS):
            return None, f"Next visit must be between today and {MAX_NEXT_VISIT_DAYS} days from now."

    fields = {"outcome": outcome, "notes": notes, "next_visit": next_visit or None, "checklist": "",
              "blocker": "", "help": "", "collected": 0.0, "units": 0, "payment_mode": None}
    if outcome not in TALKED:  # nobody to talk to: only notes and next visit are kept
        return fields, None

    if outcome == "Met the owner":
        # The checklist comes from the shop's type on the server, not from the browser.
        checklist = CHECKLISTS.get(info.at[data["outlet"], "Type"], [])
        answers = data.get("answers") or {}
        if any(answers.get(item) not in ("Yes", "No") for item in checklist):
            return None, "Answer every checklist item, then save."
        fields["checklist"] = "; ".join(f"{item}: {answers[item]}" for item in checklist)

    blocker = data.get("blocker") or "Nothing"
    if blocker not in BLOCKERS:
        return None, "Choose what is holding them back from the list."
    if blocker == "Other":
        other = text("blocker_other")
        if not other:
            return None, "Say what else is holding them back."
        if len(other) > MAX_TEXT:
            return None, f"The reason can be at most {MAX_TEXT} characters."
        blocker = f"Other: {other}"
    fields["blocker"] = blocker
    fields["help"] = text("help")
    if len(fields["help"]) > MAX_TEXT:
        return None, f"Help agreed can be at most {MAX_TEXT} characters."

    try:
        collected = float(data.get("collected") or 0)
        units = int(data.get("units") or 0)
    except (TypeError, ValueError):
        return None, "Amount collected and next order must be numbers."
    if not (0 <= collected < 1e9) or units < 0 or units > 100000:  # also rejects NaN
        return None, "Amount collected and next order cannot be negative."
    fields["collected"], fields["units"] = collected, units
    if collected > 0:
        mode = data.get("payment_mode")
        if mode not in PAYMENT_MODES:
            return None, "Choose how the money was paid: cash, UPI or cheque."
        fields["payment_mode"] = mode
    return fields, None


OFFLINE_MAX_AGE_DAYS = 14   # an offline visit older than this is still kept, but its times do not count as proof
OFFLINE_MAX_MINUTES = 12 * 60


def unique_stamp(when, outlet):
    """saved_at for a new visit. Visits and proofs are matched on (saved_at, outlet), so it must be unused."""
    while db.execute("SELECT 1 FROM visits WHERE saved_at = ? AND outlet = ?",
                     (when.isoformat(timespec="microseconds"), outlet)).fetchone():
        when += dt.timedelta(microseconds=1)
    return when.isoformat(timespec="microseconds")


def phone_time(value):
    """A time sent by the phone: ISO with or without a zone. Returns server-local naive time, or None."""
    try:
        t = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return t.astimezone().replace(tzinfo=None) if t.tzinfo else t


@app.route("/api/visits/offline", methods=["POST"])
@rep_only
def offline_visit():
    """A visit saved on the phone without signal, sent later. The server checks the proof it can:
    GPS from the saved position, QR from the saved photo. Times come from the phone's clock, so the
    visit is marked offline; the owner code cannot be used offline."""
    try:
        data = json.loads(request.form.get("data") or "{}")
    except ValueError:
        return jsonify({"error": "Bad visit data"}), 400
    code = data.get("outlet")
    if code != request.form.get("outlet") or code not in info.index:
        return jsonify({"error": "Unknown outlet"}), 404
    wait = limiter.hit(f"sync:{g.bdm}", *LIMITS["sync"])
    if wait:
        return too_many(wait, "Too many visits sent")
    offline_id = str(data.get("offline_id") or "")[:64]
    if not offline_id:
        return jsonify({"error": "Missing visit id"}), 400
    if db.execute("SELECT 1 FROM visits WHERE offline_id = ?", (offline_id,)).fetchone():
        return jsonify({"message": "Already received", "duplicate": True})

    now = dt.datetime.now()
    saved = phone_time(data.get("saved_at"))
    check_in = phone_time(data.get("check_in"))
    if saved is None or saved > now + dt.timedelta(minutes=10):
        saved = now  # missing or future clock: use the time it arrived
    fields, err = visit_fields(data, today=saved.date())
    if err:
        return jsonify({"error": err}), 400
    # Times count as proof only if they make sense; the visit is kept either way.
    times_ok = (check_in is not None and check_in <= saved
                and (saved - check_in).total_seconds() <= OFFLINE_MAX_MINUTES * 60
                and saved >= now - dt.timedelta(days=OFFLINE_MAX_AGE_DAYS))
    minutes = round((saved - check_in).total_seconds() / 60, 1) if times_ok else None

    distance, gps_ok = None, False
    try:
        lat, lng = float(data["latitude"]), float(data["longitude"])
        if not pd.isna(info.at[code, "Latitude"]):
            distance = distance_m(lat, lng, float(info.at[code, "Latitude"]), float(info.at[code, "Longitude"]))
            gps_ok = distance <= RADIUS_M
    except (KeyError, TypeError, ValueError):
        pass
    photo = request.files.get("photo")
    qr_ok = bool(photo) and read_qr(photo.read()) == token(code)  # an unreadable photo reads as None: no match

    stamp = unique_stamp(saved, code)
    try:
        with db:
            db.execute("""INSERT INTO visits (saved_at, bdm, outlet, outcome, checklist, blocker, help, collected,
                order_units, verified, notes, next_visit, payment_mode, offline, offline_id, synced_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
                stamp, g.bdm, code, fields["outcome"], fields["checklist"], fields["blocker"], fields["help"],
                fields["collected"], fields["units"], 0, fields["notes"], fields["next_visit"],
                fields["payment_mode"], 1, offline_id, now.isoformat(timespec="seconds"),
            ))
            db.execute("INSERT INTO proofs VALUES (?,?,?,?,?,?,?,?)", (
                stamp, code, check_in.isoformat(timespec="seconds") if times_ok else None,
                stamp if times_ok else None, minutes, distance, int(gps_ok), int(qr_ok),
            ))
    except sqlite3.IntegrityError:  # the same visit arrived twice at once
        return jsonify({"message": "Already received", "duplicate": True})
    return jsonify({"message": "Visit received", "gps_ok": gps_ok, "qr_ok": qr_ok, "times_ok": times_ok})


MY_VISITS_SHOWN = 50  # newest past visits returned to a rep


@app.route("/api/my-visits")
@rep_only
def my_visits():
    """The logged-in rep's own visits saved in Beat: upcoming next visits and past visits."""
    # Newest first by insert order (rowid), which stays right even when two saves share the same second.
    saved = pd.read_sql("SELECT * FROM visits WHERE bdm = ? ORDER BY rowid DESC", db, params=(g.bdm,))
    proofs = pd.read_sql("SELECT * FROM proofs", db).drop_duplicates(["saved_at", "outlet"], keep="last")
    saved = saved.merge(proofs, on=["saved_at", "outlet"], how="left")  # left merge keeps saved's order
    today = dt.date.today().isoformat()

    def shop(code):
        known = code in info.index
        return {"code": code, "name": info.at[code, "Outlet Name"] if known else code,
                "type": info.at[code, "Type"] if known else None}

    # Upcoming: the next visit set at each shop's latest visit. A newer visit replaces an older plan.
    upcoming = []
    for _, r in saved.drop_duplicates("outlet").iterrows():  # newest first, so the first row per shop is the latest
        if plain(r["next_visit"]):
            upcoming.append({**shop(r["outlet"]), "date": r["next_visit"], "overdue": r["next_visit"] < today,
                             "last_visit": r["saved_at"][:10], "last_outcome": r["outcome"],
                             "notes": plain(r["notes"])})
    upcoming.sort(key=lambda x: x["date"])

    previous = []
    for _, r in saved.head(MY_VISITS_SHOWN).iterrows():
        previous.append({
            **shop(r["outlet"]), "saved_at": r["saved_at"], "outcome": r["outcome"],
            "blocker": plain(r["blocker"]), "help": plain(r["help"]),
            "collected": plain(r["collected"]), "payment_mode": plain(r["payment_mode"]),
            "order": plain(r["order_units"]), "notes": plain(r["notes"]), "next_visit": plain(r["next_visit"]),
            "minutes": plain(r["minutes"]), "offline": bool(plain(r["offline"])), "flag": plain(r["flag"]),
            "proofs": sum(bool(plain(r[k])) for k in ("gps_ok", "qr_ok", "verified")) + bool(plain(r["check_in"])),
        })
    return jsonify({"today": today, "upcoming": upcoming, "previous": previous, "total": len(saved)})


@app.route("/api/visits", methods=["GET", "POST"])
def visits():
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        err = rep_check(data.get("outlet"))
        if err:
            return err
        if data.get("outlet") not in info.index:
            return jsonify({"error": "Unknown outlet"}), 404
        wait = limiter.hit(f"save:{g.bdm}", *LIMITS["save"])
        if wait:
            return too_many(wait, "Too many saves")
        p = STATE.get((g.bdm, data.get("outlet")), {})
        if not p.get("check_in"):
            return jsonify({"error": "Check in first, then save."}), 400
        fields, err = visit_fields(data)
        if err:
            return jsonify({"error": err}), 400
        end = dt.datetime.now()
        start = p["check_in"]
        minutes = round((end - start).total_seconds() / 60, 1)
        stamp = unique_stamp(end, data["outlet"])
        with db:
            db.execute("""INSERT INTO visits (saved_at, bdm, outlet, outcome, checklist, blocker, help, collected,
                order_units, verified, notes, next_visit, payment_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
                stamp, g.bdm, data["outlet"], fields["outcome"],
                fields["checklist"], fields["blocker"], fields["help"], fields["collected"], fields["units"],
                int(bool(p.get("verified"))) if fields["outcome"] == "Met the owner" else 0,
                fields["notes"], fields["next_visit"], fields["payment_mode"],
            ))
            db.execute("INSERT INTO proofs VALUES (?,?,?,?,?,?,?,?)", (
                stamp, data["outlet"], start.isoformat(timespec="seconds"),
                stamp, minutes, p.get("distance"),
                int(bool(p.get("gps_ok"))), int(bool(p.get("qr_ok"))),
            ))
        STATE.pop((g.bdm, data.get("outlet")), None)
        return jsonify({"message": "Visit saved", "minutes": minutes})
    denied = manager_denied()
    if denied:
        return denied
    saved = pd.read_sql("SELECT rowid AS id, * FROM visits", db)
    proofs = pd.read_sql("SELECT * FROM proofs", db)
    reps = dict(zip(d["BDM Code"], d["Name"]))
    saved["rep"] = saved["bdm"].map(reps)
    proofs = proofs.merge(saved[["saved_at", "outlet", "rep"]], on=["saved_at", "outlet"], how="left")
    for table in (saved, proofs):
        table["shop"] = table["outlet"].map(lambda c: f"{info.at[c, 'Outlet Name']} ({c})" if c in info.index else c)
        table["town"] = table["outlet"].map(info["Town"])
        table["map"] = table["outlet"].map(map_link)
    return jsonify({
        "visits": json.loads(saved.iloc[::-1].to_json(orient="records")),
        "proofs": json.loads(proofs.iloc[::-1].to_json(orient="records")),
    })


# ---- manager -> rep messages ----
MESSAGE_KINDS = ["Doubtful visit", "Missing details", "Reminder", "General"]
FLAG_REASONS = ["GPS far from the shop", "No GPS or QR proof", "Too short at the shop", "Owner not confirmed",
                "Details do not match", "Same shop saved twice", "Other"]
MAX_MESSAGE = 1000


def message_row(r, names):
    shop = info.at[r["outlet"], "Outlet Name"] if r["outlet"] in info.index else None
    return {
        "id": int(r["id"]), "created_at": r["created_at"], "bdm": r["bdm"], "rep": names.get(r["bdm"]),
        "kind": r["kind"], "reason": plain(r["reason"]), "body": plain(r["body"]) or "",
        "outlet": plain(r["outlet"]), "shop": shop, "visit_saved_at": plain(r["visit_saved_at"]),
        "read_at": plain(r["read_at"]), "reply": plain(r["reply"]), "reply_at": plain(r["reply_at"]),
    }


@app.route("/api/manager/messages", methods=["GET", "POST"])
def manager_messages():
    denied = manager_denied()
    if denied:
        return denied
    names = dict(zip(d["BDM Code"], d["Name"]))
    if request.method == "GET":
        rows = pd.read_sql("SELECT * FROM messages ORDER BY id DESC", db)
        return jsonify({"kinds": MESSAGE_KINDS, "reasons": FLAG_REASONS,
                        "reps": [{"code": c, "name": n} for c, n in names.items()],
                        "messages": [message_row(r, names) for _, r in rows.iterrows()]})

    wait = limiter.hit(f"message:{client_ip()}", *LIMITS["message"])
    if wait:
        return too_many(wait, "Too many messages")
    data = request.get_json(silent=True) or {}
    kind = data.get("kind")
    body = str(data.get("body") or "").strip()
    if kind not in MESSAGE_KINDS:
        return jsonify({"error": "Choose the type of message."}), 400
    if len(body) > MAX_MESSAGE:
        return jsonify({"error": f"The message can be at most {MAX_MESSAGE} characters."}), 400

    bdm, reason, visit_id, outlet, visit_saved_at = data.get("bdm"), None, None, None, None
    if kind == "Doubtful visit":
        try:
            visit_id = int(data.get("visit_id"))
        except (TypeError, ValueError):
            return jsonify({"error": "Choose the visit to flag."}), 400
        visit = db.execute("SELECT bdm, outlet, saved_at FROM visits WHERE rowid = ?", (visit_id,)).fetchone()
        if not visit:
            return jsonify({"error": "That visit was not found."}), 404
        bdm, outlet, visit_saved_at = visit
        reason = data.get("reason")
        if reason not in FLAG_REASONS:
            return jsonify({"error": "Choose why the visit looks doubtful."}), 400
        if reason == "Other" and not body:
            return jsonify({"error": "Write what is wrong with the visit."}), 400
    elif not body:
        return jsonify({"error": "Write the message."}), 400
    if bdm not in names:
        return jsonify({"error": "Choose a rep."}), 400

    now = dt.datetime.now().isoformat(timespec="seconds")
    with db:
        cur = db.execute("""INSERT INTO messages (created_at, bdm, kind, reason, body, visit_id, outlet, visit_saved_at)
            VALUES (?,?,?,?,?,?,?,?)""", (now, bdm, kind, reason, body, visit_id, outlet, visit_saved_at))
        if visit_id is not None:
            db.execute("UPDATE visits SET flag = ? WHERE rowid = ?", (reason, visit_id))
    return jsonify({"message": f"Sent to {names[bdm]}", "id": cur.lastrowid})


@app.route("/api/my-messages")
@rep_only
def my_messages():
    names = dict(zip(d["BDM Code"], d["Name"]))
    rows = pd.read_sql("SELECT * FROM messages WHERE bdm = ? ORDER BY id DESC", db, params=(g.bdm,))
    items = [message_row(r, names) for _, r in rows.iterrows()]
    return jsonify({"messages": items, "unread": sum(1 for m in items if not m["read_at"])})


@app.route("/api/my-messages/read", methods=["POST"])
@rep_only
def my_messages_read():
    """The rep opened Messages: everything shown is now read. The manager sees when."""
    now = dt.datetime.now().isoformat(timespec="seconds")
    with db:
        db.execute("UPDATE messages SET read_at = ? WHERE bdm = ? AND read_at IS NULL", (now, g.bdm))
    return jsonify({"ok": True})


@app.route("/api/my-messages/<int:message_id>/reply", methods=["POST"])
@limit("reply", *LIMITS["reply"], key=lambda: request.headers.get("X-Token") or client_ip(), message="Too many replies")
@rep_only
def my_message_reply(message_id):
    data = request.get_json(silent=True) or {}
    reply = str(data.get("reply") or "").strip()
    if not reply:
        return jsonify({"error": "Write your reply."}), 400
    if len(reply) > MAX_MESSAGE:
        return jsonify({"error": f"The reply can be at most {MAX_MESSAGE} characters."}), 400
    row = db.execute("SELECT bdm, reply FROM messages WHERE id = ?", (message_id,)).fetchone()
    if not row or row[0] != g.bdm:  # a rep can only answer their own messages
        return jsonify({"error": "Message not found."}), 404
    if row[1]:
        return jsonify({"error": "You have already replied to this message."}), 409
    now = dt.datetime.now().isoformat(timespec="seconds")
    with db:
        db.execute("UPDATE messages SET reply = ?, reply_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ?",
                   (reply, now, now, message_id))
    return jsonify({"message": "Reply sent"})


DROP_SHARE = 0.2  # "dropping": latest month at least 20% below the 6-month average (same cut as the rep's reason text)


def plain(value):
    """JSON-safe value: None for missing, Python numbers instead of numpy ones."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return value.item() if hasattr(value, "item") else value


@app.route("/api/manager/shops")
def manager_shops():
    denied = manager_denied()
    if denied:
        return denied
    months = sorted(b["Month"].unique())
    p = b.pivot_table(index="Outlet Code", columns="Month", values="Value", aggfunc="sum")
    p = p.reindex(index=info.index, columns=months).fillna(0)
    avg, now = p.mean(axis=1), p[months[-1]]

    # Visits: the old visit log plus visits saved in this app. "Recent" = the last 3 months of data.
    since = (v["Date"].max().to_period("M") - 2).start_time
    names = dict(zip(d["BDM Code"], d["Name"]))
    town_bdm = {town: names[code] for code, town in BDM_TERRITORY.items()}
    log = pd.DataFrame({"outlet": v["Outlet Code"], "date": v["Date"], "rep": v["BDM Name"],
                        "source": "log", "note": v["Remarks"], "purpose": v["Purpose"]})
    saved = pd.read_sql("SELECT * FROM visits", db)
    proofs = pd.read_sql("SELECT * FROM proofs", db)
    app_visits = saved.merge(proofs, on=["saved_at", "outlet"], how="left")
    app_visits = app_visits.assign(date=pd.to_datetime(app_visits["saved_at"], format="ISO8601"),  # with or without microseconds
                                   rep=app_visits["bdm"].map(names), source="app")
    every = pd.concat([log, app_visits], ignore_index=True)
    recent = every[every["date"] >= since].groupby("outlet").size()
    last = every.sort_values("date").groupby("outlet").tail(1).set_index("outlet")

    shops = []
    for code, row in info.iterrows():
        a, n = float(avg[code]), float(now[code])
        status = "quiet" if n == 0 else "dropping" if a > 0 and (a - n) / a >= DROP_SHARE else "billing"
        visit = None
        if code in last.index:
            r = last.loc[code]
            visit = {"date": r["date"].strftime("%Y-%m-%d"), "rep": plain(r["rep"]), "source": r["source"]}
            if r["source"] == "app":
                visit.update({
                    "proof": {
                        "time": bool(plain(r["check_in"])) and bool(plain(r["check_out"])),
                        "gps": bool(plain(r["gps_ok"])),
                        "qr": bool(plain(r["qr_ok"])),
                        "owner": bool(plain(r["verified"])),
                    },
                    "outcome": plain(r["outcome"]), "blocker": plain(r["blocker"]), "help": plain(r["help"]),
                    "collected": plain(r["collected"]), "order": plain(r["order_units"]), "minutes": plain(r["minutes"]),
                    "payment_mode": plain(r["payment_mode"]), "notes": plain(r["notes"]),
                    "next_visit": plain(r["next_visit"]), "offline": bool(plain(r["offline"])),
                })
            else:
                visit.update({"purpose": plain(r["purpose"]), "note": plain(r["note"])})
        shops.append({
            "code": code, "name": row["Outlet Name"], "type": row["Type"], "town": row["Town"],
            "bdm": town_bdm.get(row["Town"]), "status": status,
            "latest": n, "avg": round(a), "gap": round(max(a - n, 0)),
            "months": [float(x) for x in p.loc[code].tolist()],
            "visits_recent": int(recent.get(code, 0)), "last": visit, "map": map_link(code),
        })
    return jsonify({"monthLabels": months, "since": since.date().isoformat(),
                    "dropShare": DROP_SHARE, "shops": shops})


@app.route("/api/sticker/<code>")
def sticker_api(code):
    denied = manager_denied()
    if denied:
        return denied
    if code not in info.index:
        return jsonify({"error": "Unknown outlet"}), 404
    return send_file(io.BytesIO(sticker(code)), mimetype="image/png", download_name=f"{code}.png")


@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def frontend(path):
    dist = app.static_folder
    requested = os.path.join(dist, path)
    if path and os.path.isfile(requested):
        return send_from_directory(dist, path)
    return send_from_directory(dist, "index.html")


def lan_address():
    """This computer's address on the local network (no data is sent; it only asks the OS for a route)."""
    import socket
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("10.255.255.255", 1))
            return probe.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def run_for_phones(port):
    """Phone mode: listen on the Wi-Fi network over HTTPS, because phone browsers allow GPS only over HTTPS.
    The certificate is self-signed, so the phone warns once; the rep taps Advanced, then Proceed."""
    from werkzeug.serving import make_ssl_devcert
    cert, key = "beat-cert.crt", "beat-cert.key"
    if not (os.path.exists(cert) and os.path.exists(key)):
        make_ssl_devcert("beat-cert", host="beat.local")  # kept, so phones do not warn on every restart
    if not os.environ.get("MANAGER_PIN"):
        print("WARNING: the manager PIN is the demo 1234. Anyone on this Wi-Fi can try it. Set MANAGER_PIN.")
    print(f"\nOpen this on a phone on the same Wi-Fi:  https://{lan_address()}:{port}")
    print("The phone will warn that the connection is not private: tap Advanced, then Proceed.\n")
    app.run(host="0.0.0.0", port=port, debug=False, ssl_context=(cert, key))


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    if os.environ.get("BEAT_PHONE") == "1":
        run_for_phones(port)
    else:
        app.run(host="127.0.0.1", port=port, debug=False)