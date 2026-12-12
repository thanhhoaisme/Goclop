(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const TOKEN_KEY = 'hc4k_admin_token';
  const SEEN_KEY = 'hc4k_admin_seen';
  const emotionNames = { full: 'Đầy pin', stable: 'Ổn áp', low: 'Hơi tụt pin', overloaded: 'Quá tải', red: 'Báo động đỏ' };
  const emotionIcons = { full: '🔋', stable: '🌤️', low: '🌥️', overloaded: '🌧️', red: '🧡' };
  const EMOTION_ORDER = ['full', 'stable', 'low', 'overloaded', 'red'];
  const studyStatusNames = { open: 'Đang tìm', full: 'Đã ghép đủ', closed: 'Đã đóng' };
  const studyModeNames = { online: 'Online', offline: 'Offline', both: 'Online & Offline' };
  const reportReasonNames = { spam: 'Spam / lặp lại', offensive: 'Ngôn từ không phù hợp', unsafe: 'Không an toàn', personal_info: 'Lộ thông tin cá nhân', other: 'Lý do khác' };
  const announcementKinds = {
    notice: { label: 'Thông báo', icon: '📢' },
    exam: { label: 'Mốc tuyển sinh / kỳ thi', icon: '🎓' },
    study: { label: 'Lịch học / ôn tập', icon: '📚' }
  };
  const state = {
    authenticated: false,
    currentTab: 'overview',
    ws: null,
    wsReconnectTimer: null,
    wsBackoff: 1500,
    checkins: [],
    emotionFilter: 'all',
    announcements: [],
    latest: {}
  };

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }
  function setToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
  }
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  }
  function toast(message) {
    const el = $('#toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 3200);
  }
  function normalize(text) { return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd'); }
  const byNewest = (a, b) => new Date(b.created_at) - new Date(a.created_at);
  // Styled confirm dialog (replaces the browser confirm()).
  function showConfirm(message, { title = 'Xác nhận', okText = 'Xóa', previewHtml = '' } = {}) {
    const modal = $('#adminConfirmModal');
    const okButton = $('#adminConfirmOk');
    const cancelButton = $('#adminConfirmCancel');
    const preview = $('#adminConfirmPreview');
    $('#adminConfirmTitle').textContent = title;
    $('#adminConfirmMessage').textContent = message;
    okButton.textContent = okText;
    preview.innerHTML = previewHtml;
    preview.classList.toggle('hidden', !previewHtml);
    modal.classList.remove('hidden');
    cancelButton.focus();
    return new Promise(resolve => {
      const finish = result => {
        modal.classList.add('hidden');
        okButton.removeEventListener('click', onOk);
        cancelButton.removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKey);
        resolve(result);
      };
      const onOk = () => finish(true);
      const onCancel = () => finish(false);
      const onBackdrop = event => { if (event.target === modal) finish(false); };
      const onKey = event => { if (event.key === 'Escape') finish(false); };
      okButton.addEventListener('click', onOk);
      cancelButton.addEventListener('click', onCancel);
      modal.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKey);
    });
  }
  async function api(url, options = {}) {
    const token = getToken();
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(url, { credentials: 'same-origin', ...options, headers });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && state.authenticated) {
      setToken('');
      showLogin();
    }
    if (!response.ok) throw new Error(data.error || 'Không thể hoàn tất thao tác.');
    return data;
  }
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const dateTime = value => value ? new Date(value).toLocaleString('vi-VN', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
  const dateOnly = value => value ? new Date(value).toLocaleDateString('vi-VN') : '';

  /* ---------- Số thông báo mới trên sidebar (Học sinh, Ghép đội, Tín hiệu cảm xúc) ----------
   * Lưu mốc "đã xem" (created_at mới nhất GVCN đã thấy) cho từng mục trong localStorage.
   * Số trên sidebar = số bản ghi có created_at sau mốc đó. Bấm vào mục => coi như đã đọc. */
  const BADGE_SOURCES = {
    students: async () => (await api('/api/admin/students')).students.map(s => s.created_at),
    study: async () => {
      const [{ groups }, { reports }] = await Promise.all([api('/api/admin/study-groups'), api('/api/admin/study-groups/reports')]);
      return [...groups.map(g => g.created_at), ...reports.map(r => r.created_at)];
    },
    support: async () => (await api('/api/admin/checkins')).checkins.map(c => c.created_at)
  };
  function readSeen() { try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch { return {}; } }
  function writeSeen(seen) { try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch {} }
  function setBadge(key, count) {
    const badge = $(`[data-new-badge="${key}"]`);
    if (!badge) return;
    badge.textContent = count > 99 ? '99+' : count;
    badge.classList.toggle('hidden', !count);
  }
  function markSeen(key) {
    if (!(key in BADGE_SOURCES)) return;
    const seen = readSeen();
    if (state.latest[key]) seen[key] = state.latest[key];
    else if (!seen[key]) seen[key] = new Date().toISOString();
    writeSeen(seen);
    setBadge(key, 0);
  }
  async function refreshBadge(key) {
    try {
      const times = (await BADGE_SOURCES[key]()).filter(Boolean).map(t => new Date(t).getTime());
      const latest = times.length ? new Date(Math.max(...times)).toISOString() : null;
      state.latest[key] = latest;
      const seen = readSeen();
      if (!seen[key]) { seen[key] = latest || new Date().toISOString(); writeSeen(seen); } // lần đầu: chưa có gì là "mới"
      if (state.currentTab === key) return markSeen(key);
      const mark = new Date(seen[key]).getTime();
      setBadge(key, times.filter(t => t > mark).length);
    } catch {}
  }
  function refreshAllBadges() { Object.keys(BADGE_SOURCES).forEach(refreshBadge); }

  function disconnectWebSocket() {
    clearTimeout(state.wsReconnectTimer);
    state.wsReconnectTimer = null;
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
  }
  function connectWebSocket() {
    if (!state.authenticated) return;
    if (state.ws && [WebSocket.OPEN, WebSocket.CONNECTING].includes(state.ws.readyState)) return;
    const token = getToken();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const query = token ? `token=${encodeURIComponent(token)}&role=admin` : 'role=admin';
    const socket = new WebSocket(`${protocol}//${window.location.host}/ws?${query}`);
    state.ws = socket;
    socket.addEventListener('open', () => {
      state.wsBackoff = 1500;
    });
    socket.addEventListener('message', event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'students:changed') {
        loadDashboard();
        refreshBadge('students');
        if (state.currentTab === 'students') loadStudents();
      } else if (msg.type === 'support:changed') {
        loadDashboard();
        refreshBadge('support');
        if (state.currentTab === 'support') loadSupport();
      } else if (msg.type === 'announcements:changed') {
        if (state.currentTab === 'classroom') loadClassroom();
      } else if (msg.type === 'study-groups:changed' || msg.type === 'study-groups:membership:changed') {
        if (msg.action === 'reported') toast('Có báo cáo mới về bài ghép đội.');
        scheduleStudyRefresh();
      }
    });
    socket.addEventListener('close', event => {
      if (state.ws === socket) state.ws = null;
      if (!state.authenticated || event.code === 4001) return;
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = setTimeout(() => {
        state.wsBackoff = Math.min(state.wsBackoff * 1.5, 10000);
        connectWebSocket();
      }, state.wsBackoff);
    });
  }

  function showLogin() {
    state.authenticated = false;
    disconnectWebSocket();
    $('#adminLoginView').classList.remove('hidden');
    $('#adminAppView').classList.add('hidden');
  }
  function showAdmin(token) {
    if (token) setToken(token);
    state.authenticated = true;
    $('#adminLoginView').classList.add('hidden');
    $('#adminAppView').classList.remove('hidden');
    loadDashboard();
    refreshAllBadges();
    connectWebSocket();
  }
  function switchTab(tab) {
    state.currentTab = tab;
    $$('.admin-nav').forEach(button => button.classList.toggle('active', button.dataset.adminTab === tab));
    $$('.admin-section').forEach(section => section.classList.toggle('active', section.id === `admin-${tab}`));
    markSeen(tab);
    const loaders = {
      overview: loadDashboard, students: loadStudents,
      support: loadSupport, study: loadStudyGroups, classroom: loadClassroom
    };
    (loaders[tab] || (() => {}))();
  }
  $$('.admin-nav').forEach(button => button.addEventListener('click', () => switchTab(button.dataset.adminTab)));

  $('#adminLoginForm').addEventListener('submit', async event => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const data = await api('/api/admin/login', json('POST', body));
      showAdmin(data.token);
      toast('Đăng nhập quản trị thành công.');
    } catch (error) { toast(error.message); }
  });
  $('#adminLogout').addEventListener('click', async () => {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch {}
    setToken('');
    showLogin();
  });

  async function loadDashboard() {
    try {
      const data = await api('/api/admin/dashboard');
      const values = Object.fromEntries((data.emotions || []).map(item => [item.emotion, item.total]));
      const total = Object.values(values).reduce((sum, n) => sum + n, 0);
      const stats = [
        ['Học sinh đã đăng ký', data.students],
        ['Check-in 7 ngày qua', total],
        ['Cần chú ý (Quá tải / Báo động đỏ)', (values.overloaded || 0) + (values.red || 0)],
        ['Nhóm học đang hoạt động', data.studyGroups?.active ?? 0],
        ['Báo cáo ghép đội chưa xử lý', data.studyGroups?.open_reports ?? 0]
      ];
      $('#adminStats').innerHTML = stats.map(([label, value]) => `<div class="stat-card"><small>${label}</small><strong>${value}</strong></div>`).join('');
      $('#emotionChart').innerHTML = total ? EMOTION_ORDER.map(key => {
        const count = values[key] || 0; const width = total ? Math.round(count / total * 100) : 0;
        return `<div class="bar-row"><span>${emotionNames[key]}</span><div class="bar-track"><span style="width:${width}%"></span></div><b>${count}</b></div>`;
      }).join('') + `<p class="muted small-info">Tổng cộng ${total} lượt check-in trong 7 ngày gần nhất. Đây là số lượt, không phải số học sinh duy nhất.</p>` : '<div class="empty-state">Chưa có dữ liệu check-in trong 7 ngày gần nhất.</div>';
    } catch (error) { toast(error.message); }
  }

  async function loadStudents() {
    try {
      const { students } = await api('/api/admin/students');
      const sorted = [...students].sort(byNewest);
      $('#studentsTable').innerHTML = sorted.length ? `<table class="admin-table"><thead><tr><th>Học sinh</th><th>Lớp</th><th>Email</th><th>SĐT / Zalo</th><th>Biệt danh</th><th>Chia sẻ liên hệ</th><th>Ngày đăng ký</th></tr></thead><tbody>${sorted.map(s => `
        <tr><td><b>${esc(s.full_name)}</b></td><td>${esc(s.class_name)}</td><td>${esc(s.email)}</td><td>${esc(s.phone)}</td><td>${esc(s.nickname)}</td>
        <td>${s.share_contact ? 'Có' : 'Không'}</td><td>${dateTime(s.created_at)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">Chưa có học sinh đăng ký.</div>';
    } catch (error) { $('#studentsTable').textContent = error.message; }
  }

  // ---------- K2 · Tín hiệu cảm xúc (mới nhất lên đầu, có nút xóa) ----------
  function renderCheckinCard(checkin) {
    const attention = ['red', 'overloaded'].includes(checkin.emotion);
    const answers = checkin.answers || [];
    return `
      <article class="checkin-card emo-${esc(checkin.emotion)} ${attention ? 'is-attention' : ''}" data-checkin-id="${esc(checkin.id)}">
        <div class="checkin-emoji" aria-hidden="true">${emotionIcons[checkin.emotion] || '•'}</div>
        <div class="checkin-body">
          <div class="inbox-head">
            <div class="inbox-who"><b>${esc(checkin.full_name)}</b><span>${esc(checkin.nickname)} · Lớp ${esc(checkin.class_name)}</span></div>
            <div class="inbox-badges">
              <span class="tag emo-tag emo-${esc(checkin.emotion)}">${emotionNames[checkin.emotion] || checkin.emotion}</span>
              <span class="checkin-time">🕒 ${dateTime(checkin.created_at)}</span>
              <button class="btn-delete-soft btn-delete-sm" type="button" data-delete-checkin aria-label="Xóa lượt check-in của ${esc(checkin.full_name)}"><span aria-hidden="true">🗑</span> Xóa</button>
            </div>
          </div>
          ${attention ? '<div class="attention-note">⚑ Nên chủ động hỏi thăm em này trong hôm nay.</div>' : ''}
          ${answers.length ? `<dl class="qa-list">${answers.map(a => `<div class="qa-item"><dt>${esc(a.question)}</dt><dd>${esc(a.answer)}</dd></div>`).join('')}</dl>` : '<p class="qa-empty">Không có câu trả lời (lượt check-in theo luồng cũ).</p>'}
        </div>
      </article>`;
  }
  function renderSupport() {
    const weekAgo = Date.now() - 7 * 86400000;
    const recent = state.checkins.filter(c => new Date(c.created_at).getTime() >= weekAgo);
    const counts = Object.fromEntries(EMOTION_ORDER.map(key => [key, recent.filter(c => c.emotion === key).length]));
    $('#emotionSummary').innerHTML = EMOTION_ORDER.map(key => `
      <button type="button" class="emotion-tile emo-${key} ${state.emotionFilter === key ? 'active' : ''}" data-emotion-tile="${key}">
        <span class="emotion-tile-icon">${emotionIcons[key]}</span><strong>${counts[key]}</strong><small>${emotionNames[key]}</small>
      </button>`).join('') + '<p class="emotion-summary-note">Số lượt check-in trong 7 ngày gần nhất · bấm để lọc</p>';
    const term = normalize($('#checkinSearch').value.trim());
    const filtered = state.checkins.filter(c => {
      if (state.emotionFilter === 'attention' && !['red', 'overloaded'].includes(c.emotion)) return false;
      if (EMOTION_ORDER.includes(state.emotionFilter) && c.emotion !== state.emotionFilter) return false;
      if (term && !normalize(`${c.full_name} ${c.nickname} ${c.class_name}`).includes(term)) return false;
      return true;
    }).slice(0, 100);
    $('#checkinsList').innerHTML = filtered.length ? filtered.map(renderCheckinCard).join('') : '<div class="empty-state">Không có lượt check-in phù hợp.</div>';
  }
  function setEmotionFilter(value) {
    state.emotionFilter = value;
    $$('[data-emotion-filter]').forEach(item => item.classList.toggle('active', item.dataset.emotionFilter === value));
    renderSupport();
  }
  async function loadSupport() {
    if (!state.checkins.length) $('#checkinsList').innerHTML = '<div class="empty-state">Đang tải check-in...</div>';
    try {
      const { checkins } = await api('/api/admin/checkins');
      state.checkins = [...checkins].sort(byNewest); // mới nhất lên đầu cho mọi bộ lọc
      renderSupport();
    } catch (error) { $('#checkinsList').innerHTML = `<div class="empty-state">${esc(error.message)}</div>`; }
  }
  $$('[data-emotion-filter]').forEach(button => button.addEventListener('click', () => setEmotionFilter(button.dataset.emotionFilter)));
  $('#emotionSummary').addEventListener('click', event => {
    const tile = event.target.closest('[data-emotion-tile]'); if (!tile) return;
    setEmotionFilter(state.emotionFilter === tile.dataset.emotionTile ? 'all' : tile.dataset.emotionTile);
  });
  $('#checkinSearch').addEventListener('input', renderSupport);
  $('#checkinsList').addEventListener('click', async event => {
    const button = event.target.closest('[data-delete-checkin]'); if (!button) return;
    const card = button.closest('[data-checkin-id]');
    const item = state.checkins.find(c => c.id === card.dataset.checkinId);
    const ok = await showConfirm('Lượt check-in và các câu trả lời kèm theo sẽ bị xóa vĩnh viễn.', {
      title: 'Xóa lượt check-in?',
      okText: 'Xóa',
      previewHtml: item ? `<b>${esc(item.full_name)} · ${esc(emotionNames[item.emotion] || item.emotion)}</b><p>${esc(dateTime(item.created_at))}</p>` : ''
    });
    if (!ok) return;
    button.disabled = true;
    try {
      await api(`/api/admin/checkins/${encodeURIComponent(card.dataset.checkinId)}`, { method: 'DELETE' });
      state.checkins = state.checkins.filter(c => c.id !== card.dataset.checkinId);
      renderSupport();
      loadDashboard();
      toast('Đã xóa lượt check-in.');
    } catch (error) { button.disabled = false; toast(error.message); }
  });

  // ---------- K1 · Ghép đội học tập — kiểm duyệt (không lộ danh sách thành viên / số liên hệ) ----------
  let studyRefreshTimer = null;
  function scheduleStudyRefresh() {
    clearTimeout(studyRefreshTimer);
    studyRefreshTimer = setTimeout(() => {
      loadDashboard();
      refreshBadge('study');
      if (state.currentTab === 'study') loadStudyGroups();
    }, 300);
  }
  async function loadStudyGroups() {
    const className = $('#studyClassFilter').value;
    const status = $('#studyStatusFilter').value;
    const params = new URLSearchParams();
    if (className) params.set('className', className);
    if (status) params.set('status', status);
    try {
      const [{ groups, classes }, { reports }] = await Promise.all([
        api(`/api/admin/study-groups?${params}`),
        api('/api/admin/study-groups/reports')
      ]);
      const classSelect = $('#studyClassFilter');
      classSelect.innerHTML = '<option value="">Tất cả lớp</option>' + classes.map(name => `<option value="${esc(name)}" ${name === className ? 'selected' : ''}>${esc(name)}</option>`).join('');
      $('#studyGroupsTable').innerHTML = groups.length ? `<table class="admin-table"><thead><tr><th>Lớp</th><th>Chủ bài</th><th>Nội dung</th><th>Hình thức · Thời gian · Địa điểm</th><th>Thành viên</th><th>Trạng thái</th><th>Báo cáo</th><th>Thao tác</th></tr></thead><tbody>${groups.map(g => `
        <tr data-study-id="${esc(g.id)}" data-hidden="${g.is_hidden ? '1' : '0'}">
          <td>${esc(g.class_name)}</td>
          <td>${esc(g.owner_name)}<br><small>${esc(g.owner_nickname)}</small></td>
          <td><b>${esc(g.subject)}</b> · ${esc(g.title)}${g.description ? `<br><small>${esc(g.description)}</small>` : ''}<br><small>${dateTime(g.created_at)}</small></td>
          <td>${studyModeNames[g.mode] || ''}<br><small>${esc(g.preferred_time)}${g.location ? ` · ${esc(g.location)}` : ''}</small></td>
          <td>${g.current_members}/${g.capacity}${g.pending_count ? `<br><small>${g.pending_count} chờ duyệt</small>` : ''}</td>
          <td><span class="admin-badge">${studyStatusNames[g.status] || g.status}</span>${g.is_hidden ? '<span class="admin-badge muted-badge">Đang ẩn</span>' : ''}</td>
          <td>${g.open_report_count ? `<span class="admin-badge warn">${g.open_report_count} chưa xử lý</span>` : ''}${g.report_count ? `<br><small>Tổng ${g.report_count}</small>` : '—'}</td>
          <td><button data-study-hide type="button">${g.is_hidden ? 'Hiện lại' : 'Ẩn bài'}</button>${g.status !== 'closed' ? '<button data-study-close type="button">Đóng bài</button>' : ''}</td>
        </tr>`).join('')}</tbody></table>` : '<div class="empty-state">Không có bài ghép đội phù hợp bộ lọc.</div>';
      $('#studyReportsList').innerHTML = reports.length ? reports.map(r => `
        <article class="admin-record ${r.status === 'open' ? 'priority' : ''}" data-report-id="${esc(r.id)}" data-report-status="${esc(r.status)}">
          <h4>${esc(reportReasonNames[r.reason] || r.reason)} · ${esc(r.subject)} · ${esc(r.title)}</h4>
          <small>Lớp ${esc(r.class_name)} · Người báo cáo: ${esc(r.reporter_name)} (${esc(r.reporter_nickname)}) · ${dateTime(r.created_at)} · Bài: ${studyStatusNames[r.group_status] || r.group_status}${r.is_hidden ? ' · đang ẩn' : ''}</small>
          ${r.detail ? `<p>${esc(r.detail)}</p>` : ''}
          <div class="admin-record-actions"><button data-report-toggle type="button">${r.status === 'open' ? 'Đánh dấu đã xử lý' : 'Mở lại báo cáo'}</button></div>
        </article>`).join('') : '<div class="empty-state">Chưa có báo cáo nào.</div>';
    } catch (error) {
      $('#studyGroupsTable').innerHTML = `<div class="empty-state">${esc(error.message)}</div>`;
    }
  }
  $('#studyClassFilter').addEventListener('change', loadStudyGroups);
  $('#studyStatusFilter').addEventListener('change', loadStudyGroups);
  $('#studyGroupsTable').addEventListener('click', async event => {
    const row = event.target.closest('[data-study-id]'); if (!row) return;
    const id = row.dataset.studyId;
    try {
      if (event.target.closest('[data-study-hide]')) {
        const hidden = row.dataset.hidden === '1';
        await api(`/api/admin/study-groups/${encodeURIComponent(id)}`, json('PATCH', { isHidden: !hidden }));
        toast(hidden ? 'Đã hiện lại bài ghép đội.' : 'Đã ẩn bài ghép đội khỏi lớp.');
        loadStudyGroups();
      }
      if (event.target.closest('[data-study-close]')) {
        const ok = await showConfirm('Học sinh sẽ không thể xin tham gia nhóm này nữa.', { title: 'Đóng bài ghép đội?', okText: 'Đóng bài' });
        if (!ok) return;
        await api(`/api/admin/study-groups/${encodeURIComponent(id)}`, json('PATCH', { status: 'closed' }));
        toast('Đã đóng bài ghép đội.');
        loadStudyGroups();
      }
    } catch (error) { toast(error.message); }
  });
  $('#studyReportsList').addEventListener('click', async event => {
    const button = event.target.closest('[data-report-toggle]'); if (!button) return;
    const card = button.closest('[data-report-id]');
    const next = card.dataset.reportStatus === 'open' ? 'reviewed' : 'open';
    try {
      await api(`/api/admin/study-groups/reports/${encodeURIComponent(card.dataset.reportId)}`, json('PATCH', { status: next }));
      toast(next === 'reviewed' ? 'Đã đánh dấu báo cáo là đã xử lý.' : 'Đã mở lại báo cáo.');
      loadStudyGroups();
    } catch (error) { toast(error.message); }
  });

  // ---------- K1 · Thông tin lớp — quản lý thông báo ----------
  function renderAnnouncementCard(item) {
    const kind = announcementKinds[item.kind] || announcementKinds.notice;
    return `
      <article class="announcement-admin-card kind-${esc(item.kind || 'notice')}" data-announcement-id="${esc(item.id)}">
        <div class="announcement-admin-main">
          <span class="announcement-admin-icon" aria-hidden="true">${kind.icon}</span>
          <div class="announcement-admin-text">
            <div class="announcement-admin-meta"><span class="announcement-kind">${kind.label}</span>${item.is_published === false ? '<span class="admin-badge muted-badge">Đang ẩn</span>' : ''}</div>
            <h4>${esc(item.title)}</h4>
            <p>${esc(item.body)}</p>
            <small>${item.event_date ? `📅 Ngày diễn ra: ${dateOnly(item.event_date)} · ` : ''}Đăng lúc ${dateTime(item.created_at)}</small>
          </div>
        </div>
        <button class="btn-delete-soft" data-delete-announcement type="button" aria-label="Xóa thông báo ${esc(item.title)}"><span aria-hidden="true">🗑</span> Xóa</button>
      </article>`;
  }
  async function loadClassroom() {
    const list = $('#announcementsAdmin');
    if (!state.announcements.length) list.innerHTML = '<div class="empty-state">Đang tải thông báo...</div>';
    try {
      const { announcements } = await api('/api/admin/announcements');
      state.announcements = announcements;
      $('#announcementCount').textContent = `${announcements.length} thông báo`;
      list.innerHTML = announcements.length
        ? announcements.map(renderAnnouncementCard).join('')
        : '<div class="empty-state">Chưa có thông báo nào. Thông báo mới sẽ hiển thị tại đây.</div>';
    } catch (error) {
      list.innerHTML = `<div class="empty-state">${esc(error.message)}</div>`;
    }
  }
  $('#announcementForm').addEventListener('submit', async event => {
    event.preventDefault();
    const formEl = event.currentTarget;
    const body = Object.fromEntries(new FormData(formEl).entries());
    body.eventDate = body.eventDate || null;
    try { await api('/api/admin/announcements', json('POST', body)); formEl.reset(); toast('Thông báo đã được đăng cho học sinh.'); loadClassroom(); }
    catch (error) { toast(error.message); }
  });
  $('#announcementsAdmin').addEventListener('click', async event => {
    const button = event.target.closest('[data-delete-announcement]'); if (!button) return;
    const card = button.closest('[data-announcement-id]');
    const item = state.announcements.find(a => a.id === card.dataset.announcementId);
    const ok = await showConfirm('Học sinh sẽ không còn thấy thông báo này. Thao tác không thể hoàn tác.', {
      title: 'Xóa thông báo?',
      okText: 'Xóa thông báo',
      previewHtml: item ? `<b>${esc(item.title)}</b><p>${esc(item.body)}</p>` : ''
    });
    if (!ok) return;
    button.disabled = true;
    try {
      await api(`/api/admin/announcements/${encodeURIComponent(card.dataset.announcementId)}`, { method: 'DELETE' });
      toast('Đã xóa thông báo.');
      loadClassroom();
    } catch (error) { button.disabled = false; toast(error.message); }
  });

  api('/api/admin/session')
    .then(data => data.authenticated ? showAdmin(data.token) : (setToken(''), showLogin()))
    .catch(() => showLogin());
})();
