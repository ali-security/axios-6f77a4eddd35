import assert from 'assert';
import AxiosTransformStream from '../../../lib/helpers/AxiosTransformStream.js';
import { runModuleInChildProcess } from '../../helpers/runModuleInChildProcess.js';

function collectChunks(options, size) {
  return new Promise(function (resolve, reject) {
    var stream = new AxiosTransformStream(options);
    var started = Date.now();
    var chunks = [];
    stream.on('data', function (chunk) {
      chunks.push({bytes: chunk.length, elapsed: Date.now() - started});
    });
    stream.on('error', reject);
    stream.on('end', function () {
      resolve(chunks);
    });
    stream.end(Buffer.alloc(size));
  });
}

function collectChunkSizes(options, size) {
  return new Promise(function (resolve, reject) {
    var stream = new AxiosTransformStream(options);
    var chunks = [];
    var progress = [];
    stream.on('data', function (chunk) {
      chunks.push(chunk.length);
    });
    stream.on('progress', function (loaded) {
      progress.push(loaded);
    });
    stream.on('error', reject);
    stream.on('end', function () {
      resolve({chunks: chunks, progress: progress});
    });
    stream.end(Buffer.alloc(size));
  });
}

describe('helpers::AxiosTransformStream', function () {
  [1, 100].forEach(function (tailSize) {
    it('keeps an unlimited stream tail of ' + tailSize + ' bytes in its original chunk', async function () {
      var result = await collectChunkSizes({chunkSize: 16}, 16 + tailSize);
      assert.deepStrictEqual(result.chunks, [16 + tailSize]);
      assert.deepStrictEqual(result.progress, [16 + tailSize]);
    });
  });

  it('retains a configured minimum tail size for unlimited streams', async function () {
    var result = await collectChunkSizes({chunkSize: 16, minChunkSize: 3}, 19);
    assert.deepStrictEqual(result.chunks, [19]);
    assert.deepStrictEqual(result.progress, [19]);
  });

  it('splits tails above the configured minimum', async function () {
    var result = await collectChunkSizes({chunkSize: 16, minChunkSize: 3}, 20);
    assert.deepStrictEqual(result.chunks, [16, 4]);
    assert.deepStrictEqual(result.progress, [16, 20]);
  });

  it('retains the explicitly disabled minimum tail size', async function () {
    var result = await collectChunkSizes({chunkSize: 16, minChunkSize: false}, 17);
    assert.deepStrictEqual(result.chunks, [16, 1]);
    assert.deepStrictEqual(result.progress, [16, 17]);
  });

  [25, 50].forEach(function (rate) {
    it('finishes output across short accounting windows at a rate of ' + rate, async function () {
      this.timeout(10000);
      var chunks = await collectChunks({maxRate: rate, timeWindow: 20}, 5);

      assert.ok(chunks.length > 1);
      assert.strictEqual(chunks[0].bytes, 1);
      assert.ok(chunks[1].elapsed >= 15);
      assert.strictEqual(
        chunks.reduce(function (bytes, chunk) {
          return bytes + chunk.bytes;
        }, 0),
        5
      );
    });
  });

  it('does not keep rescheduling a large chunk when maxRate is below 2 bytes per window', async function () {
    this.timeout(10000);
    var chunks = await collectChunks({maxRate: 100, timeWindow: 10}, 101);

    assert.strictEqual(
      chunks.reduce(function (bytes, chunk) {
        return bytes + chunk.bytes;
      }, 0),
      101
    );
  });

  it('stops transforming once the stream is destroyed', function (done) {
    var stream = new AxiosTransformStream({maxRate: 25, timeWindow: 20});
    var received = 0;
    stream.on('data', function (chunk) {
      received += chunk.length;
      stream.destroy();
    });
    stream.on('error', function () {});
    stream.on('close', function () {
      setTimeout(function () {
        assert.ok(received < 5);
        done();
      }, 100);
    });
    stream.end(Buffer.alloc(5));
  });

  [0.5, 1, 1.5].forEach(function (rate) {
    it('services a timer after the leading byte at a rate of ' + rate, function () {
      // This checks event-loop responsiveness before the first 500ms window
      // rolls over. Only the leading byte should be emitted before cleanup.
      var moduleURL = new URL('../../../lib/helpers/AxiosTransformStream.js', import.meta.url).href;
      var source =
        'import Transform from ' +
        JSON.stringify(moduleURL) +
        ';' +
        'var stream = new Transform({maxRate: ' +
        rate +
        '});' +
        'var bytes = 0; stream.on("data", function(chunk) {bytes += chunk.length;});' +
        'stream.end(Buffer.alloc(101));' +
        'setTimeout(function() { stream.destroy(); console.log(bytes); }, 30);';
      return runModuleInChildProcess(source).then(function (stdout) {
        assert.strictEqual(Number(stdout.trim()), 1);
      });
    });
  });
});
