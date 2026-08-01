/**
 * AI Command Bridge Mobile — API service
 *
 * HTTP client for the backend REST endpoints (token generation, etc.)
 */

const DEFAULT_SERVER_URL = 'http://localhost:3500';

/**
 * Fetch a mobile JWT token from the backend.
 */
export async function fetchMobileToken(serverUrl, apiKey) {
  const url = `${serverUrl || DEFAULT_SERVER_URL}/api/auth/mobile-token`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || `HTTP ${response.status}`);
  }

  const data = await response.json();
  return data.token;
}

/**
 * Check backend health.
 */
export async function checkHealth(serverUrl) {
  const url = `${serverUrl || DEFAULT_SERVER_URL}/health`;
  const response = await fetch(url);
  return response.json();
}
