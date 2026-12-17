import assert from 'assert';
import shouldBypassProxy from '../../../lib/helpers/shouldBypassProxy.js';

const originalNoProxy = process.env.no_proxy;
const originalNOProxy = process.env.NO_PROXY;

const setNoProxy = (value) => {
  process.env.no_proxy = value;
  process.env.NO_PROXY = value;
};

afterEach(() => {
  if (originalNoProxy === undefined) {
    delete process.env.no_proxy;
  } else {
    process.env.no_proxy = originalNoProxy;
  }

  if (originalNOProxy === undefined) {
    delete process.env.NO_PROXY;
  } else {
    process.env.NO_PROXY = originalNOProxy;
  }
});

describe('helpers::shouldBypassProxy', () => {
  it('should bypass proxy for localhost with a trailing dot', () => {
    setNoProxy('localhost,127.0.0.1,::1');

    assert.strictEqual(shouldBypassProxy('http://localhost.:8080/'), true);
  });

  it('should bypass proxy for bracketed ipv6 loopback', () => {
    setNoProxy('localhost,127.0.0.1,::1');

    assert.strictEqual(shouldBypassProxy('http://[::1]:8080/'), true);
  });

  it('should support bracketed ipv6 entries in no_proxy', () => {
    setNoProxy('[::1]');

    assert.strictEqual(shouldBypassProxy('http://[::1]:8080/'), true);
  });

  it('should match wildcard and explicit ports', () => {
    setNoProxy('*.example.com,localhost:8080');

    assert.strictEqual(shouldBypassProxy('http://api.example.com/'), true);
    assert.strictEqual(shouldBypassProxy('http://localhost:8080/'), true);
    assert.strictEqual(shouldBypassProxy('http://localhost:8081/'), false);
  });

  it('should bypass proxy for 127.0.0.1 when no_proxy contains localhost', function () {
    setNoProxy('localhost');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.1:7777/'), true);
  });

  it('should bypass proxy for [::1] when no_proxy contains localhost', function () {
    setNoProxy('localhost');
    assert.strictEqual(shouldBypassProxy('http://[::1]:7777/'), true);
  });

  it('should bypass proxy for localhost when no_proxy contains 127.0.0.1', function () {
    setNoProxy('127.0.0.1');
    assert.strictEqual(shouldBypassProxy('http://localhost:7777/'), true);
  });

  it('should bypass proxy for localhost when no_proxy contains ::1', function () {
    setNoProxy('::1');
    assert.strictEqual(shouldBypassProxy('http://localhost:7777/'), true);
  });

  it('should bypass proxy for 127.0.0.0/8 subnet when no_proxy contains 127.0.0.1 (GHSA-pmwg-cvhr-8vh7)', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:9191/secret'), true);
    assert.strictEqual(shouldBypassProxy('http://127.0.0.100:9191/secret'), true);
    assert.strictEqual(shouldBypassProxy('http://127.1.2.3:9191/secret'), true);
    assert.strictEqual(shouldBypassProxy('http://127.255.255.254:9191/secret'), true);
  });

  it('should bypass proxy for 127.0.0.0/8 subnet when no_proxy contains localhost', function () {
    setNoProxy('localhost');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:7777/'), true);
    assert.strictEqual(shouldBypassProxy('http://127.1.2.3:7777/'), true);
  });

  it('should NOT bypass for non-loopback IPv4 addresses', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://128.0.0.1:9191/'), false);
    assert.strictEqual(shouldBypassProxy('http://126.255.255.255:9191/'), false);
    assert.strictEqual(shouldBypassProxy('http://10.0.0.1:9191/'), false);
    assert.strictEqual(shouldBypassProxy('http://192.168.1.1:9191/'), false);
  });

  it('should bypass proxy for full-form IPv6 loopback 0:0:0:0:0:0:0:1', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://[0:0:0:0:0:0:0:1]:8080/'), true);
  });

  it('should bypass proxy for IPv4-mapped IPv6 loopback ::ffff:127.0.0.1', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://[::ffff:127.0.0.1]:8080/'), true);
  });

  it('should treat 127.x.x.x as cross-equivalent to localhost and ::1', function () {
    setNoProxy('::1');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.5:7777/'), true);
  });

  it('should still respect explicit port mismatch on no_proxy entries', function () {
    setNoProxy('127.0.0.1:8080');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:8080/'), true);
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:9090/'), false);
  });

  it('should not bypass for hosts that merely contain 127 in other octets', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://10.0.0.127:8080/'), false);
    assert.strictEqual(shouldBypassProxy('http://200.127.0.1:8080/'), false);
  });

  // GHSA-g987-ghpm-49w8: request hostnames are canonicalized by the WHATWG URL
  // parser (punycode for IDN, compressed lowercase IPv6), so NO_PROXY entries
  // must be canonicalized the same way or the bypass policy silently fails.
  describe('equivalent host spellings in no_proxy entries', () => {
    it('should match equivalent host spellings in bypass entries', () => {
      [
        ['bücher.example', 'http://xn--bcher-kva.example/', true],
        ['xn--bcher-kva.example', 'http://bücher.example/', true],
        ['.bücher.example', 'http://child.xn--bcher-kva.example/', true],
        ['*.bücher.example:8080', 'http://child.bücher.example:8080/', true],
        ['*.bücher.example:8080', 'http://child.bücher.example:8081/', false],
        ['bücher.example', 'http://other.example/', false],
        ['[2001:0db8:0000:0000:0000:0000:0000:0001]', 'http://[2001:db8::1]/', true],
        ['2001:db8:0:0:0:0:0:1', 'http://[2001:db8::1]/', true],
        ['[2001:db8:0:0:0:0:0:1]:8080', 'http://[2001:db8::1]:8081/', false],
        ['[2001:db8::1]', 'http://[2001:db8::2]/', false],
      ].forEach(([entry, location, expected]) => {
        setNoProxy(entry);

        assert.strictEqual(shouldBypassProxy(location), expected, entry);
      });
    });

    it('should bypass proxy for a Unicode (IDN) no_proxy entry', () => {
      setNoProxy('internal.bücher.example');

      assert.strictEqual(shouldBypassProxy('http://internal.bücher.example/'), true);
      assert.strictEqual(shouldBypassProxy('http://internal.xn--bcher-kva.example/'), true);
    });

    it('should bypass proxy for a Unicode (IDN) no_proxy entry with a trailing dot', () => {
      setNoProxy('bücher.example.');

      assert.strictEqual(shouldBypassProxy('http://bücher.example/'), true);
    });

    it('should bypass proxy for an expanded IPv6 no_proxy entry with an explicit port', () => {
      setNoProxy('[2001:db8:0:0:0:0:0:1]:8080');

      assert.strictEqual(shouldBypassProxy('http://[2001:db8::1]:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://[2001:db8::1]:8081/'), false);
    });

    it('should bypass proxy for an uppercase zero-padded IPv6 no_proxy entry', () => {
      setNoProxy('FD00:0000:0000:0000:0000:0000:0000:00AB');

      assert.strictEqual(shouldBypassProxy('http://[fd00::ab]/'), true);
      assert.strictEqual(shouldBypassProxy('http://[fd00::ac]/'), false);
    });
  });

});
