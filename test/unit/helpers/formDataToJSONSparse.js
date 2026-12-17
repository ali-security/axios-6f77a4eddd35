import assert from 'assert';
import formDataToJSON from '../../../lib/helpers/formDataToJSON.js';

function convertFields(entries) {
  var fields = Object.create({
    append: function () {},
    toString: function () {
      return '[object FormData]';
    },
    entries: function () {
      return entries[Symbol.iterator]();
    }
  });
  fields[Symbol.iterator] = fields.entries;
  return formDataToJSON(fields);
}

describe('helpers::formDataToJSON sparse indexes', function () {
  it('does not build a huge sparse array from a large numeric index', function () {
    var result = convertFields([['a[4294967294]', 'x']]);

    assert.ok(!Array.isArray(result.a));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), {a: {4294967294: 'x'}});
    assert.ok(JSON.stringify(result).length < 64);
  });
});
