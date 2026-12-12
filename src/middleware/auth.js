const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const STUDENT_COOKIE = 'hc4k_student_session';
const ADMIN_COOKIE = 'hc4k_admin_session';
const LEGACY_COOKIE = 'hc4k_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function cookieNameForRole(role) {
  return role === 'admin' ? ADMIN_COOKIE : STUDENT_COOKIE;
}

function createToken(payload) {
  return jwt.sign(
    { ...payload, jti: crypto.randomUUID() },
    process.env.JWT_SECRET,
    { expiresIn: '7d', issuer: 'happy-class-4k' }
  );
}

function verifyToken(token) {
  if (!token || !process.env.JWT_SECRET) return null;
  try {
    return jwt.verify(token, process.env.JWT_SECRET, { issuer: 'happy-class-4k' });
  } catch {
    return null;
  }
}

function cookieOptions(req) {
  const isHttps = Boolean(req?.secure || req?.headers?.['x-forwarded-proto'] === 'https');
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS
  };
}

function setSessionCookie(req, res, token, role) {
  res.cookie(cookieNameForRole(role), token, cookieOptions(req));
}

function clearSessionCookie(req, res, role) {
  const opts = { httpOnly: true, sameSite: 'lax', path: '/' };
  res.clearCookie(cookieNameForRole(role), opts);
  res.clearCookie(LEGACY_COOKIE, opts);
}

function extractBearer(req) {
  const header = req.headers?.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function readRoleSession(req, expectedRole) {
  const bearer = verifyToken(extractBearer(req));
  if (bearer) {
    if (bearer.role === expectedRole) return bearer;
    return { mismatch: true, actualRole: bearer.role };
  }
  const cookieToken = req.cookies?.[cookieNameForRole(expectedRole)];
  const cookieSession = verifyToken(cookieToken);
  if (cookieSession && cookieSession.role === expectedRole) return cookieSession;
  return null;
}

function requireRole(role) {
  const message = role === 'admin'
    ? 'Vui lòng đăng nhập tài khoản GVCN.'
    : 'Vui lòng đăng nhập tài khoản học sinh.';

  return (req, res, next) => {
    const session = readRoleSession(req, role);
    if (session?.mismatch) {
      return res.status(403).json({ error: 'Tài khoản hiện tại không có quyền truy cập chức năng này.' });
    }
    if (!session || (role === 'student' && !session.sub)) {
      return res.status(401).json({ error: message });
    }
    req.user = { id: session.sub || 'admin', role: session.role };
    next();
  };
}

const requireStudent = requireRole('student');
const requireAdmin = requireRole('admin');

module.exports = {
  STUDENT_COOKIE,
  ADMIN_COOKIE,
  createToken,
  verifyToken,
  setSessionCookie,
  clearSessionCookie,
  readRoleSession,
  requireRole,
  requireStudent,
  requireAdmin
};
