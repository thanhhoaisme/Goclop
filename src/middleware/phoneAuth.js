// Đăng ký / đăng nhập bằng SỐ ĐIỆN THOẠI (bỏ ô email trên giao diện).
// Lớp "cầu nối" đặt TRƯỚC router /api/auth để không phải sửa auth.js hay schema.sql:
//   - register: kiểm tra lớp (dạng 9/8) và số điện thoại, chặn trùng số, rồi tự tạo email nội bộ
//               "<số điện thoại>@goclop.local" để cột email trong database vẫn có giá trị hợp lệ.
//   - login   : tìm email nội bộ theo số điện thoại (kể cả tài khoản cũ đã có email thật) rồi chuyển tiếp.
// Học sinh không bao giờ nhìn thấy email nội bộ này.
const { query } = require('../db');

const INTERNAL_DOMAIN = 'goclop.local';
const CLASS_RE = /^[1-9]\d?\/[1-9]\d?$/;           // 9/8, 9/10 ... (không nhận "9.8", "chín tám", "9A1")
const PHONE_CHARS_RE = /^[\d\s.\-+()]+$/;
const LOGIN_FAIL = 'Số điện thoại hoặc mật khẩu chưa chính xác.';
const digitsOf = value => String(value ?? '').replace(/\D/g, '');
const findByPhone = phone => query(
  `select email from public.students where regexp_replace(phone, '\\D', '', 'g') = $1`, [phone]);

function fail(res, status, error) { return res.status(status).json({ error }); }

async function handleRegister(req, res, next) {
  const body = req.body || {};
  const className = String(body.className ?? '').trim();
  const rawPhone = String(body.phone ?? '').trim();
  const phone = digitsOf(rawPhone);
  if (!CLASS_RE.test(className)) {
    return fail(res, 400, 'Lớp chưa đúng. Hãy ghi dạng số/số, ví dụ 9/8 (không ghi chữ như “chín tám” hay dấu chấm như 9.8).');
  }
  if (!PHONE_CHARS_RE.test(rawPhone) || phone.length < 9 || phone.length > 11) {
    return fail(res, 400, 'Số điện thoại chưa đúng. Hãy nhập 9 – 11 chữ số, ví dụ 0912345678.');
  }
  if ((await findByPhone(phone)).rowCount) {
    return fail(res, 409, 'Số điện thoại này đã được đăng ký. Em hãy đăng nhập, hoặc nhờ GVCN hỗ trợ.');
  }
  req.body.className = className;
  req.body.phone = phone;
  req.body.email = `${phone}@${INTERNAL_DOMAIN}`;
  next();
}

async function handleLogin(req, res, next) {
  const phone = digitsOf(req.body?.phone);
  if (phone.length < 9 || phone.length > 11) return fail(res, 401, LOGIN_FAIL);
  const found = await findByPhone(phone);
  if (!found.rowCount) return fail(res, 401, LOGIN_FAIL);
  if (found.rowCount > 1) return fail(res, 409, 'Số điện thoại này đang gắn với nhiều tài khoản. Em hãy nhờ GVCN hỗ trợ.');
  req.body.email = found.rows[0].email;
  // Mọi lỗi 401 của auth.js (vốn nhắc tới "email") được thay bằng một câu thống nhất.
  const json = res.json.bind(res);
  res.json = payload => {
    if (res.statusCode === 401 && payload && payload.error) payload = { ...payload, error: LOGIN_FAIL };
    return json(payload);
  };
  next();
}

function phoneAuth(req, res, next) {
  if (req.method !== 'POST') return next();
  const handler = req.path === '/register' ? handleRegister : req.path === '/login' ? handleLogin : null;
  if (!handler) return next();
  handler(req, res, next).catch(next);
}

module.exports = phoneAuth;
