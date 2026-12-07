"""Buildbot ESS View: a Bootstrap-based dashboard for phones and desktops.

Enable in master.cfg with::

    c['www']['plugins']['ess_view'] = {}

and browse to <buildbotURL>plugins/ess_view/
"""

from buildbot.www.plugin import Application

# ui=False: this is a standalone page served from /plugins/ess_view/. It is not
# injected into the stock React UI, so it cannot affect it.
ep = Application(__name__, "Buildbot ESS View (Bootstrap)", ui=False)
