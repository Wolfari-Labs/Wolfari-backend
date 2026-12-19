export interface GoogleFixtureIdentity {
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
}

export interface GoogleFixture {
  env: Record<string, string>;
  requests: { accepted: boolean; code: string | null }[];
  sensitive: string[];
  issue(identity: GoogleFixtureIdentity, options?: { claims?: Record<string, unknown>; status?: number }): {
    code: string;
    code_verifier: string;
    redirect_uri: string;
  };
  close(): Promise<void>;
}

export function startGoogleOAuthFixture(options: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  browserKey?: string;
}): Promise<GoogleFixture>;
