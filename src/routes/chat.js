// K1 · Kênh kết nối riêng — Trò chuyện riêng giữa học sinh và GVCN.
// server.js mounts:
//   app.use('/api/student/chat', studentChatRouter);
//   app.use('/api/admin/chat', adminChatRouter);
// Quy tắc:
//   - Chỉ GVCN mở phòng (Chấp nhận) hoặc Từ chối một yêu cầu (tâm sự kín / hẹn trao đổi).
//   - Mỗi học sinh tối đa 1 phòng đang mở. Phòng tự đóng sau 24h không có tin nhắn.
//   - Học sinh hoặc GVCN đều kết thúc được phòng. Không có API xóa tin nhắn.
//   - Học sinh chỉ đọc tin nhắn khi phòng đang mở; GVCN luôn xem lại được lịch sử.
//   - WebSocket chỉ gửi { roomId, action } — không gửi nội dung tin nhắn.
const express = require('express');
const { query, withTransaction } = require('../db');
const { requireStudent, requireAdmin } = require('../middleware/auth');
const { broadcast } = require('../realtime');

const IDLE_HOURS = 24;
const MAX_LEN = 2000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = { confession: 'confessions', appointment: 'appointments' };
const ROOM_COLUMNS = 'id,student_id,source_kind,source_id,status,opened_at,last_message_at,closed_at,closed_by,created_at';

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const handle = fn => async (req, res, next) => {
  try { await fn(req, res); }
  catch (error) {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error.code === '23505') return res.status(409).json({ error: 'Học sinh này đang có một cuộc trò chuyện khác đang mở.' });
    next(error);
  }
};

function notify(studentId, roomId, action) {
  // studentId target → học sinh đó + tất cả GVCN (theo realtime.js).
  broadcast(action === 'message' ? 'chat:message' : 'chat:changed', { studentId, data: { roomId, action } });
}

// Đóng các phòng không có tin nhắn trong 24 giờ. Gọi trước mỗi request và định kỳ mỗi phút.
async function closeIdleRooms() {
  const result = await query(`update public.chat_rooms
      set status='closed', closed_at=now(), closed_by='auto'
    where status='open' and coalesce(last_message_at, opened_at) < now() - make_interval(hours => $1)
    returning id, student_id`, [IDLE_HOURS]);
  for (const row of result.rows) notify(row.student_id, row.id, 'auto-closed');
  return result.rowCount;
}
const sweeper = setInterval(() => { closeIdleRooms().catch(err => console.error('[chat] auto-close:', err.message)); }, 60_000);
sweeper.unref?.();

function withSweep(req, res, next) { closeIdleRooms().then(() => next(), next); }

function roomView(room) {
  if (!room) return null;
  const expiresAt = room.status === 'open'
    ? new Date(new Date(room.last_message_at || room.opened_at).getTime() + IDLE_HOURS * 3600_000).toISOString()
    : null;
  return { ...room, expires_at: expiresAt };
}
async function loadRoom(id) {
  if (!UUID_RE.test(String(id))) throw new HttpError(404, 'Không tìm thấy cuộc trò chuyện.');
  const result = await query(`select ${ROOM_COLUMNS} from public.chat_rooms where id=$1`, [id]);
  if (!result.rowCount) throw new HttpError(404, 'Không tìm thấy cuộc trò chuyện.');
  return result.rows[0];
}
function cleanBody(raw) {
  const body = String(raw ?? '').trim();
  if (!body) throw new HttpError(400, 'Tin nhắn đang trống.');
  if (body.length > MAX_LEN) throw new HttpError(400, `Tin nhắn tối đa ${MAX_LEN} ký tự.`);
  return body;
}
async function insertMessage(room, sender, body) {
  return withTransaction(async db => {
    const locked = await db.query(`select status from public.chat_rooms where id=$1 for update`, [room.id]);
    if (locked.rows[0]?.status !== 'open') throw new HttpError(409, 'Cuộc trò chuyện đã kết thúc.');
    const inserted = await db.query(`insert into public.chat_messages(room_id,sender,body) values($1,$2,$3)
      returning id,sender,body,created_at`, [room.id, sender, body]);
    await db.query(`update public.chat_rooms set last_message_at=$2 where id=$1`, [room.id, inserted.rows[0].created_at]);
    return inserted.rows[0];
  });
}
async function endRoom(room, by) {
  const result = await query(`update public.chat_rooms set status='closed', closed_at=now(), closed_by=$2
    where id=$1 and status='open' returning ${ROOM_COLUMNS}`, [room.id, by]);
  if (!result.rowCount) throw new HttpError(409, 'Cuộc trò chuyện đã kết thúc trước đó.');
  notify(room.student_id, room.id, `ended-by-${by}`);
  return result.rows[0];
}
const listMessages = roomId => query(`select id,sender,body,created_at from public.chat_messages
  where room_id=$1 order by created_at asc, id asc limit 1000`, [roomId]);

/* ------------------------------ Học sinh ------------------------------ */
const studentChatRouter = express.Router();
studentChatRouter.use(requireStudent, withSweep);

// Trạng thái trò chuyện của mọi yêu cầu em đã gửi (không có nội dung tin nhắn).
studentChatRouter.get('/rooms', handle(async (req, res) => {
  const result = await query(`select ${ROOM_COLUMNS} from public.chat_rooms
    where student_id=$1 order by created_at desc limit 50`, [req.user.id]);
  res.json({ rooms: result.rows.map(roomView), idleHours: IDLE_HOURS });
}));

