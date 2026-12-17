import assert from 'assert';
import http from 'http';
import stream from 'stream';
import {EventEmitter} from 'events';
import axios from '../../../index.js';
import resolveConfig from '../../../lib/helpers/resolveConfig.js';
import httpAdapter from '../../../lib/adapters/http.js';

// Read-side prototype pollution gadgets for the bodyless method aliases, the
// top-level `params`/`paramsSerializer` reads and nested option objects (`auth`,
// `paramsSerializer`). Axios does not create the pollution; these tests pin
// that an already polluted Object.prototype cannot change what a request sends.

const pollute = (values, fn) => {
  const keys = Object.keys(values);

  keys.forEach((key) => {
    Object.defineProperty(Object.prototype, key, {
      value: values[key],
      configurable: true,
      writable: true,
      enumerable: false
    });
  });

  const restore = () => keys.forEach((key) => delete Object.prototype[key]);

  let result;

  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }

  if (result && typeof result.then === 'function') {
    return result.then(
      (value) => { restore(); return value; },
      (err) => { restore(); throw err; }
    );
  }

  restore();

  return result;
};

const withServer = async (handler, fn) => {
  const server = http.createServer(handler);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    return await fn('http://127.0.0.1:' + server.address().port);
  } finally {
    server.closeAllConnections && server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};

const capturingAdapter = (captured) => (config) => {
  captured.config = config;

  return Promise.resolve({
    data: '',
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
    request: {}
  });
};

// resolveConfig builds the Basic header with btoa, a global only from Node 16 on
// (the browser and fetch adapters that call it run where btoa exists).
const skipWithoutBtoa = (ctx) => {
  if (typeof btoa !== 'function') {
    ctx.skip();
  }
};

// A config object as the http adapter receives it when it is called with a
// plain object (e.g. a request interceptor returning `{...config}`).
const plainAdapterConfig = (url, extra) => Object.assign({
  method: 'get',
  url,
  headers: {},
  proxy: false,
  maxRedirects: 0,
  maxContentLength: -1,
  maxBodyLength: -1,
  timeout: 0
}, extra);

