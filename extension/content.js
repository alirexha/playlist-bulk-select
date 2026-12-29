// Playlist Bulk Select
// Runs in the page's own JS world (manifest "world": "MAIN") so it can read YouTube's
// row data (videoId, setVideoId) and send removals through YouTube's own command pipeline.
(() => {
  'use strict';
  if (window.__ytpbLoaded) return;
  window.__ytpbLoaded = true;

  // Own playlists use the classic row (with removal data); other people's use the newer lockup row.
  // YouTube's "Suggestions" under a short playlist are classic rows too, but outside the list element.
  const ROW = 'ytd-playlist-video-list-renderer ytd-playlist-video-renderer, yt-lockup-view-model';
  const CHUNK = 50;        // remove actions per request
  const START_MS = 3000;   // how long to wait for YouTube's page to send a removal request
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
  // Only the playlist itself: YouTube puts suggestions and recommended playlists under it, with a loader of their own.
  const videosEl = () => root()?.querySelector(`yt-item-section-renderer[data-target-id="${CSS.escape(playlistId())}"]`)
    || listEl()
    || root();
  const rows = () => { const r = videosEl(); return r ? [...r.querySelectorAll(ROW)] : []; };
  const moreEl = () => videosEl()?.querySelector('ytd-continuation-item-renderer, yt-continuation-item-view-model') || null;

  function info(row) {
    const raw = dataOf(row);
    const d = raw && typeof raw === 'object' ? raw : null;
    let videoId = d?.videoId || null;
    let index = d?.index?.simpleText ?? '';
    if (!videoId) {
      // Read as text: a URL object per row took most of a sync on a long list.
      const href = row.querySelector('a#video-title, a#thumbnail, a[href*="watch?v="]')?.getAttribute('href') || '';
      videoId = href.match(/[?&]v=([\w-]+)/)?.[1] || null;
      index = href.match(/[?&]index=(\d+)/)?.[1] || index;
    }
    const setVideoId = d?.setVideoId || null;
    const key = setVideoId || (videoId ? `${videoId}@${index}` : null);
    return { row, data: d, videoId, setVideoId, key };
  }

  const current = () => rows().map(info).filter(i => i.key);
  const picked = () => current().filter(i => selected.has(i.key));

  // A row's own "Remove from <playlist>" menu item. Finding one means removal is allowed here.
  function removeTemplate(items) {
    for (const it of items) {
      for (const m of it.data?.menu?.menuRenderer?.items || []) {
        const item = m.menuServiceItemRenderer;
        const actions = item?.serviceEndpoint?.playlistEditEndpoint?.actions;
        if (actions?.some(a => a.action === 'ACTION_REMOVE_VIDEO')) return item;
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
    const list = e.shiftKey && anchorKey ? current() : []; // only a range needs the whole list
    const from = list.findIndex(i => i.key === anchorKey);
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

  // Counts turns and not the clock: a page that was frozen for a while still gets its full time.
  const until = (fn, ms) => new Promise(resolve => {
    let turns = Math.ceil(ms / 150);
    (function tick() {
      if (fn()) return resolve(true);
      if (turns-- <= 0) return resolve(false);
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
      const moved = () => rows().length > n || playlistId() !== id;
      if (!await until(() => moved() || !moreEl(), 12000)) return;
      if (!moved()) await until(() => moved() || moreEl(), 1500); // the loader can go before its rows come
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

  // YouTube takes the rows away, then sends the request, then gets the answer. The answer is read off window.fetch.
  let waiting = null; // { id, done } of a removal whose request was not seen yet
  let fetchHooked = false;

  // The actions in a playlist request, which YouTube packs with gzip. Null when it cannot be read.
  async function requestActions(input, init) {
    try {
      if (init?.body instanceof ReadableStream) return null; // reading it would take it away from YouTube
      const bytes = await (input instanceof Request ? input.clone() : new Request(input, init)).arrayBuffer();
      const packed = new Uint8Array(bytes, 0, 2).join() === '31,139';
      const body = new Blob([bytes]).stream();
      const json = await new Response(packed ? body.pipeThrough(new DecompressionStream('gzip')) : body).json();
      return json.actions || [];
    } catch { return null; }
  }

  function hookFetch() {
    if (fetchHooked) return;
    fetchHooked = true;
    const orig = window.fetch;
    window.fetch = function (input, init) {
      const mine = waiting;
      if (!mine || !String(input instanceof Request ? input.url : input).includes('/youtubei/v1/browse/edit_playlist')) {
        return orig.apply(this, arguments);
      }
      const actions = requestActions(input, init); // before the request uses up its body
      const p = orig.apply(this, arguments);
      const answer = p.then(r => r.clone().json().then(
        json => ({ ok: r.ok, status: r.status, json }),
        () => ({ ok: r.ok, status: r.status, json: null })
      ), err => ({ ok: false, status: 0, json: { error: { message: String(err) } } }));
      actions.then(list => {
        // Saving a video or moving one uses the same address. Only the removal of these rows counts.
        if (waiting !== mine || (list && !list.some(a => a.action === 'ACTION_REMOVE_VIDEO' && a.setVideoId === mine.id))) return;
        waiting = null;
        answer.then(mine.done);
      });
      return p;
    };
  }

  // Two ways to hand YouTube's page a command. It has no fixed one: `list.resolveCommand` went away in
  // December 2026. The second is used only when the first does nothing.
  const SENDERS = [
    // The row of YouTube's own video menu, kept out of sight and pressed.
    (list, item) => {
      const menuRow = el('ytd-menu-service-item-renderer', 'ytpb-menu-row');
      menuRow.style.display = 'none';
      list.append(menuRow);
      menuRow.data = item;
      menuRow.click();
    },
    // The event YouTube's elements send to the app.
    (list, item) => {
      list.dispatchEvent(new CustomEvent('yt-action', {
        bubbles: true,
        composed: true,
        cancelable: true,
        detail: { actionName: 'yt-service-request', optionalAction: false, args: [list, item.serviceEndpoint], returnValue: [] },
      }));
    },
  ];

  // One "Remove" command for up to CHUNK videos, through YouTube's own page.
  // YouTube signs the request and updates the list, the count and its own toast.
  async function nativeRemove(list, template, ids) {
    const item = JSON.parse(JSON.stringify(template));
    const pe = item.serviceEndpoint.playlistEditEndpoint;
    pe.actions = ids.map(setVideoId => ({ setVideoId, action: 'ACTION_REMOVE_VIDEO' }));
    for (const a of pe.clientActions || []) {
      if (a.playlistRemoveVideosAction) a.playlistRemoveVideosAction.setVideoIds = ids;
    }
    hookFetch();
    const reply = new Promise(done => { waiting = { id: ids[0], done }; });
    // Taken: the request is out, or the rows are gone and it will follow. A second command now would be a double.
    const taken = () => !waiting || !rows().some(r => dataOf(r)?.setVideoId === ids[0]);
    try {
      for (const send of [...SENDERS]) {
        try { send(list, item); } catch (err) { console.warn('[Playlist Bulk Select]', err); }
        if (!await until(taken, START_MS)) continue;
        if (send !== SENDERS[0]) SENDERS.reverse(); // the next part starts with the way that works
        return await Promise.race([reply, new Promise(resolve => setTimeout(resolve, REPLY_MS, { timeout: true }))]);
      }
      return { unsent: true };
    } finally {
      waiting = null;
      document.querySelector('.ytpb-menu-row')?.remove();
    }
  }

  async function removeSelected() {
    const items = picked().filter(i => i.setVideoId);
    const template = removeTemplate(items);
    if (!items.length || !template) {
      toast('YouTube gives no Remove option for these videos');
      return;
    }
    const list = listEl();
    const id = playlistId();
    setBusy(true, `Removing ${items.length}…`);
    let done = 0;
    let problem = null;
    for (let i = 0; i < items.length && !problem; i += CHUNK) {
      if (playlistId() !== id) {
        problem = 'another page was opened';
        break;
      }
      const part = items.slice(i, i + CHUNK);
      const ids = part.map(p => p.setVideoId);
      const res = await nativeRemove(list, template, ids);
      if (res.unsent && !done) { // nothing left the page, so the list is still right
        setBusy(false);
        toast('YouTube changed its page, so Remove needs an update of this extension', 6000);
        return;
      }
      if (res.unsent) problem = 'YouTube stopped taking the command';
      else if (res.timeout) problem = 'YouTube did not answer';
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
      const here = () => playlistId() === id;
      toast(`${done ? `Removed ${done}, then stopped: ` : ''}${problem}${here() ? '. Reloading to show the real list…' : ''}`, 6000);
      if (here()) setTimeout(() => { if (here()) location.reload(); }, 2500);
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

  // Many boxes change together: let only those on screen fade. Thousands of fades at once freeze the page.
  let bulkTimer = 0;
  function fadeOnScreenOnly(items) {
    const html = document.documentElement;
    for (const b of html.querySelectorAll('.ytpb-near')) b.classList.remove('ytpb-near');
    for (const { row } of items) {
      const box = row.getBoundingClientRect();
      if (box.top > innerHeight) break;
      if (box.bottom > 0) row.querySelector('.ytpb-check')?.classList.add('ytpb-near');
    }
    html.classList.add('ytpb-bulk');
    clearTimeout(bulkTimer);
    bulkTimer = setTimeout(() => html.classList.remove('ytpb-bulk'), 300);
  }

  let shown = 0; // ticks on the page after the last sync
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
      const chosen = items.filter(i => selected.has(i.key));
      const show = busy || chosen.length > 0;
      if (Math.abs(chosen.length - shown) > 1 || show !== document.documentElement.classList.contains('ytpb-selecting')) fadeOnScreenOnly(items);
      shown = chosen.length;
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

  // A sync reads every row, and a playing preview changes the page all the time. So after each one rest
  // ten times as long as it took: nothing on a short list, a tenth of a second or two on thousands of rows.
  let framed = false;
  let restTimer = 0;
  let restUntil = 0;
  function queueSync(atOnce) {
    if (framed) return;
    const rest = atOnce ? 0 : restUntil - performance.now();
    if (rest > 0) {
      restTimer ||= setTimeout(() => { restTimer = 0; queueSync(true); }, rest);
      return;
    }
    framed = true;
    requestAnimationFrame(() => {
      const t0 = performance.now();
      framed = false;
      sync();
      restUntil = performance.now() + 10 * (performance.now() - t0);
    });
  }

  new MutationObserver(muts => {
    if (!onPlaylist() && !bar.classList.contains('ytpb-show')) return;
    for (const m of muts) {
      if (!(m.target instanceof Element) || !m.target.closest('.ytpb-ui')) { queueSync(); return; }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Clear at the start of an in-app page change too, so rows of the old list are never acted on.
  // Also during a removal: two playlists can hold rows with the same setVideoId, and a tick must not move over.
  for (const t of ['yt-navigate-start', 'yt-navigate-finish']) {
    document.addEventListener(t, () => {
      selected.clear();
      anchorKey = null;
      resetConfirm();
      queueSync(true); // at once: the old bar must not stay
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
