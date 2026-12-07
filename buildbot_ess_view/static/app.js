/* Buildbot ESS View - a Bootstrap front end over the Buildbot REST API (api/v2).
 * No build step: plain JavaScript, served as static files by the plugin. */
(function () {
  'use strict';

  // ---------------------------------------------------------------- basics
  // The plugin is served from <buildbotURL>plugins/<name>/, so the master's
  // root is whatever precedes that (handles reverse-proxy sub-paths too).
  const ROOT = location.pathname.replace(/plugins\/[^/]+\/.*$/, '');
  const API = ROOT + 'api/v2/';
  // Marked so a proxy redirecting a bare / to this view lets the stock UI through.
  const STD_UI = ROOT + '?ui=standard';
  const $ = (s, el) => (el || document).querySelector(s);
  const main = $('#main'), toolbar = $('#toolbar');

  const RESULTS = ['success', 'warnings', 'failure', 'skipped', 'exception', 'retry', 'cancelled'];
  const BAD = [2, 4];

  const settings = Object.assign({ interval: 10, theme: 'auto', showInactive: false, wrap: true }, loadSettings());
  function loadSettings() {
    try { return JSON.parse(localStorage.getItem('bb-ess-view') || '{}'); } catch (e) { return {}; }
  }
  function saveSettings() {
    try { localStorage.setItem('bb-ess-view', JSON.stringify(settings)); } catch (e) { /* private mode */ }
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const now = () => Date.now() / 1000;

  function fmtDur(s) {
    if (s == null || isNaN(s)) return '';
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
    if (m) return m + 'm ' + String(sec).padStart(2, '0') + 's';
    return sec + 's';
  }
  function fmtAgo(ts) {
    if (!ts) return '';
    const d = Math.max(0, now() - ts);
    if (d < 60) return Math.floor(d) + 's ago';
    if (d < 3600) return Math.floor(d / 60) + 'm ago';
    if (d < 86400) return Math.floor(d / 3600) + 'h ago';
    return Math.floor(d / 86400) + 'd ago';
  }
  function fmtTime(ts) {
    if (!ts) return '';
    return new Date(ts * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  }
  const rclass = (o) => (o.complete === false || o.results == null) ? 'running' : (RESULTS[o.results] || 'exception');
  const rbadge = (o, extra) => `<span class="badge rbadge r-${rclass(o)} ${extra || ''}">${rclass(o)}</span>`;
  const propVal = (props, name) => (props && props[name] ? props[name][0] : undefined);
  function shortRev(r) {
    if (r == null || r === '') return '';
    if (typeof r === 'object') return Object.values(r).filter(Boolean).map(shortRev).join(', ');
    r = String(r);
    return /^[0-9a-f]{12,}$/i.test(r) ? r.slice(0, 8) : r;
  }

  // ---------------------------------------------------------------- API
  async function api(path, params) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      (Array.isArray(v) ? v : [v]).forEach((x) => q.append(k, x));
    }
    const qs = q.toString();
    // A stalled request would hold up every later refresh, so give up after 30 s
    // (headers or body); the next refresh retries.
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
    try {
      const r = await fetch(API + path + (qs ? '?' + qs : ''), { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: ctl.signal });
      if (!r.ok) {
        let msg = r.status + ' ' + r.statusText;
        try { const j = await r.json(); if (j.error) msg = typeof j.error === 'string' ? j.error : (j.error.message || msg); } catch (e) { /* not json */ }
        throw new Error(msg);
      }
      return await r.json();
    } catch (e) {
      throw ctl.signal.aborted ? new Error('Buildbot did not respond in time') : e;
    } finally { clearTimeout(timer); }
  }
  // Collection endpoints return {<name>: [...], meta: {...}}
  async function list(path, params) {
    const j = await api(path, params);
    const k = Object.keys(j).find((x) => x !== 'meta');
    return j[k] || [];
  }
  const one = async (path, params) => (await list(path, params))[0];

  let rpcId = 0;
  async function rpc(path, method, params) {
    const r = await fetch(API + path, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, id: ++rpcId, params: params || {} }),
    });
    let j = null;
    try { j = await r.json(); } catch (e) { /* empty */ }
    if (!r.ok || (j && j.error)) {
      let msg = (j && j.error && (j.error.message || j.error)) || (r.status + ' ' + r.statusText);
      if (r.status === 403) msg = 'Not authorised (' + msg + '). Log in under More.';
      throw new Error(msg);
    }
    return j ? j.result : null;
  }

  let builderCache = null, builderCacheAt = 0;
  async function builderMap() {
    if (!builderCache || now() - builderCacheAt > 30) {
      const bs = await list('builders');
      builderCache = {};
      bs.forEach((b) => { builderCache[b.builderid] = b; });
      builderCacheAt = now();
    }
    return builderCache;
  }
  let configCache = null;
  async function getConfig() {
    if (!configCache) {
      const r = await fetch(ROOT + 'config', { credentials: 'same-origin' });
      configCache = r.ok ? await r.json() : {};
    }
    return configCache;
  }

  // ---------------------------------------------------------------- UI helpers
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast align-items-center border-0 text-bg-' + (kind || 'dark');
    el.innerHTML = `<div class="d-flex"><div class="toast-body">${esc(msg)}</div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button></div>`;
    $('#toasts').appendChild(el);
    el.addEventListener('hidden.bs.toast', () => el.remove());
    new bootstrap.Toast(el, { delay: kind === 'danger' ? 7000 : 3000 }).show();
  }
  const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;
  const section = (t, right) => `<div class="section-title"><span>${esc(t)}</span>${right || ''}</div>`;

  // Collapse state survives re-renders: views ask isOpen(id, default).
  const openState = new Map();
  const isOpen = (id, def) => (openState.has(id) ? openState.get(id) : !!def);
  document.addEventListener('show.bs.collapse', (e) => { if (e.target.id) { openState.set(e.target.id, true); bump(50); } });
  document.addEventListener('hide.bs.collapse', (e) => { if (e.target.id) openState.set(e.target.id, false); });

  const PROPS = ['branch', 'revision', 'got_revision', 'owners'];
  function buildMeta(b) {
    const p = b.properties || {};
    const bits = [];
    const branch = propVal(p, 'branch');
    const rev = shortRev(propVal(p, 'got_revision') || propVal(p, 'revision'));
    if (branch) bits.push('<i class="bi bi-git"></i> ' + esc(branch));
    if (rev) bits.push('<span class="mono">' + esc(rev) + '</span>');
    if (b.complete) {
      bits.push(fmtAgo(b.complete_at));
      bits.push('took ' + fmtDur(b.complete_at - b.started_at));
    } else {
      bits.push('running ' + fmtDur(now() - b.started_at));
    }
    return bits.join(' &middot; ');
  }
  function buildItem(b, bmap, noName) {
    const name = noName ? '' : esc((bmap[b.builderid] || {}).name || 'builder ' + b.builderid) + ' ';
    return `<a class="list-group-item list-group-item-action rbar r-${rclass(b)}" href="#/builders/${b.builderid}/builds/${b.number}">
      <div class="d-flex justify-content-between gap-2">
        <div class="fw-semibold text-truncate">${name}#${b.number}</div>${rbadge(b, 'align-self-start')}
      </div>
      <div class="small text-truncate">${esc(b.state_string)}</div>
      <div class="meta text-truncate">${buildMeta(b)}</div></a>`;
  }
  function kv(rows) {
    return '<dl class="kv">' + rows.filter((r) => r && r[1] != null && r[1] !== '')
      .map((r) => `<dt>${esc(r[0])}</dt><dd>${r[2] ? r[1] : esc(r[1])}</dd>`).join('') + '</dl>';
  }
  const card = (body, cls) => `<div class="card ${cls || ''}"><div class="card-body p-3">${body}</div></div>`;

  // ---------------------------------------------------------------- views
  // A view is {tab, title, back, toolbar?(), render(): Promise<html>} or, for
  // the log viewer, {mount(), tick()} which manages its own DOM.

  async function recentBuilds(limit) {
    return list('builds', { order: '-buildid', limit: limit || 150, property: PROPS });
  }

  function homeView() {
    return {
      tab: 'home', title: null,
      async render() {
        const [bmap, builds, pend, workers] = await Promise.all([
          builderMap(), recentBuilds(), list('buildrequests', { claimed: false, complete: false }), list('workers'),
        ]);
        const running = builds.filter((b) => !b.complete).sort((a, b) => a.started_at - b.started_at);
        const done = builds.filter((b) => b.complete).sort((a, b) => b.complete_at - a.complete_at).slice(0, 20);
        const latest = {};
        builds.forEach((b) => { if (b.complete && !latest[b.builderid]) latest[b.builderid] = b; });
        const failing = Object.values(latest).filter((b) => BAD.includes(b.results) && bmap[b.builderid] && bmap[b.builderid].masterids.length);
        const conn = workers.filter((w) => w.connected_to.length).length;
        const stat = (href, num, lbl, cls) => `<div class="col-6 col-lg-3"><a class="stat card" href="${href}"><div class="card-body p-3">
          <div class="num ${cls || ''}">${num}</div><div class="lbl">${lbl}</div></div></a></div>`;
        let h = '<div class="row g-2">' +
          stat('#/builders/f/running', running.length, 'Running builds', running.length ? 'text-primary' : '') +
          stat('#/pending', pend.length, 'Pending requests', pend.length ? 'text-warning-emphasis' : '') +
          stat('#/builders/f/failing', failing.length, 'Failing builders', failing.length ? 'text-danger' : 'text-success') +
          stat('#/workers', conn + '<span class="fs-6 text-secondary"> / ' + workers.length + '</span>', 'Workers connected', conn < workers.length ? 'text-warning-emphasis' : '') +
          '</div>';
        if (failing.length) {
          h += section('Failing now') + '<div class="list-group grid-lg">' + failing.map((b) => buildItem(b, bmap)).join('') + '</div>';
        }
        if (running.length) {
          h += section('Running') + '<div class="list-group grid-lg">' + running.map((b) => buildItem(b, bmap)).join('') + '</div>';
        }
        h += section('Recent builds') + (done.length
          ? '<div class="list-group grid-lg">' + done.map((b) => buildItem(b, bmap)).join('') + '</div>' : empty('No builds yet'));
        return h;
      },
    };
  }

  const fillCache = new Map(); // builderid -> builds, for builders absent from the recent window
  function buildersView(filter) {
    const v = {
      tab: 'builders', title: 'Builders', q: '', filter: filter || 'all', data: null,
      toolbar() {
        const pill = (f, t) => `<input type="radio" class="btn-check" name="bf" id="bf-${f}" value="${f}" ${v.filter === f ? 'checked' : ''}>
          <label class="btn btn-sm btn-outline-secondary" for="bf-${f}">${t}</label>`;
        return `<div class="d-flex gap-2"><input id="bq" type="search" class="form-control form-control-sm" placeholder="Filter by name or tag" autocomplete="off">
          <div class="btn-group flex-shrink-0" role="group">${pill('all', 'All')}${pill('failing', 'Failing')}${pill('running', 'Running')}</div></div>`;
      },
      async render() {
        const [bmap, builds] = await Promise.all([builderMap(), recentBuilds(250)]);
        const by = {};
        builds.forEach((b) => { (by[b.builderid] = by[b.builderid] || []).push(b); });
        const all = Object.values(bmap).filter((b) => settings.showInactive || b.masterids.length);
        const missing = all.filter((b) => !by[b.builderid] && !fillCache.has(b.builderid));
        for (let i = 0; i < missing.length; i += 6) {
          await Promise.all(missing.slice(i, i + 6).map(async (b) => {
            fillCache.set(b.builderid, await list('builders/' + b.builderid + '/builds', { order: '-number', limit: 8, property: PROPS }));
          }));
        }
        all.forEach((b) => { if (!by[b.builderid]) by[b.builderid] = fillCache.get(b.builderid) || []; });
        v.data = { all, by };
        return v.paint();
      },
      paint() {
        if (!v.data) return '';
        const q = v.q.trim().toLowerCase();
        let n = 0;
        const rows = v.data.all.slice().sort((a, b) => a.name.localeCompare(b.name)).map((b) => {
          const bs = v.data.by[b.builderid].slice(0, 8);
          const last = bs.find((x) => x.complete), run = bs.find((x) => !x.complete);
          if (q && !(b.name.toLowerCase().includes(q) || (b.tags || []).some((t) => t.toLowerCase().includes(q)))) return '';
          if (v.filter === 'failing' && !(last && BAD.includes(last.results))) return '';
          if (v.filter === 'running' && !run) return '';
          n++;
          const head = run || last;
          const sq = bs.map((x) => `<span class="sq r-${rclass(x)}">${x.number}</span>`).join('');
          const tags = (b.tags || []).map((t) => `<span class="badge text-bg-secondary bg-opacity-50 fw-normal">${esc(t)}</span>`).join(' ');
          return `<a class="list-group-item list-group-item-action rbar r-${head ? rclass(head) : 'pending'}" href="#/builders/${b.builderid}">
            <div class="d-flex justify-content-between gap-2"><span class="fw-semibold text-truncate">${esc(b.name)}</span>
              <span class="meta flex-shrink-0">${run ? 'running' : (last ? fmtAgo(last.complete_at) : 'no builds')}</span></div>
            ${head ? `<div class="small text-truncate">${esc(head.state_string)}</div>` : ''}
            <div class="d-flex justify-content-between align-items-end gap-2 mt-1"><div class="d-flex gap-1">${sq}</div><div class="text-end">${tags}</div></div></a>`;
        }).join('');
        return n ? '<div class="list-group grid-lg">' + rows + '</div>' : empty('No builders match');
      },
    };
    return v;
  }

  function builderView(id) {
    const v = {
      tab: 'builders', title: 'Builder', back: '#/builders', limit: 25,
      async render() {
        const [b, builds, reqs, fss, workers] = await Promise.all([
          one('builders/' + id), list('builders/' + id + '/builds', { order: '-number', limit: v.limit, property: PROPS }),
          list('buildrequests', { builderid: id, claimed: false, complete: false, order: 'submitted_at' }),
          list('forceschedulers'), list('workers'),
        ]);
        if (!b) return empty('Builder not found');
        setTitle(b.name);
        v.fss = fss.filter((f) => f.builder_names.includes(b.name));
        const ws = workers.filter((w) => w.configured_on.some((c) => c.builderid === +id));
        let h = '';
        const tags = (b.tags || []).map((t) => `<span class="badge text-bg-secondary">${esc(t)}</span>`).join(' ');
        if (b.description || tags) h += card((b.description ? `<div class="mb-1">${esc(b.description)}</div>` : '') + tags, 'mb-2');
        if (v.fss.length) {
          h += '<div class="d-grid gap-2 mb-1">' + v.fss.map((f, i) =>
            `<button class="btn btn-primary" data-action="force" data-i="${i}"><i class="bi bi-play-fill"></i> ${esc(f.button_name || f.label || f.name)}</button>`).join('') + '</div>';
        }
        if (reqs.length) {
          h += section('Pending (' + reqs.length + ')') + '<div class="list-group">' + reqs.map((r) =>
            `<div class="list-group-item rbar r-pending d-flex justify-content-between align-items-center">
              <div><div class="fw-semibold">Request ${r.buildrequestid}</div><div class="meta">waiting ${fmtDur(now() - r.submitted_at)} &middot; priority ${r.priority}</div></div>
              <button class="btn btn-sm btn-outline-danger" data-action="cancel-req" data-id="${r.buildrequestid}">Cancel</button></div>`).join('') + '</div>';
        }
        h += section('Builds');
        h += builds.length ? '<div class="list-group grid-lg">' + builds.map((x) => buildItem(x, {}, true)).join('') + '</div>' : empty('No builds yet');
        if (builds.length >= v.limit) h += '<div class="d-grid mt-2"><button class="btn btn-outline-secondary btn-sm" data-action="more-builds">Show more</button></div>';
        h += section('Workers') + (ws.length ? '<div class="list-group grid-lg">' + ws.map(workerItem).join('') + '</div>' : empty('No workers configured'));
        h += fullUiLink('#/builders/' + id);
        return h;
      },
    };
    return v;
  }

  function buildView(builderid, number) {
    const v = {
      tab: 'builders', title: 'Build #' + number, back: '#/builders/' + builderid,
      logs: new Map(), tails: new Map(), br: null, bset: null, build: null,
      async render() {
        const [bmap, b, latest] = await Promise.all([builderMap(), one('builders/' + builderid + '/builds/' + number, { property: '*' })
          .catch((e) => { if (/not found/i.test(e.message)) return null; throw e; }),
          one('builders/' + builderid + '/builds', { order: '-number', limit: 1, field: 'number' }).catch(() => null)]);
        if (!b) return empty('Build #' + number + ' not found') + `<div class="text-center"><a href="#/builders/${builderid}">Back to the builder</a></div>`;
        v.build = b;
        const bname = (bmap[builderid] || {}).name || 'builder ' + builderid;
        setTitle(bname + ' #' + number);
        const [steps, changes, worker] = await Promise.all([
          list('builds/' + b.buildid + '/steps'), list('builds/' + b.buildid + '/changes').catch(() => []),
          b.workerid != null ? one('workers/' + b.workerid).catch(() => null) : null,
        ]);
        if (!v.br && b.buildrequestid != null) {
          try {
            v.br = await one('buildrequests/' + b.buildrequestid);
            if (v.br) v.bset = await one('buildsets/' + v.br.buildsetid);
          } catch (e) { /* optional detail */ }
        }
        // Logs are fetched only for steps that are open; failed and running steps open by default.
        const visible = steps.filter((s) => !s.hidden);
        const defOpen = (s) => !s.complete || BAD.includes(s.results);
        await Promise.all(visible.filter((s) => isOpen('step-' + s.stepid, defOpen(s))).map(async (s) => {
          if (!s.complete || !v.logs.has(s.stepid)) v.logs.set(s.stepid, await list('steps/' + s.stepid + '/logs'));
          if (BAD.includes(s.results) && !v.tails.has(s.stepid)) {
            const logs = v.logs.get(s.stepid) || [];
            const lg = logs.find((l) => l.type === 's' && l.num_lines) || logs.find((l) => l.type !== 'h' && l.num_lines);
            if (lg) {
              // Prefer the command's own output over Buildbot's header lines (environment dump etc.)
              const off = Math.max(0, lg.num_lines - 60);
              const ch = await list('logs/' + lg.logid + '/contents', { offset: off, limit: lg.num_lines - off });
              const all = parseLines(ch, lg.type), out = all.filter((l) => l.s !== 'h');
              v.tails.set(s.stepid, { log: lg, lines: (out.length ? out : all).slice(-12) });
            } else v.tails.set(s.stepid, null);
          }
        }));

        const p = b.properties || {};
        const owners = [].concat(propVal(p, 'owners') || [], propVal(p, 'owner') || []).filter((x, i, a) => x && a.indexOf(x) === i);
        let h = `<div class="build-grid"><div class="bg-a"><div class="card rbar r-${rclass(b)} mb-2"><div class="card-body p-3">
          <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
            <div class="fw-semibold">${esc(b.state_string)}</div>${rbadge(b, 'fs-6')}</div>` +
          kv([
            ['Reason', (v.bset && v.bset.reason) || propVal(p, 'reason')],
            ['Branch', propVal(p, 'branch')],
            ['Revision', shortRev(propVal(p, 'got_revision') || propVal(p, 'revision'))],
            ['Started', fmtTime(b.started_at) + ' (' + fmtAgo(b.started_at) + ')'],
            ['Duration', b.complete ? fmtDur(b.complete_at - b.started_at) : fmtDur(now() - b.started_at) + ' so far'],
            ['Worker', worker ? `<a href="#/workers/${worker.workerid}">${esc(worker.name)}</a>` : null, true],
            ['Owners', owners.join(', ')],
            ['Scheduler', propVal(p, 'scheduler')],
          ]) + '</div></div>';
        h += '<div class="d-flex gap-2 mb-1">' + (b.complete
          ? `<button class="btn btn-outline-primary flex-fill" data-action="rebuild"><i class="bi bi-arrow-repeat"></i> Rebuild</button>`
          : `<button class="btn btn-outline-danger flex-fill" data-action="stop"><i class="bi bi-stop-fill"></i> Stop build</button>`) +
          navBtn(number > 1, `#/builders/${builderid}/builds/${number - 1}`, 'Previous build', 'chevron-left') +
          navBtn(!latest || latest.number > number, `#/builders/${builderid}/builds/${+number + 1}`, 'Next build', 'chevron-right') + '</div>';

        h += '</div><div class="bg-steps">' + section('Steps (' + visible.length + ')') + '<div class="list-group">' + visible.map((s) => {
          const sid = 'step-' + s.stepid, open = isOpen(sid, defOpen(s));
          const dur = s.started_at ? (s.complete ? fmtDur(s.complete_at - s.started_at) : fmtDur(now() - s.started_at)) : '';
          let body = '';
          if (open) {
            const logs = v.logs.get(s.stepid) || [];
            const tail = v.tails.get(s.stepid);
            if (tail) {
              body += `<div class="log wrap mb-2">${tail.lines.map(lineHtml).join('')}</div>`;
            }
            body += '<div class="d-flex flex-wrap gap-2">' + logs.map((l) =>
              `<a class="btn btn-sm btn-outline-secondary" href="#/logs/${l.logid}"><i class="bi bi-file-earmark-text"></i> ${esc(l.name)}
                <span class="badge text-bg-secondary">${l.num_lines}</span></a>`).join('') +
              (s.urls || []).map((u) => `<a class="btn btn-sm btn-outline-primary" target="_blank" rel="noopener" href="${esc(u.url)}"><i class="bi bi-box-arrow-up-right"></i> ${esc(u.name)}</a>`).join('') + '</div>';
            if (!logs.length && !(s.urls || []).length) body += '<div class="meta">No logs</div>';
          }
          return `<div class="list-group-item rbar r-${s.started_at ? rclass(s) : 'pending'} p-0">
            <div class="step-head d-flex align-items-center gap-2 px-3 py-2" data-bs-toggle="collapse" data-bs-target="#${sid}" aria-expanded="${open}" role="button">
              <i class="bi bi-chevron-right chev small"></i>
              <div class="flex-grow-1" style="min-width:0"><div class="fw-semibold text-truncate">${s.number}. ${esc(s.name)}</div>
                <div class="meta text-truncate">${esc(s.state_string)}</div></div>
              <span class="meta flex-shrink-0">${dur}</span></div>
            <div class="collapse ${open ? 'show' : ''}" id="${sid}"><div class="px-3 pb-3">${body}</div></div></div>`;
        }).join('') + '</div></div><div class="bg-b">';

        const ss = (v.bset && v.bset.sourcestamps) || [];
        if (ss.length) {
          h += section('Source') + '<div class="list-group">' + ss.map((s) => `<div class="list-group-item">` + kv([
            ['Codebase', s.codebase], ['Repository', s.repository], ['Project', s.project], ['Branch', s.branch],
            ['Revision', s.revision ? '<span class="mono">' + esc(s.revision) + '</span>' : '', true],
          ]) + '</div>').join('') + '</div>';
        }
        if (changes.length) h += section('Changes (' + changes.length + ')') + '<div class="list-group">' + changes.map(changeItem).join('') + '</div>';

        const names = Object.keys(p).sort();
        const po = isOpen('props', false);
        h += `<div class="section-title" data-bs-toggle="collapse" data-bs-target="#props" aria-expanded="${po}" role="button">
            <span><i class="bi bi-chevron-right chev"></i> Properties (${names.length})</span></div>
          <div class="collapse ${po ? 'show' : ''}" id="props"><div class="list-group">` + names.map((n) => {
          const val = p[n][0];
          return `<div class="list-group-item py-2"><div class="d-flex justify-content-between gap-2"><span class="fw-semibold small">${esc(n)}</span><span class="meta">${esc(p[n][1])}</span></div>
            <div class="mono" style="word-break:break-all">${esc(typeof val === 'string' ? val : JSON.stringify(val))}</div></div>`;
        }).join('') + '</div></div>';
        h += '</div></div>' + fullUiLink('#/builders/' + builderid + '/builds/' + number);
        return h;
      },
    };
    return v;
  }

  // ----- logs
  const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
  // Compiler/linker style failures, including VMS %FAC-E-IDENT / %FAC-F-IDENT messages.
  const ERR = /(\berror\b|\bfatal\b|\bfailed\b|%[A-Z0-9$_]+-[EF]-[A-Z0-9$_]+)/i;
  function parseLines(chunks, type) {
    const out = [];
    chunks.forEach((c) => {
      let t = c.content;
      if (t.endsWith('\n')) t = t.slice(0, -1);
      t.split('\n').forEach((ln) => {
        let s = 'o';
        if (type === 's') { s = ln.charAt(0) || 'o'; ln = ln.slice(1); }
        out.push({ s, t: ln.replace(ANSI, '') });
      });
    });
    return out;
  }
  const lineHtml = (l) => `<span class="ln ${l.s === 'e' ? 'e' : l.s === 'h' ? 'h' : ''}${l.s !== 'h' && ERR.test(l.t) ? ' hit' : ''}">${esc(l.t)}</span>`;

  function logView(logid) {
    const CHUNK = 500;
    const v = {
      tab: 'builders', title: 'Log', back: '#/builders', from: 0, to: 0, log: null, follow: true, hit: -1,
      async mount() {
        const lg = await one('logs/' + logid);
        if (!lg) { main.innerHTML = empty('Log not found'); return; }
        v.log = lg;
        setTitle(lg.name);
        try {
          const step = await one('steps/' + lg.stepid);
          const b = await one('builds/' + step.buildid);
          setBack('#/builders/' + b.builderid + '/builds/' + b.number);
          setTitle(step.name + ' / ' + lg.name);
        } catch (e) { /* keep default back */ }
        const raw = API + 'logs/' + logid + '/raw';
        if (lg.type === 'h') {
          const ch = await list('logs/' + logid + '/contents');
          main.innerHTML = '<iframe class="htmllog" sandbox></iframe>' +
            `<div class="d-grid mt-2"><a class="btn btn-outline-secondary btn-sm" href="${raw}">Download</a></div>`;
          $('iframe', main).srcdoc = ch.map((c) => c.content).join('');
          v.to = lg.num_lines;
          return;
        }
        toolbar.innerHTML = `<div class="d-flex gap-2 align-items-center">
          <span class="meta flex-grow-1" id="lcount"></span>
          <button class="btn btn-sm btn-outline-danger" data-action="log-err" title="Next error"><i class="bi bi-exclamation-triangle"></i></button>
          <button class="btn btn-sm btn-outline-secondary ${settings.wrap ? 'active' : ''}" data-action="log-wrap" title="Wrap lines"><i class="bi bi-text-wrap"></i></button>
          <button class="btn btn-sm btn-outline-secondary" data-action="log-top" title="Top"><i class="bi bi-chevron-bar-up"></i></button>
          <button class="btn btn-sm btn-outline-secondary" data-action="log-bottom" title="Bottom"><i class="bi bi-chevron-bar-down"></i></button>
          <a class="btn btn-sm btn-outline-secondary" href="${raw}" title="Download"><i class="bi bi-download"></i></a></div>`;
        main.innerHTML = `<div class="d-grid mb-2 d-none" id="earlier"><button class="btn btn-outline-secondary btn-sm" data-action="log-earlier"></button></div>
          <div class="log ${settings.wrap ? 'wrap' : ''}" id="log"></div>`;
        if (!lg.complete) v.timer = setInterval(() => { if (!document.hidden) refresh(); }, 2500);
        v.from = v.to = Math.max(0, lg.num_lines - CHUNK);
        await v.append();
        window.scrollTo(0, document.body.scrollHeight);
      },
      status() {
        const c = $('#lcount');
        if (c) c.textContent = (v.from ? 'lines ' + (v.from + 1) + '–' + v.to : v.to + ' lines') + ' of ' + v.log.num_lines + (v.log.complete ? '' : ' · live');
        const e = $('#earlier');
        if (e) { e.classList.toggle('d-none', v.from === 0); $('button', e).textContent = 'Load ' + Math.min(CHUNK * 2, v.from) + ' earlier lines'; }
      },
      async append() {
        if (v.log.num_lines > v.to) {
          const ch = await list('logs/' + logid + '/contents', { offset: v.to, limit: v.log.num_lines - v.to });
          const lines = parseLines(ch, v.log.type);
          $('#log').insertAdjacentHTML('beforeend', lines.map(lineHtml).join(''));
          v.to += lines.length;
        }
        v.status();
      },
      async earlier() {
        const n = Math.min(CHUNK * 2, v.from);
        const ch = await list('logs/' + logid + '/contents', { offset: v.from - n, limit: n });
        const el = $('#log'), before = document.body.scrollHeight;
        el.insertAdjacentHTML('afterbegin', parseLines(ch, v.log.type).map(lineHtml).join(''));
        v.from -= n;
        v.status();
        window.scrollBy(0, document.body.scrollHeight - before);
      },
      async tick() {
        if (!v.log || v.log.complete || v.log.type === 'h') return;
        const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
        v.log = (await one('logs/' + logid)) || v.log;
        await v.append();
        if (atBottom) window.scrollTo(0, document.body.scrollHeight);
      },
      nextErr() {
        const hits = main.querySelectorAll('.ln.hit');
        if (!hits.length) { toast('No error lines in the loaded part of the log'); return; }
        v.hit = (v.hit + 1) % hits.length;
        hits[v.hit].scrollIntoView({ block: 'center' });
        toast('Error line ' + (v.hit + 1) + ' of ' + hits.length);
      },
    };
    return v;
  }

  // ----- workers
  function workerState(w) {
    if (!w.connected_to.length) return ['failure', 'offline'];
    if (w.graceful) return ['warnings', 'shutting down'];
    if (w.paused) return ['warnings', 'paused'];
    return ['success', 'connected'];
  }
  function workerItem(w, busy) {
    const [rc, label] = workerState(w);
    const info = w.workerinfo || {};
    const n = (busy && busy[w.workerid]) || 0;
    return `<a class="list-group-item list-group-item-action rbar r-${rc}" href="#/workers/${w.workerid}">
      <div class="d-flex justify-content-between gap-2"><span class="fw-semibold text-truncate">${esc(w.name)}</span>
        <span class="badge rbadge r-${rc} align-self-start">${label}</span></div>
      <div class="meta text-truncate">${[n ? n + ' running' : '', info.version ? 'v' + esc(info.version) : '', esc((info.host || '').split('\n')[0])].filter(Boolean).join(' &middot; ')}</div></a>`;
  }
  function workersView() {
    return {
      tab: 'workers', title: 'Workers',
      async render() {
        const [ws, running] = await Promise.all([list('workers'), list('builds', { complete: false })]);
        const busy = {};
        running.forEach((b) => { busy[b.workerid] = (busy[b.workerid] || 0) + 1; });
        const act = ws.filter((w) => settings.showInactive || w.configured_on.length || w.connected_to.length);
        act.sort((a, b) => (a.connected_to.length ? 1 : 0) - (b.connected_to.length ? 1 : 0) || a.name.localeCompare(b.name));
        return act.length ? '<div class="list-group grid-lg">' + act.map((w) => workerItem(w, busy)).join('') + '</div>' : empty('No workers');
      },
    };
  }
  function workerView(id) {
    const v = {
      tab: 'workers', title: 'Worker', back: '#/workers',
      async render() {
        const [w, bmap, builds] = await Promise.all([one('workers/' + id), builderMap(),
          list('builds', { workerid: id, order: '-buildid', limit: 20, property: PROPS })]);
        if (!w) return empty('Worker not found');
        v.w = w;
        setTitle(w.name);
        const [rc, label] = workerState(w);
        const info = w.workerinfo || {};
        const extra = Object.keys(info).filter((k) => !['admin', 'host', 'version', 'access_uri'].includes(k) && typeof info[k] !== 'object').map((k) => [k, String(info[k])]);
        let h = `<div class="card rbar r-${rc} mb-2"><div class="card-body p-3">
          <div class="d-flex justify-content-between mb-2"><span class="fw-semibold">${esc(w.name)}</span><span class="badge rbadge r-${rc} fs-6">${label}</span></div>` +
          kv([['Pause reason', w.pause_reason], ['Version', info.version], ['Host', info.host], ['Admin', info.admin], ['Access', info.access_uri]].concat(extra)) + '</div></div>';
        h += '<div class="d-flex gap-2">' + (w.paused
          ? '<button class="btn btn-outline-primary flex-fill" data-action="worker" data-m="unpause"><i class="bi bi-play-fill"></i> Resume</button>'
          : '<button class="btn btn-outline-secondary flex-fill" data-action="worker" data-m="pause"><i class="bi bi-pause-fill"></i> Pause</button>') +
          '<button class="btn btn-outline-danger flex-fill" data-action="worker" data-m="stop"><i class="bi bi-power"></i> Graceful stop</button></div>';
        const bids = w.configured_on.map((c) => c.builderid).filter((x, i, a) => a.indexOf(x) === i);
        h += section('Builders') + (bids.length ? '<div class="list-group grid-lg">' + bids.map((b) =>
          `<a class="list-group-item list-group-item-action" href="#/builders/${b}">${esc((bmap[b] || {}).name || b)}</a>`).join('') + '</div>' : empty('None'));
        h += section('Recent builds') + (builds.length ? '<div class="list-group grid-lg">' + builds.map((b) => buildItem(b, bmap)).join('') + '</div>' : empty('No builds'));
        return h;
      },
    };
    return v;
  }

  // ----- changes
  function changeItem(c) {
    const id = 'chg-' + c.changeid, open = isOpen(id, false);
    const ss = c.sourcestamp || {};
    const first = (c.comments || '').split('\n')[0];
    const files = c.files || [];
    return `<div class="list-group-item p-0">
      <div class="px-3 py-2" data-bs-toggle="collapse" data-bs-target="#${id}" aria-expanded="${open}" role="button">
        <div class="fw-semibold" style="word-break:break-word">${esc(first) || '(no comment)'}</div>
        <div class="meta text-truncate">${[esc(c.author), c.revision ? '<span class="mono">' + esc(shortRev(c.revision)) + '</span>' : '',
          c.branch ? '<i class="bi bi-git"></i> ' + esc(c.branch) : '', fmtAgo(c.when_timestamp)].filter(Boolean).join(' &middot; ')}</div></div>
      <div class="collapse ${open ? 'show' : ''}" id="${id}"><div class="px-3 pb-3">
        ${(c.comments || '').includes('\n') ? `<pre class="small mb-2" style="white-space:pre-wrap">${esc(c.comments)}</pre>` : ''}` +
        kv([['Repository', c.repository || ss.repository], ['Project', c.project], ['Codebase', c.codebase], ['Category', c.category],
          ['When', fmtTime(c.when_timestamp)], ['Revision', c.revision ? '<span class="mono">' + esc(c.revision) + '</span>' : '', true],
          ['Link', c.revlink ? `<a target="_blank" rel="noopener" href="${esc(c.revlink)}">open</a>` : '', true]]) +
        (files.length ? `<div class="meta mt-2">${files.length} file${files.length > 1 ? 's' : ''}</div><div class="mono" style="word-break:break-all">${files.slice(0, 60).map(esc).join('<br>')}${files.length > 60 ? '<br>…' : ''}</div>` : '') +
      '</div></div></div>';
  }
  function changesView() {
    const v = {
      tab: 'changes', title: 'Changes', limit: 30,
      async render() {
        const cs = await list('changes', { order: '-changeid', limit: v.limit });
        return (cs.length ? '<div class="list-group">' + cs.map(changeItem).join('') + '</div>' : empty('No changes recorded')) +
          (cs.length >= v.limit ? '<div class="d-grid mt-2"><button class="btn btn-outline-secondary btn-sm" data-action="more-builds">Show more</button></div>' : '');
      },
    };
    return v;
  }

  // ----- pending
  function pendingView() {
    return {
      tab: 'pending', title: 'Pending requests',
      async render() {
        const [bmap, reqs] = await Promise.all([builderMap(), list('buildrequests', { claimed: false, complete: false, order: ['-priority', 'submitted_at'], property: ['branch', 'revision', 'owner', 'reason'] })]);
        if (!reqs.length) return empty('Nothing is waiting for a worker');
        return '<div class="list-group grid-lg">' + reqs.map((r) => {
          const p = r.properties || {};
          return `<div class="list-group-item rbar r-pending d-flex justify-content-between align-items-center gap-2">
            <a class="text-decoration-none text-reset flex-grow-1" style="min-width:0" href="#/builders/${r.builderid}">
              <div class="fw-semibold text-truncate">${esc((bmap[r.builderid] || {}).name || r.builderid)}</div>
              <div class="meta text-truncate">waiting ${fmtDur(now() - r.submitted_at)} &middot; priority ${r.priority}${propVal(p, 'branch') ? ' &middot; ' + esc(propVal(p, 'branch')) : ''}${propVal(p, 'owner') ? ' &middot; ' + esc(propVal(p, 'owner')) : ''}</div></a>
            <button class="btn btn-sm btn-outline-danger flex-shrink-0" data-action="cancel-req" data-id="${r.buildrequestid}">Cancel</button></div>`;
        }).join('') + '</div>';
      },
    };
  }

  // ----- grid and console
  // Both group recent buildsets by the source they built (codebase + revision), so
  // rebuilds and triggered builds of the same commit share a column/card. Each
  // builder shows its latest build for that source, or a pending request.
  const authorName = (a) => String(a || '').replace(/\s*<[^>]*>\s*$/, '');
  async function revisionMatrix(limit) {
    const [bmap, bsets, changes] = await Promise.all([builderMap(),
      list('buildsets', { order: '-bsid', limit }),
      list('changes', { order: '-changeid', limit: 200 })]);
    if (!bsets.length) return { bmap, groups: [] };
    const reqs = await list('buildrequests', { buildsetid__ge: Math.min(...bsets.map((s) => s.bsid)),
      field: ['buildrequestid', 'buildsetid', 'builderid', 'claimed', 'complete', 'results'] });
    const builds = reqs.length ? await list('builds', { buildrequestid__ge: Math.min(...reqs.map((r) => r.buildrequestid)),
      property: 'got_revision' }) : [];
    const byRev = new Map();
    changes.forEach((c) => { if (c.revision && !byRev.has(c.revision)) byRev.set(c.revision, c); });
    const reqsOf = new Map(), buildsOf = new Map(), bsOfReq = new Map();
    reqs.forEach((r) => { bsOfReq.set(r.buildrequestid, r.buildsetid); (reqsOf.get(r.buildsetid) || reqsOf.set(r.buildsetid, []).get(r.buildsetid)).push(r); });
    builds.forEach((b) => { const bs = bsOfReq.get(b.buildrequestid); if (bs != null) (buildsOf.get(bs) || buildsOf.set(bs, []).get(bs)).push(b); });
    // Key a buildset by the revisions it asked for; a forced build without one falls
    // back to the revision its builds actually checked out (got_revision).
    const keyOf = (s) => {
      const sss = s.sourcestamps || [];
      if (sss.length && sss.every((x) => x.revision)) return [sss.map((x) => (x.codebase || '') + '@' + x.revision).join('|'), sss[0].revision];
      for (const b of buildsOf.get(s.bsid) || []) {
        const gr = propVal(b.properties, 'got_revision');
        if (typeof gr === 'string' && gr) return ['@' + gr, gr];
        if (gr && typeof gr === 'object' && Object.keys(gr).length) {
          return [Object.keys(gr).sort().map((cb) => cb + '@' + gr[cb]).join('|'), Object.values(gr)[0]];
        }
      }
      return ['bs' + s.bsid, null];
    };
    const groups = new Map();
    bsets.forEach((s) => {
      const [key, rev] = keyOf(s);
      let g = groups.get(key);
      if (!g) {
        const ss = Object.assign({}, (s.sourcestamps || [])[0] || {});
        if (rev) ss.revision = rev;
        g = { key, ss, change: byRev.get(rev) || null, bset: s, cells: {} };
        groups.set(key, g);
      }
      g.origin = s; // oldest buildset seen for this source: what started the run
      (reqsOf.get(s.bsid) || []).forEach((r) => {
        if (!r.claimed && !r.complete && !g.cells[r.builderid]) g.cells[r.builderid] = { pending: true, builderid: r.builderid, complete: false };
      });
      (buildsOf.get(s.bsid) || []).forEach((b) => {
        const c = g.cells[b.builderid];
        if (!c || c.pending || b.buildid > c.buildid) g.cells[b.builderid] = b;
      });
    });
    // Buildsets arrive newest first, so groups keep newest-first order.
    return { bmap, groups: Array.from(groups.values()).filter((g) => Object.keys(g.cells).length) };
  }
  function groupInfo(g) {
    const c = g.change, ss = g.ss || {};
    const proj = String(ss.project || ss.repository || '').replace(/\.git$/, '').split('/').pop();
    return {
      title: c ? (c.comments || '').split('\n')[0] || '(no comment)'
        : (ss.revision ? (proj ? proj + ' @ ' : '') + shortRev(ss.revision) : ((g.origin || g.bset).reason || 'Build')),
      rev: shortRev(ss.revision), branch: ss.branch || (c && c.branch) || '',
      author: c ? authorName(c.author) : '', when: c ? c.when_timestamp : g.bset.submitted_at,
    };
  }
  function groupMeta(g) {
    const i = groupInfo(g);
    return [esc(i.author), i.rev ? '<span class="mono">' + esc(i.rev) + '</span>' : '',
      i.branch ? '<i class="bi bi-git"></i> ' + esc(i.branch) : '', fmtAgo(i.when)].filter(Boolean).join(' &middot; ');
  }
  function cellLink(c, bmap, label) {
    const cls = c.pending ? 'pending' : rclass(c);
    const tip = esc(((bmap[c.builderid] || {}).name || c.builderid) + (c.pending ? ': pending' : ' #' + c.number + ': ' + cls));
    return c.pending ? `<span class="${label ? 'chip' : 'sq'} r-pending" title="${tip}">${label || ''}</span>`
      : `<a class="${label ? 'chip' : 'sq'} r-${cls}" href="#/builders/${c.builderid}/builds/${c.number}" title="${tip}">${label || c.number}</a>`;
  }
  function groupChips(g, bmap) {
    return Object.values(g.cells).sort((a, b) => ((bmap[a.builderid] || {}).name || '').localeCompare((bmap[b.builderid] || {}).name || ''))
      .map((c) => cellLink(c, bmap, esc((bmap[c.builderid] || {}).name || c.builderid) + (c.pending ? '' : ' #' + c.number))).join('');
  }
  function groupDetail(g, bmap) {
    const c = g.change, ss = g.ss || {};
    return (c && (c.comments || '').includes('\n') ? `<pre class="small mb-2" style="white-space:pre-wrap">${esc(c.comments)}</pre>` : '') +
      kv([['Author', c && c.author], ['Branch', ss.branch], ['Project', ss.project || (c && c.project)],
        ['Revision', ss.revision ? '<span class="mono" style="word-break:break-all">' + esc(ss.revision) + '</span>' : '', true],
        ['When', fmtTime(c ? c.when_timestamp : g.bset.submitted_at)], ['Reason', (g.origin || g.bset).reason],
        ['Link', c && c.revlink ? `<a target="_blank" rel="noopener" href="${esc(c.revlink)}">open</a>` : '', true]]) +
      `<div class="chips mt-3">${groupChips(g, bmap)}</div>`;
  }
  // Grid and Console sit in the desktop sidebar; on a phone they are reached from More.
  const wide = () => matchMedia('(min-width: 992px)').matches;
  function matrixView(kind) {
    const v = {
      tab: wide() ? kind : 'more', back: wide() ? null : '#/more',
      title: kind === 'grid' ? 'Grid' : 'Console', limit: 50, q: '', branch: '', data: null,
      toolbar() {
        return `<div class="d-flex gap-2">${kind === 'grid' ? '<input id="bq" type="search" class="form-control form-control-sm" placeholder="Filter builders" autocomplete="off">' : ''}
          <select id="mbranch" class="form-select form-select-sm ${kind === 'grid' ? 'w-auto' : ''}" aria-label="Branch"><option value="">All branches</option></select></div>`;
      },
      async render() {
        v.data = await revisionMatrix(v.limit);
        const sel = $('#mbranch');
        if (sel) {
          const brs = Array.from(new Set(v.data.groups.map((g) => g.ss.branch).filter(Boolean))).sort();
          const want = '<option value="">All branches</option>' + brs.map((b) => `<option ${b === v.branch ? 'selected' : ''}>${esc(b)}</option>`).join('');
          if (sel.dataset.opts !== want) { sel.innerHTML = want; sel.dataset.opts = want; }
        }
        return v.paint();
      },
      paint() {
        if (!v.data) return '';
        const { bmap } = v.data;
        const groups = v.data.groups.filter((g) => !v.branch || g.ss.branch === v.branch);
        v.shown = groups;
        const more = v.data.groups.length && v.limit < 1000
          ? '<div class="d-grid mt-2"><button class="btn btn-outline-secondary btn-sm" data-action="more-builds">Show more</button></div>' : '';
        if (!groups.length) return empty('No builds for this branch yet') + more;
        if (kind === 'console') {
          return '<div class="list-group">' + groups.map((g, i) => {
            const info = groupInfo(g);
            return `<div class="list-group-item">
              <div role="button" data-action="group" data-i="${i}"><div class="fw-semibold" style="word-break:break-word">${esc(info.title)}</div>
              <div class="meta text-truncate">${groupMeta(g)}</div></div>
              <div class="chips mt-2">${groupChips(g, bmap)}</div></div>`;
          }).join('') + '</div>' + more;
        }
        const q = v.q.trim().toLowerCase();
        const ids = new Set();
        groups.forEach((g) => Object.keys(g.cells).forEach((id) => ids.add(+id)));
        const rows = Array.from(ids).map((id) => bmap[id] || { builderid: id, name: 'builder ' + id, tags: [] })
          .filter((b) => !q || b.name.toLowerCase().includes(q) || (b.tags || []).some((t) => t.toLowerCase().includes(q)))
          .sort((a, b) => a.name.localeCompare(b.name));
        if (!rows.length) return empty('No builders match') + more;
        const head = groups.map((g, i) => {
          const info = groupInfo(g);
          return `<th scope="col"><button class="gh" data-action="group" data-i="${i}" title="${esc(info.title)}">
            <span class="mono">${esc(info.rev.slice(0, 6) || '#' + g.bset.bsid)}</span><span>${esc(fmtAgo(info.when).replace(' ago', ''))}</span></button></th>`;
        }).join('');
        const body = rows.map((b) => `<tr><th scope="row"><a href="#/builders/${b.builderid}">${esc(b.name)}</a></th>` +
          groups.map((g) => `<td>${g.cells[b.builderid] ? cellLink(g.cells[b.builderid], bmap) : ''}</td>`).join('') + '</tr>').join('');
        return `<div class="gridwrap"><table class="bbgrid"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>` +
          '<div class="meta mt-2">Newest on the left. Tap a column heading for the commit.</div>' + more;
      },
    };
    return v;
  }
  function openSheet(title, html) {
    $('#sheet-title').textContent = title;
    $('#sheet-body').innerHTML = html;
    sheet = sheet || new bootstrap.Offcanvas($('#sheet'));
    sheet.show();
  }

  // ----- more
  function moreView() {
    return {
      tab: 'more', title: 'More',
      async render() {
        configCache = null;
        const [cfg, scheds, masters] = await Promise.all([getConfig(), list('schedulers'), list('masters')]);
        const u = cfg.user || {};
        const noAuth = !cfg.auth || cfg.auth.name === 'NoAuth';
        const logged = u.anonymous === false || (!('anonymous' in u) && (u.username || u.email));
        // OAuth providers have to go through the standard UI's redirect flow; the session cookie is shared.
        const loginBtn = noAuth ? '' : (cfg.auth.oauth2
          ? `<a class="btn btn-sm btn-primary" href="${ROOT}auth/login">Log in</a>`
          : '<button class="btn btn-sm btn-primary" data-action="login">Log in</button>');
        let h = section('Views') + '<div class="list-group">' +
          '<a class="list-group-item list-group-item-action d-flex gap-3 align-items-center" href="#/grid"><i class="bi bi-grid-3x3"></i><span>Grid<span class="meta d-block">Builders against recent revisions</span></span></a>' +
          '<a class="list-group-item list-group-item-action d-flex gap-3 align-items-center" href="#/console"><i class="bi bi-list-columns-reverse"></i><span>Console<span class="meta d-block">Recent revisions and their builds</span></span></a></div>';
        h += section('Account') + card(logged
          ? `<div class="d-flex justify-content-between align-items-center gap-2"><div style="min-width:0"><div class="fw-semibold text-truncate">${esc(u.full_name || u.username || u.email)}</div><div class="meta text-truncate">${esc(u.email && u.email !== (u.full_name || u.username) ? u.email : '')}</div></div>
              <button class="btn btn-sm btn-outline-secondary flex-shrink-0" data-action="logout">Log out</button></div>`
          : `<div class="d-flex justify-content-between align-items-center gap-2"><div><div class="fw-semibold">Anonymous</div><div class="meta">${noAuth ? 'This master has no authentication configured' : (cfg.auth.oauth2 ? 'Log in via the standard UI, then return here' : 'Log in to force, stop or rebuild')}</div></div>
              ${loginBtn}</div>`);

        const opt = (val, cur, t) => `<option value="${val}" ${String(val) === String(cur) ? 'selected' : ''}>${t}</option>`;
        h += section('Settings') + card(`
          <div class="d-flex justify-content-between align-items-center mb-3"><label for="s-int">Refresh every</label>
            <select id="s-int" class="form-select form-select-sm w-auto" data-setting="interval">${[5, 10, 30, 60].map((s) => opt(s, settings.interval, s + ' s')).join('')}</select></div>
          <div class="d-flex justify-content-between align-items-center mb-3"><label for="s-theme">Theme</label>
            <select id="s-theme" class="form-select form-select-sm w-auto" data-setting="theme">${opt('auto', settings.theme, 'Follow phone')}${opt('light', settings.theme, 'Light')}${opt('dark', settings.theme, 'Dark')}</select></div>
          <div class="form-check form-switch d-flex justify-content-between ps-0"><label class="form-check-label" for="s-inact">Show inactive builders and workers</label>
            <input class="form-check-input ms-2" type="checkbox" role="switch" id="s-inact" data-setting="showInactive" ${settings.showInactive ? 'checked' : ''}></div>`);

        h += section('Schedulers') + (scheds.length ? '<div class="list-group">' + scheds.filter((s) => settings.showInactive || s.master).map((s) =>
          `<div class="list-group-item d-flex justify-content-between align-items-center"><span class="text-truncate">${esc(s.name)}</span>
            <span class="badge ${s.enabled ? 'text-bg-success' : 'text-bg-secondary'}">${s.enabled ? 'enabled' : 'disabled'}</span></div>`).join('') + '</div>' : empty('None'));
        h += section('Masters') + '<div class="list-group">' + masters.map((m) =>
          `<div class="list-group-item rbar r-${m.active ? 'success' : 'failure'}"><div class="d-flex justify-content-between gap-2"><span class="fw-semibold text-truncate">${esc(m.name)}</span>
            <span class="badge rbadge r-${m.active ? 'success' : 'failure'} align-self-start">${m.active ? 'active' : 'inactive'}</span></div>
            <div class="meta">last active ${fmtAgo(m.last_active)}</div></div>`).join('') + '</div>';
        h += section('Versions') + card(kv((cfg.versions || []).map((x) => [x[0], x[1]])));
        h += `<div class="d-grid mt-3"><a class="btn btn-outline-secondary" href="${STD_UI}"><i class="bi bi-box-arrow-up-right"></i> Open the standard Buildbot UI</a></div>`;
        return h;
      },
    };
  }
  // Previous/next build arrows; greyed out when there is no build to go to.
  const navBtn = (ok, href, label, icon) => ok
    ? `<a class="btn btn-outline-secondary" href="${href}" aria-label="${label}"><i class="bi bi-${icon}"></i></a>`
    : `<a class="btn btn-outline-secondary disabled" aria-disabled="true" tabindex="-1" aria-label="${label}"><i class="bi bi-${icon}"></i></a>`;
  const fullUiLink = (hash) => `<div class="text-center mt-3"><a class="meta" href="${STD_UI}${hash}">Open in the standard UI</a></div>`;

  // ---------------------------------------------------------------- force build sheet
  let sheet = null;
  function fieldHtml(f) {
    if (f.hide || f.type === 'fixed') return '';
    if (f.type === 'nested') {
      const inner = (f.fields || []).map(fieldHtml).join('');
      if (!inner) return '';
      return f.label ? `<fieldset class="border rounded p-2 mb-3"><legend class="float-none w-auto px-1 fs-6 mb-0 meta">${esc(f.label)}</legend>${inner}</fieldset>` : inner;
    }
    const id = 'ff-' + f.fullName.replace(/[^\w-]/g, '_'), nm = esc(f.fullName);
    const label = esc((f.label || f.name || '').replace(/:\s*$/, ''));
    const def = f.default == null ? '' : f.default;
    if (f.type === 'bool') {
      return `<div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" role="switch" id="${id}" data-ff="${nm}" data-t="bool" ${def ? 'checked' : ''}>
        <label class="form-check-label" for="${id}">${label}</label></div>`;
    }
    let input;
    if (f.type === 'list') {
      const sel = [].concat(def);
      input = `<select class="form-select" id="${id}" data-ff="${nm}" data-t="list" ${f.multiple ? 'multiple' : ''}>` +
        (f.choices || []).map((c) => `<option ${sel.includes(c) ? 'selected' : ''}>${esc(c)}</option>`).join('') + '</select>';
    } else if (f.type === 'textarea') {
      input = `<textarea class="form-control mono" rows="${f.rows || 4}" id="${id}" data-ff="${nm}">${esc(def)}</textarea>`;
    } else if (f.type === 'int') {
      input = `<input class="form-control" type="number" inputmode="numeric" id="${id}" data-ff="${nm}" data-t="int" value="${esc(def)}">`;
    } else {
      input = `<input class="form-control" type="text" autocapitalize="off" autocorrect="off" id="${id}" data-ff="${nm}" value="${esc(def)}" ${f.required ? 'required' : ''}>`;
    }
    return `<div class="mb-3"><label class="form-label small mb-1" for="${id}">${label}${f.required ? ' *' : ''}</label>${input}</div>`;
  }
  function openForce(fs, builderid) {
    $('#sheet-title').textContent = fs.label || fs.name;
    $('#sheet-body').innerHTML = `<form id="force-form">${(fs.all_fields || []).map(fieldHtml).join('')}
      <div class="alert alert-danger d-none small" id="force-err"></div>
      <div class="d-grid"><button class="btn btn-primary btn-lg" type="submit"><i class="bi bi-play-fill"></i> ${esc(fs.button_name || 'Start build')}</button></div></form>`;
    $('#force-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const params = { builderid: +builderid };
      $('#sheet-body').querySelectorAll('[data-ff]').forEach((el) => {
        const t = el.dataset.t;
        if (t === 'bool') params[el.dataset.ff] = el.checked;
        else if (t === 'list' && el.multiple) params[el.dataset.ff] = Array.from(el.selectedOptions).map((o) => o.value);
        else params[el.dataset.ff] = el.value;
      });
      const btn = $('button[type=submit]', e.target);
      btn.disabled = true;
      try {
        await rpc('forceschedulers/' + encodeURIComponent(fs.name), 'force', params);
        sheet.hide();
        toast('Build requested', 'success');
        bump(300);
      } catch (err) {
        let msg = err.message;
        try { const o = JSON.parse(msg); msg = Object.entries(o).map(([k, m]) => k + ': ' + m).join('\n'); } catch (x) { /* plain text */ }
        const box = $('#force-err');
        box.textContent = msg; box.style.whiteSpace = 'pre-wrap'; box.classList.remove('d-none');
      } finally { btn.disabled = false; }
    });
    sheet = sheet || new bootstrap.Offcanvas($('#sheet'));
    sheet.show();
  }

  function openLogin() {
    $('#sheet-title').textContent = 'Log in';
    $('#sheet-body').innerHTML = `<form id="login-form">
      <div class="mb-3"><label class="form-label small mb-1" for="li-u">Username</label>
        <input class="form-control" id="li-u" autocomplete="username" autocapitalize="off" autocorrect="off" required></div>
      <div class="mb-3"><label class="form-label small mb-1" for="li-p">Password</label>
        <input class="form-control" id="li-p" type="password" autocomplete="current-password" required></div>
      <div class="alert alert-danger d-none small" id="login-err"></div>
      <div class="d-grid"><button class="btn btn-primary btn-lg" type="submit">Log in</button></div></form>`;
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const bytes = new TextEncoder().encode($('#li-u').value + ':' + $('#li-p').value);
      const basic = btoa(String.fromCharCode.apply(null, bytes));
      try {
        // Same call the standard UI makes: HTTP basic auth against auth/login sets the session cookie.
        await fetch(ROOT + 'auth/login', { credentials: 'same-origin', redirect: 'manual', headers: { Authorization: 'Basic ' + basic } });
        configCache = null;
        const u = (await getConfig()).user || {};
        if (u.anonymous !== false && !u.username) throw new Error('Login failed: check the username and password');
        sheet.hide(); toast('Logged in as ' + (u.full_name || u.username || u.email), 'success'); bump(0);
      } catch (err) {
        const box = $('#login-err'); box.textContent = err.message; box.classList.remove('d-none');
      }
    });
    sheet = sheet || new bootstrap.Offcanvas($('#sheet'));
    sheet.show();
  }

  // ---------------------------------------------------------------- actions
  async function act(fn, okMsg) {
    try { await fn(); if (okMsg) toast(okMsg, 'success'); bump(300); } catch (e) { toast(e.message, 'danger'); }
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || !cur) return;
    const a = el.dataset.action;
    if (a === 'force') openForce(cur.fss[+el.dataset.i], cur.builderid);
    else if (a === 'more-builds') { cur.limit += 25; bump(0); }
    else if (a === 'cancel-req') {
      if (confirm('Cancel build request ' + el.dataset.id + '?')) act(() => rpc('buildrequests/' + el.dataset.id, 'cancel', { reason: 'Cancelled from ESS View' }), 'Request cancelled');
    } else if (a === 'stop') {
      if (confirm('Stop this build?')) act(() => rpc('builds/' + cur.build.buildid, 'stop', { reason: 'Stopped from ESS View' }), 'Stop requested');
    } else if (a === 'rebuild') {
      if (confirm('Rebuild with the same source?')) act(() => rpc('builds/' + cur.build.buildid, 'rebuild'), 'Rebuild requested');
    } else if (a === 'worker') {
      const m = el.dataset.m;
      if (m !== 'stop' || confirm('Shut this worker down once its current builds finish?')) {
        act(() => rpc('workers/' + cur.w.workerid, m, { reason: 'From ESS View' }), m === 'stop' ? 'Graceful stop requested' : (m === 'pause' ? 'Worker paused' : 'Worker resumed'));
      }
    } else if (a === 'log-wrap') {
      settings.wrap = !settings.wrap; saveSettings();
      el.classList.toggle('active', settings.wrap); $('#log').classList.toggle('wrap', settings.wrap);
    } else if (a === 'log-top') window.scrollTo(0, 0);
    else if (a === 'log-bottom') window.scrollTo(0, document.body.scrollHeight);
    else if (a === 'log-earlier') act(() => cur.earlier());
    else if (a === 'log-err') cur.nextErr();
    else if (a === 'login') openLogin();
    else if (a === 'group' && cur.shown) {
      const g = cur.shown[+el.dataset.i];
      if (g) openSheet(groupInfo(g).title, groupDetail(g, cur.data.bmap));
    }
    else if (a === 'logout') act(async () => { await fetch(ROOT + 'auth/logout', { credentials: 'same-origin', redirect: 'manual' }); configCache = null; }, 'Logged out');
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'bq' && cur && cur.paint) { cur.q = e.target.value; lastHtml = main.innerHTML = cur.paint(); }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'bf' && cur && cur.paint) { cur.filter = t.value; lastHtml = main.innerHTML = cur.paint(); }
    if (t.id === 'mbranch' && cur && cur.paint) { cur.branch = t.value; lastHtml = main.innerHTML = cur.paint(); }
    if (t.dataset && t.dataset.setting) {
      const k = t.dataset.setting;
      settings[k] = t.type === 'checkbox' ? t.checked : (k === 'interval' ? +t.value : t.value);
      saveSettings(); applyTheme(); startPolling();
    }
  });

  // ---------------------------------------------------------------- router and refresh loop
  const routes = [
    [/^\/?$/, homeView], [/^\/builders$/, () => buildersView()], [/^\/builders\/f\/(\w+)$/, buildersView],
    [/^\/builders\/(\d+)$/, (id) => Object.assign(builderView(id), { builderid: id })],
    [/^\/builders\/(\d+)\/builds\/(\d+)$/, buildView], [/^\/logs\/(\d+)$/, logView],
    [/^\/workers$/, workersView], [/^\/workers\/(\d+)$/, workerView],
    [/^\/changes$/, changesView], [/^\/pending$/, pendingView], [/^\/more$/, moreView],
    [/^\/grid$/, () => matrixView('grid')], [/^\/console$/, () => matrixView('console')],
  ];
  let cur = null, seq = 0, lastHtml = '', busy = false, again = false, siteTitle = 'Buildbot';
  const spinner = '<div class="text-center py-5"><div class="spinner-border text-secondary" role="status"></div></div>';

  function setTitle(t) { $('#title').textContent = t || siteTitle; document.title = (t ? t + ' · ' : '') + siteTitle; }
  function setBack(href) { const b = $('#back'); b.classList.toggle('d-none', !href); if (href) b.href = href; }

  async function route() {
    const path = location.hash.replace(/^#/, '') || '/';
    let v = null;
    for (const [re, mk] of routes) { const m = path.match(re); if (m) { v = mk(...m.slice(1)); break; } }
    if (!v) { location.hash = '#/'; return; }
    if (cur && cur.timer) clearInterval(cur.timer);
    seq++; cur = v; lastHtml = ''; openState.clear();
    if (sheet) sheet.hide();
    setTitle(v.title); setBack(v.back);
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === v.tab));
    toolbar.innerHTML = v.toolbar ? v.toolbar() : '';
    main.innerHTML = spinner;
    window.scrollTo(0, 0);
    if (v.mount) {
      const my = seq;
      try { await v.mount(); } catch (e) { if (my === seq) main.innerHTML = errBox(e); }
    } else refresh();
  }
  const errBox = (e) => `<div class="alert alert-danger"><div class="fw-semibold">Could not load from Buildbot</div><div class="small">${esc(e.message)}</div></div>`;

  async function refresh() {
    if (!cur) return;
    if (busy) { again = true; return; }
    busy = true;
    const my = seq, v = cur;
    $('#reload').firstElementChild.classList.add('opacity-50');
    try {
      if (v.tick) await v.tick();
      else {
        const html = await v.render();
        if (my === seq && html !== lastHtml) { lastHtml = html; main.innerHTML = html; }
      }
    } catch (e) {
      if (my === seq && !v.tick && !lastHtml) main.innerHTML = errBox(e);
    } finally {
      busy = false;
      $('#reload').firstElementChild.classList.remove('opacity-50');
      if (again) { again = false; refresh(); }
    }
  }
  // Coalesce bursts of websocket events / user actions into one refresh.
  let bumpTimer = null;
  function bump(delay) {
    if (bumpTimer) return;
    bumpTimer = setTimeout(() => { bumpTimer = null; if (!document.hidden) refresh(); }, delay == null ? 1500 : delay);
  }
  let pollTimer = null;
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, Math.max(3, settings.interval) * 1000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); if (!ws) connectWS(); } });
  $('#reload').addEventListener('click', () => { builderCache = null; refresh(); });
  window.addEventListener('hashchange', route);

  // Live updates: the master pushes data events over its websocket; any event just triggers a refresh.
  let ws = null, wsId = 0, wsPing = null;
  function connectWS() {
    try {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + ROOT + 'ws');
    } catch (e) { ws = null; return; }
    const sock = ws;
    sock.onopen = () => {
      $('#live').classList.add('on');
      ['builds/*/*', 'buildrequests/*/*', 'workers/*/*', 'steps/*/*', 'changes/*/*'].forEach((p) =>
        sock.send(JSON.stringify({ cmd: 'startConsuming', path: p, _id: ++wsId })));
      wsPing = setInterval(() => { if (sock.readyState === 1) sock.send(JSON.stringify({ cmd: 'ping', _id: ++wsId })); }, 30000);
    };
    sock.onmessage = (ev) => { try { if (JSON.parse(ev.data).k) bump(); } catch (e) { /* ignore */ } };
    sock.onclose = () => {
      $('#live').classList.remove('on'); clearInterval(wsPing);
      if (ws === sock) { ws = null; setTimeout(() => { if (!ws && !document.hidden) connectWS(); }, 10000); }
    };
  }

  function applyTheme() {
    const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-bs-theme', dark ? 'dark' : 'light');
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  applyTheme();
  getConfig().then((c) => { if (c.title) { siteTitle = c.title; if (cur && cur.title === null) setTitle(null); } }).catch(() => {});
  route();
  startPolling();
  connectWS();
})();
