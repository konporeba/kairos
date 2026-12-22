// S-18: the OAuth consent screen's states and answers.
import { answerConsent, consentStateOf, isSafeRedirect, loadConsent, redirectHost } from '@/lib/oauth-consent';

const mockOauth = {
  getAuthorizationDetails: jest.fn(),
  approveAuthorization: jest.fn(),
  denyAuthorization: jest.fn(),
};
jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      // Looked up on each call: the factory runs before mockOauth is assigned.
      get oauth() {
        return mockOauth;
      },
    },
  },
}));

const details = {
  authorization_id: 'auth-1',
  redirect_uri: 'http://localhost:9999/callback',
  client: { id: 'c1', name: ' Claude Code ', uri: 'https://claude.ai', logo_uri: '' },
  user: { id: 'u1', email: 'owner@kairos.local' },
};

describe('consentStateOf', () => {
  it('asks the owner, with the tool name trimmed', () => {
    expect(consentStateOf({ data: details, error: null })).toEqual({
      kind: 'ask',
      request: {
        authorizationId: 'auth-1',
        clientName: 'Claude Code',
        clientUri: 'https://claude.ai',
        redirectHost: 'localhost',
        email: 'owner@kairos.local',
      },
    });
  });

  it('names a tool that gave no name "An AI tool"', () => {
    const state = consentStateOf({ data: { ...details, client: { ...details.client, name: '  ', uri: '' } }, error: null });
    expect(state).toMatchObject({ kind: 'ask', request: { clientName: 'An AI tool', clientUri: null } });
  });

  it('goes straight back to a tool allowed before', () => {
    expect(consentStateOf({ data: { redirect_url: 'http://x/cb?code=1' }, error: null })).toEqual({ kind: 'redirect', url: 'http://x/cb?code=1' });
  });

  it('explains an expired or used request, and other failures separately', () => {
    expect(consentStateOf({ data: null, error: { status: 404, message: 'authorization not found' } })).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('expired'),
    });
    expect(consentStateOf({ data: null, error: { status: 500, message: 'boom' } })).toMatchObject({
      kind: 'error',
      message: expect.stringContaining("Couldn't load"),
    });
  });
});

describe('loadConsent / answerConsent', () => {
  beforeEach(() => jest.resetAllMocks());

  it('without an authorization id, never calls the server', async () => {
    await expect(loadConsent('')).resolves.toMatchObject({ kind: 'error' });
    expect(mockOauth.getAuthorizationDetails).not.toHaveBeenCalled();
  });

  it('a network failure is an error state, not a crash', async () => {
    mockOauth.getAuthorizationDetails.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(loadConsent('auth-1')).resolves.toMatchObject({ kind: 'error' });
  });

  it('Allow and Deny return where to send the browser, without redirecting themselves', async () => {
    mockOauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: 'http://x/cb?code=1' }, error: null });
    mockOauth.denyAuthorization.mockResolvedValue({ data: { redirect_url: 'http://x/cb?error=access_denied' }, error: null });
    await expect(answerConsent('auth-1', true)).resolves.toEqual({ url: 'http://x/cb?code=1' });
    await expect(answerConsent('auth-1', false)).resolves.toEqual({ url: 'http://x/cb?error=access_denied' });
    expect(mockOauth.approveAuthorization).toHaveBeenCalledWith('auth-1', { skipBrowserRedirect: true });
    expect(mockOauth.denyAuthorization).toHaveBeenCalledWith('auth-1', { skipBrowserRedirect: true });
  });

  it('a refused answer is a message to show', async () => {
    mockOauth.approveAuthorization.mockResolvedValue({ data: null, error: { status: 404, message: 'not found' } });
    await expect(answerConsent('auth-1', true)).resolves.toMatchObject({ message: expect.stringContaining('expired') });
  });
});

describe('where access is sent', () => {
  it('follows only https, local http and app addresses', () => {
    expect(isSafeRedirect('https://claude.ai/api/mcp/auth_callback?code=x')).toBe(true);
    expect(isSafeRedirect('http://localhost:33418/callback?code=x')).toBe(true);
    expect(isSafeRedirect('http://127.0.0.1:9999/cb')).toBe(true);
    expect(isSafeRedirect('cursor://anysphere.cursor-mcp/oauth/callback?code=x')).toBe(true);
    expect(isSafeRedirect('http://evil.example/cb')).toBe(false);
    expect(isSafeRedirect('http://localhost.evil.example/cb')).toBe(false);
    expect(isSafeRedirect('javascript:alert(document.cookie)')).toBe(false);
    expect(isSafeRedirect(' JavaScript:alert(1)')).toBe(false);
    expect(isSafeRedirect('data:text/html,<script>1</script>')).toBe(false);
    expect(isSafeRedirect('vbscript:x')).toBe(false);
    expect(isSafeRedirect('file:///etc/passwd')).toBe(false);
    expect(isSafeRedirect('/relative/path')).toBe(false);
  });

  it('names the real host, not user info placed before it', () => {
    expect(redirectHost('https://claude.ai@evil.example:8443/cb')).toBe('evil.example');
    expect(redirectHost('https://Claude.AI/api/mcp/auth_callback')).toBe('claude.ai');
    expect(redirectHost('http://localhost:9999/callback')).toBe('localhost');
    expect(redirectHost('cursor://anysphere.cursor-mcp/oauth/callback')).toBe('cursor://');
    expect(redirectHost(null)).toBe('an unknown address');
  });
});
