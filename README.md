# buildbot-ess-view

A Bootstrap 5 front end for Buildbot, designed for phones and scaling up to
desktop. It is a standard Buildbot `www` plugin: a static single-page app
served by the master that talks to the master's own REST API (`api/v2`) and
websocket. The stock UI is untouched and stays available.

Developed and tested against Buildbot 4.3.0 (Python 3.13, Twisted 26.10).

## Install

Download the wheel from the
[latest release](https://github.com/endlesssoftware/buildbot-ess-view/releases/latest)
and, on the master host, in the same Python environment as Buildbot:

    pip install buildbot_ess_view-0.1.1-py3-none-any.whl

In `master.cfg`, add the plugin to the existing `www` plugins:

    c['www']['plugins']['ess_view'] = {}

Then restart the master and browse to `<buildbotURL>plugins/ess_view/`.
On a phone, use "Add to Home Screen" to get an app-style icon.

See [INSTALL.md](INSTALL.md) for full instructions, including offline
installs, upgrading and troubleshooting.

## What it shows

* **Home** - running builds, pending requests, failing builders, workers
  connected; failing-now, running and recent build lists.
* **Builders** - every builder with its last eight builds as coloured
  squares; filter by name/tag, or show only failing / running.
* **Builder** - force-build buttons (one per ForceScheduler, with the
  scheduler's own form fields), pending requests, build history, workers.
* **Build** - result, reason, branch/revision, worker, owners; steps with
  durations; source stamps; changes; all properties. Failed steps open
  automatically and show the tail of their log inline. Stop / Rebuild.
* **Log viewer** - last 500 lines first, load earlier on demand, follows
  running logs, stdout/stderr/header colouring, wrap toggle, raw download,
  and a "next error" button (matches `error`, `fatal`, `failed` and VMS
  style `%FAC-E-IDENT` / `%FAC-F-IDENT` messages).
* **Pending** - unclaimed build requests, with cancel.
* **Workers** - connected / paused / offline, running count, worker info;
  pause, resume and graceful stop.
* **Changes** - recent changes with comments, files and revision link.
* **Grid** - builders against recent revisions, newest first, one coloured
  square per build; tap a column heading for the commit. Filter by builder
  name or branch.
* **Console** - recent revisions as cards, each with a chip per builder
  showing that builder's latest result for it. Filter by branch.
* **More** - Grid and Console (on a phone; they're in the sidebar on a
  desktop), log in/out, refresh interval, light/dark theme, schedulers,
  masters, versions, link to the standard UI.

On screens 992px and wider the bottom tab bar becomes a left sidebar, lists
flow into multiple columns and the build page shows steps beside the summary.

## Notes

* **Auth** - it uses the master's normal session cookie and `authz` rules.
  With user/password style auth there is a login form under More; with OAuth
  log in through the standard UI first. Control actions the user may not
  perform are refused by the master and reported as such.
* **Live updates** - events arrive over the master's websocket (green dot in
  the top bar); a polling timer (default 10 s) is the fallback.
* **No external requests** - Bootstrap 5.3 and Bootstrap Icons are bundled
  in `static/vendor`, so it works on an isolated network.
* **No build step** - `static/app.js` is plain JavaScript; edit and reload.
* **Sub-path / reverse proxy** - URLs are derived from the page's own
  location, so a master served under a path prefix works.
* The control POSTs are checked by Buildbot against `buildbotURL`, so browse
  using the same host name that `buildbotURL` names.

## Layout

    buildbot_ess_view/__init__.py     entry point (buildbot.www: ess_view)
    buildbot_ess_view/VERSION
    buildbot_ess_view/static/         index.html, app.js, app.css, vendor/

Licence: GPL-2.0, matching Buildbot. Bundled Bootstrap and Bootstrap Icons
are MIT licensed.
