const express = require('express');
const multer = require('multer');
const { query } = require('../db');
const { requireStudent } = require('../middleware/auth');
const { generateSupportQuestions } = require('../services/gemini');
const { broadcast } = require('../realtime');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1_200_000 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    cb(allowed.includes(file.mimetype) ? null : new Error('Chỉ nhận ảnh JPG, PNG hoặc WebP.'), allowed.includes(file.mimetype));
  }
});

router.use(requireStudent);

async function getStudent(studentId) {
  const result = await query('select id,full_name,class_name,email,phone,nickname,share_contact,created_at from public.students where id=$1', [studentId]);
  return result.rows[0] ? { ...result.rows[0], role: 'student' } : null;
}

router.get('/home', async (req, res, next) => {
  try {
    const [student, settingsResult, announcements] = await Promise.all([
      getStudent(req.user.id),
      query('select key,value from public.app_settings'),
      query(`select id,title,body,kind,event_date,created_at from public.class_announcements
             where is_published=true order by coalesce(event_date, created_at::date) asc, created_at desc limit 15`)
    ]);
    const settings = Object.fromEntries(settingsResult.rows.map(r => [r.key, r.value]));
    res.json({ student, settings, announcements: announcements.rows });
  } catch (error) { next(error); }
});

// K1 · Kênh kết nối riêng — (1) hẹn trao đổi 1-1
router.get('/appointments', async (req, res, next) => {
  try {
    const result = await query(`select id,contact_method,preferred_time,message,status,created_at
      from public.appointments where student_id=$1 order by created_at desc limit 20`, [req.user.id]);
    res.json({ appointments: result.rows });
  } catch (error) { next(error); }
});

router.post('/appointments', async (req, res, next) => {
  try {
    const method = req.body?.contactMethod;
    const preferredTime = String(req.body?.preferredTime || '').trim();
    const message = String(req.body?.message || '').trim().slice(0, 600);
    if (!['zalo', 'direct'].includes(method)) return res.status(400).json({ error: 'Chọn hình thức trao đổi.' });
    if (preferredTime.length < 3 || preferredTime.length > 160) return res.status(400).json({ error: 'Vui lòng chọn khung giờ mong muốn.' });
    const result = await query(`insert into public.appointments(student_id,contact_method,preferred_time,message)
      values($1,$2,$3,$4) returning id,status,created_at`, [req.user.id, method, preferredTime, message]);
    broadcast('appointments:changed', { roles: ['admin'] });
    res.status(201).json({ appointment: result.rows[0], message: 'Đã gửi yêu cầu. GVCN sẽ chủ động liên hệ với em.' });
  } catch (error) { next(error); }
});

router.post('/checkins', async (req, res, next) => {
  try {
    const emotion = req.body?.emotion;
    if (!['full', 'stable', 'low', 'overloaded', 'red'].includes(emotion)) return res.status(400).json({ error: 'Mức pin cảm xúc không hợp lệ.' });
    const generated = await generateSupportQuestions(emotion);
    const result = await query(`insert into public.emotional_checkins(student_id,emotion,questions)
      values($1,$2,$3::jsonb) returning id,emotion,questions,created_at`, [req.user.id, emotion, JSON.stringify(generated.questions)]);
    broadcast('support:changed', { roles: ['admin'] });
    res.status(201).json({ checkin: result.rows[0], questionSource: generated.source });
  } catch (error) { next(error); }
});

router.post('/checkins/:id/answers', async (req, res, next) => {
  try {
    const checkin = await query('select id,questions from public.emotional_checkins where id=$1 and student_id=$2', [req.params.id, req.user.id]);
    if (!checkin.rowCount) return res.status(404).json({ error: 'Không tìm thấy lượt check-in.' });
    const questions = checkin.rows[0].questions || [];
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    for (const answer of answers.slice(0, 3)) {
      const question = questions.find(q => q.id === answer.questionId);
      if (!question) continue;
      const value = String(answer.value || '').trim().slice(0, 1200);
      if (!value) continue;
      await query(`insert into public.checkin_answers(checkin_id,student_id,question_id,question_text,answer_text)
        values($1,$2,$3,$4,$5) on conflict(checkin_id,question_id) do update set answer_text=excluded.answer_text`,
        [req.params.id, req.user.id, question.id, question.prompt, value]);
    }
    broadcast('support:changed', { roles: ['admin'] });
    res.json({ ok: true, message: 'Cảm ơn em đã chia sẻ. Mỗi chia sẻ đều đáng được lắng nghe.' });
  } catch (error) { next(error); }
});

// K1 · Kênh kết nối riêng — (2) tâm sự kín. Học sinh chỉ thấy trạng thái, không thấy ghi chú riêng của GVCN.
router.get('/confessions', async (req, res, next) => {
  try {
    const result = await query(`select id,identity_mode,content,status,created_at
      from public.confessions where student_id=$1 order by created_at desc limit 20`, [req.user.id]);
    res.json({ confessions: result.rows });
  } catch (error) { next(error); }
});

