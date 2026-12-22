// The demo list. It behaves like extension/content.js, but on made-up videos and with no network:
// Remove waits a moment and then takes the rows out of this page.
(() => {
  'use strict';
  const REPLY_MS = 700; // stands in for YouTube's answer
  const NS = 'http://www.w3.org/2000/svg';
  const demo = document.getElementById('demo');
  const dock = document.getElementById('dock');
  const list = demo.querySelector('.rows');
  const back = document.getElementById('back');
  const all = [...list.children];
  const slip = document.getElementById('slip');
  const slipTitle = document.getElementById('slip-title');

  const selected = new Set();
  let anchor = null; // last clicked row, for Shift+click ranges
  let busy = false;
  let confirmTimer = 0;
  let armedAt = 0;
  let toastTimer = 0;

  const rows = () => [...list.children];
  const picked = () => rows().filter(r => selected.has(r));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function button(act, label, cls) {
    const b = el('button', cls, label);
    b.type = 'button';
    b.dataset.act = act;
    return b;
  }

  const bar = el('div', 'bar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Selected videos');
  const count = el('span', 'count');
  const allBtn = button('all', 'Select all');
  const removeBtn = button('remove', 'Remove', 'danger');
  bar.append(count, el('span', 'sep'), allBtn, button('clear', 'Clear'), el('span', 'sep'), button('copy', 'Copy links', 'primary'), removeBtn);
  const toastEl = el('div', 'toast');
  toastEl.setAttribute('role', 'status');
  dock.append(bar, toastEl);

  bar.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.disabled || busy) return;
    if (e.detail) b.blur();
    ({ all: selectAll, clear: clearSelection, copy: copyLinks, remove: onRemove })[b.dataset.act]();
  });

  function toast(msg, ms = 3200) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  for (const row of all) {
    const b = el('button', 'check');
    b.type = 'button';
    b.setAttribute('role', 'checkbox');
    b.setAttribute('aria-label', `Select ${row.querySelector('.t').textContent}`);
    b.title = 'Select (Shift+click selects a range)';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M6.5 12.5l3.6 3.6 7.4-7.6');
    svg.append(path);
    b.append(svg);
    b.addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); });
    b.addEventListener('click', e => onCheck(e, row));
    row.querySelector('.pic').append(b);
  }

  function onCheck(e, row) {
    if (e.detail) e.currentTarget.blur();
    if (busy) return;
    const turnOn = !selected.has(row);
    const now = rows();
    const from = e.shiftKey && anchor ? now.indexOf(anchor) : -1;
    const to = now.indexOf(row);
    const range = from >= 0 ? now.slice(Math.min(from, to), Math.max(from, to) + 1) : [row];
    for (const r of range) turnOn ? selected.add(r) : selected.delete(r);
    anchor = row;
    resetConfirm();
    sync();
  }

  function selectAll() {
    for (const r of rows()) selected.add(r);
    resetConfirm();
    sync();
  }

  function clearSelection() {
    selected.clear();
    anchor = null;
    resetConfirm();
    sync();
  }

  async function writeClipboard(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    const ta = el('textarea');
    ta.value = text;
    ta.className = 'off';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* blocked */ }
    ta.remove();
    return ok;
  }

  async function copyLinks() {
    const items = picked();
    if (!items.length) return;
    const text = items.map(r => `https://www.youtube.com/watch?v=${r.dataset.id}`).join(' - ');
    const ok = await writeClipboard(text);
    toast(ok ? `Copied ${plural(items.length, 'link')}` : 'The browser blocked the clipboard');
    if (ok) print(text);
  }

  function print(text) {
    slipTitle.textContent = 'On your clipboard';
    slip.textContent = text;
    slip.scrollTop = 0;
    slip.classList.remove('printed');
    void slip.offsetWidth; // restart the animation
    slip.classList.add('printed');
  }

  function onRemove() {
    const n = picked().length;
    if (!n) return;
    if (!confirmTimer) {
      removeBtn.classList.add('confirm');
      removeBtn.textContent = `Remove ${n}?`;
      armedAt = performance.now();
      confirmTimer = setTimeout(resetConfirm, 4000);
      return;
    }
    if (performance.now() - armedAt < 400) return; // a double-click is not a confirmation
    resetConfirm();
    removeSelected();
  }

  function resetConfirm() {
    clearTimeout(confirmTimer);
    confirmTimer = 0;
    removeBtn.classList.remove('confirm');
    removeBtn.textContent = 'Remove';
  }

  async function removeSelected() {
    const items = picked();
    const byKeyboard = document.activeElement === removeBtn;
    setBusy(true, `Removing ${items.length}…`);
    await new Promise(r => setTimeout(r, REPLY_MS));
    for (const r of items) {
      r.remove();
      selected.delete(r);
    }
    anchor = null;
    setBusy(false);
    toast(`Removed ${plural(items.length, 'video')}`);
    if (byKeyboard) back.focus();
  }

  back.addEventListener('click', e => {
    list.append(...all);
    sync();
    if (!e.detail) all[0].querySelector('.check').focus();
  });

  function setBusy(on, label) {
    busy = on;
    for (const b of bar.querySelectorAll('button')) b.disabled = on;
    if (label) count.textContent = label;
    sync();
  }

  function sync() {
    const now = rows();
    now.forEach((r, i) => {
      const on = selected.has(r);
      r.querySelector('.check').setAttribute('aria-checked', String(on));
      r.querySelector('.n').textContent = i + 1;
      r.classList.toggle('picked', on);
    });
    const show = busy || selected.size > 0;
    demo.classList.toggle('selecting', show);
    bar.classList.toggle('show', show);
    toastEl.classList.toggle('raised', show);
    document.getElementById('total').textContent = plural(now.length, 'video');
    back.parentElement.hidden = now.length === all.length;
    if (busy) return;
    count.textContent = `${selected.size} selected`;
    allBtn.disabled = selected.size === now.length;
  }

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || busy || !bar.classList.contains('show')) return;
    if (confirmTimer) resetConfirm();
    else clearSelection();
  });

  // Start with one tick, so the bar is in view.
  selected.add(all[1]);
  anchor = all[1];
  sync();
})();
