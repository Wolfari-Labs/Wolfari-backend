import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export const GOOGLE_LIVE_REDIRECT_URI = 'http://127.0.0.1:53682/auth/google/callback';
const origin = new URL(GOOGLE_LIVE_REDIRECT_URI).origin;
const host = new URL(origin).host;
const page = text => `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Kiểm tra Google Sign-In</title><body><p>${text}</p></body></html>`;

/** Explicit manual check only: the browser contacts Google after the user clicks. */
export async function runGoogleOAuthLive({ clientId, exchange, onReady, timeoutMs = 300000 }) {
  if (typeof clientId !== 'string' || !clientId.trim() || typeof exchange !== 'function' ||
      typeof onReady !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 600000)
    throw new Error('GOOGLE_LIVE_CONFIGURATION_INVALID');
  let state = randomBytes(32).toString('base64url');
  let verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let started = false;
  let consumed = false;
  let completed = false;
  let outcome;
  let finishTimer;
  let resolveCompletion;
  let rejectCompletion;
  const completion = new Promise((resolve, reject) => { resolveCompletion = resolve; rejectCompletion = reject; });
  // A callback can finish while an asynchronous readiness hook is returning.
  completion.catch(() => {});
  const finish = error => {
    if (completed) return;
    completed = true;
    if (error) rejectCompletion(error);
    else resolveCompletion();
  };
  const send = (response, status, html) => {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  };
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.headers.host !== host) { send(response, 400, page('Yêu cầu không hợp lệ.')); return; }
    if (request.method !== 'GET') { send(response, 405, page('Yêu cầu không hợp lệ.')); return; }
    try {
      const url = new URL(request.url, origin);
      if (url.pathname === '/start' && !url.search) {
        send(response, 200, page('Đăng nhập bằng Google để kiểm tra stack local tách biệt. Dữ liệu kiểm thử sẽ được dọn khi hoàn tất. <a href="/authorize">Tiếp tục với Google</a>'));
        return;
      }
      if (url.pathname === '/authorize' && !url.search && !started) {
        started = true;
        const authorize = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        authorize.search = new URLSearchParams({
          client_id: clientId, redirect_uri: GOOGLE_LIVE_REDIRECT_URI, response_type: 'code',
          scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256',
          access_type: 'online', prompt: 'select_account',
        }).toString();
        response.writeHead(302, { location: authorize.href });
        response.end();
        return;
      }
      if (url.pathname === '/result' && outcome !== undefined) {
        send(response, outcome ? 400 : 200, page(outcome ? 'Không thể xác minh. Xem kết quả trong terminal.' : 'Google Sign-In đã được xác minh trên stack kiểm thử. Bạn có thể đóng tab này.'));
        finish(outcome);
        return;
      }
      if (url.pathname !== '/auth/google/callback') { send(response, 404, page('Không tìm thấy trang.')); return; }
      const returnedState = url.searchParams.get('state');
      if (!started || consumed || url.searchParams.getAll('state').length !== 1 ||
          typeof returnedState !== 'string' || returnedState.length !== state.length ||
          !timingSafeEqual(Buffer.from(returnedState), Buffer.from(state))) {
        send(response, 400, page('Phiên xác minh không hợp lệ.'));
        return;
      }
      consumed = true;
      const code = url.searchParams.get('code');
      if (url.searchParams.has('error') || url.searchParams.getAll('code').length !== 1 || !code || code.length > 2048) {
        outcome = new Error('GOOGLE_LIVE_AUTHORIZATION_FAILED');
      } else {
        try {
          await exchange({ code, code_verifier: verifier, redirect_uri: GOOGLE_LIVE_REDIRECT_URI });
          outcome = null;
        } catch {
          outcome = new Error('GOOGLE_LIVE_VERIFICATION_FAILED');
        }
      }
      state = '';
      verifier = '';
      // Remove the authorization response from the address bar before showing a result.
      response.writeHead(303, { location: '/result' });
      response.end();
      finishTimer = setTimeout(() => finish(outcome), 1000);
    } catch {
      send(response, 400, page('Yêu cầu không hợp lệ.'));
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', () => reject(new Error('GOOGLE_LIVE_PORT_UNAVAILABLE')));
      server.listen(53682, '127.0.0.1', resolve);
    });
    const timer = setTimeout(() => finish(new Error('GOOGLE_LIVE_TIMEOUT')), timeoutMs);
    const interrupted = () => finish(new Error('GOOGLE_LIVE_INTERRUPTED'));
    process.once('SIGINT', interrupted);
    process.once('SIGTERM', interrupted);
    try {
      await onReady(`${origin}/start`);
      await completion;
    } finally {
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupted);
      process.removeListener('SIGTERM', interrupted);
    }
  } finally {
    clearTimeout(finishTimer);
    state = '';
    verifier = '';
    server.closeIdleConnections();
    server.closeAllConnections();
    await new Promise(resolve => server.close(() => resolve()));
  }
}
