const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setTestEnv();

test('the short addresses of the demo pages lead to the files, and to nothing else', async (t) => {
  const { server, base } = await h.startServer();
  t.after(() => server.close());

  for (const name of ['terms', 'support', 'docs']) {
    const res = await fetch(`${base}/${name}`, { redirect: 'manual' });
    assert.equal(res.status, 302, name);
    assert.equal(res.headers.get('location'), `/${name}.html`, name);
  }

  // A query string, another method and a longer path change nothing about where it leads
  const withQuery = await fetch(`${base}/terms?next=https://example.com`, { redirect: 'manual' });
  assert.equal(withQuery.headers.get('location'), '/terms.html');
  const posted = await fetch(`${base}/terms`, { method: 'POST', redirect: 'manual' });
  assert.notEqual(posted.status, 302);
  const longer = await fetch(`${base}/terms/more`, { redirect: 'manual', signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (longer) assert.notEqual(longer.headers.get('location'), '/terms.html');
});
