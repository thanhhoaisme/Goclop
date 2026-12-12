const express = require('express');
const { query } = require('../db');
const { requireAdmin } = require('../middleware/auth');
const { broadcast } = require('../realtime');

const router = express.Router();
router.use(requireAdmin);

router.get('/dashboard', async (_req, res, next) => {
  try {
    const [students, appointments, confessions, posts, emotions, help, tasks, studyGroups] = await Promise.all([
      query('select count(*)::int as total from public.students'),
      query(`select count(*) filter(where status='new')::int as new,
        count(*) filter(where status='contacted_zalo')::int as contacted,
        count(*) filter(where status='met')::int as met from public.appointments`),
      query(`select count(*) filter(where status='unread')::int as unread,
        count(*) filter(where priority='priority' and status<>'reviewed')::int as priority from public.confessions`),
      query(`select count(*) filter(where status='published')::int as published from public.posts`),
      query(`select emotion,count(*)::int as total from public.emotional_checkins
        where created_at >= now() - interval '7 days' group by emotion`),
      query(`select count(*)::int as total from public.help_requests where created_at >= now() - interval '7 days'`),
      query(`select count(*) filter(where is_done)::int as done,count(*)::int as total from public.student_notes`),
      query(`select count(*) filter(where status in ('open','full') and not is_hidden)::int as active,
        (select count(*)::int from public.study_group_reports where status='open') as open_reports
        from public.study_groups`)
    ]);
    res.json({
      students: students.rows[0].total,
      appointments: appointments.rows[0],
      confessions: confessions.rows[0],
      posts: posts.rows[0],
      emotions: emotions.rows,
      helpRequests7d: help.rows[0].total,
      notes: tasks.rows[0],
      studyGroups: studyGroups.rows[0]
    });
  } catch (error) { next(error); }
});

router.get('/students', async (_req, res, next) => {
  try {
    const result = await query(`select id,full_name,class_name,email,phone,nickname,share_contact,
      created_at from public.students order by class_name,full_name`);
    res.json({ students: result.rows });
  } catch (error) { next(error); }
});

// K1 · Kênh kết nối riêng — hẹn trao đổi 1-1
router.get('/appointments', async (_req, res, next) => {
  try {
    const result = await query(`select a.id,a.contact_method,a.preferred_time,a.message,a.status,a.created_at,
      s.id as student_id,s.full_name,s.class_name,s.email,s.phone,s.nickname
      from public.appointments a join public.students s on s.id=a.student_id
      order by case a.status when 'new' then 0 when 'contacted_zalo' then 1 else 2 end,a.created_at desc limit 300`);
    res.json({ appointments: result.rows });
  } catch (error) { next(error); }
});

router.patch('/appointments/:id', async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (!['new','contacted_zalo','met'].includes(status)) return res.status(400).json({ error: 'Trạng thái lịch hẹn không hợp lệ.' });
    const result = await query('update public.appointments set status=$1 where id=$2 returning id,student_id,status', [status, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn.' });
    broadcast('appointments:changed', { studentId: result.rows[0].student_id });
    res.json({ appointment: result.rows[0] });
  } catch (error) { next(error); }
});

// K1 · Kênh kết nối riêng — tâm sự kín
router.get('/confessions', async (_req, res, next) => {
  try {
    const result = await query(`select c.id,c.identity_mode,c.content,c.priority,c.status,c.teacher_note,c.created_at,
      s.full_name,s.nickname,s.class_name,s.phone,s.email
      from public.confessions c join public.students s on s.id=c.student_id
      order by case c.priority when 'priority' then 0 else 1 end,
        case c.status when 'unread' then 0 when 'follow_up' then 1 else 2 end,c.created_at desc limit 300`);
    res.json({ confessions: result.rows });
  } catch (error) { next(error); }
});

