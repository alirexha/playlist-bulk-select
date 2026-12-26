// Playlist Bulk Select
// Runs in the page's own JS world (manifest "world": "MAIN") so it can read YouTube's
// row data (videoId, setVideoId) and send removals through YouTube's own command pipeline.
(() => {
  'use strict';
  if (window.__ytpbLoaded) return;
  window.__ytpbLoaded = true;

  // Own playlists use the classic row (with removal data); other people's use the newer lockup row.
  const ROW = 'ytd-playlist-video-renderer, yt-lockup-view-model';
  const CHUNK = 50;        // remove actions per request
  const REPLY_MS = 20000;  // how long to wait for YouTube to answer one removal request
  const NS = 'http://www.w3.org/2000/svg';

  const selected = new Set(); // row keys: setVideoId, or videoId@index when that is missing
  let anchorKey = null;       // last clicked row, for Shift+click ranges
  let busy = false;
  let confirmTimer = 0;
  let armedAt = 0;
  let toastTimer = 0;

  // ---------- page data ----------

  const dataOf = el => el?.polymerController?.data || el?.data || el?.__data?.data || null;
  const onPlaylist = () => location.pathname === '/playlist';
  const playlistId = () => onPlaylist() ? new URLSearchParams(location.search).get('list') : null;
  const scope = () => onPlaylist() ? document.querySelector('ytd-browse[page-subtype="playlist"]:not([hidden])') : null;
  const root = () => { const s = scope(); return s ? s.querySelector('#primary') || s : null; };
  const listEl = () => scope()?.querySelector('ytd-playlist-video-list-renderer') || null;
  const rows = () => { const r = root(); return r ? [...r.querySelectorAll(ROW)] : []; };
  const moreEl = () => root()?.querySelector('ytd-continuation-item-renderer') || null;

  function info(row) {
    const raw = dataOf(row);
    const d = raw && typeof raw === 'object' ? raw : null;
    let videoId = d?.videoId || null;
    let index = d?.index?.simpleText ?? '';
    if (!videoId) {
      const a = row.querySelector('a#video-title, a#thumbnail, a[href*="watch?v="]');
      try {
        const u = a && new URL(a.href);
        videoId = u?.searchParams.get('v') || null;
        index = u?.searchParams.get('index') || index;
      } catch { /* link not rendered yet */ }
    }
    const setVideoId = d?.setVideoId || null;
    const key = setVideoId || (videoId ? `${videoId}@${index}` : null);
    return { row, data: d, videoId, setVideoId, key };
  }

  const current = () => rows().map(info).filter(i => i.key);
  const picked = () => current().filter(i => selected.has(i.key));

  // A row's own "Remove from <playlist>" command. Finding one means removal is allowed here.
  function removeTemplate(items) {
    for (const it of items) {
      for (const m of it.data?.menu?.menuRenderer?.items || []) {
        const ep = m.menuServiceItemRenderer?.serviceEndpoint;
        if (ep?.playlistEditEndpoint?.actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')) return ep;
      }
    }
    return null;
  }

  // ---------- UI ----------

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  const setText = (e, t) => { if (e.textContent !== t) e.textContent = t; };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function button(act, label, cls) {
    const b = el('button', cls, label);
    b.type = 'button';
    b.dataset.act = act;
    return b;
  }

  const bar = el('div', 'ytpb-ui ytpb-bar');
  bar.setAttribute('role', 'toolbar');
  const countEl = el('span', 'ytpb-count');
  const allBtn = button('all', 'Select all');
  const clearBtn = button('clear', 'Clear');
  const copyBtn = button('copy', 'Copy links', 'ytpb-primary');
  const removeBtn = button('remove', 'Remove', 'ytpb-danger');
  bar.append(countEl, el('span', 'ytpb-sep'), allBtn, clearBtn, el('span', 'ytpb-sep'), copyBtn, removeBtn);
  const toastEl = el('div', 'ytpb-ui ytpb-toast');
  toastEl.setAttribute('role', 'status');

  bar.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.disabled || busy) return;
    if (e.detail) b.blur(); // mouse click: no leftover focus ring
    ({ all: selectAll, clear: clearSelection, copy: copyLinks, remove: onRemove })[b.dataset.act]?.(e);
  });
  // Enter held down repeats the press, and a repeat is not a confirmation.
  bar.addEventListener('keydown', e => { if (e.repeat && e.key === 'Enter') e.preventDefault(); });

  function mountUI() {
    if (!bar.isConnected && document.body) document.body.append(bar, toastEl);
  }

  function toast(msg, ms = 3200) {
    mountUI();
    setText(toastEl, msg);
    toastEl.classList.add('ytpb-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('ytpb-show'), ms);
  }

  function makeCheck() {
    const b = el('button', 'ytpb-check');
    b.type = 'button';
    b.setAttribute('role', 'checkbox');
    b.setAttribute('aria-checked', 'false');
    b.setAttribute('aria-label', 'Select video');
    b.title = 'Select (Shift+click selects a range)';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M6.5 12.5l3.6 3.6 7.4-7.6');
    svg.append(path);
    b.append(svg);
    // Keep YouTube's thumbnail link, hover preview and drag-reorder from seeing these presses.
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart']) {
      b.addEventListener(t, e => {
        e.stopPropagation();
        if (t === 'mousedown' && e.shiftKey) e.preventDefault(); // no text selection on Shift+click
      });
    }
    b.addEventListener('dragstart', e => e.preventDefault());
    b.addEventListener('click', onCheck);
    return b;
  }

  // ---------- selection ----------

  function onCheck(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.detail) e.currentTarget.blur(); // mouse click: no leftover focus ring
    if (busy) return;
    const row = e.currentTarget.closest(ROW);
    const me = row && info(row);
    if (!me?.key) return;
    const turnOn = !selected.has(me.key);
    const list = current();
    const from = e.shiftKey && anchorKey ? list.findIndex(i => i.key === anchorKey) : -1;
    const to = list.findIndex(i => i.key === me.key);
    if (from >= 0 && to >= 0) {
      const [lo, hi] = from < to ? [from, to] : [to, from];
      for (let i = lo; i <= hi; i++) turnOn ? selected.add(list[i].key) : selected.delete(list[i].key);
    } else {
      turnOn ? selected.add(me.key) : selected.delete(me.key);
    }
    anchorKey = me.key;
    resetConfirm();
    sync();
  }

  function clearSelection() {
    selected.clear();
    anchorKey = null;
    resetConfirm();
    sync();
  }

  const until = (fn, ms) => new Promise(resolve => {
    const t0 = performance.now();
    (function tick() {
      if (fn()) return resolve(true);
      if (performance.now() - t0 > ms) return resolve(false);
      setTimeout(tick, 150);
    })();
  });

  // YouTube loads long playlists 100 rows at a time. Scroll the loader into view until all rows are in.
  async function loadAll(id) {
    for (let guard = 0; guard < 500 && playlistId() === id; guard++) {
      const more = moreEl();
      if (!more) return;
      const n = rows().length;
      more.scrollIntoView({ block: 'center' });
      if (!await until(() => rows().length > n || !moreEl(), 12000)) return;
      setText(countEl, `Loading… ${rows().length}`);
    }
  }

  async function selectAll() {
    if (moreEl()) {
      const id = playlistId();
      const y = window.scrollY;
      setBusy(true, 'Loading…');
      try { await loadAll(id); } finally {
        if (playlistId() === id) window.scrollTo(0, y);
        setBusy(false);
      }
      if (playlistId() !== id) { // another playlist was opened while this one loaded
        clearSelection();
        return;
      }
    }
    for (const it of current()) selected.add(it.key);
    resetConfirm();
    sync();
  }

  // ---------- copy ----------

  async function writeClipboard(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    const ta = el('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* blocked */ }
    ta.remove();
    return ok;
  }

  async function copyLinks() {
    const items = picked().filter(i => i.videoId);
    if (!items.length) return;
    const text = items.map(i => `https://www.youtube.com/watch?v=${i.videoId}`).join(' - ');
    toast(await writeClipboard(text) ? `Copied ${plural(items.length, 'link')}` : 'The browser blocked the clipboard');
  }

  // ---------- remove ----------

  function onRemove(e) {
    const n = picked().length;
    if (!n) return;
    if (!confirmTimer) {
      removeBtn.classList.add('ytpb-confirm');
      setText(removeBtn, `Remove ${n}?`);
      armedAt = performance.now();
      confirmTimer = setTimeout(resetConfirm, 4000);
      return;
    }
    // A double click is not a confirmation. The browser counts it with the speed set in the system.
    if (e.detail > 1 || performance.now() - armedAt < 400) return;
    resetConfirm();
    removeSelected();
  }

  function resetConfirm() {
    clearTimeout(confirmTimer);
    confirmTimer = 0;
    removeBtn.classList.remove('ytpb-confirm');
    setText(removeBtn, 'Remove');
  }

  // YouTube updates the list before the server answers, so the reply is read off window.fetch.
  const replyWaiters = [];
  let fetchHooked = false;
  function hookFetch() {
    if (fetchHooked) return;
    fetchHooked = true;
    const orig = window.fetch;
    window.fetch = function (input) {
      const p = orig.apply(this, arguments);
      if (replyWaiters.length) {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/youtubei/v1/browse/edit_playlist')) {
          const done = replyWaiters.shift();
          p.then(r => r.clone().json().then(
            json => done({ ok: r.ok, status: r.status, json }),
            () => done({ ok: r.ok, status: r.status, json: null })
          ), err => done({ ok: false, status: 0, json: { error: { message: String(err) } } }));
        }
      }
      return p;
    };
  }

  function nextReply(ms) {
    let waiter;
    const promise = new Promise(resolve => {
      const timer = setTimeout(() => { drop(); resolve({ timeout: true }); }, ms);
      waiter = v => { clearTimeout(timer); resolve(v); };
      replyWaiters.push(waiter);
    });
    const drop = () => { const i = replyWaiters.indexOf(waiter); if (i >= 0) replyWaiters.splice(i, 1); };
    return { promise, drop };
  }

  // One combined "Remove" command through YouTube's own pipeline.
  // YouTube signs the request and updates the list, the count and its own toast.
  function nativeRemove(list, template, ids) {
    const ep = JSON.parse(JSON.stringify(template));
    const pe = ep.playlistEditEndpoint;
    pe.actions = ids.map(setVideoId => ({ setVideoId, action: 'ACTION_REMOVE_VIDEO' }));
    for (const a of pe.clientActions || []) {
      if (a.playlistRemoveVideosAction) a.playlistRemoveVideosAction.setVideoIds = ids;
    }
    hookFetch();
    const reply = nextReply(REPLY_MS);
    try {
      list.resolveCommand(ep);
    } catch (err) {
      reply.drop();
      return Promise.resolve({ ok: false, status: 0, json: { error: { message: String(err) } } });
    }
    return reply.promise;
  }

  async function removeSelected() {
    const items = picked().filter(i => i.setVideoId);
    const template = removeTemplate(items);
    if (!items.length || !template) {
      toast('YouTube gives no Remove option for these videos');
      return;
    }
    const list = listEl();
    if (typeof list?.resolveCommand !== 'function') {
      toast('YouTube changed its page, so Remove needs an update of this extension', 6000);
      return;
    }
    setBusy(true, `Removing ${items.length}…`);
    let done = 0;
    let problem = null;
    for (let i = 0; i < items.length && !problem; i += CHUNK) {
      const part = items.slice(i, i + CHUNK);
      const ids = part.map(p => p.setVideoId);
      const res = await nativeRemove(list, template, ids);
      if (res.timeout) problem = 'YouTube did not answer';
      else if (!res.ok || res.json?.status !== 'STATUS_SUCCEEDED') {
        problem = String(res.json?.error?.message || `YouTube refused (HTTP ${res.status})`).replace(/[.!\s]+$/, '');
      } else {
        done += ids.length;
        part.forEach(p => selected.delete(p.key));
      }
    }
    setBusy(false);
    anchorKey = null;
    if (problem) {
      toast(`${done ? `Removed ${done}, then stopped: ` : ''}${problem}. Reloading to show the real list…`, 6000);
      setTimeout(() => location.reload(), 2500);
      return;
    }
    toast(`Removed ${plural(done, 'video')}`);
  }

  function setBusy(on, label) {
    busy = on;
    for (const b of bar.querySelectorAll('button')) b.disabled = on;
    if (on) {
      if (label) setText(countEl, label);
      bar.classList.add('ytpb-show');
    }
    sync();
  }

  // ---------- render ----------

  function sync() {
    try {
      mountUI();
      const items = current();
      if (!onPlaylist()) {
        selected.clear();
        anchorKey = null;
      } else if (items.length && !busy) {
        const present = new Set(items.map(i => i.key));
        for (const k of selected) if (!present.has(k)) selected.delete(k);
      }
      for (const it of items) {
        const host = it.row.querySelector('ytd-thumbnail') || it.row;
        let box = host.querySelector(':scope > .ytpb-check');
        if (!box) {
          box = makeCheck();
          host.append(box);
          if (host === it.row) it.row.classList.add('ytpb-host-row');
        }
        const on = selected.has(it.key);
        if (box.getAttribute('aria-checked') !== String(on)) box.setAttribute('aria-checked', String(on));
        it.row.classList.toggle('ytpb-selected', on);
      }
      const chosen = items.filter(i => selected.has(i.key));
      const show = busy || chosen.length > 0;
      document.documentElement.classList.toggle('ytpb-selecting', show);
      bar.classList.toggle('ytpb-show', show);
      toastEl.classList.toggle('ytpb-raised', show);
      if (busy) return;
      setText(countEl, `${chosen.length} selected`);
      allBtn.disabled = chosen.length === items.length && !moreEl();
      removeBtn.hidden = !removeTemplate(chosen);
    } catch (err) {
      console.warn('[Playlist Bulk Select]', err);
    }
  }

  let queued = false;
  function queueSync() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); });
  }

  new MutationObserver(muts => {
    if (!onPlaylist() && !bar.classList.contains('ytpb-show')) return;
    for (const m of muts) {
      if (!(m.target instanceof Element) || !m.target.closest('.ytpb-ui')) { queueSync(); return; }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Clear at the start of an in-app page change too, so rows of the old list are never acted on.
  for (const t of ['yt-navigate-start', 'yt-navigate-finish']) {
    document.addEventListener(t, () => {
      if (busy) return;
      selected.clear();
      anchorKey = null;
      resetConfirm();
      queueSync();
    });
  }

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || busy || !bar.classList.contains('ytpb-show')) return;
    if (e.target?.closest?.('input, textarea, [contenteditable="true"], [contenteditable=""]')) return;
    if (confirmTimer) resetConfirm();
    else clearSelection();
  }, true);

  queueSync();
})();
