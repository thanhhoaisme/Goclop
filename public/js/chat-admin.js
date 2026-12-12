// GVCN · Trò chuyện riêng với học sinh (tab 💬 Trò chuyện trong admin.html).
// File độc lập với admin.js: tự đọc token GVCN, tự mở WebSocket riêng để nhận
// sự kiện chat:changed / chat:message (chỉ chứa roomId, không chứa nội dung).
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TOKEN_KEY = 'hc4k_admin_token';
  const state = { requests: [], filter: 'pending', selected: null, messageCount: 0, unread: new Set(), ws: null, wsTimer: null, started: false };

  const token = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const dt = v => v ? new Date(v).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const tm = v => v ? new Date(v).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '';
  const keyOf = r => `${r.kind}:${r.id}`;
  function toast(msg) {
    const el = $('#toast'); if (!el) return;
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 3200);
  }
  async function api(url, options = {}) {
    const headers = { ...(options.headers || {}), Authorization: `Bearer ${token()}` };
    const res = await fetch(url, { credentials: 'same-origin', ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Không thể hoàn tất thao tác.');
    return data;
  }
  const post = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  // Styled confirm, reusing #adminConfirmModal from admin.html.
  function confirmBox(message, { title, okText }) {
    const modal = $('#adminConfirmModal'), ok = $('#adminConfirmOk'), cancel = $('#adminConfirmCancel');
    $('#adminConfirmTitle').textContent = title; $('#adminConfirmMessage').textContent = message;
    ok.textContent = okText; $('#adminConfirmPreview').classList.add('hidden');
    modal.classList.remove('hidden'); cancel.focus();
    return new Promise(resolve => {
      const done = v => { modal.classList.add('hidden'); ok.removeEventListener('click', y); cancel.removeEventListener('click', n); modal.removeEventListener('click', b); document.removeEventListener('keydown', k); resolve(v); };
      const y = () => done(true), n = () => done(false), b = e => { if (e.target === modal) done(false); }, k = e => { if (e.key === 'Escape') done(false); };
      ok.addEventListener('click', y); cancel.addEventListener('click', n); modal.addEventListener('click', b); document.addEventListener('keydown', k);
    });
  }

  function statusOf(r) {
    if (!r.room) return 'pending';
    return r.room.status === 'open' ? 'open' : 'ended';
  }
  function statusLabel(r) {
    if (!r.room) return '<span class="tag status-new">Chờ quyết định</span>';
    if (r.room.status === 'open') return '<span class="tag chat-tag-open">● Đang mở</span>';
    if (r.room.status === 'rejected') return '<span class="tag">Đã từ chối</span>';
    return '<span class="tag status-reviewed">Đã kết thúc</span>';
  }
  const closedByText = { student: 'học sinh kết thúc', teacher: 'GVCN kết thúc', auto: 'tự đóng sau 24 giờ không có tin nhắn' };
  function kindLabel(r) {
    if (r.kind === 'confession') return '💌 Tâm sự kín';
    const method = String(r.detail || '').split('|')[0];
    return method === 'zalo' ? '💬 Hẹn nhắn Zalo' : '🤝 Hẹn gặp trực tiếp';
  }

  function updateBadge() {
    const pending = state.requests.filter(r => !r.room).length;
    const badge = $('#chatNavBadge');
    const n = pending + state.unread.size;
    if (!badge) return;
    badge.textContent = n; badge.classList.toggle('hidden', !n);
  }
  function renderList() {
    const term = norm($('#chatSearch').value.trim());
    const list = state.requests.filter(r => {
      if (state.filter !== 'all' && statusOf(r) !== state.filter) return false;
      if (term && !norm(`${r.student?.full_name} ${r.student?.nickname} ${r.student?.class_name}`).includes(term)) return false;
      return true;
    });
    $('#chatRequestList').innerHTML = list.length ? list.map(r => {
      const k = keyOf(r);
      const unread = r.room && state.unread.has(r.room.id);
      const preview = r.text || (r.kind === 'appointment' ? 'Không có lời nhắn' : '');
      return `<button type="button" class="chat-req ${state.selected === k ? 'active' : ''} ${r.priority === 'priority' && !r.room ? 'priority' : ''}" data-key="${esc(k)}">
        <span class="chat-req-avatar">${esc((r.student?.full_name || '?').trim().slice(0, 1).toUpperCase())}</span>
        <span class="chat-req-main">
          <b>${esc(r.student?.full_name || 'Học sinh')}${unread ? ' <i class="chat-unread-dot" aria-label="Có tin mới"></i>' : ''}</b>
          <small>Lớp ${esc(r.student?.class_name || '')} · ${kindLabel(r)} · ${dt(r.room?.last_message_at || r.created_at)}</small>
          <span class="chat-req-preview">${esc(preview.length > 70 ? preview.slice(0, 70) + '…' : preview)}</span>
        </span>
        <span class="chat-req-status">${r.priority === 'priority' && !r.room ? '<span class="tag tag-danger">⚑</span>' : ''}${statusLabel(r)}</span>
      </button>`;
    }).join('') : `<div class="empty-state">${state.filter === 'pending' ? '🎉 Không còn yêu cầu nào chờ quyết định.' : 'Không có mục nào.'}</div>`;
    updateBadge();
  }

  async function loadRequests({ keepPane = true } = {}) {
    try {
      const data = await api('/api/admin/chat/requests');
      state.requests = data.requests;
      renderList();
      if (keepPane && state.selected) {
        // Chỉ dựng lại khung chat khi trạng thái phòng thay đổi, tránh xóa chữ GVCN đang gõ.
        const r = state.requests.find(x => keyOf(x) === state.selected);
        const sig = r ? `${r.room?.id || ''}:${r.room?.status || 'pending'}` : '';
        if (sig !== state.paneSig) renderPane(false);
      }
    } catch (error) {
      $('#chatRequestList').innerHTML = `<div class="empty-state">${esc(error.message)}</div>`;
    }
  }

  function requestBlock(r) {
    const [method, time] = String(r.detail || '').split('|');
    return `<div class="chat-source">
      <div class="chat-source-head">${kindLabel(r)} · gửi lúc ${dt(r.created_at)}${r.priority === 'priority' ? ' · <span class="tag tag-danger">⚑ Ưu tiên</span>' : ''}</div>
      ${r.kind === 'appointment' && method === 'direct' ? `<div class="chat-source-meta">🗓 Khung giờ mong muốn: <b>${esc(time)}</b></div>` : ''}
      ${r.text ? `<p>${esc(r.text)}</p>` : '<p class="muted">Không có lời nhắn.</p>'}
    </div>`;
  }
  async function renderPane(scrollToEnd = true) {
    const r = state.requests.find(x => keyOf(x) === state.selected);
    const pane = $('#chatPane');
    if (!r) { state.paneSig = ''; pane.innerHTML = '<div class="chat-pane-empty">💬<br>Chọn một yêu cầu bên trái để xem và trò chuyện.</div>'; return; }
    const room = r.room;
    const open = room?.status === 'open';
    state.paneSig = `${room?.id || ''}:${room?.status || 'pending'}`;
    pane.innerHTML = `
      <header class="chat-pane-head">
        <span class="chat-avatar">${esc((r.student?.full_name || '?').slice(0, 1).toUpperCase())}</span>
        <div class="chat-title"><b>${esc(r.student?.full_name || 'Học sinh')}</b><small>Lớp ${esc(r.student?.class_name || '')} · ${esc(r.student?.nickname || '')}${r.student?.phone ? ` · 📞 <a href="tel:${esc(r.student.phone)}">${esc(r.student.phone)}</a>` : ''}</small></div>
        ${statusLabel(r)}
        ${open ? `<div class="kebab"><button class="chat-icon-btn" type="button" data-kebab aria-haspopup="menu" aria-expanded="false" aria-label="Tùy chọn">⋮</button>
          <div class="kebab-menu hidden" role="menu"><button class="danger" type="button" role="menuitem" data-end>⏹ Kết thúc trò chuyện</button></div></div>` : ''}
      </header>
      <div class="chat-pane-body" id="chatPaneBody">${requestBlock(r)}<div id="chatThread"></div></div>
      ${!room ? `<div class="chat-decide">
          <p>Học sinh đang chờ GVCN. Chấp nhận để mở phòng chat riêng (tự đóng sau 24 giờ không có tin nhắn).</p>
          <div class="chat-decide-actions"><button class="btn-admin" type="button" data-reject>Từ chối</button><button class="btn-admin primary" type="button" data-accept>✓ Chấp nhận & mở trò chuyện</button></div>
        </div>` : ''}
      ${open ? `<form class="chat-input" data-form><textarea rows="1" maxlength="2000" placeholder="Nhắn cho ${esc(r.student?.nickname || 'học sinh')}..." aria-label="Tin nhắn"></textarea><button type="submit" aria-label="Gửi">➤</button></form>` : ''}
      ${room && !open ? `<div class="chat-ended">${room.status === 'rejected'
          ? `Đã từ chối trò chuyện lúc ${dt(room.created_at)}.`
          : `Đã kết thúc lúc ${dt(room.closed_at)} (${closedByText[room.closed_by] || ''}). Chỉ GVCN xem lại được lịch sử này.`}</div>` : ''}`;
    if (room && room.status !== 'rejected') await loadThread(scrollToEnd);
    if (open) $('[data-form] textarea', pane)?.focus({ preventScroll: true });
  }
  async function loadThread(scrollToEnd = true) {
    const r = state.requests.find(x => keyOf(x) === state.selected);
    if (!r?.room) return;
    try {
      const { messages } = await api(`/api/admin/chat/rooms/${encodeURIComponent(r.room.id)}/messages`);
      state.unread.delete(r.room.id); updateBadge();
      const thread = $('#chatThread'); if (!thread) return;
      let lastDay = '';
      thread.innerHTML = messages.length ? messages.map(m => {
        const day = new Date(m.created_at).toLocaleDateString('vi-VN');
        const sep = day !== lastDay ? `<div class="chat-day">${esc(day)}</div>` : '';
        lastDay = day;
        return `${sep}<div class="chat-row ${m.sender === 'teacher' ? 'mine' : 'theirs'}"><div class="bubble">${esc(m.body)}<time>${tm(m.created_at)}</time></div></div>`;
      }).join('') : '<div class="chat-empty">Chưa có tin nhắn. Hãy gửi lời chào đầu tiên để học sinh yên tâm chia sẻ 🌿</div>';
      const body = $('#chatPaneBody');
      if (scrollToEnd || messages.length !== state.messageCount) body.scrollTop = body.scrollHeight;
      state.messageCount = messages.length;
    } catch (error) { toast(error.message); }
  }

  // Events
  $$('[data-chat-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.chatFilter;
    $$('[data-chat-filter]').forEach(x => x.classList.toggle('active', x === b));
    renderList();
  }));
  $('#chatSearch').addEventListener('input', renderList);
  $('#chatRequestList').addEventListener('click', e => {
    const item = e.target.closest('[data-key]'); if (!item) return;
    state.selected = item.dataset.key; state.messageCount = 0;
    renderList(); renderPane(true);
    $('#chatPane').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  const closeKebabs = () => $$('#chatPane .kebab-menu').forEach(m => { m.classList.add('hidden'); m.previousElementSibling?.setAttribute('aria-expanded', 'false'); });
  document.addEventListener('click', e => { if (!e.target.closest('#chatPane .kebab')) closeKebabs(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeKebabs(); });
  $('#chatPane').addEventListener('click', async e => {
    const r = state.requests.find(x => keyOf(x) === state.selected); if (!r) return;
    const kebab = e.target.closest('[data-kebab]');
    if (kebab) {
      const menu = kebab.nextElementSibling; const opening = menu.classList.contains('hidden');
      closeKebabs(); menu.classList.toggle('hidden', !opening); kebab.setAttribute('aria-expanded', String(opening));
      return;
    }
    const btn = e.target.closest('[data-accept],[data-reject],[data-end]'); if (!btn) return;
    try {
      if (btn.matches('[data-accept]')) {
        btn.disabled = true;
        await post(`/api/admin/chat/requests/${r.kind}/${encodeURIComponent(r.id)}/accept`);
        toast('Đã mở trò chuyện. Học sinh sẽ nhận được thông báo.');
      } else if (btn.matches('[data-reject]')) {
        const ok = await confirmBox('Học sinh sẽ thấy GVCN chưa mở trò chuyện cho yêu cầu này. Thầy cô vẫn có thể liên hệ em theo cách khác.', { title: 'Từ chối trò chuyện?', okText: 'Từ chối' });
        if (!ok) return;
        await post(`/api/admin/chat/requests/${r.kind}/${encodeURIComponent(r.id)}/reject`);
        toast('Đã từ chối trò chuyện.');
      } else {
        closeKebabs();
        const ok = await confirmBox('Học sinh sẽ không nhắn tiếp được và không xem lại được tin nhắn. GVCN vẫn xem lại được lịch sử.', { title: 'Kết thúc trò chuyện?', okText: 'Kết thúc' });
        if (!ok) return;
        await post(`/api/admin/chat/rooms/${encodeURIComponent(r.room.id)}/end`);
        toast('Đã kết thúc trò chuyện.');
      }
      await loadRequests({ keepPane: false });
      renderPane(true);
    } catch (error) { toast(error.message); btn.disabled = false; loadRequests(); }
  });
  $('#chatPane').addEventListener('submit', async e => {
    if (!e.target.matches('[data-form]')) return;
    e.preventDefault();
    const r = state.requests.find(x => keyOf(x) === state.selected); if (!r?.room) return;
    const ta = $('textarea', e.target); const body = ta.value.trim(); if (!body) return;
    const btn = $('button', e.target); btn.disabled = true;
    try {
      await post(`/api/admin/chat/rooms/${encodeURIComponent(r.room.id)}/messages`, { body });
      ta.value = ''; ta.style.height = '';
      await loadThread(true);
    } catch (error) { toast(error.message); loadRequests(); }
    finally { btn.disabled = false; ta.focus(); }
  });
  $('#chatPane').addEventListener('keydown', e => {
    if (e.target.matches('[data-form] textarea') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault(); e.target.form.requestSubmit();
    }
  });
  $('#chatPane').addEventListener('input', e => {
    if (!e.target.matches('[data-form] textarea')) return;
    e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
  });

  // Realtime (separate socket so admin.js does not need changes)
  let reloadTimer;
  function scheduleReload() { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => loadRequests(), 250); }
  function connect() {
    if (!token() || (state.ws && state.ws.readyState <= 1)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(token())}&role=admin`);
    state.ws = ws;
    ws.addEventListener('message', ev => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'chat:message') {
        const r = state.requests.find(x => keyOf(x) === state.selected);
        const chatVisible = $('#admin-chat')?.classList.contains('active');
        if (r?.room?.id === msg.roomId && chatVisible) loadThread(false);
        else { state.unread.add(msg.roomId); toast('💬 Có tin nhắn mới từ học sinh.'); }
        scheduleReload();
      } else if (msg.type === 'chat:changed') {
        if (msg.action === 'ended-by-student') toast('Một học sinh vừa kết thúc trò chuyện.');
        scheduleReload();
      } else if (msg.type === 'support:changed' || msg.type === 'appointments:changed') {
        scheduleReload(); // yêu cầu mới từ Kênh kết nối riêng
      }
    });
    ws.addEventListener('close', () => {
      if (state.ws === ws) state.ws = null;
      clearTimeout(state.wsTimer);
      if (token()) state.wsTimer = setTimeout(connect, 3000);
    });
  }
  function start() {
    if (state.started || !token()) return;
    state.started = true;
    loadRequests(); connect();
  }
  function stop() {
    state.started = false; clearTimeout(state.wsTimer);
    if (state.ws) { try { state.ws.close(); } catch {} state.ws = null; }
  }
  // Start when admin.js shows the dashboard; stop on logout.
  const appView = $('#adminAppView');
  new MutationObserver(() => (appView.classList.contains('hidden') ? stop() : start()))
    .observe(appView, { attributes: true, attributeFilter: ['class'] });
  if (!appView.classList.contains('hidden')) start();
  $$('[data-admin-tab="chat"]').forEach(b => b.addEventListener('click', () => { start(); loadRequests(); }));
})();