router.patch('/confessions/:id', async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (!['unread','reviewed','follow_up'].includes(status)) return res.status(400).json({ error: 'Trạng thái xử lý không hợp lệ.' });
    const teacherNote = String(req.body?.teacherNote || '').trim().slice(0, 1200);
    const result = await query(`update public.confessions set status=$1,teacher_note=$2 where id=$3
      returning id,student_id,status,teacher_note`, [status, teacherNote || null, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Không tìm thấy tâm sự.' });
    broadcast('support:changed', { roles: ['admin'] });
    // Học sinh chỉ nhận tín hiệu để tải lại trạng thái; ghi chú của GVCN không được gửi đi.
    broadcast('confessions:changed', { studentId: result.rows[0].student_id });
    const { student_id: _omit, ...confession } = result.rows[0];
    res.json({ confession });
  } catch (error) { next(error); }
});

router.get('/checkins', async (_req, res, next) => {
  try {
    const result = await query(`select c.id,c.emotion,c.questions,c.created_at,s.full_name,s.nickname,s.class_name,
      coalesce((select json_agg(json_build_object('question',a.question_text,'answer',a.answer_text) order by a.created_at)
        from public.checkin_answers a where a.checkin_id=c.id),'[]'::json) as answers
      from public.emotional_checkins c join public.students s on s.id=c.student_id
      order by case c.emotion when 'red' then 0 when 'overloaded' then 1 else 2 end,c.created_at desc limit 250`);
    res.json({ checkins: result.rows });
  } catch (error) { next(error); }
});

router.get('/posts', async (_req, res, next) => {
  try {
    const result = await query(`select p.id,p.content,p.status,p.image_mime,p.created_at,s.full_name,s.nickname,s.class_name,
      (select count(*)::int from public.help_requests h where h.post_id=p.id) as support_count,
      (select count(*)::int from public.post_comments c where c.post_id=p.id) as comment_count
      from public.posts p join public.students s on s.id=p.student_id order by p.created_at desc limit 300`);
    res.json({ posts: result.rows });
  } catch (error) { next(error); }
});

router.patch('/posts/:id', async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (!['published','hidden'].includes(status)) return res.status(400).json({ error: 'Trạng thái bài đăng không hợp lệ.' });
    const result = await query('update public.posts set status=$1 where id=$2 returning id,status', [status, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Không tìm thấy bài đăng.' });
    broadcast('posts:changed');
    res.json({ post: result.rows[0] });
  } catch (error) { next(error); }
});

router.delete('/posts/:id', async (req, res, next) => {
  try {
    await query('delete from public.posts where id=$1', [req.params.id]);
    broadcast('posts:changed');
    res.json({ ok: true });
  } catch (error) { next(error); }
});

router.get('/help-requests', async (_req, res, next) => {
  try {
    const result = await query(`select h.id,h.status,h.created_at,p.content,
      owner.full_name as owner_name,owner.nickname as owner_nickname,owner.class_name,
      requester.full_name as requester_name,requester.nickname as requester_nickname
      from public.help_requests h join public.posts p on p.id=h.post_id
      join public.students owner on owner.id=p.student_id
      join public.students requester on requester.id=h.requester_id
      order by h.created_at desc limit 200`);
    res.json({ requests: result.rows });
  } catch (error) { next(error); }
});

// K1 · Ghép đội học tập — moderation only. Member lists are not exposed here by design.
router.get('/study-groups', async (req, res, next) => {
  try {
    const className = String(req.query.className || '').trim().slice(0, 30);
    const status = ['open','full','closed','hidden','reported'].includes(req.query.status) ? req.query.status : '';
    const result = await query(`select g.id,g.class_name,g.subject,g.title,g.description,g.mode,g.preferred_time,g.location,
        g.current_members,g.capacity,g.status,g.is_hidden,g.created_at,g.updated_at,g.closed_at,
        s.full_name as owner_name,s.nickname as owner_nickname,
        (select count(*)::int from public.study_group_members m where m.group_id=g.id and m.status='pending') as pending_count,
        (select count(*)::int from public.study_group_reports r where r.group_id=g.id) as report_count,
        (select count(*)::int from public.study_group_reports r where r.group_id=g.id and r.status='open') as open_report_count
      from public.study_groups g join public.students s on s.id=g.student_id
      where ($1='' or g.class_name=$1)
        and ($2='' or ($2 in ('open','full','closed') and g.status=$2) or ($2='hidden' and g.is_hidden)
             or ($2='reported' and exists(select 1 from public.study_group_reports r where r.group_id=g.id)))
      order by (select count(*) from public.study_group_reports r where r.group_id=g.id and r.status='open') desc,
        g.created_at desc limit 300`, [className, status]);
    const classes = await query('select distinct class_name from public.study_groups order by class_name');
    res.json({ groups: result.rows, classes: classes.rows.map(r => r.class_name) });
  } catch (error) { next(error); }
});

