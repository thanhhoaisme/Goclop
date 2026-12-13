// src/routes/account.js
// - PATCH /api/account/profile          : học sinh tự sửa hồ sơ của chính mình (cần đăng nhập)
// - POST  /api/account/forgot-password  : quên mật khẩu (công khai, xác minh bằng thông tin hồ sơ)
// Mount 1 dòng trong file server:  app.use('/api/account', require('./routes/account'));
const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { requireStudent } = require('../middleware/auth');
const { broadcast } = require('../realtime');

const router = express.Router();

const PHONE_CHARS_RE = /^[\d\s.\-+()]+$/;
const CLASS_RE = /^[1-9]\d?\/[1-9]\d?$/;
const digitsOf = value => String(value || '').replace(/\D/g, '');
// So sánh phone theo chữ số, kể cả khi DB lưu có dấu cách/chấm.
const PHONE_DIGITS_SQL = "regexp_replace(phone, '\\D', '', 'g')";
const normText = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
const phoneOk = raw => PHONE_CHARS_RE.test(raw) && digitsOf(raw).length >= 9 && digitsOf(raw).length <= 11;

// Không dùng 401 cho lỗi nghiệp vụ: api() ở student.js sẽ coi 401 là hết phiên và đăng xuất.
const bad = (res, message, status = 400) => res.status(status).json({ error: message });

function publicStudent(s) {
  return {
    id: s.id, full_name: s.full_name, class_name: s.class_name, phone: s.phone,
    nickname: s.nickname, share_contact: s.share_contact, role: 'student', created_at: s.created_at
  };
}

// ---------- Sửa hồ sơ ----------
router.patch('/profile', requireStudent, async (req, res, next) => {
  try {
    const body = req.body || {};
    const found = await query(
      `select id, full_name, class_name, phone, nickname, share_contact, password_hash, created_at
         from public.students where id=$1`, [req.user.id]
    );
    const current = found.rows[0];
    if (!current) return bad(res, 'Không tìm thấy tài khoản.', 404);

    const out = { fullName: current.full_name, nickname: current.nickname, phone: current.phone, shareContact: current.share_contact };

    if (body.fullName !== undefined) {
      const v = String(body.fullName).trim();
      if (v.length < 3 || v.length > 120) return bad(res, 'Họ và tên cần từ 3 đến 120 ký tự.');
      out.fullName = v;
    }
    if (body.nickname !== undefined) {
      const v = String(body.nickname).trim();
      if (v.length < 2 || v.length > 60) return bad(res, 'Biệt danh cần từ 2 đến 60 ký tự.');
      out.nickname = v;
    }
    if (body.shareContact !== undefined) out.shareContact = Boolean(body.shareContact);

    if (body.phone !== undefined) {
      const raw = String(body.phone).trim();
      if (!phoneOk(raw)) return bad(res, 'Số điện thoại chưa đúng. Hãy nhập 9 – 11 chữ số, ví dụ 0912345678.');
      const digits = digitsOf(raw);
      if (digits !== digitsOf(current.phone)) {
        const password = String(body.currentPassword || '');
        if (!password) return bad(res, 'Em cần nhập mật khẩu hiện tại để đổi số điện thoại đăng nhập.');
        if (!(await bcrypt.compare(password, current.password_hash))) return bad(res, 'Mật khẩu hiện tại chưa chính xác.');
        const dup = await query(`select 1 from public.students where ${PHONE_DIGITS_SQL}=$1 and id<>$2 limit 1`, [digits, current.id]);
        if (dup.rows.length) return bad(res, 'Số điện thoại này đã được đăng ký cho tài khoản khác.', 409);
        out.phone = digits;
      }
    }

    const result = await query(
      `update public.students set full_name=$1, nickname=$2, phone=$3, share_contact=$4
        where id=$5
        returning id, full_name, class_name, phone, nickname, share_contact, created_at`,
      [out.fullName, out.nickname, out.phone, out.shareContact, current.id]
    );
    broadcast('students:changed', { roles: ['admin'] });
    res.json({ student: publicStudent(result.rows[0]), message: 'Đã cập nhật hồ sơ của em.' });
  } catch (error) {
    if (error.code === '23505') return bad(res, 'Số điện thoại này đã được đăng ký cho tài khoản khác.', 409);
    console.error('[account/profile]', error);
    next(error);
  }
});

// ---------- Quên mật khẩu ----------
// Xác minh bằng 4 thông tin đã đăng ký: SĐT + họ tên + lớp + biệt danh. Tối đa 5 lần sai / 15 phút cho mỗi SĐT.
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const fails = new Map(); // phone -> { count, resetAt }
function isLocked(key) {
  const e = fails.get(key);
  if (!e) return false;
  if (Date.now() > e.resetAt) { fails.delete(key); return false; }
  return e.count >= MAX_FAILS;
}
function recordFail(key) {
  const e = fails.get(key);
  if (!e || Date.now() > e.resetAt) fails.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS });
  else e.count += 1;
}

router.post('/forgot-password', async (req, res, next) => {
  try {
    const b = req.body || {};
    const rawPhone = String(b.phone || '').trim();
    const fullName = String(b.fullName || '');
    const className = String(b.className || '').trim();
    const nickname = String(b.nickname || '');
    const newPassword = String(b.newPassword || '');

    if (!phoneOk(rawPhone)) return bad(res, 'Số điện thoại chưa đúng. Hãy nhập 9 – 11 chữ số, ví dụ 0912345678.');
    if (!fullName.trim() || !nickname.trim()) return bad(res, 'Em hãy nhập đủ họ tên và biệt danh đã đăng ký.');
    if (!CLASS_RE.test(className)) return bad(res, 'Lớp chưa đúng. Hãy ghi dạng số/số, ví dụ 9/8.');
    if (newPassword.length < 8 || newPassword.length > 72) return bad(res, 'Mật khẩu mới cần từ 8 đến 72 ký tự.');

    const phone = digitsOf(rawPhone);
    if (isLocked(phone)) return bad(res, 'Em đã thử sai nhiều lần. Hãy đợi khoảng 15 phút rồi thử lại, hoặc nhờ GVCN hỗ trợ.', 429);

    const found = await query(
      `select id, full_name, class_name, nickname from public.students where ${PHONE_DIGITS_SQL}=$1 limit 1`, [phone]
    );
    const s = found.rows[0];
    const match = s && normText(s.full_name) === normText(fullName)
      && String(s.class_name).trim() === className
      && normText(s.nickname) === normText(nickname);
    if (!match) {
      recordFail(phone);
      return bad(res, 'Thông tin chưa khớp với hồ sơ đã đăng ký. Em kiểm tra lại hoặc nhờ GVCN hỗ trợ nhé.');
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await query('update public.students set password_hash=$1 where id=$2', [hash, s.id]);
    fails.delete(phone);
    res.json({ ok: true, message: 'Đã đặt lại mật khẩu. Em đăng nhập bằng mật khẩu mới nhé.' });
  } catch (error) {
    console.error('[account/forgot-password]', error);
    next(error);
  }
});

module.exports = router;
