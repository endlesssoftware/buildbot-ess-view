# Installing buildbot-ess-view

Each release on the GitHub
[Releases page](https://github.com/endlesssoftware/buildbot-ess-view/releases) has the
following files attached:

| File | Use |
| --- | --- |
| `buildbot_ess_view-<version>-py3-none-any.whl` | the package to install |
| `buildbot-ess-view-<version>-source.zip` | source, for reading or building yourself |

You only need the wheel (`.whl`). It is pure Python with static files and
works on any platform Buildbot runs on.

## Requirements

* A working Buildbot master with the web UI enabled (`c['www']` in
  `master.cfg`). It has been tested with Buildbot 4.3.0.
* Python 3.8 or newer. Use the same Python environment that runs the master.
* Shell access to the master host and permission to edit `master.cfg`.

## 1. Find the master's Python environment

The plugin must go into the environment that runs `buildbot`. If the master
runs from a virtualenv, activate that virtualenv first, or call its `pip`
directly:

    /path/to/venv/bin/pip --version

If you're not sure which environment that is, see which Python runs the
`buildbot` command:

    head -1 "$(command -v buildbot)"

In the steps below, `pip` means that environment's `pip`.

## 2. Install the wheel

**From the release URL** (the master host needs internet access):

    pip install https://github.com/endlesssoftware/buildbot-ess-view/releases/download/v0.2.0/buildbot_ess_view-0.2.0-py3-none-any.whl

**From a downloaded file.** Use this if the master is on an isolated network:
download the wheel on another machine, copy it to the master, then run:

    pip install ./buildbot_ess_view-0.2.0-py3-none-any.whl

With the GitHub CLI you can download the wheel like this:

    gh release download v0.2.0 -R endlesssoftware/buildbot-ess-view -p '*.whl'

The plugin needs nothing from the internet at run time. Bootstrap and its
icons are bundled.

Check that the install worked:

    pip show buildbot-ess-view

## 3. Enable the plugin in `master.cfg`

Add `ess_view` to the `www` plugins. The key must be exactly `ess_view`.

    c['www']['plugins']['ess_view'] = {}

If your config builds the `www` dict in one go, add the plugin there instead:

    c['www'] = {
        'port': 8010,
        'plugins': {
            'waterfall_view': {},
            'console_view': {},
            'grid_view': {},
            'ess_view': {},
        },
    }

The plugin takes no options. The stock web UI is not affected.

## 4. Reload the master

    buildbot checkconfig <masterdir>
    buildbot reconfig <masterdir>

If the view doesn't appear after a reconfig, restart the master
(`buildbot restart <masterdir>`). Buildbot does not always pick up a newly
installed web plugin on reconfig alone.

## 5. Open it

Browse to:

    <buildbotURL>plugins/ess_view/

where `<buildbotURL>` is the value of `c['buildbotURL']`, for example
`https://buildbot.example.com/plugins/ess_view/`. The trailing slash matters.

Use the same host name as `buildbotURL`. Buildbot checks control actions
(stop, rebuild, force, cancel) against it, so they are refused if you use
another name for the same server.

On a phone, use **Add to Home Screen** for an app-style icon.

## Making ESS View the default page

Buildbot always serves its own UI at `/` and has no setting to change that.
To open ESS View at `http://<host>/`, put a reverse proxy such as nginx in
front of Buildbot and have it redirect a bare `/` to `/plugins/ess_view/`.

ESS View links to the standard UI as `/?ui=standard`, so the redirect must
apply only when there is no query string. Otherwise those links lead back to
ESS View.

1. Make Buildbot listen only on localhost. In `master.cfg`:

       c['www']['port'] = 'tcp:8010:interface=127.0.0.1'

   Keep `c['buildbotURL']` set to the address people use, e.g.
   `http://buildbot.example.com/`.

2. Install nginx (`sudo apt install nginx` on Debian) and create
   `/etc/nginx/sites-available/buildbot`:

       server {
           listen 80;
           server_name buildbot.example.com;

           location = / {
               if ($args = "") { return 302 /plugins/ess_view/; }
               proxy_pass http://127.0.0.1:8010;
               include /etc/nginx/proxy_params;
           }

           location / {
               proxy_pass http://127.0.0.1:8010;
               include /etc/nginx/proxy_params;
               proxy_http_version 1.1;
               proxy_set_header Upgrade $http_upgrade;
               proxy_set_header Connection "upgrade";
               proxy_read_timeout 1h;
           }
       }

   The `Upgrade` and `Connection` headers pass the websocket through, which
   ESS View uses for live updates.

3. Enable the site and restart both:

       sudo ln -s /etc/nginx/sites-available/buildbot /etc/nginx/sites-enabled/
       sudo rm /etc/nginx/sites-enabled/default
       sudo nginx -t
       buildbot restart <masterdir>
       sudo systemctl restart nginx

Bookmarks to the standard UI without `?ui=standard`, such as
`http://<host>/#/builders`, now open ESS View instead.

## Upgrading

Install the new wheel over the old one:

    pip install --upgrade ./buildbot_ess_view-<new-version>-py3-none-any.whl
    buildbot restart <masterdir>

Then reload the page in the browser. On a phone you may need to close and
reopen the home-screen app.

## Uninstalling

1. Remove the `ess_view` line from `master.cfg`.
2. Run `pip uninstall buildbot-ess-view`.
3. Restart the master.

If you uninstall the package before removing the config line, the master
will fail to start.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Master fails to start with an error about plugin `ess_view` | The package isn't installed in the master's Python environment. Repeat step 1 and step 2 with the right `pip`. |
| `plugins/ess_view/` returns 404 | Check the `master.cfg` key is `ess_view`, then restart (not only reconfig) the master. Include the trailing slash in the URL. |
| Page loads but stays empty, or the status dot stays grey | Open the browser console. The page uses the master's `api/v2` and websocket, so check any reverse proxy passes websocket upgrades through. |
| Stop, rebuild or force fails with a permission or origin error | Log in under **More**, or for OAuth log in through the standard UI. Check your `authz` rules. Browse using the host name in `buildbotURL`. |
| Pages sometimes show "Buildbot did not respond in time" on Buildbot 4.3.x | See [Stalled API responses on Buildbot 4.3](#stalled-api-responses-on-buildbot-43). |

### Stalled API responses on Buildbot 4.3

Buildbot 4.3.0 writes REST API responses from a worker thread, which Twisted
doesn't support. Larger responses (roughly 25 KB and up) can stop part-way and
never finish. This affects the standard UI too. ESS View gives up after 30
seconds and shows "Buildbot did not respond in time". The database isn't
involved, so changing from SQLite won't help.

The bug is fixed in Buildbot 4.4.0
([buildbot/buildbot#9260](https://github.com/buildbot/buildbot/pull/9260)).
Until you can upgrade, add this to the end of `master.cfg`. It only applies to
4.3.x, and it should be removed after upgrading:

```python
# Buildbot 4.3.0 writes REST responses from a worker thread, which can leave
# large responses stalled part-way. Fixed upstream in 4.4.0 (PR #9260).
# Encode in the thread, write from the reactor. Remove after upgrading.
import buildbot as _bb, buildbot.www.rest as _bb_rest
from twisted.internet import reactor as _reactor
if _bb.version.startswith("4.3."):
    def _write_json_data(request, encoder, data):
        body = encoder.encode(data).encode("utf-8")
        def send():
            if _bb_rest._is_request_finished(request):
                return
            request.setHeader(b"content-length", str(len(body)).encode())
            if request.method != b"HEAD":
                request.write(body)
        _reactor.callFromThread(send)  # queued ahead of the thread result, so runs before finish()
    _bb_rest.V2RootResource._write_json_data = staticmethod(_write_json_data)
```

Then run `buildbot checkconfig` and reload the master. If the master runs
under systemd with `buildbot start --nodaemon`, there is no `twistd.pid` and
`buildbot reconfig` fails; send the process a SIGHUP instead:

    kill -HUP $(systemctl show -p MainPID --value buildbot-master)