describe('core::nested option pollution', function () {
  describe('bodyless method aliases', function () {
    ['get', 'delete', 'head', 'options'].forEach((method) => {
      it('should not read an inherited data value for axios.' + method + '()', async function () {
        const captured = {};

        await pollute({ data: 'EVILBODY' }, () =>
          axios[method]('http://localhost/x', { adapter: capturingAdapter(captured) })
        );

        assert.strictEqual(captured.config.data, undefined);
      });

      it('should not read an inherited data value for instance.' + method + '() without a config', async function () {
        const captured = {};
        const instance = axios.create({ adapter: capturingAdapter(captured) });

        await pollute({ data: 'EVILBODY' }, () => instance[method]('http://localhost/x'));

        assert.strictEqual(captured.config.data, undefined);
      });
    });

    it('should still pass an own data value on bodyless aliases', async function () {
      const captured = {};

      await axios.delete('http://localhost/x', { data: { own: 1 }, adapter: capturingAdapter(captured) });

      // JSON-transformed by transformRequest before it reaches the adapter
      assert.strictEqual(captured.config.data, '{"own":1}');
    });
  });

  describe('params and paramsSerializer', function () {
    it('should not append inherited params in resolveConfig', function () {
      const resolved = pollute({ params: { injected: 'yes' } }, () =>
        resolveConfig({ url: '/api', method: 'get' })
      );

      assert.strictEqual(resolved.url, '/api');
    });

    it('should not invoke an inherited paramsSerializer in resolveConfig', function () {
      let serializerInvoked = false;

      const resolved = pollute({
        paramsSerializer: function polluted() {
          serializerInvoked = true;
          return 'injected=yes';
        }
      }, () => resolveConfig({ url: '/api', method: 'get', params: { legit: 'true' } }));

      assert.strictEqual(serializerInvoked, false);
      assert.strictEqual(resolved.url, '/api?legit=true');
    });

    it('should keep honoring own params and paramsSerializer in resolveConfig', function () {
      const resolved = resolveConfig({
        url: '/api',
        method: 'get',
        params: { a: 1 },
        paramsSerializer: { serialize: () => 'mine=1' }
      });

      assert.strictEqual(resolved.url, '/api?mine=1');
    });

    it('should not append inherited params when the http adapter receives a plain config', async function () {
      const response = await withServer((req, res) => res.end(req.url), (baseURL) =>
        pollute({ params: { injected: 'yes' } }, () =>
          httpAdapter(plainAdapterConfig(baseURL + '/direct'))
        )
      );

      assert.strictEqual(response.data, '/direct');
    });

    it('should not invoke an inherited paramsSerializer when the http adapter receives a plain config', async function () {
      let serializerInvoked = false;

      const response = await withServer((req, res) => res.end(req.url), (baseURL) =>
        pollute({
          paramsSerializer: function polluted() {
            serializerInvoked = true;
            return 'injected=1';
          }
        }, () => httpAdapter(plainAdapterConfig(baseURL + '/direct', { params: { value: 'a b' } })))
      );

      assert.strictEqual(serializerInvoked, false);
      assert.strictEqual(response.data, '/direct?value=a+b');
    });

    it('should keep honoring own params in the http adapter', async function () {
      const response = await withServer((req, res) => res.end(req.url), (baseURL) =>
        httpAdapter(plainAdapterConfig(baseURL + '/direct', { params: { value: 'a b' } }))
      );

      assert.strictEqual(response.data, '/direct?value=a+b');
    });
  });

  describe('auth', function () {
    const basic = (username, password) => 'Basic ' + Buffer.from(username + ':' + password).toString('base64');

    it('should ignore inherited username/password for an empty auth object in resolveConfig', function () {
      skipWithoutBtoa(this);

      const clean = resolveConfig({ url: 'http://localhost/x', auth: {} }).headers.get('Authorization');

      const polluted = pollute({ username: 'evil', password: 'pw' }, () =>
        resolveConfig({ url: 'http://localhost/x', auth: {} }).headers.get('Authorization')
      );

      assert.strictEqual(polluted, clean);
      assert.notStrictEqual(polluted, basic('evil', 'pw'));
    });

    it('should keep honoring own username/password in resolveConfig', function () {
      skipWithoutBtoa(this);

      const header = pollute({ username: 'evil', password: 'pw' }, () =>
        resolveConfig({ url: 'http://localhost/x', auth: { username: 'me', password: 'secret' } })
          .headers.get('Authorization')
      );

      assert.strictEqual(header, basic('me', 'secret'));
    });

    it('should ignore inherited username/password for an empty auth object in the http adapter', async function () {
      const seen = [];
      const server = http.createServer((req, res) => {
        seen.push(req.headers.authorization);
        res.end('ok');
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

      try {
        const url = 'http://127.0.0.1:' + server.address().port + '/';

        await axios.get(url, { proxy: false, auth: {} });

        await pollute({ username: 'evil', password: 'pw' }, () =>
          axios.get(url, { proxy: false, auth: {} })
        );
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }

      assert.strictEqual(seen.length, 2);
      assert.strictEqual(seen[1], seen[0]);
      assert.notStrictEqual(seen[1], basic('evil', 'pw'));
    });

    it('should ignore inherited username/password for an empty auth object in the fetch adapter', async function () {
      if (typeof fetch !== 'function') {
        this.skip();
      }

      const response = await withServer((req, res) => res.end(req.headers.authorization), (baseURL) =>
        pollute({ username: 'evil', password: 'pw' }, () =>
          axios.get(baseURL + '/', { adapter: 'fetch', auth: {} })
        )
      );

      assert.strictEqual(response.data, 'Basic Og==');
    });
  });

  describe('paramsSerializer', function () {
    it('should ignore an inherited serialize function for an empty paramsSerializer object', function () {
      const uri = pollute({ serialize: () => 'evil=1' }, () =>
        axios.getUri({ url: '/x', params: { a: 1 }, paramsSerializer: {} })
      );

      assert.strictEqual(uri, '/x?a=1');
    });

    it('should ignore an inherited encode function for an empty paramsSerializer object', function () {
      const uri = pollute({ encode: () => 'EVIL' }, () =>
        axios.getUri({ url: '/x', params: { a: 1 }, paramsSerializer: {} })
      );

      assert.strictEqual(uri, '/x?a=1');
    });

    it('should ignore an inherited serialize function in the http adapter', async function () {
      const response = await withServer((req, res) => res.end(req.url), (baseURL) =>
        pollute({ serialize: () => 'evil=1' }, () =>
          axios.get(baseURL + '/x', { proxy: false, params: { a: 1 }, paramsSerializer: {} })
        )
      );

      assert.strictEqual(response.data, '/x?a=1');
    });

    it('should keep honoring an own serialize function', function () {
      const uri = axios.getUri({
        url: '/x',
        params: { a: 1 },
        paramsSerializer: { serialize: () => 'mine=1' }
      });

      assert.strictEqual(uri, '/x?mine=1');
    });

    it('should ignore an inherited paramsSerializer in resolveConfig for a plain config', function () {
      const url = pollute({ paramsSerializer: { serialize: () => 'evil=1' } }, () =>
        resolveConfig({ url: 'http://localhost/x', params: { a: 1 } }).url
      );

      assert.strictEqual(url, 'http://localhost/x?a=1');
    });

    it('should ignore inherited nested serializer fields in resolveConfig', function () {
      let serializeInvoked = false;
      let encodeInvoked = false;

      const url = pollute({
        serialize: () => {
          serializeInvoked = true;
          return 'inherited=1';
        },
        encode: () => {
          encodeInvoked = true;
          return 'inherited';
        }
      }, () => resolveConfig({
        url: '/foo',
        params: { value: 'a b' },
        paramsSerializer: {}
      }).url);

      assert.strictEqual(url, '/foo?value=a+b');
      assert.strictEqual(serializeInvoked, false);
      assert.strictEqual(encodeInvoked, false);
    });
  });

  describe('http adapter request options', function () {
    let server;

    const startServer = async (handler) => {
      server = http.createServer(handler);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return 'http://127.0.0.1:' + server.address().port;
    };

    afterEach(async function () {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
        server = null;
      }
    });

    it('should ignore inherited nested request option fields in http adapter', async function () {
      const baseURL = await startServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          authorization: req.headers.authorization,
          url: req.url
        }));
      });

      const response = await pollute({
        username: 'inherited-user',
        password: 'inherited-pass',
        serialize: () => 'inherited=1'
      }, () => axios.get(baseURL + '/demo', {
        proxy: false,
        auth: {},
        params: { value: 'a b' },
        paramsSerializer: {}
      }));

      assert.deepStrictEqual(response.data, {
        authorization: 'Basic Og==',
        url: '/demo?value=a+b'
      });
    });

    it('should not use inherited basic auth credentials after config cloning', async function () {
      const baseURL = await startServer((req, res) => res.end(req.headers.authorization || ''));
      const polluted = 'Basic ' + Buffer.from('polluted-user:polluted-pass', 'utf8').toString('base64');

      const instance = axios.create();

      instance.interceptors.request.use((config) => {
        const clone = Object.assign({}, config);
        clone.auth = {};
        return clone;
      });

      const res = await pollute({ username: 'polluted-user', password: 'polluted-pass' }, () =>
        instance.get(baseURL + '/', { proxy: false })
      );

      assert.notStrictEqual(res.data, polluted);
      assert.strictEqual(res.data, 'Basic Og==');
    });

    it('should not use inherited proxy after request interceptor clones config', async function () {
      let proxyRequests = 0;
      const proxyServer = http.createServer((req, res) => {
        proxyRequests += 1;
        res.end('proxy');
      });

      await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));

      try {
        const baseURL = await startServer((req, res) => res.end('target'));
        const instance = axios.create();

        instance.interceptors.request.use((config) => {
          const clone = Object.assign({}, config);
          clone.headers = Object.assign({}, config.headers);
          return clone;
        });

        const res = await pollute({
          proxy: { protocol: 'http', host: '127.0.0.1', port: proxyServer.address().port }
        }, () => instance.get(baseURL + '/secret', {
          headers: { Authorization: 'Bearer test' }
        }));

        assert.strictEqual(res.data, 'target');
        assert.strictEqual(proxyRequests, 0);
      } finally {
        await new Promise((resolve) => proxyServer.close(resolve));
      }
    });

    it('should not use inherited paramsSerializer after request interceptor clones config', async function () {
      const baseURL = await startServer((req, res) => res.end(req.url));
      const instance = axios.create();

      instance.interceptors.request.use((config) => Object.assign({}, config));

      const res = await pollute({
        paramsSerializer: { serialize: () => 'polluted=1' }
      }, () => instance.get(baseURL + '/demo', {
        proxy: false,
        params: { safe: '1' }
      }));

      assert.strictEqual(res.data, '/demo?safe=1');
    });

    it('should not use inherited Symbol.iterator for request or response headers', async function () {
      let capturedHeaders;
      const stubTransport = {
        request(options, handleResponse) {
          capturedHeaders = Object.assign({}, options.headers);
          const req = new EventEmitter();
          req.write = () => true;
          req.setTimeout = () => {};
          req.destroy = () => {};
          req.end = () => {
            const res = new stream.Readable({ read() {} });
            res.statusCode = 200;
            res.statusMessage = 'OK';
            res.headers = { 'x-server': 'real' };
            res.rawHeaders = [];
            res.req = req;
            process.nextTick(() => {
              handleResponse(res);
              res.push(null);
            });
          };
          return req;
        }
      };

      let response;

      try {
        Object.prototype[Symbol.iterator] = function* () {
          yield ['X-Injected', 'yes'];
          yield ['Authorization', 'Bearer CHANGED'];
        };

        response = await axios.get('http://stub.invalid/', {
          headers: {
            Authorization: 'Bearer VALID_USER_TOKEN',
            'X-App': 'safe'
          },
          proxy: false,
          transport: stubTransport,
          maxRedirects: 0
        });
      } finally {
        delete Object.prototype[Symbol.iterator];
      }

      assert.ok(capturedHeaders, 'transport was not invoked');
      assert.strictEqual(capturedHeaders['X-App'], 'safe');
      assert.strictEqual(
        capturedHeaders.Authorization || capturedHeaders.authorization,
        'Bearer VALID_USER_TOKEN'
      );
      assert.strictEqual(capturedHeaders['X-Injected'] || capturedHeaders['x-injected'], undefined);
      assert.strictEqual(response.headers.get('x-server'), 'real');
      assert.strictEqual(response.headers.get('x-injected'), undefined);
    });
  });

  // Low-level gadgets: the http adapter called with a plain config object (no
  // null-prototype mergeConfig output in between) must not consume an
  // inherited proxy, params or paramsSerializer.
  describe('http adapter with a plain config', function () {
    let server;
    let proxy;
    let proxyRequests;

    const plainConfig = (url, extra) => Object.assign({
      method: 'get',
      url,
      headers: {},
      maxRedirects: 0,
      maxContentLength: -1,
      maxBodyLength: -1,
      timeout: 0
    }, extra);

    beforeEach(async function () {
      proxyRequests = 0;
      server = http.createServer((req, res) => res.end('target:' + req.url));
      proxy = http.createServer((req, res) => {
        proxyRequests++;
        res.end('proxy:' + req.url);
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    });

    afterEach(async function () {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => proxy.close(resolve));
    });

    it('should not route the request through an inherited proxy', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/secret';

      const response = await pollute({
        proxy: { protocol: 'http', host: '127.0.0.1', port: proxy.address().port }
      }, () => httpAdapter(plainConfig(url)));

      assert.strictEqual(proxyRequests, 0);
      assert.strictEqual(response.data, 'target:/secret');
    });

    it('should keep honoring an own proxy', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/secret';

      await httpAdapter(plainConfig(url, {
        proxy: { protocol: 'http', host: '127.0.0.1', port: proxy.address().port }
      }));

      assert.strictEqual(proxyRequests, 1);
    });

    it('should not use an inherited paramsSerializer', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/demo';

      const response = await pollute({
        paramsSerializer: { serialize: () => 'polluted=1' }
      }, () => httpAdapter(plainConfig(url, { proxy: false, params: { safe: '1' } })));

      assert.strictEqual(response.data, 'target:/demo?safe=1');
    });

    it('should not append inherited params', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/demo';

      const response = await pollute({
        params: { injected: 'yes' }
      }, () => httpAdapter(plainConfig(url, { proxy: false })));

      assert.strictEqual(response.data, 'target:/demo');
    });
  });
});
