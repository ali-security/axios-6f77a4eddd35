import assert from 'assert';
import buildURL from '../../../lib/helpers/buildURL.js';

describe('helpers::buildURL (prototype pollution)', function () {
  afterEach(function () {
    delete Object.prototype.encode;
    delete Object.prototype.serialize;
  });

  it('should ignore inherited serializer options', function () {
    let serializeInvoked = false;
    let encodeInvoked = false;

    Object.defineProperty(Object.prototype, 'serialize', {
      value() {
        serializeInvoked = true;
        return 'inherited=1';
      },
      configurable: true,
      writable: true
    });
    Object.defineProperty(Object.prototype, 'encode', {
      value() {
        encodeInvoked = true;
        return 'inherited';
      },
      configurable: true,
      writable: true
    });

    assert.strictEqual(buildURL('/foo', { value: 'a b' }, {}), '/foo?value=a+b');
    assert.strictEqual(serializeInvoked, false);
    assert.strictEqual(encodeInvoked, false);
  });

  it('should ignore inherited params serializer options', function () {
    Object.defineProperty(Object.prototype, 'encode', {
      value: function () {
        return 'polluted';
      },
      configurable: true,
      writable: true
    });
    Object.defineProperty(Object.prototype, 'serialize', {
      value: function () {
        return 'polluted=1';
      },
      configurable: true,
      writable: true
    });

    assert.strictEqual(buildURL('/foo', { a: 'b c' }, {}), '/foo?a=b+c');
  });

  it('should keep honoring own and class-provided serializer options', function () {
    class Serializer {
      serialize(params) {
        return 'custom=' + params.a;
      }
    }

    assert.strictEqual(buildURL('/foo', { a: 'b' }, new Serializer()), '/foo?custom=b');
    assert.strictEqual(buildURL('/foo', { a: 'b' }, { serialize: () => 'own=1' }), '/foo?own=1');
    assert.strictEqual(buildURL('/foo', { a: 'b' }, () => 'fn=1'), '/foo?fn=1');
  });
});
