import assert from 'assert';
import http from 'http';
import {Readable} from 'stream';
import axios from '../../../index.js';

// maxBodyLength must also bound streamed uploads on the fetch adapter (live
// ReadableStream bodies whose size cannot be known up front).

const CHUNK = 1024;

const chunkReadable = (count) => {
  let sent = 0;

  return new Readable({
    read() {
      this.push(sent++ < count ? Buffer.alloc(CHUNK, 97) : null);
    }
  });
};

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const close = (server) => new Promise((resolve) => {
  server.closeAllConnections && server.closeAllConnections();
  server.close(resolve);
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('adapters::maxBodyLength on streamed uploads', function () {
  describe('fetch adapter', function () {
    let server;
    let received;

    before(function () {
      if (typeof fetch !== 'function' || typeof ReadableStream !== 'function') {
        this.skip();
      }
    });

    beforeEach(async function () {
      received = 0;
      server = http.createServer((req, res) => {
        req.on('data', (chunk) => {
          received += chunk.length;
        });
        req.on('end', () => res.end('ok'));
        req.on('error', () => {});
      });

      await listen(server);
    });

    afterEach(async function () {
      await close(server);
    });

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

    it('should reject a streamed outbound body that exceeds maxBodyLength during upload', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/';

      await assert.rejects(
        axios.post(url, makeUploadStream(2048), {
          adapter: 'fetch',
          maxBodyLength: 1024,
          headers: {'Content-Type': 'application/octet-stream'}
        }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
          assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
          return true;
        }
      );

      assert.ok(received <= 1024, 'server should not receive more than maxBodyLength; got ' + received);
    });

    it('should enforce maxBodyLength on a stream even when a smaller Content-Length is declared', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/';

      await assert.rejects(
        // A caller-declared Content-Length that under-reports the real body
        // must not let an oversized stream slip past the limit.
        axios.post(url, makeUploadStream(8192), {
          adapter: 'fetch',
          maxBodyLength: 1024,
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

      assert.ok(received <= 1024, 'server should not receive more than maxBodyLength; got ' + received);
    });

    it('should not transmit a Node.js stream body larger than maxBodyLength', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/';

      await assert.rejects(
        axios.post(url, chunkReadable(2048), {
          adapter: 'fetch',
          maxBodyLength: CHUNK,
          headers: {'Content-Type': 'application/octet-stream'}
        }),
        (err) => {
          assert.ok(['ERR_BAD_REQUEST', 'ERR_NOT_SUPPORT'].includes(err.code), 'unexpected code ' + err.code);
          return true;
        }
      );

      await delay(100);

      assert.ok(received < 2048 * CHUNK, 'the oversized stream must not be fully transmitted, got ' + received);
    });

    it('should not trust an under-reported Content-Length header for a known-size body', async function () {
      const url = 'http://127.0.0.1:' + server.address().port + '/';

      await assert.rejects(
        axios.post(url, 'A'.repeat(4 * CHUNK), {
          adapter: 'fetch',
          maxBodyLength: CHUNK,
          headers: {'Content-Type': 'text/plain', 'Content-Length': '1'}
        }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
          assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
          return true;
        }
      );

      assert.strictEqual(received, 0);
    });

    it('should allow a streamed outbound body at or below maxBodyLength', async function () {
      const payloadLength = 1024;
      const url = 'http://127.0.0.1:' + server.address().port + '/';

      const res = await axios.post(url, makeUploadStream(payloadLength), {
        adapter: 'fetch',
        maxBodyLength: 1024,
        headers: {'Content-Type': 'application/octet-stream'}
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(received, payloadLength);
    });
  });
});
