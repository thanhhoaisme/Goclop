// K2 · Pin cảm xúc — luồng check-in mới:
//   1) POST /api/student/checkins/questions  { emotion }
//        -> chỉ sinh câu hỏi (Gemini hoặc bộ mẫu), CHƯA lưu gì vào DB.
//           Trả về questions + một "ticket" ký bằng JWT (chứa emotion + questions, hết hạn sau 30 phút)
//           để server biết câu hỏi nào đã được phát ra, học sinh không sửa được câu hỏi.
//   2) POST /api/student/checkins            { ticket, answers:[{questionId,value}] }
//        -> bắt buộc trả lời TẤT CẢ câu hỏi; lưu check-in + câu trả lời trong 1 transaction.
//   GVCN: DELETE /api/admin/checkins/:id     -> xóa 1 lượt check-in (câu trả lời xóa theo, ON DELETE CASCADE).
// server.js phải mount 2 router này TRƯỚC router chung /api/student và /api/admin.
const express = require('express');
const jwt = require('jsonwebtoken');
const { query, withTransaction } = require('../db');
const { requireStudent, requireAdmin } = require('../middleware/auth');
const { generateSupportQuestions } = require('../services/gemini');
const { broadcast } = require('../realtime');

const EMOTIONS = ['full', 'stable', 'low', 'overloaded', 'red'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TICKET_TTL = '30m';

const studentCheckinRouter = express.Router();
studentCheckinRouter.use(requireStudent);

studentCheckinRouter.post('/questions', async (req, res, next) => {
  try {
    const emotion = req.body?.emotion;
    if (!EMOTIONS.includes(emotion)) return res.status(400).json({ error: 'Mức pin cảm xúc không hợp lệ.' });
    const generated = await generateSupportQuestions(emotion);
    const questions = (generated.questions || []).slice(0, 3);
    if (!questions.length) return res.status(503).json({ error: 'Chưa tạo được câu hỏi. Em thử lại nhé.' });
    const ticket = jwt.sign({ sub: req.user.id, emotion, questions, kind: 'checkin' }, process.env.JWT_SECRET, { expiresIn: TICKET_TTL });
    res.json({ emotion, questions, ticket, questionSource: generated.source });
  } catch (error) { next(error); }
});

studentCheckinRouter.post('/', async (req, res, next) => {
  try {
    let payload;
    try { payload = jwt.verify(String(req.body?.ticket || ''), process.env.JWT_SECRET); } catch { payload = null; }
    if (!payload || payload.kind !== 'checkin' || payload.sub !== req.user.id) {
      return res.status(400).json({ error: 'Bộ câu hỏi đã hết hạn. Em chọn lại mức pin cảm xúc nhé.' });
    }
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    const cleaned = [];
    for (const question of payload.questions) {
      const answer = answers.find(a => a && a.questionId === question.id);
      const value = String(answer?.value ?? '').trim().slice(0, 1200);
      if (!value) return res.status(400).json({ error: 'Em hãy trả lời tất cả câu hỏi trước khi gửi nhé.' });
      if (question.type === 'choice' && Array.isArray(question.options) && !question.options.includes(value)) {
        return res.status(400).json({ error: 'Lựa chọn không hợp lệ.' });
      }
      cleaned.push({ question, value });
    }
    const checkin = await withTransaction(async db => {
      const inserted = await db.query(`insert into public.emotional_checkins(student_id,emotion,questions)
        values($1,$2,$3::jsonb) returning id,emotion,created_at`, [req.user.id, payload.emotion, JSON.stringify(payload.questions)]);
      const row = inserted.rows[0];
      for (const { question, value } of cleaned) {
        await db.query(`insert into public.checkin_answers(checkin_id,student_id,question_id,question_text,answer_text)
          values($1,$2,$3,$4,$5)`, [row.id, req.user.id, question.id, question.prompt, value]);
      }
      return row;
    });
    broadcast('support:changed', { roles: ['admin'] });
    res.status(201).json({ checkin, message: 'Cảm ơn em đã chia sẻ. Mỗi chia sẻ đều đáng được lắng nghe.' });
  } catch (error) { next(error); }
});

const adminCheckinRouter = express.Router();
adminCheckinRouter.use(requireAdmin);
adminCheckinRouter.delete('/:id', async (req, res, next) => {
  try {
    if (!UUID_RE.test(String(req.params.id))) return res.status(404).json({ error: 'Không tìm thấy lượt check-in.' });
    const result = await query('delete from public.emotional_checkins where id=$1 returning id', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Không tìm thấy lượt check-in.' });
    broadcast('support:changed', { roles: ['admin'] });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

module.exports = { studentCheckinRouter, adminCheckinRouter };
