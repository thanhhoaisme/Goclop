// K1 · Ghép đội học tập
// Mounted at /api/student/study-groups (see server.js). Every route requires a student session.
// Rules enforced here (not only in the UI):
//   - a student only sees / acts on groups whose class_name equals their own class;
//   - only the owner edits, reviews members, closes or deletes a group;
//   - one membership row per (group, student); no self-join; capacity is never exceeded;
//   - phone numbers are returned only after approval AND when both sides consented;
//   - the online group link is returned only to the owner and approved members;
//   - realtime events never carry contact data.
const express = require('express');
const { query, withTransaction } = require('../db');
const { requireStudent } = require('../middleware/auth');
const { broadcast } = require('../realtime');

const router = express.Router();
router.use(requireStudent);

const MODES = ['online', 'offline', 'both'];
const REPORT_REASONS = ['spam', 'offensive', 'unsafe', 'personal_info', 'other'];
const MAX_ACTIVE_GROUPS_PER_STUDENT = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Online group links are limited to well-known chat / meeting services.
const ALLOWED_LINK_HOSTS = [
  'zalo.me', 'chat.zalo.me', 'm.me', 'messenger.com', 'facebook.com', 'fb.com',
  'meet.google.com', 'zoom.us', 'teams.microsoft.com', 'teams.live.com', 'discord.gg', 'discord.com'
];
const NOT_FOUND = 'Không tìm thấy bài ghép đội trong lớp của em.';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function handle(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); }
    catch (error) {
      if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  };
}

function text(value) { return String(value ?? '').trim(); }

function parseCapacity(value) {
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
}