router.post('/confessions', async (req, res, next) => {
  try {
    const content = String(req.body?.content || '').trim();
    const identityMode = req.body?.identityMode === 'real' ? 'real' : 'nickname';
    if (content.length < 3 || content.length > 3000) return res.status(400).json({ error: 'Nội dung cần từ 3 đến 3.000 ký tự.' });
    const recent = await query(`select emotion from public.emotional_checkins where student_id=$1
      order by created_at desc limit 1`, [req.user.id]);
    const priority = ['overloaded', 'red'].includes(recent.rows[0]?.emotion) ? 'priority' : 'normal';
    const result = await query(`insert into public.confessions(student_id,identity_mode,content,priority)
      values($1,$2,$3,$4) returning id,status,created_at`, [req.user.id, identityMode, content, priority]);
    broadcast('support:changed', { roles: ['admin'] });
    res.status(201).json({ confession: result.rows[0], message: 'Tâm sự đã được gửi riêng tới GVCN.' });
  } catch (error) { next(error); }
});

router.get('/posts', async (req, res, next) => {
  try {
    const result = await query(`
      select p.id,p.student_id,p.content,p.image_mime,p.status,p.created_at,
        s.nickname as author_nickname,
        coalesce((select json_agg(json_build_object('id',c.id,'nickname',cs.nickname,'content',c.content,'created_at',c.created_at) order by c.created_at)
          from public.post_comments c join public.students cs on cs.id=c.student_id where c.post_id=p.id),'[]'::json) as comments,
        coalesce((select json_agg(json_build_object('reaction',r.reaction,'count',r.cnt)) from
          (select reaction,count(*)::int as cnt from public.post_reactions where post_id=p.id group by reaction) r),'[]'::json) as reactions,
        exists(select 1 from public.post_reactions mine where mine.post_id=p.id and mine.student_id=$1) as reacted
      from public.posts p join public.students s on s.id=p.student_id
      where p.status='published' order by p.created_at desc limit 60`, [req.user.id]);
    res.json({ posts: result.rows });
  } catch (error) { next(error); }
});

router.post('/posts', upload.single('image'), async (req, res, next) => {
  try {
    const content = String(req.body?.content || '').trim();
    if (content.length < 2 || content.length > 500) return res.status(400).json({ error: 'Nội dung cần từ 2 đến 500 ký tự.' });
    const mime = req.file?.mimetype || null;
    const result = await query(`insert into public.posts(student_id,content,image_data,image_mime)
      values($1,$2,$3,$4) returning id,content,image_mime,status,created_at`,
      [req.user.id, content, req.file?.buffer || null, mime]);
    broadcast('posts:changed');
    res.status(201).json({ post: result.rows[0] });
  } catch (error) { next(error); }
});

router.delete('/posts/:id', async (req, res, next) => {
  try {
    const existing = await query('select id,student_id from public.posts where id=$1', [req.params.id]);
    if (!existing.rowCount) return res.status(404).json({ error: 'Không tìm thấy bài đăng.' });
    if (existing.rows[0].student_id !== req.user.id) {
      return res.status(403).json({ error: 'Em chỉ có thể xóa bài viết của chính mình.' });
    }
    await query('delete from public.posts where id=$1 and student_id=$2', [req.params.id, req.user.id]);
    broadcast('posts:changed');
    res.json({ ok: true });
  } catch (error) { next(error); }
});

