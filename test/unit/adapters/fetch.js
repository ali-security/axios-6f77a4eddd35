import assert from 'assert';
import {
  startHTTPServer,
  stopHTTPServer,
  SERVER_PORT,
  LOCAL_SERVER_URL,
  setTimeoutAsync,
  makeReadableStream,
  generateReadable,
  makeEchoStream
} from '../../helpers/server.js';
import axios from '../../../index.js';
import AxiosError from '../../../lib/core/AxiosError.js';
import stream from "stream";
import {AbortController} from "abortcontroller-polyfill/dist/cjs-ponyfill.js";
import util from "util";

const pipelineAsync = util.promisify(stream.pipeline);

const fetchAxios = axios.create({
  baseURL: LOCAL_SERVER_URL,
  adapter: 'fetch'
});

let server;

describe('supports fetch with nodejs', function () {
  before(function () {
    if (typeof fetch !== 'function') {
      this.skip();
    }
  })

  afterEach(async function () {
    await stopHTTPServer(server);

    server = null;
  });

  it('should sanitize request headers containing CRLF characters', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        xTest: req.headers['x-test'],
        injected: req.headers['injected'] === undefined ? null : req.headers['injected']
      }));
    });

    const {data} = await fetchAxios.get('/', {
      headers: {
        'x-test': ' ok\r\nInjected: yes\t'
      }
    });

    assert.strictEqual(data.xTest, 'okInjected: yes');
    assert.strictEqual(data.injected, null);
  });

  it('should allow request interceptors to encode Unicode header values before fetch sends them', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        oprtName: req.headers.oprtname
      }));
    });

    const instance = axios.create({
      baseURL: LOCAL_SERVER_URL,
      adapter: 'fetch'
    });

    instance.interceptors.request.use((config) => {
      config.headers.oprtName = encodeURIComponent(config.headers.oprtName);
      return config;
    });

    const {data} = await instance.get('/', {
      headers: {
        oprtName: '请求用户'
      }
    });

    assert.strictEqual(data.oprtName, encodeURIComponent('请求用户'));
  });

  it('should sanitize unencoded Unicode headers before passing them to fetch', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        xTest: req.headers['x-test']
      }));
    });

    const {data} = await fetchAxios.get('/', {
      headers: {
        'x-test': '请求用户'
      }
    });

    assert.strictEqual(data.xTest, '');
  });

  // This version has no `env` config option: the fetch adapter resolves the
  // global fetch and Request at call time, so the globals are swapped instead.
  const withFetchEnv = async (env, fn) => {
    const nativeFetch = globalThis.fetch;
    const NativeRequest = globalThis.Request;

    if (env.fetch) {
      globalThis.fetch = env.fetch;
    }

    if (env.Request) {
      globalThis.Request = env.Request;
    }

    try {
      return await fn();
    } finally {
      globalThis.fetch = nativeFetch;
      globalThis.Request = NativeRequest;
    }
  };

  it('should pass a fully resolved Request and safe options to a custom fetch implementation', async () => {
    let captured;
    const fetchOptions = Object.create({
      headers: {
        'X-Injected': 'yes'
      }
    });
    fetchOptions.cache = 'no-store';
    fetchOptions.redirect = 'error';
    fetchOptions.customOption = 'custom-value';
    fetchOptions.credentials = 'omit';
    fetchOptions.duplex = 'full';

    const customFetch = function (input, init) {
      captured = {
        input,
        init,
        argumentCount: arguments.length
      };
      return Promise.resolve(new Response('ok'));
    };

    const response = await withFetchEnv({fetch: customFetch}, () => fetchAxios.get('/custom-fetch', {
      headers: {
        'X-Safe': 'value'
      },
      withCredentials: true,
      fetchOptions
    }));

    assert.strictEqual(response.data, 'ok');
    assert.ok(captured.input instanceof Request);
    assert.strictEqual(captured.input.headers.get('X-Safe'), 'value');
    assert.strictEqual(captured.input.headers.get('X-Injected'), null);
    assert.strictEqual(captured.input.cache, 'no-store');
    assert.strictEqual(captured.input.redirect, 'error');
    assert.strictEqual(captured.input.credentials, 'include');
    assert.strictEqual(captured.input.duplex, 'half');
    assert.strictEqual(Object.getPrototypeOf(captured.init), null);
    assert.strictEqual(captured.init.cache, 'no-store');
    assert.strictEqual(captured.init.redirect, 'error');
    assert.strictEqual(captured.init.customOption, 'custom-value');
    assert.strictEqual(captured.init.body, undefined);
    assert.strictEqual(captured.init.headers, undefined);
    assert.strictEqual(captured.init.method, undefined);
    assert.strictEqual(captured.init.signal, undefined);
    assert.strictEqual(captured.init.credentials, undefined);
    assert.strictEqual(captured.init.duplex, undefined);
    assert.strictEqual(captured.argumentCount, 2);
  });

  it('should not forward Axios-owned fetchOptions that would override the resolved Request', async () => {
    let captured;

    const response = await withFetchEnv({
      fetch(input, init) {
        captured = { input, init };
        return Promise.resolve(new Response('ok'));
      }
    }, () => fetchAxios.post('/owned-options', 'safe-body', {
      headers: {
        'Content-Type': 'text/plain',
        'X-Safe': 'value'
      },
      fetchOptions: {
        method: 'DELETE',
        headers: { 'X-Injected': 'yes' },
        body: 'injected-body',
        signal: 'injected-signal',
        credentials: 'include',
        duplex: 'full',
        cache: 'no-store'
      }
    }));

    assert.strictEqual(response.data, 'ok');
    assert.strictEqual(captured.input.method, 'POST');
    assert.strictEqual(captured.input.headers.get('X-Safe'), 'value');
    assert.strictEqual(captured.input.headers.get('X-Injected'), null);
    assert.strictEqual(await captured.input.text(), 'safe-body');
    assert.deepStrictEqual(Object.keys(captured.init), ['cache']);
    assert.strictEqual(captured.init.cache, 'no-store');
  });

  it('should not let inherited fetchOptions override the request sent by the native fetch', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          method: req.method,
          injected: req.headers['x-injected'] === undefined ? null : req.headers['x-injected'],
          safe: req.headers['x-safe'] === undefined ? null : req.headers['x-safe']
        })
      );
    });

    const fetchOptions = Object.create({
      method: 'DELETE',
      headers: {
        'X-Injected': 'yes'
      }
    });
    fetchOptions.cache = 'no-store';

    const { data } = await fetchAxios.get('/', {
      headers: {
        'X-Safe': 'value'
      },
      fetchOptions
    });

    assert.deepStrictEqual(data, { method: 'GET', injected: null, safe: 'value' });
  });

  describe('Request options inherited from Object.prototype', () => {
    afterEach(() => {
      delete Object.prototype.cache;
      delete Object.prototype.redirect;
    });

    it('should ignore Request options inherited only from Object.prototype', async () => {
      let captured;

      Object.prototype.cache = 'no-store';
      Object.prototype.redirect = 'manual';

      const { data } = await withFetchEnv({
        fetch(input, init) {
          captured = { input, init };
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/safe-request-options'));

      assert.strictEqual(data, 'ok');
      assert.ok(captured.input instanceof Request);
      assert.strictEqual(captured.input.cache, 'default');
      assert.strictEqual(captured.input.redirect, 'follow');
    });

    it('should pass null-prototype fetchOptions to fetch alongside the Request', async () => {
      let captured;

      Object.prototype.redirect = 'manual';

      const { data } = await withFetchEnv({
        fetch(input, init) {
          captured = { input, init };
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/own-request-options', {
        fetchOptions: { cache: 'no-store' }
      }));

      assert.strictEqual(data, 'ok');
      assert.strictEqual(captured.input.cache, 'no-store');
      assert.strictEqual(captured.input.redirect, 'follow');
      assert.strictEqual(Object.getPrototypeOf(captured.init), null);
      assert.strictEqual(captured.init.cache, 'no-store');
      assert.strictEqual(captured.init.redirect, undefined);
    });
  });

  describe('Request defaults on runtimes with restricted cache modes', () => {
    afterEach(() => {
      delete Object.prototype.cache;
      delete Object.prototype.mode;
      delete Object.prototype.body;
    });

    it('should omit the default cache mode when the runtime rejects it', async () => {
      let capturedCache = 'unset';

      class RestrictedCacheRequest extends Request {
        constructor(url, init) {
          capturedCache = init && init.cache;

          if (capturedCache !== undefined && capturedCache !== 'no-store') {
            throw new TypeError(`Unsupported cache mode: ${capturedCache}`);
          }

          super(url, init);
        }
      }

      let captured;

      const response = await withFetchEnv({
        Request: RestrictedCacheRequest,
        fetch(input) {
          captured = input;
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/restricted-cache'));

      assert.strictEqual(response.data, 'ok');
      assert.strictEqual(capturedCache, undefined);
      assert.strictEqual(captured.redirect, 'follow');
    });

    it('should omit the default cache mode when the rejected mode is also polluted', async () => {
      let capturedCache = 'unset';

      class RestrictedCacheRequest extends Request {
        constructor(url, init) {
          capturedCache = init && init.cache;

          if (capturedCache !== undefined && capturedCache !== 'no-store') {
            throw new TypeError(`Unsupported cache mode: ${capturedCache}`);
          }

          super(url, init);
        }
      }

      Object.prototype.cache = 'default';

      const response = await withFetchEnv({
        Request: RestrictedCacheRequest,
        fetch() {
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/polluted-cache'));

      assert.strictEqual(response.data, 'ok');
      assert.strictEqual(capturedCache, undefined);
    });

    it('should keep the default cache mode when other Request options are polluted', async () => {
      let captured;

      Object.prototype.cache = 'no-store';
      Object.prototype.mode = 'navigate';

      const response = await withFetchEnv({
        fetch(input) {
          captured = input;
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/polluted-mode'));

      assert.strictEqual(response.data, 'ok');
      assert.strictEqual(captured.cache, 'default');
    });

    [false, true].forEach((polluted) => {
      it(`should omit cache when every explicit mode is rejected${polluted ? ' with polluted options' : ''}`, async () => {
        let capturedInit;

        class CacheDisabledRequest extends Request {
          constructor(input, init) {
            if (init && init.cache !== undefined) {
              throw new TypeError(
                "The 'cache' field on 'RequestInitializerDict' is not implemented."
              );
            }

            super(input, init);
            capturedInit = init;
          }
        }

        if (polluted) {
          Object.prototype.cache = 'default';
          Object.prototype.mode = 'navigate';
        }

        const response = await withFetchEnv({
          Request: CacheDisabledRequest,
          fetch() {
            return Promise.resolve(new Response('ok'));
          }
        }, () => fetchAxios.get('/cache-disabled'));

        assert.strictEqual(response.data, 'ok');
        assert.strictEqual(Object.getPrototypeOf(capturedInit), null);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(capturedInit, 'cache'), false);
        assert.strictEqual(capturedInit.mode, 'cors');
        assert.strictEqual(capturedInit.redirect, 'follow');
      });
    });

    it('should keep the default cache mode when a polluted body prevents capability probes', async () => {
      let captured;

      Object.prototype.cache = 'no-store';
      Object.prototype.body = 'unexpected GET body';

      const response = await withFetchEnv({
        fetch(input) {
          captured = input;
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/polluted-body'));

      assert.strictEqual(response.data, 'ok');
      assert.strictEqual(captured.cache, 'default');
      assert.strictEqual(captured.body, null);
    });

    ['no-store', 'no-cache', 'default'].forEach((cache) => {
      it(`should preserve an explicit ${cache} cache option on a restricted runtime`, async () => {
        class RestrictedCacheRequest extends Request {
          constructor(input, init) {
            if (
              init &&
              init.cache !== undefined &&
              init.cache !== 'no-store' &&
              init.cache !== 'no-cache'
            ) {
              throw new TypeError(`Unsupported cache mode: ${init.cache}`);
            }

            super(input, init);
          }
        }

        let fetchCalls = 0;
        const fetchOptions = Object.freeze({ cache });
        const customFetch = (input) => {
          fetchCalls++;
          assert.strictEqual(input.cache, cache);
          return Promise.resolve(new Response('ok'));
        };

        await withFetchEnv({
          Request: RestrictedCacheRequest,
          fetch: customFetch
        }, async () => {
          const response = fetchAxios.get('/explicit-cache', { fetchOptions });

          if (cache === 'default') {
            await assert.rejects(response, { message: 'Unsupported cache mode: default' });
            assert.strictEqual(fetchCalls, 0);
          } else {
            assert.strictEqual((await response).data, 'ok');
            assert.strictEqual(fetchCalls, 1);
          }
        });

        assert.strictEqual(fetchOptions.cache, cache);
      });
    });

    // Ported from the upstream browser suite (fetchCache.browser.test.js).
    [undefined, 'no-store', 'no-cache'].forEach((cache) => {
      it(`should preserve ${cache || 'the native default'} cache behavior`, async () => {
        let captured;
        const response = await withFetchEnv({
          fetch(input) {
            captured = input;
            return Promise.resolve(new Response('ok'));
          }
        }, () => fetchAxios.get('/cache', {
          fetchOptions: cache === undefined ? undefined : { cache }
        }));

        assert.strictEqual(response.data, 'ok');
        assert.strictEqual(captured.cache, cache || 'default');
      });
    });

    it('should omit cache when the Request implementation rejects every explicit mode', async () => {
      let capturedInit;

      class CacheDisabledRequest extends Request {
        constructor(input, init) {
          if (init && init.cache !== undefined) {
            throw new TypeError("The 'cache' field on 'RequestInitializerDict' is not implemented.");
          }

          super(input, init);
          capturedInit = init;
        }
      }

      const response = await withFetchEnv({
        Request: CacheDisabledRequest,
        fetch() {
          return Promise.resolve(new Response('ok'));
        }
      }, () => fetchAxios.get('/cache-disabled'));

      assert.strictEqual(response.data, 'ok');
      assert.strictEqual(Object.prototype.hasOwnProperty.call(capturedInit, 'cache'), false);
      assert.strictEqual(capturedInit.redirect, 'follow');
    });
  });

  describe('responses', async () => {
    it(`should support text response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'text'
      });

      assert.deepStrictEqual(data, originalData);
    });

    it(`should support arraybuffer response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'arraybuffer'
      });

      assert.deepStrictEqual(data, Uint8Array.from(await new TextEncoder().encode(originalData)).buffer);
    });

    it(`should support blob response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'blob'
      });

      assert.deepStrictEqual(data, new Blob([originalData]));
    });

    it(`should support stream response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'stream'
      });

      assert.ok(data instanceof ReadableStream, 'data is not instanceof ReadableStream');

      let response = new Response(data);

      assert.deepStrictEqual(await response.text(), originalData);
    });

    it(`should support formData response type`, async function () {
      this.timeout(5000);

      const originalData = new FormData();

      originalData.append('x', '123');

      server = await startHTTPServer(async (req, res) => {

        const response = await new Response(originalData);

        res.setHeader('Content-Type', response.headers.get('Content-Type'));

        res.end(await response.text());
      });

      const {data} = await fetchAxios.get('/', {
        responseType: 'formdata'
      });

      assert.ok(data instanceof FormData, 'data is not instanceof FormData');

      assert.deepStrictEqual(Object.fromEntries(data.entries()), Object.fromEntries(originalData.entries()));
    });

    it(`should support json response type`, async () => {
      const originalData = {x: 'my data'};

      server = await startHTTPServer((req, res) => res.end(JSON.stringify(originalData)));

      const {data} = await fetchAxios.get('/', {
        responseType: 'json'
      });

      assert.deepStrictEqual(data, originalData);
    });
  });

  describe("progress", () => {
    describe('upload', function () {
      it('should support upload progress capturing', async function () {
        this.timeout(15000);

        server = await startHTTPServer({
          rate: 100 * 1024
        });

        let content = '';
        const count = 10;
        const chunk = "test";
        const chunkLength = Buffer.byteLength(chunk);
        const contentLength = count * chunkLength;

        const readable = stream.Readable.from(async function* () {
          let i = count;

          while (i-- > 0) {
            await setTimeoutAsync(1100);
            content += chunk;
            yield chunk;
          }
        }());

        const samples = [];

        const {data} = await fetchAxios.post('/', readable, {
          onUploadProgress: ({loaded, total, progress, bytes, upload}) => {
            console.log(`Upload Progress ${loaded} from ${total} bytes (${(progress * 100).toFixed(1)}%)`);

            samples.push({
              loaded,
              total,
              progress,
              bytes,
              upload
            });
          },
          headers: {
            'Content-Length': contentLength
          },
          responseType: 'text'
        });

        await setTimeoutAsync(500);

        assert.strictEqual(data, content);

        assert.deepStrictEqual(samples, Array.from(function* () {
          for (let i = 1; i <= 10; i++) {
            yield ({
              loaded: chunkLength * i,
              total: contentLength,
              progress: (chunkLength * i) / contentLength,
              bytes: 4,
              upload: true
            });
          }
        }()));
      });

      it('should not fail with get method', async() => {
        server = await startHTTPServer((req, res) => res.end('OK'));

        const {data} = await fetchAxios.get('/', {
          onUploadProgress() {

          }
        });

        assert.strictEqual(data, 'OK');
      });
    });

    describe('download', function () {
      it('should support download progress capturing', async function () {
        this.timeout(15000);

        server = await startHTTPServer({
          rate: 100 * 1024
        });

        let content = '';
        const count = 10;
        const chunk = "test";
        const chunkLength = Buffer.byteLength(chunk);
        const contentLength = count * chunkLength;

        const readable = stream.Readable.from(async function* () {
          let i = count;

          while (i-- > 0) {
            await setTimeoutAsync(1100);
            content += chunk;
            yield chunk;
          }
        }());

        const samples = [];

        const {data} = await fetchAxios.post('/', readable, {
          onDownloadProgress: ({loaded, total, progress, bytes, download}) => {
            console.log(`Download Progress ${loaded} from ${total} bytes (${(progress * 100).toFixed(1)}%)`);

            samples.push({
              loaded,
              total,
              progress,
              bytes,
              download
            });
          },
          headers: {
            'Content-Length': contentLength
          },
          responseType: 'text',
          maxRedirects: 0
        });

        await setTimeoutAsync(500);

        assert.strictEqual(data, content);

        assert.deepStrictEqual(samples, Array.from(function* () {
          for (let i = 1; i <= 10; i++) {
            yield ({
              loaded: chunkLength * i,
              total: contentLength,
              progress: (chunkLength * i) / contentLength,
              bytes: 4,
              download: true
            });
          }
        }()));
      });
    });
  });

  it('should support basic auth', async () => {
    server = await startHTTPServer((req, res) => res.end(req.headers.authorization));

    const user = 'foo';
    const headers = {Authorization: 'Bearer 1234'};
    const res = await axios.get('http://' + user + '@localhost:4444/', {headers: headers});

    const base64 = Buffer.from(user + ':', 'utf8').toString('base64');
    assert.equal(res.data, 'Basic ' + base64);
  });

  it("should support stream.Readable as a payload", async () => {
    server = await startHTTPServer();

    const {data} = await fetchAxios.post('/', stream.Readable.from('OK'));

    assert.strictEqual(data, 'OK');
  });

  describe('request aborting', function() {
    it('should be able to abort the request stream', async function () {
      server = await startHTTPServer({
        rate: 100000,
        useBuffering: true
      });

      const controller = new AbortController();

      setTimeout(() => {
        controller.abort();
      }, 500);

      await assert.rejects(async () => {
        await fetchAxios.post('/', makeReadableStream(), {
          responseType: 'stream',
          signal: controller.signal
        });
      }, /CanceledError/);
    });

    it('should be able to abort the response stream', async function () {
      server = await startHTTPServer((req, res) => {
        pipelineAsync(generateReadable(10000, 10), res);
      });

      const controller = new AbortController();

      setTimeout(() => {
        controller.abort(new Error('test'));
      }, 800);

      const {data} = await fetchAxios.get('/', {
        responseType: 'stream',
        signal: controller.signal
      });

      await assert.rejects(async () => {
        await data.pipeTo(makeEchoStream());
      }, /^(AbortError|CanceledError):/);
    });
  });

  it('should support a timeout', async () => {
    server = await startHTTPServer(async(req, res) => {
      await setTimeoutAsync(1000);
      res.end('OK');
    });

    const timeout = 500;

    const ts = Date.now();

    await assert.rejects(async() => {
      await fetchAxios('/', {
        timeout
      })
    }, /timeout/);

    const passed = Date.now() - ts;

    assert.ok(passed >= timeout - 5, `early cancellation detected (${passed} ms)`);
  });


  it('should combine baseURL and url', async () => {
    server = await startHTTPServer();

    const res = await fetchAxios('/foo');

    assert.equal(res.config.baseURL, LOCAL_SERVER_URL);
    assert.equal(res.config.url, '/foo');
  });

  it('should support params', async() => {
    server = await startHTTPServer((req, res) => res.end(req.url));

    const {data} = await fetchAxios.get('/?test=1', {
      params: {
        foo: 1,
        bar: 2
      }
    });

    assert.strictEqual(data, '/?test=1&foo=1&bar=2');
  });

  it('should handle fetch failed error as an AxiosError with ERR_NETWORK code', async () => {
    try{
      await fetchAxios('http://notExistsUrl.in.nowhere');
      assert.fail('should fail');
    } catch (err) {
      assert.strictEqual(String(err), 'AxiosError: Network Error');
      assert.strictEqual(err.cause && err.cause.code, 'ENOTFOUND');
    }
  });

  it('should get response headers', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('foo', 'bar');
      res.end(req.url)
    });

    const {headers} = await fetchAxios.get('/', {
      responseType: 'stream'
    });

    assert.strictEqual(headers.get('foo'), 'bar');
  });
  describe('size limits (GHSA-777c-7fjr-54vf)', () => {
    it('should reject an outbound body that exceeds maxBodyLength with ERR_BAD_REQUEST', async () => {
      const server = await startHTTPServer(
        (req, res) => {
          res.end('ok');
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.post(`${LOCAL_SERVER_URL}/`, 'A'.repeat(2048), {
            maxBodyLength: 1024,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
            assert.match(err.message, /Request body larger than maxBodyLength limit/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a response whose Content-Length exceeds maxContentLength with ERR_BAD_RESPONSE', async () => {
      const payload = 'A'.repeat(8 * 1024);
      const server = await startHTTPServer(
        (req, res) => {
          res.setHeader('Content-Length', Buffer.byteLength(payload));
          res.end(payload);
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
            maxContentLength: 1024,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
            assert.match(err.message, /maxContentLength size of 1024 exceeded/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a chunked response that exceeds maxContentLength during streaming', async () => {
      const server = await startHTTPServer(
        (req, res) => {
          // Omit content-length so the cheap pre-check cannot fire; force
          // the stream-based enforcement path.
          res.setHeader('Transfer-Encoding', 'chunked');
          const chunk = 'B'.repeat(1024);
          let sent = 0;
          const writeNext = () => {
            if (sent >= 8) {
              return res.end();
            }
            sent++;
            res.write(chunk, writeNext);
          };
          writeNext();
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
            maxContentLength: 512,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
            assert.match(err.message, /maxContentLength size of 512 exceeded/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a data: URL whose decoded size exceeds maxContentLength (base64)', async () => {
      const payload = 'A'.repeat(4096);
      const dataUrl = 'data:application/octet-stream;base64,' + Buffer.from(payload).toString('base64');

      // Use a dedicated instance without baseURL — combineURLs would otherwise
      // prepend baseURL to a data: URL and neutralise the pre-check.
      const bareAxios = axios.create({ adapter: 'fetch' });

      await assert.rejects(
        bareAxios.get(dataUrl, { maxContentLength: 16 }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
          assert.match(err.message, /maxContentLength size of 16 exceeded/);
          return true;
        }
      );
    });

    it('should reject a data: URL whose body size exceeds maxContentLength (non-base64)', async () => {
      const dataUrl = 'data:text/plain,' + 'X'.repeat(4096);

      const bareAxios = axios.create({ adapter: 'fetch' });

      await assert.rejects(
        bareAxios.get(dataUrl, { maxContentLength: 16 }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
          assert.match(err.message, /maxContentLength size of 16 exceeded/);
          return true;
        }
      );
    });

    it('should allow a response at or below maxContentLength', async () => {
      const payload = 'ok';
      const server = await startHTTPServer(
        (req, res) => {
          res.end(payload);
        },
        { port: SERVER_PORT }
      );

      try {
        const { data } = await fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
          maxContentLength: 1024,
        });
        assert.strictEqual(data, payload);
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should allow a body at or below maxBodyLength', async () => {
      const payload = 'hello';
      let received;
      const server = await startHTTPServer(
        (req, res) => {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            received = Buffer.concat(chunks).toString();
            res.end('ok');
          });
        },
        { port: SERVER_PORT }
      );

      try {
        await fetchAxios.post(`${LOCAL_SERVER_URL}/`, payload, {
          maxBodyLength: 1024,
        });
        assert.strictEqual(received, payload);
      } finally {
        await stopHTTPServer(server);
      }
    });
  });

  describe('GHSA-jqh4-m9w3-8hp9', () => {
    const makeUploadStream = (totalBytes, chunkSize = 512) => {
      let remaining = totalBytes;

      return new ReadableStream({
        pull(controller) {
          if (remaining <= 0) {
            controller.close();
            return;
          }

          const size = Math.min(chunkSize, remaining);
          remaining -= size;
          controller.enqueue(new Uint8Array(size));
        }
      });
    };

    const withGlobalFetch = async (stub, fn) => {
      const nativeFetch = globalThis.fetch;
      globalThis.fetch = stub;

      try {
        return await fn();
      } finally {
        globalThis.fetch = nativeFetch;
      }
    };

    it('should not use inherited Symbol.iterator for request headers', async () => {
      // Inspect the Request axios hands to fetch: Node 20/22's bundled undici
      // later iterates its own internal header object through
      // Object.prototype[Symbol.iterator] while dispatching, which is outside axios.
      let capturedRequest;
      const response = new Response('{}', {
        status: 200,
        headers: [['Content-Type', 'application/json'], ['x-server', 'real']]
      });

      const { headers } = await withGlobalFetch(async (request) => {
        capturedRequest = request;
        return response;
      }, async () => {
        try {
          Object.prototype[Symbol.iterator] = function* () {
            yield ['X-Injected', 'yes'];
            yield ['Authorization', 'Bearer CHANGED'];
          };

          return await fetchAxios.get('/', {
            headers: {
              Authorization: 'Bearer VALID_USER_TOKEN',
              'X-App': 'safe'
            }
          });
        } finally {
          delete Object.prototype[Symbol.iterator];
        }
      });

      assert.ok(capturedRequest, 'fetch was not invoked');
      assert.strictEqual(capturedRequest.headers.get('authorization'), 'Bearer VALID_USER_TOKEN');
      assert.strictEqual(capturedRequest.headers.get('x-app'), 'safe');
      assert.strictEqual(capturedRequest.headers.get('x-injected'), null);
      assert.strictEqual(headers.get('x-server'), 'real');
      assert.strictEqual(headers.get('x-injected'), undefined);
    });

    it('should ignore inherited nested auth fields', async () => {
      const server = await startHTTPServer((req, res) => res.end(req.headers.authorization), {
        port: 0
      });

      Object.defineProperty(Object.prototype, 'username', {
        value: 'inherited-user',
        configurable: true,
        writable: true
      });
      Object.defineProperty(Object.prototype, 'password', {
        value: 'inherited-pass',
        configurable: true,
        writable: true
      });

      try {
        const response = await fetchAxios.get(`http://localhost:${server.address().port}/`, {
          auth: {}
        });

        assert.strictEqual(response.data, 'Basic Og==');
      } finally {
        delete Object.prototype.username;
        delete Object.prototype.password;
        await stopHTTPServer(server);
      }
    });

    it('should reject a streamed outbound body that exceeds maxBodyLength during upload', async () => {
      let bytesReceived = 0;
      const server = await startHTTPServer(
        (req, res) => {
          req.on('data', (chunk) => {
            bytesReceived += chunk.length;
          });
          req.on('error', () => {});
          req.on('end', () => {
            res.end('ok');
          });
        },
        { port: 0 }
      );

      try {
        await assert.rejects(
          fetchAxios.post(`http://localhost:${server.address().port}/`, makeUploadStream(2048), {
            maxBodyLength: 1024,
            headers: { 'Content-Type': 'application/octet-stream' }
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
            assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
            return true;
          }
        );

        assert.ok(
          bytesReceived <= 1024,
          `server should not receive more than maxBodyLength; got ${bytesReceived}`
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should enforce maxBodyLength on a stream even when a smaller Content-Length is declared', async () => {
      let bytesReceived = 0;
      const server = await startHTTPServer(
        (req, res) => {
          req.on('data', (chunk) => {
            bytesReceived += chunk.length;
          });
          req.on('error', () => {});
          req.on('end', () => {
            res.end('ok');
          });
        },
        { port: 0 }
      );

      try {
        await assert.rejects(
          // A caller-declared Content-Length that under-reports the real body
          // must not let an oversized stream slip past the limit. The limit sits
          // inside the chunks buffered ahead of dispatch, so it trips before
          // Node's fetch could compare the bytes it sends with the declared length.
          fetchAxios.post(`http://localhost:${server.address().port}/`, makeUploadStream(8192), {
            maxBodyLength: 600,
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': '500'
            }
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
            assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
            return true;
          }
        );

        assert.ok(
          bytesReceived <= 600,
          `server should not receive more than maxBodyLength; got ${bytesReceived}`
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should not force stream bodies when Request does not support request streams', async () => {
      // This fetch adapter probes request-stream support once, at module load,
      // so evaluate a fresh copy of it while Request rejects ReadableStream bodies.
      const NativeRequest = globalThis.Request;

      class NoStreamRequest extends NativeRequest {
        constructor(input, init) {
          if (init && init.body instanceof ReadableStream) {
            throw new TypeError('ReadableStream request bodies are unsupported');
          }
          super(input, init);
        }
      }

      let noStreamFetchAdapter;

      globalThis.Request = NoStreamRequest;

      try {
        noStreamFetchAdapter = (await import('../../../lib/adapters/fetch.js?no-request-stream=1')).default;
      } finally {
        globalThis.Request = NativeRequest;
      }

      let fetchCalled = false;

      await withGlobalFetch(async () => {
        fetchCalled = true;
        return new Response('ok');
      }, () => assert.rejects(
        axios.post(`${LOCAL_SERVER_URL}/`, stream.Readable.from([Buffer.alloc(2048)]), {
          adapter: noStreamFetchAdapter,
          maxBodyLength: 1024,
          headers: {
            'Content-Type': 'application/octet-stream'
          }
        }),
        (err) => {
          assert.ok(err instanceof AxiosError);
          assert.strictEqual(err.code, 'ERR_NOT_SUPPORT');
          assert.strictEqual(
            err.message,
            'Stream request bodies are not supported by the current fetch implementation'
          );
          return true;
        }
      ));

      assert.strictEqual(fetchCalled, false, 'fetch must not receive an unbounded stream body');
    });

    it('should allow a streamed outbound body at or below maxBodyLength', async () => {
      const payloadLength = 1024;
      let bytesReceived = 0;
      const server = await startHTTPServer(
        (req, res) => {
          req.on('data', (chunk) => {
            bytesReceived += chunk.length;
          });
          req.on('end', () => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ received: bytesReceived }));
          });
        },
        { port: 0 }
      );

      try {
        const { data } = await fetchAxios.post(
          `http://localhost:${server.address().port}/`,
          makeUploadStream(payloadLength),
          {
            maxBodyLength: 1024,
            headers: { 'Content-Type': 'application/octet-stream' }
          }
        );

        assert.strictEqual(data.received, payloadLength);
      } finally {
        await stopHTTPServer(server);
      }
    });
  });
});