function cleanOnlineLink(raw) {
  const value = text(raw);
  if (!value) return null;
  if (value.length > 300) throw new HttpError(400, 'Link nhóm online tối đa 300 ký tự.');
  let url;
  try { url = new URL(value); } catch { throw new HttpError(400, 'Link nhóm online chưa đúng định dạng (cần bắt đầu bằng https://).'); }
  if (url.protocol !== 'https:') throw new HttpError(400, 'Link nhóm online cần bắt đầu bằng https://');
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!ALLOWED_LINK_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`))) {
    throw new HttpError(400, 'Chỉ nhận link nhóm Zalo, Messenger, Google Meet, Zoom, Teams hoặc Discord.');
  }
  return url.toString();
}

// Validates a full payload (create) or a partial one (edit, merged with the current row).
function validateGroupInput(body, current = null) {
  const pick = (key, fallback) => (body[key] === undefined ? fallback : body[key]);
  const subject = text(pick('subject', current?.subject));
  const title = text(pick('title', current?.title));
  const description = text(pick('description', current?.description ?? ''));
  const mode = pick('mode', current?.mode);
  const preferredTime = text(pick('preferredTime', current?.preferred_time));
  const rawLocation = text(pick('location', current?.location ?? ''));
  const rawPlatform = text(pick('onlinePlatform', current?.online_platform ?? ''));
  const rawLink = pick('onlineLink', current?.online_link ?? '');
  const capacity = parseCapacity(pick('capacity', current?.capacity));
  const shareContact = Boolean(pick('shareContact', current?.share_contact ?? false));

  if (subject.length < 2 || subject.length > 60) throw new HttpError(400, 'Môn học cần từ 2 đến 60 ký tự.');
  if (title.length < 3 || title.length > 140) throw new HttpError(400, 'Mục tiêu cần từ 3 đến 140 ký tự.');
  if (description.length > 1000) throw new HttpError(400, 'Mô tả tối đa 1.000 ký tự.');
  if (!MODES.includes(mode)) throw new HttpError(400, 'Chọn hình thức Online, Offline hoặc Cả hai.');
  if (preferredTime.length < 3 || preferredTime.length > 160) throw new HttpError(400, 'Vui lòng nhập thời gian học mong muốn.');
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 10) throw new HttpError(400, 'Số người của nhóm (tính cả em) cần từ 2 đến 10.');

  let location = null;
  if (mode !== 'online') {
    if (rawLocation.length < 2 || rawLocation.length > 120) throw new HttpError(400, 'Học offline cần ghi địa điểm (2–120 ký tự), ví dụ: Lớp 9/8, Thư viện trường.');
    location = rawLocation;
  }
  let onlinePlatform = null;
  let onlineLink = null;
  if (mode !== 'offline') {
    if (rawPlatform.length < 2 || rawPlatform.length > 60) throw new HttpError(400, 'Học online cần ghi nền tảng (2–60 ký tự), ví dụ: Zalo, Messenger.');
    onlinePlatform = rawPlatform;
    onlineLink = cleanOnlineLink(rawLink);
  }
  return { subject, title, description, mode, preferredTime, location, onlinePlatform, onlineLink, capacity, shareContact };
}

async function getMe(db, studentId) {
  const result = await db.query('select id,class_name,share_contact from public.students where id=$1', [studentId]);
  if (!result.rowCount) throw new HttpError(401, 'Vui lòng đăng nhập tài khoản học sinh.');
  return result.rows[0];
}

// Loads a group the current student may access. Out-of-class and hidden (non-owner)
// groups return 404 so their existence is not revealed.
async function loadGroup(db, groupId, me, { forUpdate = false } = {}) {
  if (!UUID_RE.test(String(groupId))) throw new HttpError(404, NOT_FOUND);
  const result = await db.query(`select * from public.study_groups where id=$1 ${forUpdate ? 'for update' : ''}`, [groupId]);
  const group = result.rows[0];
  if (!group || group.class_name !== me.class_name) throw new HttpError(404, NOT_FOUND);
  if (group.is_hidden && group.student_id !== me.id) throw new HttpError(404, NOT_FOUND);
  return group;
}

function assertOwner(group, me) {
  if (group.student_id !== me.id) throw new HttpError(403, 'Chỉ chủ bài mới có quyền thực hiện thao tác này.');
}

// Safe projection used by every response that returns a group to its owner.
function ownerView(group) {
  return {
    id: group.id, subject: group.subject, title: group.title, description: group.description,
    mode: group.mode, preferred_time: group.preferred_time, location: group.location,
    online_platform: group.online_platform, online_link: group.online_link,
    current_members: group.current_members, capacity: group.capacity, status: group.status,
    share_contact: group.share_contact, is_hidden: group.is_hidden,
    created_at: group.created_at, updated_at: group.updated_at, closed_at: group.closed_at
  };
}

function notifyGroup(groupId, action) {
  // Goes to all students + admin; clients refetch through the class-filtered API.
  broadcast('study-groups:changed', { data: { groupId, action } });
}
function notifyMembership(groupId, action, studentIds) {
  for (const studentId of new Set(studentIds)) {
    broadcast('study-groups:membership:changed', { studentId, data: { groupId, action } });
  }
}

// GET /api/student/study-groups?mode=all|online|offline
router.get('/', handle(async (req, res) => {
  const me = await getMe({ query }, req.user.id);
  const filter = ['online', 'offline'].includes(req.query.mode) ? req.query.mode : 'all';
  const result = await query(`
    select g.id,g.subject,g.title,g.description,g.mode,g.preferred_time,g.location,g.online_platform,
      g.current_members,g.capacity,g.status,g.created_at,g.updated_at,g.closed_at,
      (g.student_id=$1) as is_owner,
      case when g.student_id=$1 then g.share_contact end as share_contact,
      (g.student_id=$1 and g.is_hidden) as is_hidden,
      case when g.student_id=$1 or m.status='approved' then g.online_link end as online_link,
      o.nickname as owner_nickname,
      m.status as my_status,
      case when g.student_id=$1 then
        (select count(*)::int from public.study_group_members pm where pm.group_id=g.id and pm.status='pending')
      end as pending_count,
      case when m.status='approved' and g.share_contact and me.share_contact
             and o.class_name=g.class_name and me.class_name=g.class_name
           then json_build_object('name',o.nickname,'phone',o.phone)
      end as owner_contact
    from public.study_groups g
    join public.students o on o.id=g.student_id
    join public.students me on me.id=$1
    left join public.study_group_members m on m.group_id=g.id and m.student_id=$1
    where g.class_name=$2
      and (g.is_hidden=false or g.student_id=$1)
      and (g.status<>'closed' or g.student_id=$1 or m.status in ('pending','approved'))
      and ($3='all' or ($3='online' and g.mode in ('online','both')) or ($3='offline' and g.mode in ('offline','both')))
    order by case g.status when 'open' then 0 when 'full' then 1 else 2 end, g.created_at desc
    limit 100`, [me.id, me.class_name, filter]);
  res.json({ groups: result.rows, shareContactProfile: me.share_contact });
}));

// POST /api/student/study-groups
router.post('/', handle(async (req, res) => {
  const me = await getMe({ query }, req.user.id);
  const input = validateGroupInput(req.body || {});
  const active = await query(`select count(*)::int as n from public.study_groups
    where student_id=$1 and status in ('open','full')`, [me.id]);
  if (active.rows[0].n >= MAX_ACTIVE_GROUPS_PER_STUDENT) {
    throw new HttpError(409, `Em đang có ${MAX_ACTIVE_GROUPS_PER_STUDENT} bài ghép đội đang hoạt động. Hãy đóng bớt bài cũ trước nhé.`);
  }
  const result = await query(`insert into public.study_groups
      (student_id,class_name,subject,title,description,mode,preferred_time,location,online_platform,online_link,capacity,share_contact)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [me.id, me.class_name, input.subject, input.title, input.description, input.mode,
      input.preferredTime, input.location, input.onlinePlatform, input.onlineLink, input.capacity, input.shareContact]);
  const group = result.rows[0];
  notifyGroup(group.id, 'created');
  res.status(201).json({ group: ownerView(group) });
}));

