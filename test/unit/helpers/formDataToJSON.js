import assert from 'assert';
import axios from '../../../index.js';
import formDataToJSON from '../../../lib/helpers/formDataToJSON.js';
import AxiosError from '../../../lib/core/AxiosError.js';

describe('helpers::formDataToJSON', function () {
  before(function () {
    if (typeof FormData !== 'function') {
      this.skip();
    }
  });

  it('should throw AxiosError when a field path exceeds the default depth limit', function () {
    const formData = new FormData();

    formData.append('foo' + '[bar]'.repeat(101), '123');

    try {
      formDataToJSON(formData);
      assert.fail('Should have thrown');
    } catch (err) {
      assert.ok(err instanceof AxiosError, 'error must be AxiosError, not RangeError');
      assert.strictEqual(err.code, AxiosError.ERR_FORM_DATA_DEPTH_EXCEEDED);
      assert.ok(!(err instanceof RangeError));
    }
  });

  it('should throw AxiosError while tokenizing very deep field paths', function () {
    const formData = new FormData();

    formData.append('foo' + '[bar]'.repeat(10000), '123');

    try {
      formDataToJSON(formData);
      assert.fail('Should have thrown');
    } catch (err) {
      assert.ok(err instanceof AxiosError, 'error must be AxiosError, not RangeError');
      assert.strictEqual(err.code, AxiosError.ERR_FORM_DATA_DEPTH_EXCEEDED);
      assert.ok(!(err instanceof RangeError));
    }
  });

  it('should convert a field path at the default depth limit', function () {
    const formData = new FormData();

    formData.append('foo' + '[bar]'.repeat(100), '123');

    let value = formDataToJSON(formData).foo;

    for (let i = 0; i < 100; i++) {
      value = value.bar;
    }

    assert.strictEqual(value, '123');
  });

  it('should reject deeply nested field paths before adapter dispatch', async function () {
    const data = new FormData();
    let adapterCalled = false;

    data.append('foo' + '[bar]'.repeat(101), '123');

    let thrown;

    try {
      await axios.post('http://localhost/', data, {
        headers: { 'Content-Type': 'application/json' },
        adapter(adapterConfig) {
          adapterCalled = true;
          return Promise.resolve({
            data: null,
            status: 200,
            statusText: 'OK',
            headers: {},
            config: adapterConfig,
            request: {}
          });
        }
      });
    } catch (e) {
      thrown = e;
    }

    assert.ok(thrown instanceof AxiosError, 'must be AxiosError');
    assert.strictEqual(thrown.code, AxiosError.ERR_FORM_DATA_DEPTH_EXCEEDED);
    assert.strictEqual(adapterCalled, false);
  });
});

// Runs on every Node version (the global FormData only exists from Node 18 on):
// a minimal FormData-like iterable is enough to drive formDataToJSON.
describe('helpers::formDataToJSON (FormData-like source)', function () {
  function FormDataMock(entries) {
    this._entries = entries;
  }

  FormDataMock.prototype.append = function append() {};

  FormDataMock.prototype.toString = function toString() {
    return '[object FormData]';
  };

  FormDataMock.prototype[Symbol.iterator] = function iterator() {
    return this._entries[Symbol.iterator]();
  };

  FormDataMock.prototype.entries = FormDataMock.prototype[Symbol.iterator];

  const nestedName = (depth) => 'a' + '[x]'.repeat(depth);

  it('should convert nested field names', function () {
    const form = new FormDataMock([['user[name]', 'Jay']]);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(formDataToJSON(form))), {
      user: {
        name: 'Jay'
      }
    });
  });

  it('should reject deeply nested field names before the stack overflows', function () {
    const form = new FormDataMock([[nestedName(15000), 'value']]);

    assert.throws(
      () => formDataToJSON(form),
      (err) => err instanceof AxiosError && err.code === AxiosError.ERR_FORM_DATA_DEPTH_EXCEEDED
    );
  });
});
