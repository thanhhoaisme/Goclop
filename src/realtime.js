const { WebSocketServer, WebSocket } = require('ws');
const { STUDENT_COOKIE, ADMIN_COOKIE, verifyToken } = require('./middleware/auth');

let wss = null;

function parseCookies(cookieHeader = '') {
  const result = {};
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const val = part.slice(index + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

function authenticateUpgrade(req) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') return { valid: false, notFound: true };

  const tokenParam = url.searchParams.get('token');
  const roleParam = url.searchParams.get('role');
  let session = verifyToken(tokenParam);

  if (!session) {
    const cookies = parseCookies(req.headers.cookie);
    const cookieName = roleParam === 'admin' ? ADMIN_COOKIE : STUDENT_COOKIE;
    session = verifyToken(cookies[cookieName]);
  }

  if (!session || !['student', 'admin'].includes(session.role)) {
    return { valid: false };
  }
  if (roleParam && session.role !== roleParam) {
    return { valid: false };
  }
  return { valid: true, user: { id: session.sub || 'admin', role: session.role } };
}

function initWebSocket(server) {
  wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const auth = authenticateUpgrade(req);
    if (auth.notFound) {
      socket.destroy();
      return;
    }
    if (!auth.valid) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.user = auth.user;
      ws.isAlive = true;
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', ws => {
    ws.on('pong', () => { ws.isAlive = true; });
    ws.send(JSON.stringify({ type: 'connected', role: ws.user.role }));
  });

  const interval = setInterval(() => {
    if (!wss) return;
    for (const client of wss.clients) {
      if (!client.isAlive) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 30_000);

  wss.on('close', () => clearInterval(interval));
  return wss;
}

function broadcast(event, { roles = ['student', 'admin'], studentId = null, data = {} } = {}) {
  if (!wss) return;
  const payload = JSON.stringify({ type: event, ...data });
  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN || !client.user) continue;
    if (studentId) {
      const matchesTarget = client.user.role === 'admin' || (client.user.role === 'student' && client.user.id === studentId);
      if (!matchesTarget) continue;
    } else if (!roles.includes(client.user.role)) {
      continue;
    }
    client.send(payload);
  }
}

module.exports = { initWebSocket, broadcast };