router.get('/posts/:id/image', async (req, res, next) => {
  try {
    const result = await query(`select image_data,image_mime from public.posts where id=$1 and status='published'`, [req.params.id]);
    if (!result.rowCount || !result.rows[0].image_data) return res.sendStatus(404);
    res.set('Content-Type', result.rows[0].image_mime || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=300');
    res.send(result.rows[0].image_data);
  } catch (error) { next(error); }
});

router.post('/posts/:id/reactions', async (req, res, next) => {
  try {
    const reaction = req.body?.reaction;
    if (!['fire', 'hug', 'cheer'].includes(reaction)) return res.status(400).json({ error: 'Cảm xúc không hợp lệ.' });
    const post = await query(`select id from public.posts where id=$1 and status='published'`, [req.params.id]);
    if (!post.rowCount) return res.status(404).json({ error: 'Bài đăng không còn khả dụng.' });
    const existing = await query('select id from public.post_reactions where post_id=$1 and student_id=$2', [req.params.id, req.user.id]);
    if (existing.rowCount) await query('delete from public.post_reactions where id=$1', [existing.rows[0].id]);
    else await query('insert into public.post_reactions(post_id,student_id,reaction) values($1,$2,$3)', [req.params.id, req.user.id, reaction]);
    broadcast('posts:changed');
    res.json({ ok: true });
  } catch (error) { next(error); }
});

router.post('/posts/:id/comments', async (req, res, next) => {
  try {
    const content = String(req.body?.content || '').trim();
    if (content.length < 1 || content.length > 300) return res.status(400).json({ error: 'Bình luận cần từ 1 đến 300 ký tự.' });
    const post = await query(`select id from public.posts where id=$1 and status='published'`, [req.params.id]);
    if (!post.rowCount) return res.status(404).json({ error: 'Bài đăng không còn khả dụng.' });
    await query('insert into public.post_comments(post_id,student_id,content) values($1,$2,$3)', [req.params.id, req.user.id, content]);
    broadcast('posts:changed');
    res.status(201).json({ ok: true });
  } catch (error) { next(error); }
});

router.post('/posts/:id/support', async (req, res, next) => {
  try {
    const post = await query(`select p.id,p.student_id,s.full_name,s.nickname,s.class_name,s.phone,s.share_contact
      from public.posts p join public.students s on s.id=p.student_id
      where p.id=$1 and p.status='published'`, [req.params.id]);
    if (!post.rowCount) return res.status(404).json({ error: 'Bài đăng không còn khả dụng.' });
    const target = post.rows[0];
    if (target.student_id === req.user.id) return res.status(400).json({ error: 'Đây là bài đăng của em.' });
    const me = await query('select class_name from public.students where id=$1', [req.user.id]);
    if (me.rows[0]?.class_name !== target.class_name) return res.status(403).json({ error: 'Chỉ học sinh cùng lớp mới có thể kết nối.' });
    await query(`insert into public.help_requests(post_id,requester_id) values($1,$2)
      on conflict(post_id,requester_id) do nothing`, [req.params.id, req.user.id]);
    broadcast('posts:changed', { roles: ['admin'] });
    res.json({
      ok: true,
      contactAvailable: Boolean(target.share_contact),
      contact: target.share_contact ? { name: target.nickname, phone: target.phone } : null,
      message: target.share_contact
        ? 'Em có thể chủ động liên hệ bạn qua thông tin đã được bạn cho phép chia sẻ.'
        : 'Bạn chưa bật chia sẻ số điện thoại. Hệ thống đã ghi nhận lời đề nghị hỗ trợ.'
    });
  } catch (error) { next(error); }
});

router.get('/notes', async (req, res, next) => {
  try {
    const result = await query(`select id,title,content,subject,due_date,color,is_done,completed_at,created_at
      from public.student_notes where student_id=$1 order by is_done asc, due_date asc nulls last, created_at desc`, [req.user.id]);
    res.json({ notes: result.rows });
  } catch (error) { next(error); }
});

router.post('/notes', async (req, res, next) => {
  try {
    const title = String(req.body?.title || '').trim();
    const content = String(req.body?.content || '').trim();
    const subject = String(req.body?.subject || '').trim().slice(0, 60);
    const dueDate = req.body?.dueDate || null;
    const color = ['cream','mint','lavender','peach','sky'].includes(req.body?.color) ? req.body.color : 'cream';
    if (title.length < 2 || title.length > 140) return res.status(400).json({ error: 'Tiêu đề cần từ 2 đến 140 ký tự.' });
    if (content.length > 1200) return res.status(400).json({ error: 'Nội dung tối đa 1.200 ký tự.' });
    const result = await query(`insert into public.student_notes(student_id,title,content,subject,due_date,color)
      values($1,$2,$3,$4,$5,$6) returning *`, [req.user.id, title, content, subject || null, dueDate, color]);
    broadcast('notes:changed', { studentId: req.user.id });
    res.status(201).json({ note: result.rows[0] });
  } catch (error) { next(error); }
});

router.patch('/notes/:id', async (req, res, next) => {
  try {
    const allowed = ['title','content','subject','dueDate','color','isDone'];
    if (!Object.keys(req.body || {}).some(k => allowed.includes(k))) return res.status(400).json({ error: 'Không có trường cần cập nhật.' });
    const current = await query('select * from public.student_notes where id=$1 and student_id=$2', [req.params.id, req.user.id]);
    if (!current.rowCount) return res.status(404).json({ error: 'Không tìm thấy thẻ mục tiêu.' });
    const old = current.rows[0];
    const title = req.body.title === undefined ? old.title : String(req.body.title).trim().slice(0, 140);
    const content = req.body.content === undefined ? old.content : String(req.body.content).trim().slice(0, 1200);
    const subject = req.body.subject === undefined ? old.subject : String(req.body.subject).trim().slice(0, 60);
    const dueDate = req.body.dueDate === undefined ? old.due_date : (req.body.dueDate || null);
    const color = req.body.color === undefined ? old.color : (['cream','mint','lavender','peach','sky'].includes(req.body.color) ? req.body.color : old.color);
    const isDone = req.body.isDone === undefined ? old.is_done : Boolean(req.body.isDone);
    const result = await query(`update public.student_notes set title=$1,content=$2,subject=$3,due_date=$4,color=$5,
      is_done=$6,completed_at=case when $6 then coalesce(completed_at,now()) else null end
      where id=$7 and student_id=$8 returning *`,
      [title,content,subject||null,dueDate,color,isDone,req.params.id,req.user.id]);
    broadcast('notes:changed', { studentId: req.user.id });
    res.json({ note: result.rows[0] });
  } catch (error) { next(error); }
});

router.delete('/notes/:id', async (req, res, next) => {
  try {
    await query('delete from public.student_notes where id=$1 and student_id=$2', [req.params.id, req.user.id]);
    broadcast('notes:changed', { studentId: req.user.id });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

module.exports = router;