router.get('/study-groups/reports', async (_req, res, next) => {
  try {
    const result = await query(`select r.id,r.group_id,r.reason,r.detail,r.status,r.created_at,
        g.title,g.subject,g.class_name,g.status as group_status,g.is_hidden,
        rs.full_name as reporter_name,rs.nickname as reporter_nickname
      from public.study_group_reports r
      join public.study_groups g on g.id=r.group_id
      join public.students rs on rs.id=r.reporter_id
      order by case r.status when 'open' then 0 else 1 end, r.created_at desc limit 200`);
    res.json({ reports: result.rows });
  } catch (error) { next(error); }
});

router.patch('/study-groups/reports/:id', async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (!['open','reviewed'].includes(status)) return res.status(400).json({ error: 'Trạng thái báo cáo không hợp lệ.' });
    const result = await query('update public.study_group_reports set status=$1 where id=$2 returning id,group_id,status', [status, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Không tìm thấy báo cáo.' });
    broadcast('study-groups:changed', { roles: ['admin'], data: { groupId: result.rows[0].group_id, action: 'report-reviewed' } });
    res.json({ report: result.rows[0] });
  } catch (error) { next(error); }
});

// { status: 'closed' } closes a group; { isHidden: true|false } hides/unhides it.
router.patch('/study-groups/:id', async (req, res, next) => {
  try {
    const wantsClose = req.body?.status === 'closed';
    const hasHidden = typeof req.body?.isHidden === 'boolean';
    if (!wantsClose && !hasHidden) return res.status(400).json({ error: 'Chỉ có thể đóng hoặc ẩn/hiện bài ghép đội.' });
    const result = await query(`update public.study_groups set
        status=case when $1 then 'closed' else status end,
        closed_at=case when $1 then coalesce(closed_at,now()) else closed_at end,
        is_hidden=case when $2 then $3 else is_hidden end
      where id=$4 returning id,status,is_hidden`, [wantsClose, hasHidden, Boolean(req.body?.isHidden), req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Không tìm thấy bài ghép đội.' });
    const action = wantsClose ? 'closed' : (req.body.isHidden ? 'hidden' : 'unhidden');
    broadcast('study-groups:changed', { data: { groupId: result.rows[0].id, action } });
    res.json({ group: result.rows[0] });
  } catch (error) { next(error); }
});

router.get('/announcements', async (_req, res, next) => {
  try {
    const result = await query('select id,title,body,kind,event_date,is_published,created_at from public.class_announcements order by created_at desc limit 100');
    res.json({ announcements: result.rows });
  } catch (error) { next(error); }
});

router.post('/announcements', async (req, res, next) => {
  try {
    const title = String(req.body?.title || '').trim();
    const body = String(req.body?.body || '').trim();
    const kind = ['notice','exam','study'].includes(req.body?.kind) ? req.body.kind : 'notice';
    const eventDate = req.body?.eventDate || null;
    if (title.length < 2 || title.length > 180 || body.length < 2) return res.status(400).json({ error: 'Nhập tiêu đề và nội dung thông báo.' });
    const result = await query(`insert into public.class_announcements(title,body,kind,event_date)
      values($1,$2,$3,$4) returning *`, [title,body,kind,eventDate]);
    broadcast('announcements:changed');
    res.status(201).json({ announcement: result.rows[0] });
  } catch (error) { next(error); }
});

router.delete('/announcements/:id', async (req, res, next) => {
  try {
    await query('delete from public.class_announcements where id=$1', [req.params.id]);
    broadcast('announcements:changed');
    res.json({ ok: true });
  } catch (error) { next(error); }
});

module.exports = router;