// PATCH /api/student/study-groups/:id — owner edits fields or switches open <-> full.
router.patch('/:id', handle(async (req, res) => {
  const body = req.body || {};
  const { group, action } = await withTransaction(async db => {
    const me = await getMe(db, req.user.id);
    const current = await loadGroup(db, req.params.id, me, { forUpdate: true });
    assertOwner(current, me);
    if (current.status === 'closed') throw new HttpError(409, 'Bài đã đóng, không thể chỉnh sửa.');

    const input = validateGroupInput(body, current);
    if (input.capacity < current.current_members) {
      throw new HttpError(409, `Nhóm đang có ${current.current_members} người, số người không thể nhỏ hơn con số này.`);
    }
    let status = current.status;
    if (body.status !== undefined) {
      if (!['open', 'full'].includes(body.status)) throw new HttpError(400, 'Trạng thái chỉ có thể là Đang tìm hoặc Đã ghép đủ. Dùng nút Đóng bài để đóng.');
      if (body.status === 'full' && current.current_members < 2) throw new HttpError(409, 'Cần duyệt ít nhất một bạn trước khi chuyển sang Đã ghép đủ.');
      if (body.status === 'open' && current.current_members >= input.capacity) throw new HttpError(409, 'Nhóm đã đủ chỗ. Hãy tăng số người nếu muốn tìm thêm bạn.');
      status = body.status;
    }
    const updated = await db.query(`update public.study_groups set subject=$1,title=$2,description=$3,mode=$4,
        preferred_time=$5,location=$6,online_platform=$7,online_link=$8,capacity=$9,share_contact=$10,status=$11
      where id=$12 returning *`,
      [input.subject, input.title, input.description, input.mode, input.preferredTime,
        input.location, input.onlinePlatform, input.onlineLink, input.capacity, input.shareContact, status, current.id]);
    const changedToFull = current.status !== 'full' && status === 'full';
    return { group: updated.rows[0], action: changedToFull ? 'full' : 'updated' };
  });
  notifyGroup(group.id, action);
  res.json({ group: ownerView(group) });
}));

// DELETE /api/student/study-groups/:id — owner only.
router.delete('/:id', handle(async (req, res) => {
  const me = await getMe({ query }, req.user.id);
  const group = await loadGroup({ query }, req.params.id, me);
  assertOwner(group, me);
  const reports = await query(`select count(*)::int as n from public.study_group_reports where group_id=$1 and status='open'`, [group.id]);
  if (reports.rows[0].n > 0) throw new HttpError(409, 'Bài đang được GVCN xem xét. Em có thể đóng bài thay vì xóa.');
  await query('delete from public.study_groups where id=$1 and student_id=$2', [group.id, me.id]);
  notifyGroup(group.id, 'deleted');
  res.json({ ok: true });
}));