studentChatRouter.get('/rooms/:id/messages', handle(async (req, res) => {
  const room = await loadRoom(req.params.id);
  if (room.student_id !== req.user.id) throw new HttpError(404, 'Không tìm thấy cuộc trò chuyện.');
  if (room.status !== 'open') throw new HttpError(403, 'Cuộc trò chuyện đã kết thúc. Lịch sử chỉ GVCN xem lại được.');
  const messages = await listMessages(room.id);
  res.json({ room: roomView(room), messages: messages.rows });
}));

studentChatRouter.post('/rooms/:id/messages', handle(async (req, res) => {
  const room = await loadRoom(req.params.id);
  if (room.student_id !== req.user.id) throw new HttpError(404, 'Không tìm thấy cuộc trò chuyện.');
  const message = await insertMessage(room, 'student', cleanBody(req.body?.body));
  notify(room.student_id, room.id, 'message');
  res.status(201).json({ message });
}));

studentChatRouter.post('/rooms/:id/end', handle(async (req, res) => {
  const room = await loadRoom(req.params.id);
  if (room.student_id !== req.user.id) throw new HttpError(404, 'Không tìm thấy cuộc trò chuyện.');
  res.json({ room: roomView(await endRoom(room, 'student')) });
}));

/* -------------------------------- GVCN -------------------------------- */
const adminChatRouter = express.Router();
adminChatRouter.use(requireAdmin, withSweep);

// Mọi yêu cầu ở Kênh kết nối riêng kèm trạng thái trò chuyện (null = chờ GVCN quyết định).
adminChatRouter.get('/requests', handle(async (_req, res) => {
  const result = await query(`
    select r.* , row_to_json(cr) as room,
      (select count(*)::int from public.chat_messages m where m.room_id = cr.id) as message_count
    from (
      select 'confession'::text as kind, c.id, c.student_id, c.content as text, null::text as detail,
             c.priority, c.created_at
        from public.confessions c
      union all
      select 'appointment', a.id, a.student_id, coalesce(a.message, ''),
             a.contact_method || '|' || a.preferred_time, 'normal', a.created_at
        from public.appointments a
    ) r
    left join public.chat_rooms cr on cr.source_kind = r.kind and cr.source_id = r.id
    order by case when cr.status = 'open' then 0 when cr.id is null then 1 else 2 end,
             coalesce(cr.last_message_at, r.created_at) desc
    limit 300`);
  const ids = [...new Set(result.rows.map(r => r.student_id))];
  const students = ids.length
    ? await query(`select id,full_name,nickname,class_name,phone from public.students where id = any($1::uuid[])`, [ids])
    : { rows: [] };
  const byId = Object.fromEntries(students.rows.map(s => [s.id, s]));
  res.json({
    idleHours: IDLE_HOURS,
    requests: result.rows.map(r => ({ ...r, student: byId[r.student_id] || null, room: roomView(r.room) }))
  });
}));

async function decide(req, res, status) {
  const { kind, id } = req.params;
  if (!KINDS[kind] || !UUID_RE.test(String(id))) throw new HttpError(404, 'Không tìm thấy yêu cầu.');
  const source = await query(`select id, student_id from public.${KINDS[kind]} where id=$1`, [id]);
  if (!source.rowCount) throw new HttpError(404, 'Không tìm thấy yêu cầu.');
  const studentId = source.rows[0].student_id;
  const room = await withTransaction(async db => {
    const existing = await db.query(`select id from public.chat_rooms where source_kind=$1 and source_id=$2 for update`, [kind, id]);
    if (existing.rowCount) throw new HttpError(409, 'Yêu cầu này đã được xử lý.');
    if (status === 'open') {
      const open = await db.query(`select id from public.chat_rooms where student_id=$1 and status='open'`, [studentId]);
      if (open.rowCount) throw new HttpError(409, 'Học sinh này đang có một cuộc trò chuyện khác đang mở. Hãy kết thúc cuộc đó trước.');
    }
    const inserted = await db.query(`insert into public.chat_rooms(student_id,source_kind,source_id,status,opened_at)
      values($1,$2,$3,$4,$5) returning ${ROOM_COLUMNS}`, [studentId, kind, id, status, status === 'open' ? new Date() : null]);
    return inserted.rows[0];
  });
  notify(studentId, room.id, status === 'open' ? 'accepted' : 'rejected');
  res.status(201).json({ room: roomView(room) });
}
adminChatRouter.post('/requests/:kind/:id/accept', handle((req, res) => decide(req, res, 'open')));
adminChatRouter.post('/requests/:kind/:id/reject', handle((req, res) => decide(req, res, 'rejected')));

adminChatRouter.get('/rooms/:id/messages', handle(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const messages = await listMessages(room.id);
  res.json({ room: roomView(room), messages: messages.rows });
}));

adminChatRouter.post('/rooms/:id/messages', handle(async (req, res) => {
  const room = await loadRoom(req.params.id);
  const message = await insertMessage(room, 'teacher', cleanBody(req.body?.body));
  notify(room.student_id, room.id, 'message');
  res.status(201).json({ message });
}));

adminChatRouter.post('/rooms/:id/end', handle(async (req, res) => {
  const room = await loadRoom(req.params.id);
  res.json({ room: roomView(await endRoom(room, 'teacher')) });
}));

module.exports = { studentChatRouter, adminChatRouter, closeIdleRooms, IDLE_HOURS };
