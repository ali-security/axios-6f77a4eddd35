import assert from 'assert';
import http from 'http';
import axios from '../../../index.js';

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const stop = (server) => new Promise((resolve) => server.close(resolve));

// Resolve every test hostname to the loopback servers so a strict subdomain
// redirect (which follow-redirects itself does not treat as cross-host) can be
// exercised end to end.
const lookup = (hostname, opt, cb) => cb(null, '127.0.0.1', 4);

describe('adapters::http redirect credentials', function () {
  it('strips Authorization, Cookie and auth on a redirect to a subdomain', async function () {
    this.timeout(10000);
    let seen;
    const target = await startServer((req, res) => {
      seen = req.headers;
      res.end('ok');
    });
    const targetPort = target.address().port;
    const origin = await startServer((req, res) => {
      res.writeHead(302, {Location: `http://api.example.test:${targetPort}/final`});
      res.end();
    });

    try {
      await axios.get(`http://example.test:${origin.address().port}/start`, {
        lookup,
        proxy: false,
        headers: {Authorization: 'Bearer secret', Cookie: 'session=secret', 'X-Keep': '1'}
      });
      assert.strictEqual(seen.authorization, undefined);
      assert.strictEqual(seen.cookie, undefined);
      assert.strictEqual(seen['x-keep'], '1');

      seen = undefined;
      await axios.get(`http://example.test:${origin.address().port}/start`, {
        lookup,
        proxy: false,
        auth: {username: 'user', password: 'pass'}
      });
      assert.strictEqual(seen.authorization, undefined);
    } finally {
      await stop(origin);
      await stop(target);
    }
  });

  it('keeps Authorization on a same-origin redirect', async function () {
    this.timeout(10000);
    let seen;
    const server = await startServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, {Location: '/final'});
        return res.end();
      }
      seen = req.headers;
      res.end('ok');
    });

    try {
      await axios.get(`http://127.0.0.1:${server.address().port}/start`, {
        proxy: false,
        headers: {Authorization: 'Bearer secret'}
      });
      assert.strictEqual(seen.authorization, 'Bearer secret');
    } finally {
      await stop(server);
    }
  });
});
