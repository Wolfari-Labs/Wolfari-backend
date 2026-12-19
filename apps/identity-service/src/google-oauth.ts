import { OAuth2Client } from 'google-auth-library';
import { googleOAuthSettings } from '@wolfari/common';
import { IdentityError } from './identity-error';

export const GOOGLE_OAUTH = Symbol('GOOGLE_OAUTH');

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface GoogleOAuth {
  exchange(code: string, codeVerifier: string, redirectUri: string): Promise<GoogleIdentity>;
}

type Values = Record<string, unknown>;
type GoogleOAuthInput = { code?: unknown; code_verifier?: unknown; redirect_uri?: unknown };
type ValidGoogleOAuthInput = { code: string; code_verifier: string; redirect_uri: string };

export function validateGoogleOAuthInput(
  input: GoogleOAuthInput,
  allowedRedirectUris: readonly string[],
): asserts input is ValidGoogleOAuthInput {
  if (typeof input.code !== 'string' || input.code.length < 1 || input.code.length > 2048 ||
      typeof input.code_verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.code_verifier) ||
      typeof input.redirect_uri !== 'string' || !allowedRedirectUris.includes(input.redirect_uri)) {
    throw new IdentityError('VALIDATION_FAILED', 400);
  }
}

function upstreamError(error: unknown, certificates = false): IdentityError {
  const upstream = error as { response?: { status?: unknown }; code?: unknown; name?: unknown } | null;
  const status = upstream?.response?.status;
  const unavailable = certificates && typeof status === 'number' ||
    typeof status === 'number' && status !== 400 && status !== 401 ||
    ['AbortError', 'TimeoutError', 'GaxiosError', 'FetchError'].includes(String(upstream?.name)) && status === undefined ||
    ['AbortError', 'TimeoutError'].includes(String(upstream?.code)) ||
    typeof upstream?.code === 'string' && /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_[A-Z_]+|ABORT_ERR|ERR_NETWORK|ERR_CANCELED)$/.test(upstream.code);
  // Never retain the upstream error: it can contain authorization codes, tokens, and the client secret.
  return unavailable ? new IdentityError('SERVICE_UNAVAILABLE', 503) : new IdentityError('UNAUTHENTICATED', 401);
}

export function createGoogleOAuth(values: Values): GoogleOAuth | null {
  const settings = googleOAuthSettings(values);
  if (!settings) return null;
  const { clientId, clientSecret, redirectUris: allowed, tokenUrl, certsUrl } = settings;
  const client = new OAuth2Client({
    clientId,
    clientSecret,
    // Google's default debug response interceptor can include the provider ID token.
    useAuthRequestParameters: false,
    issuers: ['accounts.google.com', 'https://accounts.google.com'],
    endpoints: {
      ...(tokenUrl ? { oauth2TokenUrl: tokenUrl } : {}),
      ...(certsUrl ? { oauth2FederatedSignonPemCertsUrl: certsUrl } : {}),
    },
    transporterOptions: { timeout: 5000, retry: false },
  });
  // The library supplies retry defaults on token/certificate requests. Bound each actual request.
  client.transporter.interceptors.request.add({ resolved: async (options) => ({
    ...options, timeout: 5000, retry: false, retryConfig: { retry: 0, noResponseRetries: 0 },
  }) });

  return {
    async exchange(code, codeVerifier, redirectUri) {
      validateGoogleOAuthInput({ code, code_verifier: codeVerifier, redirect_uri: redirectUri }, allowed);
      let idToken: string;
      try {
        const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri });
        if (typeof tokens.id_token !== 'string' || !tokens.id_token) throw new IdentityError('UNAUTHENTICATED', 401);
        idToken = tokens.id_token;
      } catch (error) { throw upstreamError(error); }
      try {
        const ticket = await client.verifyIdToken({ idToken, audience: clientId });
        const payload = ticket.getPayload();
        if (!payload || !['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss) ||
            payload.aud !== clientId || !Number.isFinite(payload.exp) || payload.exp <= Date.now() / 1000 ||
            typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255 ||
            typeof payload.email !== 'string') throw new IdentityError('UNAUTHENTICATED', 401);
        const email = payload.email.trim().toLowerCase();
        if (email.length > 255 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) throw new IdentityError('UNAUTHENTICATED', 401);
        return { sub: payload.sub, email, emailVerified: payload.email_verified === true,
          ...(typeof payload.name === 'string' ? { name: payload.name } : {}) };
      } catch (error) { throw upstreamError(error, true); }
    },
  };
}
