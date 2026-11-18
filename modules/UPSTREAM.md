# Modules

Two programs that already ran as their own Fly apps run here as modules of the
hub, unchanged apart from what is listed below. Each is a child process the hub
starts, supervises and reverse-proxies; each keeps its own data under the hub's
volume (`/data/stage`, `/data/pack`).

| Module | Upstream | Build | Mounted at | Child port |
|---|---|---|---|---|
| `stage/` | Staging Lane Health, shown on its pages as "Arden DC Dashboard" (`F:\Projects\Staging Lane Health`; the kit tree with the packer work is `Apps\Staging Lane Health\source\StagingLaneHealth` on Drive) | `e91b177 2026-11-06` (`stage/BUILD.txt`), the build the live staging-lane-health.fly.dev copy runs, taken from its own /deploy page | `/stage/...` | 8481 |
| `pack/` | Arden Pack (`F:\Projects\Arden Pack`) | `ac3544a` | `/pack/...` | 8482 |

## What the 2026-11-05 and 11-06 builds added (over 64c5a53)

- The board is called **Arden DC Dashboard** on its own pages; program and
  folder names are unchanged.
- **`/packers`, Packer performance** (`server/packlines.js`, `web/packers.html`,
  `/api/packers?days=`, `/api/export/packers.csv`): lines per packer from the
  same WHTask export, one shift block per day kept in
  `<data>/stage/packlines/history.json` and carried in the cloud push
  (`packHist`, `packCfg`). The hub's Pack section links it, the Shift card
  reads it, and `/people/packers` folds the blocks into one row per person.
- The ECC delivery pull is out of the pull cycle (`pull.deliveries.enabled`
  defaults to false), so the Ship value cards wait until it is switched on.
- `/pack` and `/api/pack` on the module redirect to the old standalone Arden
  Pack site. The hub answers those paths itself first and sends them to its
  own Pack module (`server.js`), so the module file is untouched.
- `e91b177` (2026-11-06) is the packer work committed to git on the main PC
  plus web-only changes: icon navigation with a full-screen button and a
  live dot in the shared bar, a new one-screen home page (three numbers,
  pick and pack hour by hour) and small packer page fixes. The server
  folder is byte-for-byte the Nov 5 one apart from line endings.
- Kits: the live copy serves its own kit at `/deploy` (behind the viewer
  password), which is where `e91b177` came from. Also
  `StagingLaneHealth-7667e4d-packers-d-2026-11-05.zip` in
  `Apps\Staging Lane Health\builds` on Drive (the 2026-10-28 one is the
  same build without the packer work).

## Taking a new build

Replace the module's `server/` and `web/` folders with the new build's, update
`BUILD.txt`, re-apply the local change below, run `node test/test-server.js`,
push. Nothing else in the hub refers to their internals: the hub talks to them
over HTTP on localhost and rewrites the root-absolute links in their pages on
the way out.

## Local changes to upstream (keep these when updating)

- `pack/server/main.js`: `server.listen(...)` binds to `PACK_HOST` when set, so
  the child listens on 127.0.0.1 only. Upstream binds every interface.

## What the hub provides instead of the module's own

- Sign-in: the hub's PIN cookie gates every module page. The modules' own
  viewer passwords are left unset (`SLH_VIEWER_PASSWORD`, `PACK_PASSWORD`).
- Navigation: the hub injects its section bar at the top of every module page
  and hides the module's own nav links (its tools, feed pill and clock stay).
- The push doors stay the modules' own and need no hub cookie:
  `/stage/api/ingest`, `/stage/api/backup/*`, `/stage/api/feeder` (key
  `HUB_STAGE_KEY`, the same value as the host PC's cloud secret) and
  `/pack/api/drop` (key `HUB_PACK_KEY`, the same value as `pack.txt` key).
- `modules/stage/sample-data/` holds the three sample exports the upstream
  ships, used by `HUB_DEMO=1` and the tests. The WHTask sample is a copy of the
  order export (upstream's note), so picker numbers are empty in demo.
