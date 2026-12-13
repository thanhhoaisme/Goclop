require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const { query, pool } = require('./src/db');
const { createToken, setSessionCookie, clearSessionCookie, readRoleSession } = require('./src/middleware/auth');
const phoneAuth = require('./src/middleware/phoneAuth');
const { initWebSocket } = require('./src/realtime');
const authRoutes = require('./src/routes/auth');
const studentRoutes = require('./src/routes/student');
const studyGroupRoutes = require('./src/routes/studyGroups');
const { studentChatRouter, adminChatRouter } = require('./src/routes/chat');
const { studentCheckinRouter, adminCheckinRouter } = require('./src/routes/checkins');
const adminRoutes = require('./src/routes/admin');
const accountRoutes = require('./src/routes/account');


const app = express();
const PORT = Number(process.env.PORT || 3000);

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.warn('[CONFIG] Set JWT_SECRET to a random value of at least 32 characters before use.');
}
if (!process.env.ADMIN_PASSWORD) {
  console.warn('[CONFIG] ADMIN_PASSWORD is not set. Teacher login will remain disabled.');
}

app.disable('x-powered-by');
app.set('trust proxy', process.env.NODE_ENV === 'production' ? 1 : false);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'", 'ws:', 'wss:'],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(cookieParser());

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Em đã thử nhiều lần. Vui lòng nghỉ một chút rồi thử lại.' }
});

app.get('/api/health', async (_req, res) => {
  try {
    await query('select 1');
    res.json({ ok: true, database: 'connected', app: 'goc-lop' });
  } catch (error) {
    res.status(503).json({ ok: false, database: 'disconnected', message: error.message });
  }
});

// phoneAuth: đăng ký/đăng nhập bằng số điện thoại (không dùng email).
app.use('/api/auth', authLimiter, phoneAuth, authRoutes);

app.post('/api/admin/login', authLimiter, (req, res) => {
  const username = String(req.body?.username || '');
  const password = String(req.body?.password || '');
  const expectedUser = process.env.ADMIN_USERNAME || '';
  const expectedPass = process.env.ADMIN_PASSWORD || '';
  if (!expectedUser || !expectedPass || !process.env.JWT_SECRET) {
    return res.status(503).json({ error: 'Tài khoản GVCN chưa được cấu hình trong .env.' });
  }
  const safeEqual = (a, b) => {
    const aa = Buffer.from(a);
    const bb = Buffer.from(b);
    return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
  };
  if (!safeEqual(username, expectedUser) || !safeEqual(password, expectedPass)) {
    return res.status(401).json({ error: 'Tên đăng nhập hoặc mật khẩu chưa chính xác.' });
  }
  const token = createToken({ role: 'admin' });
  setSessionCookie(req, res, token, 'admin');
  res.json({ ok: true, token, role: 'admin' });
});

app.post('/api/admin/logout', (req, res) => {
  clearSessionCookie(req, res, 'admin');
  res.json({ ok: true });
});

app.get('/api/admin/session', (req, res) => {
  const session = readRoleSession(req, 'admin');
  if (!session || session.mismatch || session.role !== 'admin') {
    return res.json({ authenticated: false });
  }
  const token = createToken({ role: 'admin' });
  setSessionCookie(req, res, token, 'admin');
  res.json({ authenticated: true, token, role: 'admin' });
});

// Các route cụ thể phải đặt TRƯỚC router chung /api/student và /api/admin.
app.use('/api/student/study-groups', studyGroupRoutes);
app.use('/api/student/chat', studentChatRouter);
app.use('/api/admin/chat', adminChatRouter);
app.use('/api/student/checkins', studentCheckinRouter);
app.use('/api/admin/checkins', adminCheckinRouter);
app.use('/api/student', studentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/account', accountRoutes);
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0
}));

app.use((err, _req, res, _next) => {
  console.error('[API error]', err.message);
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Ảnh quá lớn. Em hãy chọn ảnh nhỏ hơn 1,2 MB.' });
  if (err.message?.startsWith('Chỉ nhận ảnh')) return res.status(400).json({ error: err.message });
  if (err.code === '23503') return res.status(400).json({ error: 'Dữ liệu liên quan không còn tồn tại.' });
  if (err.code === '22007' || err.code === '22008') return res.status(400).json({ error: 'Ngày tháng chưa đúng định dạng.' });
  if (err.code === '22P02') return res.status(400).json({ error: 'Mã dữ liệu không hợp lệ.' });
  res.status(500).json({ error: 'Có lỗi xảy ra. Em thử lại sau nhé.' });
});

const server = app.listen(PORT, () => {
  console.log(`\n🌱 Góc lớp is running at http://localhost:${PORT}`);
  console.log(`👩‍🏫 Teacher dashboard: http://localhost:${PORT}/admin.html`);
  console.log(`🔎 Health check: http://localhost:${PORT}/api/health\n`);
});
initWebSocket(server);

async function shutdown() {
  console.log('\nShutting down Góc lớp...');
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