// POST /api/student/study-groups/:id/close — owner only (teacher closes via admin API).
router.post('/:id/close', handle(async (req, res) => {
  const group = await withTransaction(async db => {
    const me = await getMe(db, req.user.id);
    const current = await loadGroup(db, req.params.id, me, { forUpdate: true });
    assertOwner(current, me);
    if (current.status === 'closed') return current;
    const updated = await db.query(`update public.study_groups set status='closed',closed_at=now() where id=$1 returning *`, [current.id]);
    return updated.rows[0];
  });
  notifyGroup(group.id, 'closed');
  res.json({ group: ownerView(group) });
}));

// POST /api/student/study-groups/:id/join
router.post('/:id/join', handle(async (req, res) => {
  const { group, membership } = await withTransaction(async db => {
    const me = await getMe(db, req.user.id);
    const current = await loadGroup(db, req.params.id, me, { forUpdate: true });
    if (current.student_id === me.id) throw new HttpError(400, 'Em không thể xin tham gia bài của chính mình.');
    if (current.status === 'closed') throw new HttpError(409, 'Bài ghép đội đã đóng.');
    if (current.status === 'full' || current.current_members >= current.capacity) throw new HttpError(409, 'Nhóm đã ghép đủ người.');
    const inserted = await db.query(`insert into public.study_group_members(group_id,student_id) values($1,$2)
      on conflict (group_id,student_id) do nothing returning id,status,created_at`, [current.id, me.id]);
    if (!inserted.rowCount) throw new HttpError(409, 'Em đã gửi yêu cầu tham gia nhóm này rồi.');
    return { group: current, membership: inserted.rows[0] };
  });
  notifyMembership(group.id, 'joined', [group.student_id, req.user.id]);
  res.status(201).json({ membership, message: 'Đã gửi yêu cầu. Chủ nhóm sẽ xem và duyệt nhé.' });
}));

// DELETE /api/student/study-groups/:id/join — cancel a pending request or leave the group.
router.delete('/:id/join', handle(async (req, res) => {
  const { group, wasApproved } = await withTransaction(async db => {
    const me = await getMe(db, req.user.id);
    const current = await loadGroup(db, req.params.id, me, { forUpdate: true });
    const row = await db.query('select id,status from public.study_group_members where group_id=$1 and student_id=$2', [current.id, me.id]);
    if (!row.rowCount) throw new HttpError(404, 'Em chưa tham gia nhóm này.');
    if (row.rows[0].status === 'rejected') throw new HttpError(409, 'Yêu cầu của em đã không được nhận, không cần rời nhóm.');
    await db.query('delete from public.study_group_members where id=$1', [row.rows[0].id]);
    const approved = row.rows[0].status === 'approved';
    if (approved) {
      await db.query('update public.study_groups set current_members=current_members-1 where id=$1', [current.id]);
    }
    return { group: current, wasApproved: approved };
  });
  notifyMembership(group.id, 'left', [group.student_id, req.user.id]);
  if (wasApproved) notifyGroup(group.id, 'members');
  res.json({ ok: true, message: wasApproved ? 'Em đã rời nhóm.' : 'Đã hủy yêu cầu tham gia.' });
}));

// GET /api/student/study-groups/:id/members — owner only.
router.get('/:id/members', handle(async (req, res) => {
  const me = await getMe({ query }, req.user.id);
  const group = await loadGroup({ query }, req.params.id, me);
  assertOwner(group, me);
  const owner = await query('select share_contact from public.students where id=$1', [me.id]);
  const result = await query(`
    select m.student_id,m.status,m.created_at,m.updated_at,s.nickname,
      (s.class_name=g.class_name) as same_class,
      s.share_contact as member_share_contact,
      case when m.status='approved' and g.share_contact and s.share_contact and s.class_name=g.class_name
           then s.phone end as phone
    from public.study_group_members m
    join public.study_groups g on g.id=m.group_id
    join public.students s on s.id=m.student_id
    where m.group_id=$1
    order by case m.status when 'pending' then 0 when 'approved' then 1 else 2 end, m.created_at asc`, [group.id]);
  const members = result.rows.map(row => ({
    student_id: row.student_id,
    nickname: row.nickname,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    contact: row.phone ? { name: row.nickname, phone: row.phone } : null,
    contact_note: row.status !== 'approved' ? null
      : !group.share_contact ? 'Em chưa bật chia sẻ liên hệ cho bài này.'
      : !row.member_share_contact ? 'Bạn này chưa bật chia sẻ liên hệ.'
      : null
  }));
  res.json({ group: ownerView(group), members, ownerProfileShareContact: owner.rows[0]?.share_contact ?? false });
}));

