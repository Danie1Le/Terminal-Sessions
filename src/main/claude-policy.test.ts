import { describe, expect, it } from 'vitest';
import { claudeNavigation, claudePermission, isGoogleSignIn } from './claude-policy';

describe('claude.ai navigation policy', () => {
  it.each([
    'https://claude.ai/',
    'https://claude.ai/chat/0b5a1c2e-1111-2222-3333-444455556666',
    'https://claude.ai/login?returnTo=%2Fnew',
    // "Continue with Google" signs in on Google's own page, so it has to load in the Peek.
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fclaude.ai%2F',
    'https://accounts.google.com/v3/signin/identifier',
  ])('keeps %s in the Peek', (url) => {
    expect(claudeNavigation(url)).toBe('allow');
  });

  it.each([
    'https://github.com/anthropics',
    // Exact host only: subdomains (some run by third parties) and anthropic.com leave the Peek.
    'https://support.claude.ai/',
    'https://status.claude.ai/',
    'https://www.claude.ai/',
    'https://anthropic.com/',
    'https://www.anthropic.com/legal/consumer-terms',
    'https://console.anthropic.com/',
    'https://claude.ai.example.com/',
    'https://notclaude.ai/',
    'https://anthropic.com.example.net/',
    'http://claude.ai/',
    // Only Google's sign-in host, exactly: no other google.com host and no lookalikes.
    'https://google.com/',
    'https://www.google.com/search?q=claude',
    'https://mail.google.com/',
    'https://myaccount.google.com/',
    'https://evil.accounts.google.com/',
    'https://accounts.google.com.evil.example/',
    'https://accounts.google.co/',
    'https://accounts-google.com/',
    'http://accounts.google.com/',
    'https://appleid.apple.com/auth/authorize',
  ])('sends %s to the default browser', (url) => {
    expect(claudeNavigation(url)).toBe('external');
  });

  it.each([
    'javascript:alert(1)',
    'file:///C:/Windows/win.ini',
    'mailto:someone@example.com',
    'not a url',
    '',
  ])('blocks %s outright', (url) => {
    expect(claudeNavigation(url)).toBe('block');
  });
});

describe('sign-in popup policy', () => {
  it('opens a Google sign-in popup inside the app, in the Peek', () => {
    expect(isGoogleSignIn('https://accounts.google.com/o/oauth2/v2/auth?client_id=x')).toBe(true);
  });

  it.each([
    'https://claude.ai/chat/0b5a1c2e',
    'https://www.google.com/',
    'https://accounts.google.com.evil.example/o/oauth2/v2/auth',
    'http://accounts.google.com/o/oauth2/v2/auth',
    'about:blank',
    '',
  ])('does not treat %s as Google sign-in', (url) => {
    expect(isGoogleSignIn(url)).toBe(false);
  });
});

describe('claude.ai permission policy', () => {
  it.each(['https://claude.ai', 'https://claude.ai/', 'https://claude.ai/chat/0b5a1c2e'])(
    'lets claude.ai (%s) write to the clipboard, for its copy buttons',
    (requester) => {
      expect(claudePermission('clipboard-sanitized-write', requester)).toBe(true);
    },
  );

  it.each(['media', 'notifications', 'geolocation', 'clipboard-read', 'openExternal'])('denies %s', (permission) => {
    expect(claudePermission(permission, 'https://claude.ai')).toBe(false);
  });

  it.each(['https://example.com', 'https://claude.ai.example.com', 'http://claude.ai', 'null', ''])(
    'denies the clipboard to %s',
    (origin) => {
      expect(claudePermission('clipboard-sanitized-write', origin)).toBe(false);
    },
  );
});
