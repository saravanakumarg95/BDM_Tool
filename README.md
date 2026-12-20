# Beat

A visit tool for BDMs. Each rep gets a ranked list of shops in their town, records the visit with some proof that
they were actually there, and the manager can see what happened and question it.

## Running it

You need Python 3.10 or newer. Node.js is only needed if `frontend/dist` is missing, since the built frontend is
included.

- Windows: `run.bat`
- Mac/Linux: `./run.sh`

Both create a virtualenv, install `requirements.txt`, build the frontend if needed and start Flask on
http://localhost:5000.

Logins (demo values):

- Reps: pick your name. The PIN is 1001 for the first rep in `data/bdms.csv`, 1002 for the second, and so on.
  Sundar R (Chennai) is 1001.
- Manager: PIN 1234. Change it with the `MANAGER_PIN` environment variable before letting anyone else near it.

### Hosting it (live link)

`render.yaml` sets it up on Render: one gunicorn process (logins and rate limits live in memory), Python 3.11,
and `BEHIND_PROXY=1` so the rate limits see each visitor's real address. On the free plan the server sleeps after
15 minutes idle, so the first visit can take about a minute, and saved visits reset when it restarts or
redeploys, since `visits.db` is on a temporary disk.

### Trying it on a phone

`run.bat` only listens on the laptop itself. To open Beat from a phone on the same Wi-Fi, use `run-phone.bat` or
`./run-phone.sh` instead. It serves over HTTPS, because phone browsers won't give GPS to a plain http page, and
prints the address to type in, something like `https://192.168.1.5:5000`.

The certificate is self-signed (`beat-cert.crt` / `beat-cert.key`, created on the first run and reused), so the
phone shows a "not private" warning the first time. Tap Advanced, then Proceed. Windows may also ask about the
firewall; allow Python on private networks.

This is fine for testing in the field. For real use it needs a proper server with a real certificate, otherwise a
rep on mobile data can't reach it at all.

## What a rep does

1. Logs in and sees "Who to see next": the top 8 shops in their town, ranked (see Ranking below). Any shop in the
   town can be found with search. Shops already visited today drop off the list.
2. Opens a shop: billing for the last six months, a small map and a Get directions button.
3. Proves the visit: check in, share location, photograph the shop's QR sticker.
4. Fills in what happened.
5. If they met the owner, sends a 4-digit code to the owner's phone and types in what the owner reads back.
6. Saves.

The **My visits** tab shows the rep's upcoming visits (from the next visit dates they set) and their last 50 visits
saved in Beat. Overdue dates are shown in red. If a newer visit to the same shop has no date, the old plan goes away.
The old visit log isn't shown here, only visits saved in Beat, so a new rep sees "You haven't visited any shops yet".

### The visit form

Outcome is one of: Met the owner, Met staff / manager, Owner not available, Shop closed.

- **Met the owner**: a yes/no checklist for the shop type, then the fields below, then the owner code.
- **Met staff / manager**: the same fields, but no checklist and no owner code (both are for the owner).
- **Owner not available / Shop closed**: only notes and next visit.

The fields:

- What is holding them back: Nothing, Competitor offer, Margin, Stock, Credit, Low demand, Display, Other.
  Other asks for a reason.
- What we will do to help.
- Amount collected, and if it's more than zero, how it was paid (cash, UPI, cheque).
- Next order in units.
- Notes (up to 500 characters) and a next visit date (today to 90 days out). Both optional, both on every outcome.

The checklists are my own guess at what a BDM should cover per shop type; the brief didn't give any. They're in
`CHECKLISTS` at the top of `app.py`. The server checks the answers against its own list, so the browser can't skip
questions by sending a shorter one.

## Visit proof

Up to four checks per visit:

- **Time**: check-in to save, from the server clock.
- **GPS**: within 100 m of the shop's saved location. This can't tell apart two shops that share a wall.
- **QR**: each shop has a sticker with a signed code. A photo of someone else's sticker won't match, but a photo of
  the right sticker taken earlier would, so it isn't proof on its own.
- **Owner code**: no SMS is sent yet. The code is shown on the rep's screen, so right now it proves nothing.

All four are recorded on the server. The browser can't claim a check it didn't pass. A visit with missing proof still
saves; it just shows fewer of the four.

Stickers can be downloaded and printed from Manager → QR stickers.

## Offline

Shops with no signal are common, so Beat works offline after it has been opened once with internet. This needs
HTTPS or localhost, which the phone mode above provides.

- The app itself is cached by a service worker (`frontend/public/sw.js`), so it opens with no signal. It can also be
  added to the home screen.
- While online, the phone keeps a copy of the rep's shops (`/api/offline-pack`, about 30 KB for Chennai) and their
  visit history. The login is remembered on the phone until the rep logs out, so a reload without signal doesn't
  throw them out.
- Offline, check-in uses the phone's clock, the GPS position is kept as is, and a smaller copy of the QR photo is
  stored. The visit sits in the phone's storage (IndexedDB) as "waiting to send".
