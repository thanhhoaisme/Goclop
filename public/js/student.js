(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const TOKEN_KEY = 'hc4k_student_token';
  const state = {
    student: null,
    settings: {},
    emotion: null,
    questions: [],
    checkinTicket: null,
    questionRequest: 0,
    breathTimer: null,
    currentView: 'k1',
    ws: null,
    wsReconnectTimer: null,
    wsBackoff: 1500,
    chatRooms: [],
    chatRoomId: null,
    chatMessageCount: 0
  };
  const emotionLabels = { full: 'Đầy pin', stable: 'Ổn áp', low: 'Hơi tụt pin', overloaded: 'Quá tải', red: 'Báo động đỏ' };
  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }
  function setToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
  }
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  }
  // Thông báo nổi giữa màn hình (vị trí do overrides.css quyết định).
  function toast(message) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => element.classList.remove('show'), 3200);
  }
  function showConfirm(message, { title = 'Xác nhận xóa', okText = 'Xóa' } = {}) {
    return new Promise(resolve => {
      const modal = $('#confirmModal');
      $('#confirmTitle').textContent = title;
      $('#confirmMessage').textContent = message;
      $('#confirmOk').textContent = okText;
      modal.classList.remove('hidden');
      const cleanup = result => {
        modal.classList.add('hidden');
        $('#confirmOk').removeEventListener('click', onOk);
        $('#confirmCancel').removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKey);
        resolve(result);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);
      const onBackdrop = e => { if (e.target === modal) cleanup(false); };
      const onKey = e => { if (e.key === 'Escape') cleanup(false); };
      $('#confirmOk').addEventListener('click', onOk);
      $('#confirmCancel').addEventListener('click', onCancel);
      modal.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKey);
    });
  }
  async function api(url, options = {}) {
    const token = getToken();
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(url, { credentials: 'same-origin', ...options, headers });
    const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (response.status === 401 && state.student) {
      setToken('');
      disconnectWebSocket();
      state.student = null;
      showAuth();
    }
    if (!response.ok) throw new Error(data.error || `Có lỗi xảy ra (mã ${response.status}). Em thử lại nhé.`);
    return data;
  }
  function jsonOptions(method, body) {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }
  function formatDate(value) {
    if (!value) return '';
    return new Date(value).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function formatDateTime(value) {
    if (!value) return '';
    return new Date(value).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function formatTime(value) {
    if (!value) return '';
    return new Date(value).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  }
  function setAuthTab(tab) {
    $$('.auth-tab').forEach(button => button.classList.toggle('active', button.dataset.authTab === tab));
    $('#loginForm').classList.toggle('hidden', tab !== 'login');
    $('#registerForm').classList.toggle('hidden', tab !== 'register');
    $('#forgotForm').classList.add('hidden');
  }
  function disconnectWebSocket() {
    clearTimeout(state.wsReconnectTimer);
    state.wsReconnectTimer = null;
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
  }
  function connectWebSocket() {
    if (!state.student) return;
    if (state.ws && [WebSocket.OPEN, WebSocket.CONNECTING].includes(state.ws.readyState)) return;
    const token = getToken();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const query = token ? `token=${encodeURIComponent(token)}&role=student` : 'role=student';
    const socket = new WebSocket(`${protocol}//${window.location.host}/ws?${query}`);
    state.ws = socket;
    socket.addEventListener('open', () => {
      state.wsBackoff = 1500;
    });
    socket.addEventListener('message', event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'announcements:changed') {
        loadHome();
        toast('GVCN vừa cập nhật thông báo mới.');
      } else if (msg.type === 'appointments:changed' || msg.type === 'confessions:changed') {
        loadPrivateHistory();
      } else if (msg.type === 'chat:changed' || msg.type === 'chat:message') {
        handleChatRealtime(msg);
      } else if (msg.type === 'study-groups:changed' || msg.type === 'study-groups:membership:changed') {
        handleStudyRealtime(msg);
      }
    });
    socket.addEventListener('close', event => {
      if (state.ws === socket) state.ws = null;
      if (!state.student || event.code === 4001) return;
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = setTimeout(() => {
        state.wsBackoff = Math.min(state.wsBackoff * 1.5, 10000);
        connectWebSocket();
      }, state.wsBackoff);
    });
  }
  function populateProfile(student) {
    const initial = (student.nickname || student.full_name || 'H').slice(0, 1).toUpperCase();
    $('#navAvatarInitial').textContent = initial;
    $('#studentGreeting').textContent = `${student.nickname} · ${student.class_name}`;
    $('#welcomeName').textContent = student.nickname;
    $('#profileInitial').textContent = initial;
    $('#profileName').textContent = student.full_name;
    $('#profileNicknameClass').textContent = `${student.nickname} · Lớp ${student.class_name}`;
    $('#profileFullName').textContent = student.full_name;
    $('#profileNickname').textContent = student.nickname;
    $('#profileClass').textContent = student.class_name;
    $('#profilePhone').textContent = student.phone;
    $('#profileShareContact').textContent = student.share_contact ? 'Đang bật (chia sẻ khi ghép nhóm)' : 'Chưa bật';
    $('#profileCreatedAt').textContent = student.created_at ? formatDate(student.created_at) : '—';
  }
  function showApp(student, token) {
    if (token) setToken(token);
    state.student = student;
    $('#authView').classList.add('hidden');
    $('#appView').classList.remove('hidden');
    populateProfile(student);
    $('#todayLabel').textContent = new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit' });
    loadHome();
    loadPrivateHistory();
    loadStudyGroups();
    connectWebSocket();
  }
  function showAuth() {
    disconnectWebSocket();
    state.studyGroups = [];
    resetChat();
    $('#appView').classList.add('hidden');
    $('#authView').classList.remove('hidden');
  }
  async function loadHome() {
    try {
      const data = await api('/api/student/home');
      if (data.student) {
        state.student = data.student;
        populateProfile(data.student);
      }
      state.settings = data.settings || {};
      const examDate = state.settings.exam_date;
      if (examDate) {
        const target = new Date(`${examDate}T00:00:00`);
        const today = new Date(); today.setHours(0,0,0,0);
        const days = Math.ceil((target - today) / 86400000);
        $('#countdownDays').textContent = days >= 0 ? days : '0';
        $('#countdownText').textContent = days > 0 ? 'Từng bước nhỏ đang đưa em đến gần mục tiêu.' : (days === 0 ? 'Hôm nay là ngày thi. Chúc em bình tĩnh và tự tin!' : 'Kỳ thi đã qua. Hãy tự hào về hành trình của mình.');
        $('#examCaption').textContent = `Ngày thi dự kiến: ${formatDate(examDate)}`;
      } else {
        $('#countdownDays').textContent = '—';
        $('#examCaption').textContent = 'GVCN chưa cập nhật ngày thi.';
      }
      // Announcements sit side by side (separated by a vertical divider) and wrap when the row is full.
      const kindLabels = { notice: 'Thông báo', exam: 'Kỳ thi', study: 'Lịch ôn tập' };
      $('#announcementList').innerHTML = data.announcements.length ? data.announcements.map(item => `
        <div class="announcement-item announcement-chip kind-${escapeHtml(item.kind || 'notice')}">
          <span class="announcement-kind">${kindLabels[item.kind] || 'Thông báo'}</span>
          <b>${escapeHtml(item.title)}</b><p>${escapeHtml(item.body)}</p>
          <small>${item.event_date ? `📅 ${formatDate(item.event_date)}` : formatDate(item.created_at)}</small>
        </div>
      `).join('') : '<p class="muted small-info">Chưa có thông báo mới.</p>';
    } catch (error) { toast(error.message); }
  }

  // K1: Trò chuyện riêng — một form cho "Tâm sự, thắc mắc" và "Hẹn gặp trực tiếp".
  //   requestType = letter -> POST /api/student/confessions
  //   requestType = direct -> POST /api/student/appointments (cần khung giờ gặp)
  // GVCN Chấp nhận (mở phòng chat) hoặc Từ chối từng yêu cầu ở tab Trò chuyện.
  function syncPrivateForm() {
    const form = $('#privateForm');
    const type = form.elements.requestType.value;
    const isLetter = type === 'letter';
    const max = isLetter ? 3000 : 600;
    const textarea = $('#privateContent');
    textarea.maxLength = max;
    if (textarea.value.length > max) textarea.value = textarea.value.slice(0, max);
    textarea.placeholder = isLetter
      ? 'Em có thể viết về áp lực học tập, chuyện bạn bè, gia đình, thắc mắc về bài học hay chọn trường...'
      : 'Em muốn trao đổi với GVCN về điều gì? (không bắt buộc)';
    $('#privateContentLabel').textContent = isLetter ? 'Điều em muốn chia sẻ hoặc hỏi' : 'Lời nhắn ngắn cho GVCN (không bắt buộc)';
    $('#timeField').classList.toggle('hidden', isLetter);
    form.elements.preferredTime.required = !isLetter;
    $$('.choice-card', form).forEach(card => card.classList.toggle('selected', card.querySelector('input').checked));
    updatePrivateCount();
  }
  function updatePrivateCount() {
    const textarea = $('#privateContent');
    $('#privateCount').textContent = `${textarea.value.length}/${textarea.maxLength}`;
  }
  $$('#privateForm input[name="requestType"]').forEach(input => input.addEventListener('change', syncPrivateForm));
  $('#privateContent').addEventListener('input', updatePrivateCount);
  $('#privateForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const type = form.elements.requestType.value;
    const content = form.elements.content.value.trim();
    const button = $('#privateSubmit');
    button.disabled = true;
    try {
      if (type === 'letter') {
        if (content.length < 3) throw new Error('Em hãy viết ít nhất vài chữ để GVCN hiểu điều em muốn chia sẻ nhé.');
        const result = await api('/api/student/confessions', jsonOptions('POST', { content, identityMode: 'real' }));
        toast(result.message);
      } else {
        const preferredTime = form.elements.preferredTime.value.trim();
        if (preferredTime.length < 3) throw new Error('Em hãy chọn khung giờ phù hợp để gặp GVCN nhé.');
        const result = await api('/api/student/appointments', jsonOptions('POST', { contactMethod: 'direct', preferredTime, message: content }));
        toast(result.message);
      }
      form.reset();
      syncPrivateForm();
      loadPrivateHistory();
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });
  function chatLineFor(room) {
    if (!room) return '<span class="status-pill private-status-new">⏳ Chờ GVCN phản hồi</span>';
    if (room.status === 'open') return `<button class="btn btn-soft chat-open-btn" type="button" data-open-chat="${escapeHtml(room.id)}">💬 Mở trò chuyện với GVCN</button>`;
    if (room.status === 'rejected') return '<div class="chat-state muted">GVCN chưa mở trò chuyện cho yêu cầu này. Thầy cô vẫn có thể liên hệ em theo cách khác.</div>';
    return `<div class="chat-state muted">💬 Trò chuyện đã kết thúc · ${formatDateTime(room.closed_at)}</div>`;
  }
  async function loadPrivateHistory() {
    const list = $('#privateHistory');
    try {
      const [{ appointments }, { confessions }, chat] = await Promise.all([
        api('/api/student/appointments'),
        api('/api/student/confessions'),
        api('/api/student/chat/rooms').catch(() => ({ rooms: [] }))
      ]);
      state.chatRooms = chat.rooms || [];
      const roomFor = (kind, id) => state.chatRooms.find(r => r.source_kind === kind && r.source_id === id) || null;
      const items = [
        ...confessions.map(item => ({ ...item, kind: 'letter', room: roomFor('confession', item.id) })),
        ...appointments.map(item => ({ ...item, kind: 'appointment', room: roomFor('appointment', item.id) }))
      ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 30);
      list.innerHTML = items.length ? items.map(item => {
        if (item.kind === 'letter') {
          const preview = item.content.length > 140 ? `${item.content.slice(0, 140)}…` : item.content;
          return `<div class="stack-item private-item kind-letter">
            <div class="private-item-head"><span class="private-type">💌 Tâm sự, thắc mắc</span><small>${formatDateTime(item.created_at)}</small></div>
            <p>${escapeHtml(preview)}</p>
            ${chatLineFor(item.room)}
          </div>`;
        }
        return `<div class="stack-item private-item kind-appointment">
          <div class="private-item-head"><span class="private-type">${item.contact_method === 'zalo' ? '💬 Hẹn nhắn Zalo' : '🤝 Hẹn gặp trực tiếp'}</span><small>${formatDateTime(item.created_at)}</small></div>
          ${item.contact_method === 'direct' ? `<small>🕒 ${escapeHtml(item.preferred_time)}</small>` : ''}
          ${item.message ? `<p>${escapeHtml(item.message)}</p>` : ''}
          ${chatLineFor(item.room)}
        </div>`;
      }).join('') : '<p class="muted small-info">Em chưa gửi gì cho GVCN. Khi cần, hãy viết vài dòng ở bên cạnh nhé.</p>';
      syncChatFab();
    } catch (error) {
      list.innerHTML = `<p class="muted small-info">${escapeHtml(error.message)}</p>`;
    }
  }
  $('#privateHistory').addEventListener('click', event => {
    const button = event.target.closest('[data-open-chat]');
    if (button) openChat(button.dataset.openChat);
  });

  // K1: Trò chuyện riêng với GVCN (dạng Messenger). Chỉ mở được khi GVCN đã chấp nhận.
  // Realtime chỉ báo { roomId, action }; nội dung luôn tải lại qua API.
  const chatDock = $('#chatDock');
  const chatFab = $('#chatFab');
  function openRoom() { return state.chatRooms.find(r => r.status === 'open') || null; }
  function syncChatFab() {
    const room = openRoom();
    chatFab.classList.toggle('hidden', !room || !chatDock.classList.contains('hidden'));
  }
  function resetChat() {
    state.chatRooms = []; state.chatRoomId = null; state.chatMessageCount = 0;
    chatDock.classList.add('hidden'); chatFab.classList.add('hidden'); $('#chatDot').classList.add('hidden');
  }
  function closeKebab() {
    $('#chatMenu').classList.add('hidden');
    $('#chatKebab').setAttribute('aria-expanded', 'false');
  }
  function renderMessages(messages) {
    const body = $('#chatBody');
    const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
    if (!messages.length) {
      body.innerHTML = '<div class="chat-empty">GVCN đã mở trò chuyện riêng với em 🌿<br>Em cứ nhắn điều em muốn chia sẻ nhé.</div>';
    } else {
      let lastDay = '';
      body.innerHTML = messages.map(m => {
        const day = new Date(m.created_at).toLocaleDateString('vi-VN');
        const sep = day !== lastDay ? `<div class="chat-day">${escapeHtml(day)}</div>` : '';
        lastDay = day;
        const mine = m.sender === 'student';
        return `${sep}<div class="chat-row ${mine ? 'mine' : 'theirs'}"><div class="bubble">${escapeHtml(m.body)}<time>${formatTime(m.created_at)}</time></div></div>`;
      }).join('');
    }
    if (nearBottom || messages.length !== state.chatMessageCount) body.scrollTop = body.scrollHeight;
    state.chatMessageCount = messages.length;
  }
  function setChatEnded(text) {
    $('#chatEnded').textContent = text;
    $('#chatEnded').classList.toggle('hidden', !text);
    $('#chatForm').classList.toggle('hidden', Boolean(text));
    $('#chatKebab').disabled = Boolean(text);
  }
  async function loadChatMessages() {
    if (!state.chatRoomId) return;
    try {
      const { room, messages } = await api(`/api/student/chat/rooms/${encodeURIComponent(state.chatRoomId)}/messages`);
      $('#chatSub').textContent = 'Trò chuyện riêng · tự đóng nếu 24 giờ không có tin nhắn';
      setChatEnded('');
      renderMessages(messages);
      return room;
    } catch (error) {
      $('#chatBody').innerHTML = '';
      setChatEnded(error.message);
      $('#chatSub').textContent = 'Đã kết thúc';
    }
  }
  async function openChat(roomId) {
    state.chatRoomId = roomId;
    state.chatMessageCount = -1;
    chatDock.classList.remove('hidden');
    chatFab.classList.add('hidden');
    $('#chatDot').classList.add('hidden');
    $('#chatBody').innerHTML = '<div class="chat-empty">Đang tải tin nhắn...</div>';
    await loadChatMessages();
    $('#chatText').focus();
  }
  function minimizeChat() {
    chatDock.classList.add('hidden');
    closeKebab();
    syncChatFab();
  }
  chatFab.addEventListener('click', () => { const room = openRoom(); if (room) openChat(room.id); });
  $('#chatMin').addEventListener('click', minimizeChat);
  $('#chatKebab').addEventListener('click', event => {
    event.stopPropagation();
    const menu = $('#chatMenu');
    const opening = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !opening);
    $('#chatKebab').setAttribute('aria-expanded', String(opening));
  });
  document.addEventListener('click', event => { if (!event.target.closest('.kebab')) closeKebab(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeKebab(); });
  $('#chatEnd').addEventListener('click', async () => {
    closeKebab();
    if (!state.chatRoomId) return;
    const ok = await showConfirm('Sau khi kết thúc, em sẽ không xem lại được tin nhắn. Nếu cần, em có thể gửi yêu cầu mới cho GVCN.', { title: 'Kết thúc trò chuyện?', okText: 'Kết thúc' });
    if (!ok) return;
    try {
      await api(`/api/student/chat/rooms/${encodeURIComponent(state.chatRoomId)}/end`, { method: 'POST' });
      $('#chatBody').innerHTML = '';
      setChatEnded('Em đã kết thúc cuộc trò chuyện. Cảm ơn em đã chia sẻ 🌿');
      toast('Đã kết thúc trò chuyện.');
      loadPrivateHistory();
    } catch (error) { toast(error.message); }
  });
  $('#chatForm').addEventListener('submit', async event => {
    event.preventDefault();
    const textarea = $('#chatText');
    const body = textarea.value.trim();
    if (!body || !state.chatRoomId) return;
    const button = $('#chatForm button[type="submit"]');
    button.disabled = true;
    try {
      await api(`/api/student/chat/rooms/${encodeURIComponent(state.chatRoomId)}/messages`, jsonOptions('POST', { body }));
      textarea.value = '';
      textarea.style.height = '';
      await loadChatMessages();
    } catch (error) {
      toast(error.message);
      loadChatMessages();
    } finally {
      button.disabled = false;
      textarea.focus();
    }
  });
  $('#chatText').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('#chatForm').requestSubmit();
    }
  });
  $('#chatText').addEventListener('input', event => {
    const el = event.target;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  });
  async function handleChatRealtime(msg) {
    const dockOpen = !chatDock.classList.contains('hidden');
    const viewing = dockOpen && msg.roomId === state.chatRoomId;
    if (msg.type === 'chat:message') {
      if (viewing) loadChatMessages();
      else { $('#chatDot').classList.remove('hidden'); toast('💬 GVCN vừa nhắn cho em.'); syncChatFab(); }
      return;
    }
    await loadPrivateHistory();
    if (msg.action === 'accepted') {
      toast('💬 GVCN đã chấp nhận trò chuyện với em!');
      if (dockOpen && openRoom()) openChat(openRoom().id);
      else { $('#chatDot').classList.remove('hidden'); syncChatFab(); }
    } else if (msg.action === 'rejected') {
      toast('GVCN chưa thể mở trò chuyện lúc này. Thầy cô vẫn có thể liên hệ em theo cách khác.');
    } else if (msg.action === 'ended-by-teacher' || msg.action === 'auto-closed') {
      if (viewing) {
        $('#chatBody').innerHTML = '';
        setChatEnded(msg.action === 'auto-closed'
          ? 'Cuộc trò chuyện đã tự đóng vì 24 giờ không có tin nhắn mới.'
          : 'GVCN đã kết thúc cuộc trò chuyện. Cảm ơn em đã chia sẻ 🌿');
      }
      toast(msg.action === 'auto-closed' ? 'Cuộc trò chuyện với GVCN đã tự đóng.' : 'GVCN đã kết thúc cuộc trò chuyện.');
    }
  }

  // Main navigation (K1, K2 và hồ sơ)
  function switchView(view) {
    state.currentView = view;
    $$('.view-section').forEach(section => section.classList.toggle('active', section.id === `view-${view}`));
    $$('[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    if (view === 'k1') loadStudyGroups({ silent: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  $$('[data-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.view)));
  $$('.auth-tab').forEach(button => button.addEventListener('click', () => setAuthTab(button.dataset.authTab)));

  // Đăng ký / đăng nhập bằng số điện thoại.
  // Lớp phải đúng dạng số/số (ví dụ 9/8); "9.8", "9a8", "chín tám" đều bị chặn ở cả trình duyệt lẫn server.
  const CLASS_RE = /^[1-9]\d?\/[1-9]\d?$/;
  const CLASS_ERROR = 'Lớp chưa đúng. Hãy ghi dạng số/số, ví dụ 9/8 (không ghi chữ như “chín tám” hay dấu chấm như 9.8).';
  const PHONE_ERROR = 'Số điện thoại chưa đúng. Hãy nhập 9 – 11 chữ số, ví dụ 0912345678.';
  const digitsOf = value => String(value || '').replace(/\D/g, '');
  const checkClassName = value => (CLASS_RE.test(String(value).trim()) ? '' : CLASS_ERROR);
  const checkPhone = value => {
    const raw = String(value).trim();
    const digits = digitsOf(raw);
    return /^[\d\s.\-+()]+$/.test(raw) && digits.length >= 9 && digits.length <= 11 ? '' : PHONE_ERROR;
  };
  function bindFieldValidation(input, errorEl, check) {
    const run = () => {
      const message = input.value.trim() ? check(input.value) : '';
      input.setCustomValidity(message);
      errorEl.textContent = message;
      errorEl.classList.toggle('hidden', !message);
      input.classList.toggle('invalid', Boolean(message));
      return !message;
    };
    input.addEventListener('input', run);
    input.addEventListener('blur', run);
    return run;
  }
  const validateRegClass = bindFieldValidation($('#regClassName'), $('#regClassNameError'), checkClassName);
  const validateRegPhone = bindFieldValidation($('#regPhone'), $('#regPhoneError'), checkPhone);

  $('#loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const phone = digitsOf(form.get('phone'));
      if (phone.length < 9) throw new Error(PHONE_ERROR);
      const { student, token } = await api('/api/auth/login', jsonOptions('POST', { phone, password: form.get('password') }));
      showApp(student, token); toast('Chào mừng em quay trở lại!');
    } catch (error) { toast(error.message); }
  });
  $('#registerForm').addEventListener('submit', async event => {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    // Kiểm tra từng ô theo thứ tự trên màn hình; ô đầu tiên sai sẽ được báo và đưa con trỏ về đó.
    const className = String(form.get('className') || '').trim();
    const classMessage = className ? checkClassName(className) : 'Em chưa nhập lớp. Hãy ghi dạng số/số, ví dụ 9/8.';
    if (classMessage) {
      $('#regClassNameError').textContent = classMessage; $('#regClassNameError').classList.remove('hidden');
      $('#regClassName').classList.add('invalid'); $('#regClassName').focus(); return toast(classMessage);
    }
    const phoneMessage = String(form.get('phone') || '').trim() ? checkPhone(form.get('phone')) : 'Em chưa nhập số điện thoại.';
    if (phoneMessage) {
      $('#regPhoneError').textContent = phoneMessage; $('#regPhoneError').classList.remove('hidden');
      $('#regPhone').classList.add('invalid'); $('#regPhone').focus(); return toast(phoneMessage);
    }
    const payload = {
      fullName: String(form.get('fullName') || '').trim(),
      className,
      phone: digitsOf(form.get('phone')),
      nickname: String(form.get('nickname') || '').trim(),
      password: form.get('password'),
      shareContact: form.has('shareContact')
    };
    if (!payload.fullName || payload.nickname.length < 2) return toast('Em hãy điền họ tên và biệt danh (ít nhất 2 ký tự) nhé.');
    if (String(payload.password || '').length < 8) return toast('Mật khẩu cần ít nhất 8 ký tự.');
    try {
      const { student, token } = await api('/api/auth/register', jsonOptions('POST', payload));
      showApp(student, token); toast('Tài khoản đã được tạo. Chào mừng em!');
    } catch (error) { toast(error.message); }
  });
  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    setToken('');
    state.student = null;
    showAuth();
    setAuthTab('login');
  });

  // Hồ sơ: tự sửa thông tin cá nhân
  const profileEditArea = $('#profileEditArea');
  const profileEditForm = $('#profileEditForm');
  const validateProfilePhone = bindFieldValidation($('#profilePhoneInput'), $('#profilePhoneError'), checkPhone);

  function syncPhonePasswordField() {
    const changed = digitsOf(profileEditForm.elements.phone.value) !== digitsOf(state.student?.phone);
    $('#profileCurrentPwField').classList.toggle('hidden', !changed);
    profileEditForm.elements.currentPassword.required = changed;
    if (!changed) profileEditForm.elements.currentPassword.value = '';
  }
  function closeProfileEdit() {
    profileEditArea.classList.add('hidden');
    profileEditForm.reset();
  }
  function openProfileEdit() {
    const s = state.student;
    if (!s) return;
    profileEditForm.reset();
    profileEditForm.elements.fullName.value = s.full_name || '';
    profileEditForm.elements.nickname.value = s.nickname || '';
    profileEditForm.elements.phone.value = s.phone || '';
    profileEditForm.elements.shareContact.checked = Boolean(s.share_contact);
    $('#profileEditError').classList.add('hidden');
    validateProfilePhone();
    syncPhonePasswordField();
    profileEditArea.classList.remove('hidden');
    profileEditArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
    profileEditForm.elements.fullName.focus();
  }
  $('#profileEditBtn').addEventListener('click', openProfileEdit);
  $('#profileEditCancel').addEventListener('click', closeProfileEdit);
  $('#logoutBtn').addEventListener('click', closeProfileEdit);
  profileEditForm.elements.phone.addEventListener('input', syncPhonePasswordField);

  profileEditForm.addEventListener('submit', async event => {
    event.preventDefault();
    const errorBox = $('#profileEditError');
    errorBox.classList.add('hidden');
    if (!profileEditForm.reportValidity()) return;
    const f = profileEditForm.elements;
    const body = {
      fullName: f.fullName.value.trim(),
      nickname: f.nickname.value.trim(),
      phone: digitsOf(f.phone.value),
      shareContact: f.shareContact.checked
    };
    if (!$('#profileCurrentPwField').classList.contains('hidden')) body.currentPassword = f.currentPassword.value;
    await withBusy($('#profileEditSubmit'), async () => {
      try {
        const { student, message } = await api('/api/account/profile', jsonOptions('PATCH', body));
        state.student = student;
        populateProfile(student);
        closeProfileEdit();
        toast(message);
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.classList.remove('hidden');
      }
    });
  });

  // Quên mật khẩu (trang đăng nhập)
  const forgotForm = $('#forgotForm');
  $('#forgotLink').addEventListener('click', () => {
    $$('.auth-tab').forEach(button => button.classList.remove('active'));
    $('#loginForm').classList.add('hidden');
    $('#registerForm').classList.add('hidden');
    forgotForm.reset();
    $('#forgotError').classList.add('hidden');
    forgotForm.classList.remove('hidden');
  });
  $('#forgotBack').addEventListener('click', () => setAuthTab('login'));
  forgotForm.addEventListener('submit', async event => {
    event.preventDefault();
    const errorBox = $('#forgotError');
    const f = forgotForm.elements;
    const fail = message => { errorBox.textContent = message; errorBox.classList.remove('hidden'); };
    errorBox.classList.add('hidden');
    const phoneError = checkPhone(f.phone.value);
    if (phoneError) return fail(phoneError);
    if (!f.fullName.value.trim() || !f.nickname.value.trim()) return fail('Em hãy nhập đủ họ tên và biệt danh đã đăng ký.');
    const classError = checkClassName(f.className.value);
    if (classError) return fail(classError);
    if (f.newPassword.value.length < 8) return fail('Mật khẩu mới cần ít nhất 8 ký tự.');
    if (f.newPassword.value !== f.confirmPassword.value) return fail('Hai mật khẩu mới chưa giống nhau.');
    await withBusy($('#forgotSubmit'), async () => {
      try {
        const result = await api('/api/account/forgot-password', jsonOptions('POST', {
          phone: digitsOf(f.phone.value),
          fullName: f.fullName.value.trim(),
          className: f.className.value.trim(),
          nickname: f.nickname.value.trim(),
          newPassword: f.newPassword.value
        }));
        setAuthTab('login');
        toast(result.message);
      } catch (error) { fail(error.message); }
    });
  });

  // K2: Pin cảm xúc.
  //   Chọn mức pin -> chờ server sinh câu hỏi (chưa lưu gì) -> trả lời ĐỦ tất cả câu -> Gửi chia sẻ.
  //   Chỉ khi bấm Gửi, check-in và câu trả lời mới được lưu cùng lúc. Không có nút Bỏ qua.
  function collectAnswers() {
    return $$('.question-field', $('#questionFields')).map(field => ({
      questionId: field.dataset.questionId,
      value: field.dataset.questionType === 'choice'
        ? $('.choice-option.selected', field)?.dataset.choice || ''
        : $('input, textarea', field)?.value.trim() || ''
    }));
  }
  function updateAnswersState() {
    const submit = $('#answersSubmit');
    const hint = $('#answersHint');
    if (!state.checkinTicket || !state.questions.length) {
      submit.disabled = true;
      return;
    }
    const answers = collectAnswers();
    const done = answers.filter(a => a.value).length;
    submit.disabled = done < answers.length;
    hint.textContent = done < answers.length
      ? `Em đã trả lời ${done}/${answers.length} câu. Hãy trả lời đủ để gửi nhé.`
      : 'Em đã trả lời đủ. Bấm “Gửi chia sẻ” nhé 🌿';
    $$('.question-field', $('#questionFields')).forEach((field, i) => field.classList.toggle('answered', Boolean(answers[i]?.value)));
  }
  function setQuestionLoading(loading) {
    $$('.mood-option').forEach(button => { button.disabled = loading; });
    $('#newQuestionsBtn').disabled = loading;
  }
  async function createCheckin(emotion) {
    const requestId = ++state.questionRequest;
    state.emotion = emotion;
    state.checkinTicket = null;
    state.questions = [];
    $$('.mood-option').forEach(button => button.classList.toggle('selected', button.dataset.emotion === emotion));
    $('#questionPanel').classList.remove('hidden');
    $('#questionHeading').textContent = `Em đang cảm thấy: ${emotionLabels[emotion]}`;
    $('#questionFields').innerHTML = '<div class="question-loading"><span class="spinner" aria-hidden="true"></span>Đang chuẩn bị vài câu hỏi dành cho em... Em đợi một chút nhé.</div>';
    $('#answersHint').textContent = '';
    $('#answersSubmit').disabled = true;
    setQuestionLoading(true);
    try {
      const { questions, ticket, questionSource } = await api('/api/student/checkins/questions', jsonOptions('POST', { emotion }));
      if (requestId !== state.questionRequest) return;
      state.questions = questions || [];
      state.checkinTicket = ticket;
      renderQuestions();
      if (questionSource === 'fallback') $('#questionHeading').textContent = `Em đang cảm thấy: ${emotionLabels[emotion]} · Bộ câu hỏi gợi mở`;
      updateAnswersState();
      $('#questionPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) {
      if (requestId !== state.questionRequest) return;
      $('#questionFields').innerHTML = `<div class="question-loading error">Chưa tạo được câu hỏi: ${escapeHtml(error.message)} <button class="btn btn-soft" type="button" data-retry-questions>Thử lại</button></div>`;
    } finally {
      if (requestId === state.questionRequest) setQuestionLoading(false);
    }
  }
  $$('.mood-option').forEach(button => button.addEventListener('click', () => createCheckin(button.dataset.emotion)));
  function renderQuestions() {
    $('#questionFields').innerHTML = state.questions.map((question, index) => `
      <div class="question-field" data-question-id="${escapeHtml(question.id)}" data-question-type="${escapeHtml(question.type)}">
        <b>${index + 1}. ${escapeHtml(question.prompt)} <span class="required-star" aria-label="bắt buộc">*</span></b>
        ${question.type === 'choice'
          ? `<div class="choice-list">${(question.options || []).map(option => `<button class="choice-option" type="button" data-choice="${escapeHtml(option)}">${escapeHtml(option)}</button>`).join('')}</div>`
          : `<input type="text" maxlength="1200" placeholder="${escapeHtml(question.placeholder || 'Em có thể chia sẻ ngắn gọn...')}">`}
      </div>
    `).join('');
  }
  $('#questionFields').addEventListener('click', event => {
    if (event.target.closest('[data-retry-questions]')) { if (state.emotion) createCheckin(state.emotion); return; }
    const button = event.target.closest('.choice-option');
    if (!button) return;
    const parent = button.closest('.question-field');
    $$('.choice-option', parent).forEach(item => item.classList.toggle('selected', item === button));
    updateAnswersState();
  });
  $('#questionFields').addEventListener('input', updateAnswersState);
  $('#answersForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.checkinTicket) return toast('Em đợi câu hỏi hiện ra rồi trả lời nhé.');
    const answers = collectAnswers();
    if (answers.some(a => !a.value)) { updateAnswersState(); return toast('Em hãy trả lời tất cả câu hỏi trước khi gửi nhé.'); }
    const submit = $('#answersSubmit');
    submit.disabled = true;
    try {
      const result = await api('/api/student/checkins', jsonOptions('POST', { ticket: state.checkinTicket, answers }));
      toast(result.message);
      state.checkinTicket = null; state.questions = []; state.emotion = null;
      $('#questionPanel').classList.add('hidden');
      $$('.mood-option').forEach(button => button.classList.remove('selected'));
    } catch (error) {
      toast(error.message);
      updateAnswersState();
    }
  });
  $('#newQuestionsBtn').addEventListener('click', () => state.emotion && createCheckin(state.emotion));
  // Breathing timer: four seconds inhale, four hold, six exhale; no data is sent.
  const breathPhases = [
    { name: 'Hít vào', seconds: 4, className: 'inhale' },
    { name: 'Giữ nhịp', seconds: 4, className: 'hold' },
    { name: 'Thở ra', seconds: 6, className: 'exhale' }
  ];
  let breathElapsed = 0;
  function updateBreathUI() {
    const total = 60 - breathElapsed;
    $('#breathTimer').textContent = total;
    $('#breathStart').textContent = total > 0 ? `Còn ${total} giây` : 'Bắt đầu 60 giây';
    if (total <= 0) {
      clearInterval(state.breathTimer); state.breathTimer = null;
      $('#breathPhase').textContent = 'Hoàn thành'; $('#breathHint').textContent = 'Em đã dành một phút để chăm sóc bản thân. 🌿';
      $('#breathCircle').className = 'breath-circle'; return;
    }
    const cycle = breathElapsed % 14;
    let phaseIndex = 0, offset = cycle;
    if (cycle >= 8) { phaseIndex = 2; offset = cycle - 8; }
    else if (cycle >= 4) { phaseIndex = 1; offset = cycle - 4; }
    const phase = breathPhases[phaseIndex];
    $('#breathPhase').textContent = phase.name;
    $('#breathHint').textContent = `${phase.name} nhẹ nhàng theo nhịp của em`;
    $('#breathCircle').className = `breath-circle ${phase.className}`;
    $('#breathTimer').textContent = phase.seconds - offset;
  }
  $('#breathStart').addEventListener('click', () => {
    if (state.breathTimer) return;
    breathElapsed = 0; updateBreathUI();
    state.breathTimer = setInterval(() => { breathElapsed += 1; updateBreathUI(); }, 1000);
  });
  $('#breathStop').addEventListener('click', () => {
    clearInterval(state.breathTimer); state.breathTimer = null; breathElapsed = 0;
    $('#breathPhase').textContent = 'Sẵn sàng'; $('#breathTimer').textContent = '60';
    $('#breathHint').textContent = 'Hít vào 4s · Giữ 4s · Thở ra 6s'; $('#breathCircle').className = 'breath-circle';
  });
  $('#crushBtn').addEventListener('click', () => {
    const textarea = $('#crusherText');
    if (!textarea.value.trim()) return toast('Em có thể viết vài dòng trước nhé.');
    const box = $('.crusher-box'); box.classList.add('crushing');
    $('#crusherMessage').textContent = 'Đang để những điều nặng lòng tan đi...';
    setTimeout(() => {
      textarea.value = ''; box.classList.remove('crushing');
      $('#crusherMessage').textContent = 'Nội dung đã được xóa ngay trên thiết bị này, không gửi đi đâu cả. 🌿';
    }, 750);
  });
  const groundingSteps = [
    { count: 5, sense: 'thứ em nhìn thấy', hint: 'Quan sát màu sắc, hình dáng hoặc những chi tiết nhỏ xung quanh em.' },
    { count: 4, sense: 'thứ em có thể chạm hoặc cảm nhận', hint: 'Để ý cảm giác bàn chân chạm sàn, quần áo trên da hoặc một đồ vật trong tay.' },
    { count: 3, sense: 'âm thanh em nghe thấy', hint: 'Lắng nghe âm thanh gần em và cả những âm thanh ở xa hơn.' },
    { count: 2, sense: 'mùi hương em nhận ra', hint: 'Nếu chưa nhận ra mùi nào, em có thể bỏ qua hoặc nghĩ đến một mùi hương quen thuộc.' },
    { count: 1, sense: 'vị em đang cảm nhận', hint: 'Chú ý vị trong miệng; nếu chưa cảm nhận được, em có thể nghĩ đến một vị quen thuộc.' }
  ];
  let groundingStepIndex = -1;
  function updateGroundingUI() {
    const complete = groundingStepIndex >= groundingSteps.length;
    const ready = groundingStepIndex < 0;
    $('#groundingStart').classList.toggle('hidden', !ready);
    $('#groundingNext').classList.toggle('hidden', ready || complete);
    $('#groundingRestart').classList.toggle('hidden', !complete);
    if (ready) {
      $('#groundingProgress').textContent = 'SẴN SÀNG';
      $('#groundingPrompt').textContent = 'Mình cùng chậm lại một chút nhé.';
      $('#groundingHint').textContent = 'Không cần ghi lại câu trả lời. Chỉ cần chú ý đến những gì em cảm nhận được.';
      return;
    }
    if (complete) {
      $('#groundingProgress').textContent = 'ĐÃ HOÀN THÀNH';
      $('#groundingPrompt').textContent = 'Em đã dành thời gian để chú ý đến hiện tại.';
      $('#groundingHint').textContent = 'Hãy tiếp tục nhẹ nhàng với bản thân. Bài tập này có thể giúp em neo sự chú ý, nhưng em không cần ép mình phải thấy ổn ngay.';
      return;
    }
    const step = groundingSteps[groundingStepIndex];
    $('#groundingProgress').textContent = `BƯỚC ${groundingStepIndex + 1} / ${groundingSteps.length}`;
    $('#groundingPrompt').textContent = `Hãy để ý ${step.count} ${step.sense}.`;
    $('#groundingHint').textContent = step.hint;
    $('#groundingNext').textContent = groundingStepIndex === groundingSteps.length - 1 ? 'Hoàn thành' : 'Tiếp theo';
  }
  $('#groundingStart').addEventListener('click', () => { groundingStepIndex = 0; updateGroundingUI(); });
  $('#groundingNext').addEventListener('click', () => { groundingStepIndex += 1; updateGroundingUI(); });
  $('#groundingRestart').addEventListener('click', () => { groundingStepIndex = -1; updateGroundingUI(); });

  // K1: Ghép đội học tập (study groups). No chat/call is created in the app.
  // Contact data (phone, online group link) is rendered only when the API returns it:
  //   - phone: approved + both sides consented;  - online_link: owner or approved member.
  const studyStatusLabels = { open: 'Đang tìm', full: 'Đã ghép đủ', closed: 'Đã đóng' };
  const studyModeLabels = { online: '💻 Online', offline: '🏫 Offline', both: '🔀 Online & Offline' };
  const studyMemberLabels = { pending: 'Đang chờ duyệt', approved: 'Đã được duyệt', rejected: 'Chưa được nhận' };
  state.studyGroups = [];
  state.studyFilter = 'all';
  state.studyMembersGroupId = null;
  let studyReloadTimer = null;

  function findStudyGroup(id) { return state.studyGroups.find(group => group.id === id); }
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(modal) { modal.classList.add('hidden'); if (modal.id === 'studyMembersModal') state.studyMembersGroupId = null; }
  $$('#studyGroupModal, #studyMembersModal, #studyReportModal').forEach(modal => {
    modal.addEventListener('click', event => {
      if (event.target === modal || event.target.closest('[data-close-modal]')) closeModal(modal);
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !$('#confirmModal').classList.contains('hidden')) return;
    $$('#studyGroupModal, #studyMembersModal, #studyReportModal').forEach(modal => { if (!modal.classList.contains('hidden')) closeModal(modal); });
  });
  async function withBusy(button, task) {
    if (button) button.disabled = true;
    try { return await task(); } finally { if (button) button.disabled = false; }
  }
  // Only render https links (the API already validates the host); never trust raw HTML.
  function safeHttpsLink(value) {
    return /^https:\/\/[^\s"'<>]+$/i.test(String(value || '')) ? String(value) : null;
  }
  function onlineLinkBlock(group) {
    if (group.mode === 'offline') return '';
    const canSee = group.is_owner || group.my_status === 'approved';
    if (!canSee) return '';
    const link = safeHttpsLink(group.online_link);
    const platform = escapeHtml(group.online_platform || 'online');
    if (link) {
      return `<div class="study-contact">🔗 <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer nofollow">Vào nhóm ${platform}</a>${group.is_owner ? ' <small>(chỉ bạn được duyệt mới thấy)</small>' : ''}</div>`;
    }
    return `<div class="study-contact muted">${group.is_owner
      ? `Em chưa thêm link nhóm ${platform}. Bấm <b>Sửa</b> để dán link mời nhóm em đã tạo.`
      : `Chủ nhóm chưa thêm link nhóm ${platform}. Em có thể nhắn chủ nhóm qua số liên hệ bên dưới (nếu có) hoặc hỏi trực tiếp ở lớp.`}</div>`;
  }

  function renderStudyGroupCard(group) {
    const owner = group.is_owner;
    const isClosed = group.status === 'closed';
    const slotsLeft = Math.max(0, group.capacity - group.current_members);
    const percent = Math.min(100, Math.round(group.current_members / group.capacity * 100));
    const canJoin = !owner && !group.my_status && group.status === 'open' && slotsLeft > 0;
    let contactHtml = '';
    if (!owner && group.my_status === 'approved') {
      contactHtml = group.owner_contact
        ? `<div class="study-contact">📞 Liên hệ chủ nhóm: <b>${escapeHtml(group.owner_contact.name)}</b> · <a href="tel:${escapeHtml(group.owner_contact.phone)}">${escapeHtml(group.owner_contact.phone)}</a></div>`
        : '<div class="study-contact muted">Số liên hệ chỉ hiện khi cả em và chủ nhóm đều bật chia sẻ liên hệ. Các em có thể hẹn nhau trực tiếp ở lớp.</div>';
    }
    const ownerActions = owner ? `
      <button class="btn btn-soft" type="button" data-study-action="members">👥 Thành viên${group.pending_count ? ` <span class="count-badge">${group.pending_count}</span>` : ''}</button>
      ${!isClosed ? '<button class="btn btn-ghost" type="button" data-study-action="edit">Sửa</button>' : ''}
      ${!isClosed ? '<button class="btn btn-ghost" type="button" data-study-action="close">Đóng bài</button>' : ''}
      <button class="btn btn-link" type="button" data-study-action="delete">Xóa</button>` : '';
    const memberActions = !owner ? `
      ${canJoin ? '<button class="btn btn-primary" type="button" data-study-action="join">Xin tham gia</button>' : ''}
      ${group.my_status === 'pending' ? '<button class="btn btn-ghost" type="button" data-study-action="leave">Hủy yêu cầu</button>' : ''}
      ${group.my_status === 'approved' ? '<button class="btn btn-ghost" type="button" data-study-action="leave">Rời nhóm</button>' : ''}
      ${!group.my_status && !canJoin && !isClosed ? '<span class="muted small-info">Nhóm đã đủ người</span>' : ''}
      <button class="btn btn-link study-report-btn" type="button" data-study-action="report" title="Báo cáo bài đăng">⚑ Báo cáo</button>` : '';
    return `
      <article class="study-card status-${escapeHtml(group.status)}" data-group-id="${escapeHtml(group.id)}">
        <div class="post-head">
          <div class="avatar">${escapeHtml((group.owner_nickname || '?').slice(0, 1).toUpperCase())}</div>
          <div><b>${escapeHtml(group.owner_nickname)}${owner ? ' (em)' : ''}</b><small>${formatDateTime(group.created_at)}</small></div>
          <span class="study-badge study-badge-${escapeHtml(group.status)}">${studyStatusLabels[group.status] || ''}</span>
        </div>
        ${group.is_hidden ? '<p class="study-alert">GVCN đã tạm ẩn bài này khỏi bảng tin của lớp.</p>' : ''}
        <div class="study-tags"><span class="study-subject">${escapeHtml(group.subject)}</span><span class="study-mode">${studyModeLabels[group.mode] || ''}</span></div>
        <h3 class="study-title">${escapeHtml(group.title)}</h3>
        ${group.description ? `<p class="post-body">${escapeHtml(group.description)}</p>` : ''}
        <ul class="study-meta">
          <li>🕒 ${escapeHtml(group.preferred_time)}</li>
          ${group.location ? `<li>📍 ${escapeHtml(group.location)}</li>` : ''}
          ${group.online_platform ? `<li>💻 Học online qua ${escapeHtml(group.online_platform)}</li>` : ''}
          <li>👥 ${group.current_members}/${group.capacity} người${!isClosed && group.status === 'open' ? ` · còn ${slotsLeft} chỗ` : ''}</li>
        </ul>
        <div class="study-progress" aria-hidden="true"><span style="width:${percent}%"></span></div>
        ${owner && group.status === 'open' && slotsLeft === 0 ? '<div class="study-alert">Nhóm đã đủ người. <button class="btn btn-soft" type="button" data-study-action="mark-full">Chuyển sang Đã ghép đủ</button></div>' : ''}
        ${group.my_status ? `<span class="status-pill study-my-${escapeHtml(group.my_status)}">${studyMemberLabels[group.my_status] || ''}</span>` : ''}
        ${onlineLinkBlock(group)}
        ${contactHtml}
        <div class="study-actions">${ownerActions}${memberActions}</div>
      </article>`;
  }

  async function loadStudyGroups({ silent = false } = {}) {
    if (!state.student) return;
    const list = $('#studyGroupList');
    if (!silent && !state.studyGroups.length) list.innerHTML = '<p class="muted small-info">Đang tải nhóm học...</p>';
    try {
      const { groups } = await api(`/api/student/study-groups?mode=${encodeURIComponent(state.studyFilter)}`);
      state.studyGroups = groups;
      list.innerHTML = groups.length
        ? groups.map(renderStudyGroupCard).join('')
        : `<div class="panel empty-state">${state.studyFilter === 'all' ? 'Chưa có nhóm học nào trong lớp. Em có muốn rủ các bạn cùng ôn bài không? 📚' : 'Chưa có nhóm học theo hình thức này.'}</div>`;
    } catch (error) {
      list.innerHTML = `<div class="panel empty-state">Không tải được danh sách nhóm: ${escapeHtml(error.message)} <button class="btn btn-soft" type="button" data-study-action="retry">Thử lại</button></div>`;
    }
  }
  function scheduleStudyReload() {
    clearTimeout(studyReloadTimer);
    studyReloadTimer = setTimeout(() => {
      loadStudyGroups({ silent: true });
      if (state.studyMembersGroupId) loadStudyMembers(state.studyMembersGroupId);
    }, 250);
  }
  // Realtime payloads only contain { groupId, action }; data is refetched through the API.
  function handleStudyRealtime(msg) {
    const group = findStudyGroup(msg.groupId);
    const title = group ? `“${group.title}”` : '';
    const involved = group && !group.is_owner && ['pending', 'approved'].includes(group.my_status);
    if (msg.type === 'study-groups:changed') {
      if (msg.action === 'closed' && involved) toast(`Nhóm ${title} đã đóng.`);
      if (msg.action === 'full' && involved) toast(`Nhóm ${title} đã ghép đủ người.`);
      if (msg.action === 'deleted' && involved) toast(`Nhóm ${title} đã bị chủ nhóm xóa.`);
      if (msg.action === 'hidden' && group?.is_owner) toast(`GVCN đã tạm ẩn bài ${title}.`);
      if (msg.action === 'closed' && group?.is_owner && group.status !== 'closed') toast(`Bài ${title} đã được đóng.`);
    } else if (group) {
      if (group.is_owner && msg.action === 'joined') toast(`Có bạn mới xin tham gia nhóm ${title}.`);
      if (group.is_owner && msg.action === 'left') toast(`Một bạn đã rời hoặc hủy yêu cầu ở nhóm ${title}.`);
      if (!group.is_owner && msg.action === 'approved') toast(`🎉 Em đã được duyệt vào nhóm ${title}.`);
      if (!group.is_owner && msg.action === 'rejected') toast(`Chủ nhóm chưa thể nhận em vào nhóm ${title} lần này.`);
    }
    scheduleStudyReload();
  }

  $$('[data-study-filter]').forEach(button => button.addEventListener('click', () => {
    state.studyFilter = button.dataset.studyFilter;
    $$('[data-study-filter]').forEach(item => {
      item.classList.toggle('active', item === button);
      item.setAttribute('aria-pressed', String(item === button));
    });
    state.studyGroups = [];
    loadStudyGroups();
  }));

  // Offline → địa điểm; Online → nền tảng + link nhóm; Cả hai → hiện cả hai.
  function syncStudyLocationField() {
    const form = $('#studyGroupForm');
    const mode = form.elements.mode.value;
    const offline = mode !== 'online';
    const online = mode !== 'offline';
    $('#studyLocationField').classList.toggle('hidden', !offline);
    $('#studyOnlineFields').classList.toggle('hidden', !online);
    form.elements.location.required = offline;
    form.elements.onlinePlatform.required = online;
  }
  function openStudyGroupForm(group = null) {
    const form = $('#studyGroupForm');
    form.reset();
    $('#studyGroupFormError').classList.add('hidden');
    form.elements.groupId.value = group?.id || '';
    if (group) {
      form.elements.subject.value = group.subject;
      form.elements.title.value = group.title;
      form.elements.description.value = group.description || '';
      form.elements.mode.value = group.mode;
      form.elements.preferredTime.value = group.preferred_time;
      form.elements.location.value = group.location || '';
      form.elements.onlinePlatform.value = group.online_platform || '';
      form.elements.onlineLink.value = group.online_link || '';
      form.elements.capacity.value = group.capacity;
      form.elements.capacity.min = Math.max(2, group.current_members);
      form.elements.shareContact.checked = Boolean(group.share_contact);
    } else {
      form.elements.capacity.min = 2;
      form.elements.shareContact.checked = Boolean(state.student?.share_contact);
    }
    $('#studyGroupModalTitle').textContent = group ? 'Sửa bài ghép đội' : 'Tìm bạn học nhóm';
    $('#studyGroupSubmit').textContent = group ? 'Lưu thay đổi' : 'Đăng bài';
    syncStudyLocationField();
    openModal('#studyGroupModal');
    form.elements.subject.focus();
  }
  $('#openStudyGroupForm').addEventListener('click', () => openStudyGroupForm());
  $('#studyGroupForm').elements.mode.addEventListener('change', syncStudyLocationField);
  $('#studyGroupForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const errorBox = $('#studyGroupFormError');
    errorBox.classList.add('hidden');
    if (!form.reportValidity()) return;
    const groupId = form.elements.groupId.value;
    const mode = form.elements.mode.value;
    const body = {
      subject: form.elements.subject.value,
      title: form.elements.title.value,
      description: form.elements.description.value,
      mode,
      preferredTime: form.elements.preferredTime.value,
      location: mode === 'online' ? '' : form.elements.location.value,
      onlinePlatform: mode === 'offline' ? '' : form.elements.onlinePlatform.value,
      onlineLink: mode === 'offline' ? '' : form.elements.onlineLink.value,
      capacity: Number(form.elements.capacity.value),
      shareContact: form.elements.shareContact.checked
    };
    await withBusy($('#studyGroupSubmit'), async () => {
      try {
        if (groupId) await api(`/api/student/study-groups/${encodeURIComponent(groupId)}`, jsonOptions('PATCH', body));
        else await api('/api/student/study-groups', jsonOptions('POST', body));
        closeModal($('#studyGroupModal'));
        toast(groupId ? 'Đã cập nhật bài ghép đội.' : 'Bài tìm bạn học đã được đăng cho lớp mình! 📚');
        loadStudyGroups({ silent: true });
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.classList.remove('hidden');
      }
    });
  });

  async function loadStudyMembers(groupId) {
    const list = $('#studyMembersList');
    if (state.studyMembersGroupId !== groupId) return;
    try {
      const { group, members } = await api(`/api/student/study-groups/${encodeURIComponent(groupId)}/members`);
      if (state.studyMembersGroupId !== groupId) return;
      const closed = group.status === 'closed';
      const full = group.current_members >= group.capacity;
      $('#studyMembersTitle').textContent = `Thành viên · ${group.title}`;
      $('#studyMembersSummary').innerHTML = `
        <p><span class="study-badge study-badge-${escapeHtml(group.status)}">${studyStatusLabels[group.status]}</span> 👥 ${group.current_members}/${group.capacity} người (tính cả em)</p>
        ${!group.share_contact ? '<p class="muted small-info">Em đang tắt chia sẻ liên hệ cho bài này nên các bạn sẽ không thấy số của em và em cũng không thấy số của các bạn.</p>' : ''}
        ${group.mode !== 'offline' && !group.online_link ? '<p class="muted small-info">💡 Mẹo: tạo nhóm trên Zalo/Messenger rồi bấm <b>Sửa</b> để dán link mời — các bạn được duyệt sẽ tự vào nhóm, không cần biết số điện thoại của nhau.</p>' : ''}
        <div class="study-actions">
          ${group.status === 'open' ? `<button class="btn btn-soft" type="button" data-member-group-action="full" ${group.current_members < 2 ? 'disabled title="Cần duyệt ít nhất một bạn"' : ''}>Chuyển sang Đã ghép đủ</button>` : ''}
          ${group.status === 'full' && !full ? '<button class="btn btn-soft" type="button" data-member-group-action="open">Mở lại để tìm thêm</button>' : ''}
          ${!closed ? '<button class="btn btn-ghost" type="button" data-member-group-action="close">Đóng bài</button>' : ''}
        </div>`;
      list.innerHTML = members.length ? members.map(member => `
        <div class="study-member" data-member-id="${escapeHtml(member.student_id)}">
          <div><b>${escapeHtml(member.nickname)}</b><small>${formatDateTime(member.created_at)}</small>
            <span class="status-pill study-my-${escapeHtml(member.status)}">${studyMemberLabels[member.status] || ''}</span>
            ${member.contact ? `<div class="study-contact">📞 ${escapeHtml(member.contact.name)} · <a href="tel:${escapeHtml(member.contact.phone)}">${escapeHtml(member.contact.phone)}</a></div>` : ''}
            ${member.contact_note ? `<small class="muted">${escapeHtml(member.contact_note)}</small>` : ''}
          </div>
          <div class="study-member-actions">
            ${!closed && member.status !== 'approved' ? `<button class="btn btn-primary" type="button" data-member-action="approved" ${(group.status !== 'open' || full) ? 'disabled title="Nhóm đã đủ người"' : ''}>Duyệt</button>` : ''}
            ${!closed && member.status !== 'rejected' ? `<button class="btn btn-ghost" type="button" data-member-action="rejected">${member.status === 'approved' ? 'Loại khỏi nhóm' : 'Từ chối'}</button>` : ''}
          </div>
        </div>`).join('') : '<p class="muted small-info empty-state">Chưa có bạn nào xin tham gia.</p>';
    } catch (error) {
      list.innerHTML = `<p class="muted small-info">${escapeHtml(error.message)}</p>`;
    }
  }
  function openStudyMembers(groupId) {
    state.studyMembersGroupId = groupId;
    $('#studyMembersSummary').innerHTML = '';
    $('#studyMembersList').innerHTML = '<p class="muted small-info">Đang tải danh sách...</p>';
    openModal('#studyMembersModal');
    loadStudyMembers(groupId);
  }
  async function closeStudyGroup(groupId) {
    const ok = await showConfirm('Sau khi đóng, các bạn không thể xin tham gia nữa. Em vẫn xem lại được bài này.', { title: 'Đóng bài ghép đội', okText: 'Đóng bài' });
    if (!ok) return false;
    await api(`/api/student/study-groups/${encodeURIComponent(groupId)}/close`, { method: 'POST' });
    toast('Đã đóng bài ghép đội.');
    return true;
  }
  async function setStudyGroupStatus(groupId, status) {
    await api(`/api/student/study-groups/${encodeURIComponent(groupId)}`, jsonOptions('PATCH', { status }));
    toast(status === 'full' ? 'Nhóm đã chuyển sang Đã ghép đủ. 🎉' : 'Nhóm đã mở lại để tìm thêm bạn.');
  }
  $('#studyMembersModal').addEventListener('click', async event => {
    const groupId = state.studyMembersGroupId;
    const memberButton = event.target.closest('[data-member-action]');
    const groupButton = event.target.closest('[data-member-group-action]');
    if (!groupId || (!memberButton && !groupButton)) return;
    try {
      if (memberButton) {
        const studentId = memberButton.closest('[data-member-id]').dataset.memberId;
        const status = memberButton.dataset.memberAction;
        await withBusy(memberButton, async () => {
          const result = await api(`/api/student/study-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(studentId)}`, jsonOptions('PATCH', { status }));
          toast(status === 'approved' ? 'Đã duyệt bạn vào nhóm.' : 'Đã cập nhật danh sách.');
          if (result.reachedCapacity) toast('Nhóm đã đủ người. Em có thể chuyển sang Đã ghép đủ.');
        });
      } else {
        const action = groupButton.dataset.memberGroupAction;
        await withBusy(groupButton, async () => {
          if (action === 'close') await closeStudyGroup(groupId);
          else await setStudyGroupStatus(groupId, action);
        });
      }
      loadStudyMembers(groupId);
      loadStudyGroups({ silent: true });
    } catch (error) { toast(error.message); }
  });

  $('#studyReportForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('button[type="submit"]', form);
    await withBusy(button, async () => {
      try {
        const result = await api(`/api/student/study-groups/${encodeURIComponent(form.elements.groupId.value)}/report`, jsonOptions('POST', { reason: form.elements.reason.value, detail: form.elements.detail.value }));
        closeModal($('#studyReportModal'));
        toast(result.message);
      } catch (error) { toast(error.message); }
    });
  });

  $('#studyGroupList').addEventListener('click', async event => {
    const button = event.target.closest('[data-study-action]');
    if (!button) return;
    const action = button.dataset.studyAction;
    if (action === 'retry') return loadStudyGroups();
    const card = button.closest('[data-group-id]');
    const groupId = card?.dataset.groupId;
    const group = findStudyGroup(groupId);
    if (!groupId || !group) return;
    const base = `/api/student/study-groups/${encodeURIComponent(groupId)}`;
    try {
      if (action === 'members') return openStudyMembers(groupId);
      if (action === 'edit') return openStudyGroupForm(group);
      if (action === 'report') {
        const form = $('#studyReportForm');
        form.reset();
        form.elements.groupId.value = groupId;
        return openModal('#studyReportModal');
      }
      await withBusy(button, async () => {
        if (action === 'join') {
          const result = await api(`${base}/join`, { method: 'POST' });
          toast(result.message);
        } else if (action === 'leave') {
          const leaving = group.my_status === 'approved';
          const ok = await showConfirm(leaving ? 'Em muốn rời nhóm học này?' : 'Em muốn hủy yêu cầu tham gia?', { title: leaving ? 'Rời nhóm' : 'Hủy yêu cầu', okText: leaving ? 'Rời nhóm' : 'Hủy yêu cầu' });
          if (!ok) return;
          const result = await api(`${base}/join`, { method: 'DELETE' });
          toast(result.message);
        } else if (action === 'close') {
          await closeStudyGroup(groupId);
        } else if (action === 'mark-full') {
          await setStudyGroupStatus(groupId, 'full');
        } else if (action === 'delete') {
          const ok = await showConfirm('Bài ghép đội và danh sách thành viên sẽ bị xóa vĩnh viễn.', { title: 'Xóa bài ghép đội', okText: 'Xóa bài' });
          if (!ok) return;
          await api(base, { method: 'DELETE' });
          toast('Đã xóa bài ghép đội.');
        }
      });
      loadStudyGroups({ silent: true });
    } catch (error) { toast(error.message); }
  });

  syncPrivateForm();
  // Restore an existing session on page load.
  api('/api/auth/me')
    .then(data => {
      if (data.student) showApp(data.student, data.token);
      else { setToken(''); showAuth(); }
    })
    .catch(() => showAuth());
})();
