# Staging Lane Health — Runbook

One page. What breaks, what it looks like, what to do about it.
No code knowledge needed. Print it and tape it to the host PC.

**Host PC** = the one PC with SAP GUI open that feeds everything else.
Everything on this page is done on that PC unless it says otherwise.

---

## First 30 seconds

Open the board. Look at the top strip and the Admin page (`/admin`).
Then work down this list — the first "no" is your answer.

| # | Question | If no |
|---|----------|-------|
| 1 | Is the host PC **logged in**? (not just powered on) | → **A** |
| 2 | Is the **service window** open on it? | → **B** |
| 3 | Is **SAP GUI** open and logged in on it? | → **C** |
| 4 | Does Admin say the pull is **running** (not STOPPED / switched off)? | → **D** |
| 5 | Do all three exports read **ok** on the Data page? | → **E** |

If all five are yes and the numbers still look wrong, it's **F** or **G**.

---

## A — The PC rebooted and nobody logged in

**Looks like:** everything stale since roughly the same timestamp. Cloud copy
says it hasn't been fed. This is the most common failure, usually after
Windows Update.

**Why:** the service starts **at logon**, not at boot, and SAP GUI scripting
only works inside a logged-in session. Nothing can run on the login screen.

**Fix:** log in to the host PC. The Startup item launches the service and the
keep-alive task (every 5 min) catches it if it dies later. Then check SAP is
up — see **C**.

**Permanent fix** is Windows autologon (`netplwiz` / Sysinternals Autologon),
which is an IT decision, not something the app can do for itself. SAP still
has to be signed in afterwards.

---

## A2 — The PC went to sleep

**Looks like:** a hole in the day and nothing else wrong. The board says
**"The host PC slept for N hours - picks in that time are missing"**. Wake it,
log in, and everything reports healthy within a minute: the pull resumes, the
files go fresh, the numbers carry on from where they are. Only the hole is
left, and nothing but this banner mentions it.

**Why:** a sleeping PC pulls nothing. This happened over the weekend of
25 Oct 2026 - the screen went off, the machine slept behind it, and the pull
stopped until somebody woke it.

**Fix:** nothing to do. The service asks Windows to keep this PC awake for as
long as it runs, and sets the power scheme to never sleep, hibernate or blank
the screen on mains power. Both are re-applied hourly, because a Windows
update or a policy refresh can put the old scheme back without saying so. The
banner clears itself after a day.

**Check it is actually holding:** Settings → SAP pull, under the SAP recovery
line. It says whether Windows took the request, what the power scheme is set
to, and whether this PC has slept since the service started.

**What this cannot do, and needs IT:**

* **A lock screen forced by group policy.** The machine will still lock. That
  is usually harmless - the SAP session keeps running behind the lock - but if
  the pull stops when it locks rather than when it sleeps, the GPO is the
  cause and only IT can change it.
* **A policy that forces sleep.** A managed sleep policy outranks both levers
  here. If the banner keeps appearing while Settings says the request is held,
  that is what is happening.
* **Logging in after a reboot.** See **A**; autologon is still IT's call.

---

## A3 — The service ran out of memory and stopped

**Looks like:** the board goes stale with no warning and nothing else wrong -
SAP fine, files fine, the PC awake. On the host PC the black service window
has stopped scrolling and ends with:

```
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
```

**Why:** Node gives itself a memory ceiling - about 2 GB by default - and
stops dead when it reaches it. On 26 Oct 2026 the service hit it at 18:11
reading a WHTask export of 31,644 rows, and the window then sat on "press any
key" until somebody walked past at 19:40. Ninety minutes stale over a fault
that takes thirty seconds to recover from.

**Fix:** nothing to do any more. The window is a supervisor: if the service
falls over it starts it again after ten seconds and says so. A deliberate
stop - Ctrl-C, or a newer copy taking over - still leaves it down, because
restarting then would fight the copy that just took the port. The ceiling is
also raised to 4 GB.

**If it keeps happening:** the ceiling can be changed without an edit. Put a
number of megabytes in `heap.txt` beside `Start Staging Lane Health.cmd` -
lower it on a PC with 8 GB of RAM, raise it on one with 32 GB - and restart.

**Watch it climb:** the pull log now says `memory: the service is holding
N MB of M MB` once per 250 MB, and Admin shows the same figure. If it climbs
all shift and never comes down, that is a leak and it is worth reporting with
the log, because the crash on 26 Oct reached 2 GB in about two hours and the
cause has not been found - the export reader, the task memory and the lines
memory were all measured at well under 100 MB and cleared.

---

## B — The service isn't running

**Looks like:** the board won't load at all; browser says it can't connect.

**Fix:** double-click **Start Staging Lane Health.cmd** in the program folder.
It stops any half-dead copy first, so running it twice is safe.

If it says Node.js was not found, the `runtime\node.exe` beside it is missing —
restore the folder from a backup copy.

---

## C — SAP fell over

**Looks like:** board frozen. Pull log says *SAP GUI not reachable* (code 2),
*SAP session not ready* (code 3), or *could not reach the warehouse
monitor* (code 4).

**What the app already does:** when SAP stops answering, or nothing fresh
arrives for 10 minutes, it closes what's left of SAP and reopens it through the
Okta tile — up to 3 times an hour. All of it is in the pull log.

