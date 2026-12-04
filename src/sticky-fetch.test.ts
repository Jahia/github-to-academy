import assert from 'node:assert/strict';
import test, { type Mock } from 'node:test';
import { createStickyFetch } from './sticky-fetch.ts';

const url = 'https://academy.example.com/modules/graphql';

/** The requests the sticky fetch sent, in order. It always sends a Request. */
const sent = (fetch: Mock<typeof globalThis.fetch>) =>
  fetch.mock.calls.map((call) => call.arguments[0] as Request);

test('sticky fetch replays load balancer cookies', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const headers = new Headers();
    headers.append('set-cookie', 'SERVERID=s11481; path=/; HttpOnly; Secure');
    headers.append('set-cookie', 'slb_route=abc123; Path=/; Secure; HttpOnly');
    return new Response('{}', { headers });
  });
  const stickyFetch = createStickyFetch();

  // First request carries no cookie, we don't have any yet
  await stickyFetch(url);
  // Subsequent requests replay the cookies received, on top of existing headers
  await stickyFetch(url, { headers: { authorization: 'Basic xyz' } });

  const [first, second] = sent(fetch);
  assert.equal(first.headers.get('cookie'), null);
  assert.equal(second.headers.get('cookie'), 'SERVERID=s11481; slb_route=abc123');
  assert.equal(second.headers.get('authorization'), 'Basic xyz');
});

test('sticky fetch resolves its arguments like fetch and keeps an existing cookie', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('{}', { headers: { 'set-cookie': 'SERVERID=s1; path=/' } })
  );
  const stickyFetch = createStickyFetch();

  await stickyFetch(url);
  await stickyFetch(
    new Request(url, {
      method: 'POST',
      body: '{"query":"{ __typename }"}',
      headers: { authorization: 'Basic xyz', cookie: 'mine=1' },
    })
  );

  const [, request] = sent(fetch);
  assert.equal(request.method, 'POST');
  assert.equal(await request.text(), '{"query":"{ __typename }"}');
  assert.equal(request.headers.get('authorization'), 'Basic xyz');
  // The sticky cookie is appended to the caller's cookie, not replacing it
  assert.equal(request.headers.get('cookie'), 'mine=1; SERVERID=s1');
});

test('sticky fetch updates a cookie the server changes', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  fetch.mock.mockImplementationOnce(
    async () => new Response('{}', { headers: { 'set-cookie': 'SERVERID=s1' } }),
    0
  );
  fetch.mock.mockImplementationOnce(
    async () => new Response('{}', { headers: { 'set-cookie': 'SERVERID=s2' } }),
    1
  );
  const stickyFetch = createStickyFetch();

  await stickyFetch(url);
  await stickyFetch(url);
  await stickyFetch(url);

  assert.deepEqual(
    sent(fetch).map((request) => request.headers.get('cookie')),
    [null, 'SERVERID=s1', 'SERVERID=s2']
  );
});
