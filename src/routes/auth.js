const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { createToken, setSessionCookie, clearSessionCookie, readRoleSession } = require('../middleware/auth');
const { broadcast } = require('../realtime');
const router = express.Router();

router.post('/register', async (req, res, next) => {
  try {
    const { fullName, className, email, phone, nickname, password, shareContact } = req.body || {};
    const clean = {
      fullName: String(fullName || '').trim(),
      className: String(className || '').trim(),
      email: String(email || '').trim().toLowerCase(),
      phone: String(phone || '').trim(),
      nickname: String(nickname || '').trim(),
      password: String(password || '')
    };
    if (clean.fullName.length < 3 || clean.fullName.length > 120) return res.status(400).json({ error: 'Họ và tên cần từ 3 đến 120 ký tự.' });
    if (clean.className.length < 1 || clean.className.length > 30) return res.status(400).json({ error: 'Vui lòng nhập lớp.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.email)) return res.status(400).json({ error: 'Email chưa đúng định dạng.' });
    if (clean.phone.length < 8 || clean.phone.length > 30) return res.status(400).json({ error: 'Số điện thoại chưa hợp lệ.' });
    if (clean.nickname.length < 2 || clean.nickname.length > 60) return res.status(400).json({ error: 'Biệt danh cần từ 2 đến 60 ký tự.' });
    if (clean.password.length < 8 || clean.password.length > 72) return res.status(400).json({ error: 'Mật khẩu cần ít nhất 8 ký tự.' });

    const passwordHash = await bcrypt.hash(clean.password, 12);
    const result = await query(
      `insert into public.students(full_name,class_name,email,phone,nickname,password_hash,share_contact)
       values($1,$2,$3,$4,$5,$6,$7)
       returning id,full_name,class_name,email,phone,nickname,share_contact,created_at`,
      [clean.fullName, clean.className, clean.email, clean.phone, clean.nickname, passwordHash, Boolean(shareContact)]
    );
    const student = publicStudent(result.rows[0]);
    const token = createToken({ sub: student.id, role: 'student' });
    setSessionCookie(req, res, token, 'student');
    broadcast('students:changed', { roles: ['admin'] });
    res.status(201).json({ student, token, role: 'student' });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Email này đã được đăng ký. Em hãy đăng nhập nhé.' });
    next(error);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Nhập email và mật khẩu để đăng nhập.' });
    const result = await query('select * from public.students where email=$1', [email]);
    const student = result.rows[0];
    const valid = student && await bcrypt.compare(password, student.password_hash);
    if (!valid) return res.status(401).json({ error: 'Email hoặc mật khẩu chưa chính xác.' });
    const token = createToken({ sub: student.id, role: 'student' });
    setSessionCookie(req, res, token, 'student');
    res.json({ student: publicStudent(student), token, role: 'student' });
  } catch (error) { next(error); }
});

router.get('/me', async (req, res, next) => {
  try {
    const session = readRoleSession(req, 'student');
    if (!session || session.mismatch || !session.sub) {
      return res.json({ student: null });
    }
    const result = await query(
      `select id,full_name,class_name,email,phone,nickname,share_contact,created_at
       from public.students where id=$1`, [session.sub]
    );
    const student = result.rows[0];
    if (!student) return res.json({ student: null });
    const token = createToken({ sub: student.id, role: 'student' });
    setSessionCookie(req, res, token, 'student');
    res.json({ student: publicStudent(student), token, role: 'student' });
  } catch (error) { next(error); }
});

router.post('/logout', (req, res) => {
  clearSessionCookie(req, res, 'student');
  res.json({ ok: true });
});

function publicStudent(s) {
  return {
    id: s.id,
    full_name: s.full_name,
    class_name: s.class_name,
    email: s.email,
    phone: s.phone,
    nickname: s.nickname,
    share_contact: s.share_contact,
    role: 'student',
    created_at: s.created_at
  };
}

module.exports = router;