It deliberately **will not** type a password, and **will not** close SAP unless
the Okta link is set on the Admin page (closing a session it can't reopen is
worse than the crash).

**Fix:** open SAP GUI on the host PC and log in normally. The pull picks up on
its own within a minute. If Okta asked for a password or a phone approval, that
is why recovery stopped — nothing is broken.

*Code 4 specifically* means SAP is fine but `/SCWM/MON` wouldn't open —
usually a SAP-side permission or transport change. That one needs a person.

---

## C2 — The dollar tiles are blank (ECC is signed out)

**Looks like:** the board is healthy, pickers and lanes are moving, but the two
dollar tiles sit blank. Pull log says *ECC: no SAP session would open VL06O*.

**Why it is separate from C:** the board runs on EWM (SCM). The dollar figures
come from VL06O, which only exists in ECC. Those are two different Okta tiles
and two different SAP connections, so EWM can be perfectly healthy with nobody
signed in to ECC at all. A blank dollar tile is never a sign the board is sick.

**What the app does:** when the delivery pull finds no ECC session it asks for
a sign-in by itself, and there is a **Sign in to ECC** button on the Admin page.
The log then lists every session signed in on the PC, so you can see what it
found.

**What it cannot do:** the ECC tile lands on a page titled *Launch SAP GUI*,
and Edge does not hand that page's buttons to Windows automation — only the
page itself, which cannot be clicked. So the automatic sign-in gets as far as
opening the tile and stops there. The log says so in as many words:

> the page offered Document 'Launch SAP GUI' by the right name, but it would
> not take a press — the browser is exposing the page itself and not its
> buttons

**Fix:** on the host PC, open the ECC tile by hand and let SAP GUI start. The
pull finds that session on its own — dollars come back on the next delivery
pull, within 30 minutes.

Be aware it is **not remembered**. Only a shortcut the app downloaded itself
gets saved against ECC, so a session you opened by hand lasts until the next
reboot or logoff and then somebody has to click the tile again. There is no
way round that today.

**If the session list comes back empty** — *SAP reported N connection(s) but not
one session could be read* — SAP GUI scripting is refusing to enumerate. Restart
SAP GUI on the host PC; if it persists it is a SAP-side scripting setting, not
this app.

---

## D — The pull is stopped or switched off

**Looks like:** everything healthy, nothing updating, and the board says so in
plain English.

- **"the pull is STOPPED"** — somebody pressed STOP. It is remembered across
  restarts on purpose. → press **START** on the Admin page.
- **"the pull is switched off"** — `pull.enabled` is false in Settings. The
  folder is still being read, just not refilled.
- **"no viewer for 10 minutes; pausing"** — normal. It resumes the moment
  somebody opens the board.
- **"another PC is feeding the cloud copy"** — a second host grabbed the lease.
  Press **Take over** on Admin if this PC should be the one.

---

## E — An export is missing, stale or wrong

Check the **Data** page. Each of the three files reports its own status.

| Status | Means | Do |
|--------|-------|-----|
| `not found` | no file by that name in the folder | check the report folder path in Settings |
| `wrong file` | e.g. the Orders export saved under the WHTask name | the board keeps the last good data; fix the name |
| `parse failed` | the file isn't a readable workbook | usually a half-written file; wait one cycle |
| `empty file` | zero bytes | SAP exported nothing — rerun that part from Admin |
| `no folder` | the report folder doesn't exist | wrong path, or a network share is down |

A locked file (Excel has it open) is *not* an error — the app keeps the last
good read and retries.

---

## F — Picker numbers suddenly dropped

**Looks like:** everyone's pick count is low, across the board, overnight.

**Cause:** the task export got too big, so the app narrowed how many days of
creation dates it asks for. A task created yesterday and picked today then
falls outside the window and nobody gets credit for it. The log says so
explicitly ("asking for 1 day(s) of creation dates").

It climbs back up by itself, one day at a time, once exports are comfortable
again. If it's stuck, check **task lookback** (`wtBackDays`, normally 3) in
Settings.

**Other cause:** somebody set **lineKey** in Settings. That changes a "pick"
from one task into one delivery line and the numbers are not comparable. Blank
it to go back.

---

## G — Arden Pack is blank but Staging Lane Health is fine

Arden Pack has **no SAP driver by design** — one session, one driver. It only
reads the folder Staging Lane Health writes to.

So: if pack is empty, the problem is on the Staging Lane Health side, or the
shared folder isn't reachable from wherever Arden Pack runs. Check the Staging
Lane Health side first; the pack app's settings page reports each file it can
and can't see.

---

## What a non-coder should never need to do

Edit config files by hand, restart anything with a command line, or touch SAP
settings. Everything on this page is a login, a double-click, or a button.

## When to escalate

Escalate if: SAP exit code **4** persists (monitor won't open), an export reads
`parse failed` for more than an hour, or the numbers are wrong in a way none of
the above explains. Those are the three that need somebody who can read the
code.

## Where to look

- **Pull log** — Admin page, live. The single most useful thing on here.
- **Log files** — `%LOCALAPPDATA%\StagingLaneHealth\logs`
- **Health check** — `/api/health` returns ok plus the data version
- **Full detail** — `README.md` (how the numbers work) and
  `README-technical.md` (how it's built)