// PATCH /api/student/study-groups/:id/members/:studentId  { status: 'approved' | 'rejected' }
router.patch('/:id/members/:studentId', handle(async (req, res) => {
  const nextStatus = req.body?.status;
  if (!['approved', 'rejected'].includes(nextStatus)) throw new HttpError(400, 'Chỉ có thể duyệt hoặc từ chối.');
  if (!UUID_RE.test(String(req.params.studentId))) throw new HttpError(404, 'Không tìm thấy học sinh trong danh sách.');
  const { group, member, countChanged } = await withTransaction(async db => {
    const me = await getMe(db, req.user.id);
    const current = await loadGroup(db, req.params.id, me, { forUpdate: true });
    assertOwner(current, me);
    if (current.status === 'closed') throw new HttpError(409, 'Bài đã đóng, không thể duyệt thêm.');
    const row = await db.query(`select m.id,m.status,s.class_name from public.study_group_members m
      join public.students s on s.id=m.student_id where m.group_id=$1 and m.student_id=$2 for update of m`,
      [current.id, req.params.studentId]);
    if (!row.rowCount) throw new HttpError(404, 'Không tìm thấy học sinh trong danh sách.');
    const old = row.rows[0];
    if (old.class_name !== current.class_name) throw new HttpError(403, 'Chỉ có thể duyệt học sinh cùng lớp.');
    if (old.status === nextStatus) return { group: current, member: { student_id: req.params.studentId, status: old.status }, countChanged: false };

    let delta = 0;
    if (nextStatus === 'approved') {
      if (current.status === 'full') throw new HttpError(409, 'Nhóm đang ở trạng thái Đã ghép đủ. Mở lại nhóm nếu muốn duyệt thêm.');
      if (current.current_members >= current.capacity) throw new HttpError(409, 'Nhóm đã đủ số người, không thể duyệt thêm.');
      delta = 1;
    } else if (old.status === 'approved') {
      delta = -1;
    }
    await db.query('update public.study_group_members set status=$1 where id=$2', [nextStatus, old.id]);
    let updatedGroup = current;
    if (delta) {
      const g = await db.query('update public.study_groups set current_members=current_members+$1 where id=$2 returning *', [delta, current.id]);
      updatedGroup = g.rows[0];
    }
    return { group: updatedGroup, member: { student_id: req.params.studentId, status: nextStatus }, countChanged: Boolean(delta) };
  });
  notifyMembership(group.id, member.status, [group.student_id, member.student_id]);
  if (countChanged) notifyGroup(group.id, 'members');
  res.json({
    member,
    group: ownerView(group),
    reachedCapacity: group.status === 'open' && group.current_members >= group.capacity
  });
}));

// POST /api/student/study-groups/:id/report  { reason, detail }
router.post('/:id/report', handle(async (req, res) => {
  const reason = req.body?.reason;
  const detail = text(req.body?.detail);
  if (!REPORT_REASONS.includes(reason)) throw new HttpError(400, 'Vui lòng chọn lý do báo cáo.');
  if (detail.length > 500) throw new HttpError(400, 'Mô tả tối đa 500 ký tự.');
  const me = await getMe({ query }, req.user.id);
  const group = await loadGroup({ query }, req.params.id, me);
  if (group.student_id === me.id) throw new HttpError(400, 'Em không thể báo cáo bài của chính mình.');
  const inserted = await query(`insert into public.study_group_reports(group_id,reporter_id,reason,detail)
    values($1,$2,$3,$4) on conflict (group_id,reporter_id) do nothing returning id`,
    [group.id, me.id, reason, detail || null]);
  if (!inserted.rowCount) throw new HttpError(409, 'Em đã báo cáo bài này rồi. GVCN sẽ xem xét.');
  broadcast('study-groups:changed', { roles: ['admin'], data: { groupId: group.id, action: 'reported' } });
  res.status(201).json({ ok: true, message: 'Cảm ơn em. GVCN sẽ xem xét bài đăng này.' });
}));

module.exports = router;