- When the phone is back online, and every minute while anything is waiting, visits go to `/api/visits/offline`.
  The server works out the GPS distance and reads the QR photo at that point. Sending the same visit twice stores it
  once. If the server refuses one, it stays on the phone with the reason and the rep can delete it.

Offline proof is weaker, and the manager sees these visits marked "Saved offline". The times come from the phone, so
they only count if they make sense: check-in before save, less than 12 hours apart, and sent within 14 days. The
owner code and the map both need internet.

If the server restarts, every rep has to log in again. Anything waiting on their phone is kept and goes out after
they do.

## Manager

Behind the manager PIN, four tabs:

- **Shops**: every shop with its BDM, billing status, latest month against its 6-month average, last visit, visits
  in the last three months of data, and how many proofs the last visit passed. Opens on Dropping, biggest rupee
  shortfall first. Click a shop for the details of its last visit.
  - Quiet: nothing billed in the latest month.
  - Dropping: latest month at least 20% below the shop's average.
  - Billing: everything else.
- **Saved visits**: every visit saved in Beat and its proof, filterable by rep.
- **Messages**: notes to reps, and whether they read and answered them.
- **QR stickers**: one per shop, to print.

### Flagging visits and messaging reps

In Saved visits, each row has a Flag button. The manager picks why the visit looks wrong (GPS far from the shop, no
GPS or QR proof, too short at the shop, owner not confirmed, details do not match, same shop saved twice, or other,
which needs a note) and can add a message. The visit gets marked as flagged and the rep receives a "Doubtful visit"
message linked to it.

The Messages tab is for everything else: reminders, missing details, general notes, one rep at a time.

On the rep's side, a Messages tab shows a count of new messages, and the shop list shows a notice. Opening Messages
marks them as read, and the manager can see when. The rep can reply once to each message. A flagged visit also
shows the reason in My visits.

There's no push notification or SMS. Reps see new messages when Beat is open (checked at login and every minute).
There's one shared manager PIN, so messages aren't signed by a named manager.

## Ranking

```
score = average monthly value x (1 + drop below average) x (0.5 + days since last visit / 30)
```

Days since last visit is capped at 30. Shops with no billing at all in the six months aren't ranked; search still
finds them. This is a judgement call, not a tested model.

Known gap: the days since last visit come from the old visit log only. Visits saved in Beat hide a shop for the rest
of that day but don't feed back into the score yet.

## Data and assumptions

`data/` has the four CSVs from the brief: 12 BDMs, 820 outlets, monthly billing from February to July 2026, and
about 5,900 rows of visit log (May to July 2026). `clean.py` tidies them on load: town spellings (MDU, CBE, Madras,
Tiruchirappalli), phone numbers, and the two date formats in the visit log.

- July 2026, the latest month in the data, is treated as the current month.
- A BDM's territory is the town with the same name.
- Three towns are spelled differently from any territory (Tiruppur, Nellai, Tanjore, 57 shops between them). I left
  them unmatched rather than guess, so they show "No BDM" in the manager view.
- There's no dues data, so the rep types in the amount collected.
- 108 of the 820 outlets have no saved location. For those, GPS proof can't work. The app says so and offers a map
  search by name and town (a guess, to be checked) and a button to call the owner.
- The map tiles come from OpenStreetMap and directions from Google Maps, so the shop's coordinates are sent to both.

Saved visits go into `visits.db` (SQLite). New columns and tables are added automatically when the app starts, and
existing rows are left alone.

## Limits

Rate limits are in `LIMITS` at the top of `app.py` (the limiter itself is `ratelimit.py`). Going over returns 429 with
a `Retry-After` header.

| What | Limit |
|---|---|
| Any `/api/` call | 120 a minute per session, or per IP before login |
| Rep login | 10 tries a minute per IP; 5 wrong PINs lock that rep for a minute |
| Manager PIN | 5 wrong tries lock the IP for 5 minutes, even for the right PIN |
| Owner code | 5 sent per 10 minutes; 5 wrong guesses cancel it |
| QR checks | 10 a minute |
| Visit saves | 20 a minute |
| Offline visits sent | 60 a minute |
| Manager messages | 30 a minute |
| Rep replies | 20 a minute |
| Uploads | 16 MB |

The counts live in memory. They reset on restart and aren't shared if you run more than one process.

## Not done yet

- Real SMS for the owner code. Until then the code is shown on screen and proves nothing.
- Ranking that uses visits saved in Beat and the next visit dates.
- Stopping the same shop being saved twice in a day.
- Route planning across several shops, and a fuller dashboard.

## Files

 Path | What it is |

`app.py` | Flask app: API, checks, database |
`clean.py` | Loads and tidies the CSVs |
 `rank.py` | Ranking and the "why this shop" line |
 `proof.py` | GPS distance, QR stickers and reading them |
`ratelimit.py` | In-memory rate limiter |
`frontend/src/main.jsx` | The whole React UI |
`frontend/src/offline.js` | Offline queue and phone storage |
`frontend/public/` | Service worker, manifest, icon, login screenshots |
 `design/` | Source image, not served |
`run*.bat`, `run*.sh` | Start scripts (normal and phone mode) |

How AI was used on this project is written up in `AI-USAGE.md`.
