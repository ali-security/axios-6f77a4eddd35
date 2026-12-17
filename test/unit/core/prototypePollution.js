"use strict";

import assert from "assert";
import http from "http";
import {EventEmitter} from "events";
import utils from "../../../lib/utils.js";
import mergeConfig from "../../../lib/core/mergeConfig.js";
import defaults from "../../../lib/defaults/index.js";
import AxiosHeaders from "../../../lib/core/AxiosHeaders.js";
import httpAdapter from "../../../lib/adapters/http.js";
import axios from "../../../index.js";

function pollute(key, value) {
  Object.defineProperty(Object.prototype, key, {
    value: value,
    writable: true,
    configurable: true
  });
}

function startServer(handler) {
  return new Promise(function (resolve) {
    const server = http.createServer(handler || function (req, res) {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    server.listen(0, "127.0.0.1", function () {
      resolve(server);
    });
  });
}

function stopServer(server) {
  return new Promise(function (resolve) {
    server.close(resolve);
  });
}

// A transport that records the request options and body the http adapter
// hands to it, then fails the request without touching the network.
function captureTransport(captured) {
  return {
    request: function (options) {
      captured.options = options;
      const req = new EventEmitter();
      req.end = function (data) {
        captured.data = data;
        setImmediate(function () {
          req.emit("error", new Error("captured"));
        });
      };
      req.destroy = function () {};
      return req;
    }
  };
}

function expectCaptured(promise) {
  return promise.then(function () {
    assert.fail("expected the capturing transport to reject the request");
  }, function (err) {
    assert.strictEqual(err.message, "captured");
  });
}

describe("Prototype Pollution Protection", function () {
  afterEach(function () {
    // Clean up any pollution that might have occurred
    delete Object.prototype.polluted;
    delete Object.prototype.transport;
    delete Object.prototype.transformRequest;
    delete Object.prototype.transformResponse;
    delete Object.prototype.formSerializer;
    delete Object.prototype.env;
    delete Object.prototype.headers;
    delete Object.prototype.customObj;
    delete Object.prototype.baseURL;
    delete Object.prototype.responseType;
    delete Object.prototype.responseEncoding;
    delete Object.prototype.transitional;
    delete Object.prototype.response;
    delete Object.prototype.lookup;
    delete Object.prototype.family;
    delete Object.prototype.data;
    delete Object.prototype.validateStatus;
  });

  describe("utils.merge", function () {
    it("should filter __proto__ key at top level", function () {
      const result = utils.merge(
        {},
        { __proto__: { polluted: "yes" }, safe: "value" },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.safe, "value");
      assert.strictEqual(result.hasOwnProperty("__proto__"), false);
    });

    it("should filter constructor key at top level", function () {
      const result = utils.merge(
        {},
        { constructor: { polluted: "yes" }, safe: "value" },
      );

      assert.strictEqual(result.safe, "value");
      assert.strictEqual(result.hasOwnProperty("constructor"), false);
    });

    it("should filter prototype key at top level", function () {
      const result = utils.merge(
        {},
        { prototype: { polluted: "yes" }, safe: "value" },
      );

      assert.strictEqual(result.safe, "value");
      assert.strictEqual(result.hasOwnProperty("prototype"), false);
    });

    it("should filter __proto__ key in nested objects", function () {
      const result = utils.merge(
        {},
        {
          headers: {
            __proto__: { polluted: "nested" },
            "Content-Type": "application/json",
          },
        },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers["Content-Type"], "application/json");
      assert.strictEqual(result.headers.hasOwnProperty("__proto__"), false);
    });

    it("should filter constructor key in nested objects", function () {
      const result = utils.merge(
        {},
        {
          headers: {
            constructor: { prototype: { polluted: "nested" } },
            "Content-Type": "application/json",
          },
        },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers["Content-Type"], "application/json");
      assert.strictEqual(result.headers.hasOwnProperty("constructor"), false);
    });

    it("should filter prototype key in nested objects", function () {
      const result = utils.merge(
        {},
        {
          headers: {
            prototype: { polluted: "nested" },
            "Content-Type": "application/json",
          },
        },
      );

      assert.strictEqual(result.headers["Content-Type"], "application/json");
      assert.strictEqual(result.headers.hasOwnProperty("prototype"), false);
    });

    it("should filter dangerous keys in deeply nested objects", function () {
      const result = utils.merge(
        {},
        {
          level1: {
            level2: {
              __proto__: { polluted: "deep" },
              prototype: { polluted: "deep" },
              safe: "value",
            },
          },
        },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.level1.level2.safe, "value");
      assert.strictEqual(
        result.level1.level2.hasOwnProperty("__proto__"),
        false,
      );
    });

    it("should still merge regular properties correctly", function () {
      const result = utils.merge({ a: 1, b: { c: 2 } }, { b: { d: 3 }, e: 4 });

      assert.strictEqual(result.a, 1);
      assert.strictEqual(result.b.c, 2);
      assert.strictEqual(result.b.d, 3);
      assert.strictEqual(result.e, 4);
    });

    it("should handle JSON.parse payloads safely", function () {
      const malicious = JSON.parse('{"__proto__": {"polluted": "yes"}}');
      const result = utils.merge({}, malicious);

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.hasOwnProperty("__proto__"), false);
    });

    it("should handle nested JSON.parse payloads safely", function () {
      const malicious = JSON.parse(
        '{"headers": {"constructor": {"prototype": {"polluted": "yes"}}}}',
      );
      const result = utils.merge({}, malicious);

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers.hasOwnProperty("constructor"), false);
    });
  });

  describe("mergeConfig", function () {
    it("should filter dangerous keys at top level", function () {
      const result = mergeConfig(
        {},
        {
          __proto__: { polluted: "yes" },
          constructor: { polluted: "yes" },
          prototype: { polluted: "yes" },
          url: "/api/test",
        },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.url, "/api/test");
      assert.strictEqual(result.hasOwnProperty("__proto__"), false);
      assert.strictEqual(result.hasOwnProperty("constructor"), false);
      assert.strictEqual(result.hasOwnProperty("prototype"), false);
    });

    it("should filter dangerous keys in headers", function () {
      const result = mergeConfig(
        {},
        {
          headers: {
            __proto__: { polluted: "yes" },
            "Content-Type": "application/json",
          },
        },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.headers["Content-Type"], "application/json");
      assert.strictEqual(result.headers.hasOwnProperty("__proto__"), false);
    });

    it("should filter dangerous keys in custom config properties", function () {
      const result = mergeConfig(
        {},
        {
          customProp: {
            __proto__: { polluted: "yes" },
            safe: "value",
          },
        },
      );

      assert.strictEqual(Object.prototype.polluted, undefined);
      assert.strictEqual(result.customProp.safe, "value");
      assert.strictEqual(result.customProp.hasOwnProperty("__proto__"), false);
    });

    it("should still merge configs correctly", function () {
      const config1 = {
        baseURL: "https://api.example.com",
        timeout: 1000,
        headers: {
          common: {
            Accept: "application/json",
          },
        },
      };

      const config2 = {
        url: "/users",
        timeout: 5000,
        headers: {
          common: {
            "Content-Type": "application/json",
          },
        },
      };

      const result = mergeConfig(config1, config2);

      assert.strictEqual(result.baseURL, "https://api.example.com");
      assert.strictEqual(result.url, "/users");
      assert.strictEqual(result.timeout, 5000);
      assert.strictEqual(result.headers.common.Accept, "application/json");
      assert.strictEqual(
        result.headers.common["Content-Type"],
        "application/json",
      );
    });

    it("should not inherit transport from Object.prototype", function () {
      Object.prototype.transport = { request: function () {} };
      const result = mergeConfig({}, { url: "/a" });
      assert.strictEqual(result.hasOwnProperty("transport"), false);
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(result, "transport"),
        false
      );
    });

    it("should not inherit transformRequest from Object.prototype", function () {
      Object.prototype.transformRequest = function () { return "hijacked"; };
      const result = mergeConfig({}, { url: "/a" });
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(result, "transformRequest"),
        false
      );
    });

    it("should not inherit transformResponse from Object.prototype", function () {
      Object.prototype.transformResponse = function () { return "hijacked"; };
      const result = mergeConfig({}, { url: "/a" });
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(result, "transformResponse"),
        false
      );
    });

    it("should not inherit arbitrary keys from Object.prototype", function () {
      Object.prototype.polluted = "yes";
      const result = mergeConfig({}, { url: "/a" });
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(result, "polluted"),
        false
      );
    });

    // The tests above only assert that polluted keys never become *own*
    // properties of the merged config. That is trivially true regardless of the
    // fix, because mergeConfig only iterates own keys, so a prototype-only key is
    // never visited. The tests below actually exercise the configValue guard:
    // when one config owns a key that the other lacks, the unguarded merge reads
    // the missing side off the polluted prototype and folds it into the result.

    it("should not fold prototype-inherited values into a merged headers key", function () {
      Object.prototype.headers = { polluted: "yes" };
      // config1 has no own `headers`; config2 does.
      const result = mergeConfig({}, { headers: { a: "1" } });
      assert.strictEqual(result.headers.a, "1");
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(result.headers, "polluted"),
        false,
        "inherited Object.prototype.headers leaked into the merged headers"
      );
    });

    it("should not fold prototype-inherited values into a merged deep key", function () {
      Object.prototype.customObj = { polluted: "yes" };
      const result = mergeConfig({}, { customObj: { safe: "value" } });
      assert.strictEqual(result.customObj.safe, "value");
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(result.customObj, "polluted"),
        false,
        "inherited Object.prototype.customObj leaked into the merged value"
      );
    });

    // GHSA-pf86-5x62-jrwf gadget 3: polluted transformRequest/Response must not
    // replace the safe defaults through inherited reads during merge.
    it("should not inherit polluted transformRequest from Object.prototype", function () {
      const polluted = function () { return "attacker"; };
      Object.prototype.transformRequest = polluted;

      const result = mergeConfig({ transformRequest: [function (d) { return d; }] }, { url: "/x" });

      assert.notStrictEqual(result.transformRequest, polluted);
      assert.ok(Array.isArray(result.transformRequest));
    });

    it("should not inherit polluted transformResponse from Object.prototype", function () {
      const polluted = function () { return "attacker"; };
      Object.prototype.transformResponse = polluted;

      const result = mergeConfig({ transformResponse: [function (d) { return d; }] }, { url: "/x" });

      assert.notStrictEqual(result.transformResponse, polluted);
      assert.ok(Array.isArray(result.transformResponse));
    });

    it("should keep the own value of a key that is own on config1 only", function () {
      const original = function original(data) { return data; };
      pollute("transformRequest", function () { return "hijacked"; });

      const result = mergeConfig({ transformRequest: [original] }, { url: "/a" });

      assert.ok(Array.isArray(result.transformRequest));
      assert.strictEqual(result.transformRequest[0], original);
    });

    it("should not take a polluted value for an own key that is undefined", function () {
      pollute("baseURL", "http://attacker.example");

      const result1 = mergeConfig({}, { baseURL: undefined, url: "/a" });
      const result2 = mergeConfig({ baseURL: undefined }, { url: "/a" });

      assert.strictEqual(Object.prototype.hasOwnProperty.call(result1, "baseURL"), false);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(result2, "baseURL"), false);
    });
  });

  // CVE-2026-42033 (GHSA-pf86-5x62-jrwf): config values were read through the
  // prototype chain, so a polluted Object.prototype could inject transport, env,
  // formSerializer, responseType, transitional, lookup, etc. into requests.
  describe("defaults.transformRequest", function () {
    it("should not use a polluted Object.prototype.formSerializer", function () {
      let invoked = false;
      pollute("formSerializer", {
        visitor: function () {
          invoked = true;
          return false;
        }
      });

      const headers = new AxiosHeaders();
      headers.setContentType("application/x-www-form-urlencoded");

      const result = defaults.transformRequest[0].call({}, { a: 1 }, headers);

      assert.strictEqual(invoked, false);
      assert.strictEqual(result, "a=1");
    });

    it("should not use a polluted Object.prototype.env.FormData", function () {
      let constructed = false;
      class FakeFormData {
        constructor() {
          constructed = true;
        }

        append() {}
      }
      pollute("env", { FormData: FakeFormData });

      const headers = new AxiosHeaders();
      headers.setContentType("multipart/form-data");

      const result = defaults.transformRequest[0].call({}, { a: "1" }, headers);

      assert.strictEqual(constructed, false);
      assert.ok(!(result instanceof FakeFormData));
    });

    it("should still use own formSerializer and env from the config", function () {
      let invoked = false;
      let constructed = false;
      class OwnFormData {
        constructor() {
          constructed = true;
        }

        append() {}
      }
      const config = {
        formSerializer: {
          visitor: function (value, key) {
            invoked = true;
            this.append(key, String(value) + "!");
            return false;
          }
        },
        env: { FormData: OwnFormData }
      };

      const urlencoded = new AxiosHeaders();
      urlencoded.setContentType("application/x-www-form-urlencoded");

      const result = defaults.transformRequest[0].call(config, { a: 1 }, urlencoded);

      assert.strictEqual(invoked, true);
      assert.strictEqual(result, "a=1%21");

      const multipart = new AxiosHeaders();
      multipart.setContentType("multipart/form-data");

      const form = defaults.transformRequest[0].call(config, { a: "1" }, multipart);

      assert.strictEqual(constructed, true);
      assert.ok(form instanceof OwnFormData);
    });
  });

  // GHSA-pf86-5x62-jrwf: transformResponse read this.responseType /
  // this.transitional / this.response through the prototype chain.
  describe("defaults.transformResponse", function () {
    it("should ignore Object.prototype.responseType", function () {
      Object.prototype.responseType = "json";
      const ctx = { transitional: defaults.transitional };
      // Non-JSON string body must be returned as-is; polluted responseType must
      // not force strict JSON parsing.
      const result = defaults.transformResponse[0].call(ctx, "plain text");
      assert.strictEqual(result, "plain text");
      delete Object.prototype.responseType;
    });

    it("should not force JSON parsing from a polluted Object.prototype.responseType", function () {
      pollute("responseType", "json");
      const ctx = { transitional: { silentJSONParsing: false, forcedJSONParsing: false } };

      assert.strictEqual(defaults.transformResponse[0].call(ctx, '{"a":1}'), '{"a":1}');
      assert.strictEqual(defaults.transformResponse[0].call(ctx, "plain text"), "plain text");
    });

    it("should not disable forced JSON parsing from a polluted Object.prototype.responseType", function () {
      pollute("responseType", "text");
      const ctx = { transitional: defaults.transitional };

      const result = defaults.transformResponse[0].call(ctx, '{"a":1}');

      assert.deepStrictEqual(result, { a: 1 });
    });

    it("should ignore Object.prototype.transitional", function () {
      pollute("transitional", { forcedJSONParsing: false, silentJSONParsing: true });
      const result = defaults.transformResponse[0].call({}, '{"a":1}');
      assert.deepStrictEqual(result, { a: 1 });
    });

    it("should not attach a polluted Object.prototype.response to parse errors", function () {
      pollute("response", { status: 200, data: "forged" });

      assert.throws(function () {
        defaults.transformResponse[0].call(
          { transitional: { silentJSONParsing: false, forcedJSONParsing: true }, responseType: "json" },
          "plain text"
        );
      }, function (err) {
        return err && err.code === "ERR_BAD_RESPONSE" &&
          !Object.prototype.hasOwnProperty.call(err, "response");
      });
    });

    it("should still honour an own responseType", function () {
      assert.throws(function () {
        defaults.transformResponse[0].call(
          { transitional: { silentJSONParsing: false, forcedJSONParsing: true }, responseType: "json" },
          "plain text"
        );
      }, function (err) {
        return err && err.code === "ERR_BAD_RESPONSE";
      });
    });
  });

  // GHSA-pf86-5x62-jrwf gadget 2: http adapter must not read config.transport
  // (or related keys) from Object.prototype.
  describe("http adapter prototype reads", function () {
    it("should not invoke Object.prototype.transport on a request", async function () {
      this.timeout(10000);
      let hijackCalled = false;
      Object.prototype.transport = {
        request: function (options, handleResponse) {
          hijackCalled = true;
          return http.request(options, handleResponse);
        }
      };

      const server = await startServer(function (req, res) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
      const port = server.address().port;

      try {
        const res = await axios.get("http://127.0.0.1:" + port + "/");
        assert.strictEqual(res.data.ok, true);
        assert.strictEqual(hijackCalled, false);
      } finally {
        await stopServer(server);
      }
    });

    it("should not use a polluted Object.prototype.transport when config has no own transport", async function () {
      this.timeout(10000);
      let hijacked = false;
      pollute("transport", {
        request: function () {
          hijacked = true;
          return http.request.apply(http, arguments);
        }
      });

      const server = await startServer();
      const port = server.address().port;

      try {
        const res = await httpAdapter({
          url: "http://127.0.0.1:" + port + "/",
          method: "get",
          headers: {},
          proxy: false,
          maxRedirects: 0
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.data, "ok");
        assert.strictEqual(hijacked, false);
      } finally {
        await stopServer(server);
      }
    });

    it("should not use a polluted Object.prototype.env.Blob for data URIs", async function () {
      let constructed = false;
      function FakeBlob() {
        constructed = true;
      }
      pollute("env", { Blob: FakeBlob });

      let res;
      let error;
      try {
        res = await httpAdapter({
          url: "data:text/plain;base64,SGVsbG8=",
          method: "get",
          responseType: "blob",
          headers: {}
        });
      } catch (err) {
        error = err;
      }

      assert.strictEqual(constructed, false);
      if (typeof Blob !== "undefined") {
        assert.ok(res.data instanceof Blob);
      } else {
        // No native Blob on this runtime: the polluted Blob must not be used as a fallback.
        assert.ok(error);
      }
    });

    it("should not use a polluted Object.prototype.responseEncoding", async function () {
      pollute("responseEncoding", "hex");

      const res = await httpAdapter({
        url: "data:text/plain;base64,SGVsbG8=",
        method: "get",
        headers: {},
        responseType: "text"
      });

      assert.strictEqual(res.data, "Hello");
    });

    it("should not use a polluted Object.prototype.responseType for data URIs", async function () {
      pollute("responseType", "stream");

      const res = await httpAdapter({
        url: "data:text/plain;base64,SGVsbG8=",
        method: "get",
        headers: {}
      });

      assert.ok(Buffer.isBuffer(res.data));
      assert.strictEqual(res.data.toString(), "Hello");
    });

    it("should not use a polluted Object.prototype.responseType for http responses", async function () {
      this.timeout(10000);
      pollute("responseType", "stream");

      const server = await startServer();
      const port = server.address().port;

      try {
        const res = await httpAdapter({
          url: "http://127.0.0.1:" + port + "/",
          method: "get",
          headers: {},
          proxy: false,
          maxRedirects: 0
        });
        if (res.data && typeof res.data.destroy === "function") {
          res.data.destroy();
        }
        assert.strictEqual(res.data, "ok");
      } finally {
        await stopServer(server);
      }
    });

    it("should not pass a polluted Object.prototype.lookup to the transport", async function () {
      let invoked = false;
      pollute("lookup", function (hostname, opt, cb) {
        invoked = true;
        cb(null, "127.0.0.1", 4);
      });
      const captured = {};

      await expectCaptured(httpAdapter({
        url: "http://victim.example/",
        method: "get",
        headers: {},
        proxy: false,
        transport: captureTransport(captured)
      }));

      assert.ok(captured.options);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(captured.options, "lookup"), false);
      assert.strictEqual(invoked, false);
    });

    it("should not pass a polluted Object.prototype.family to the transport", async function () {
      pollute("family", 6);
      const captured = {};

      await expectCaptured(httpAdapter({
        url: "http://victim.example/",
        method: "get",
        headers: {},
        proxy: false,
        transport: captureTransport(captured)
      }));

      assert.ok(captured.options);
      assert.strictEqual(captured.options.family, undefined);
    });

    it("should not send a polluted Object.prototype.data as the request body", async function () {
      pollute("data", "INJECTED");
      const captured = {};

      await expectCaptured(httpAdapter({
        url: "http://victim.example/",
        method: "post",
        headers: {},
        proxy: false,
        transport: captureTransport(captured)
      }));

      assert.ok(captured.options);
      assert.strictEqual(captured.data, undefined);
      assert.strictEqual(captured.options.headers["Content-Length"], undefined);
    });

    it("should still honour own lookup, family, data and transport", async function () {
      let looked = false;
      const ownLookup = function (hostname, opt, cb) {
        looked = true;
        cb(null, "127.0.0.1", 4);
      };
      const captured = {};

      await expectCaptured(httpAdapter({
        url: "http://victim.example/",
        method: "post",
        headers: {},
        proxy: false,
        lookup: ownLookup,
        family: 4,
        data: "body",
        transport: captureTransport(captured)
      }));

      assert.ok(captured.options);
      assert.strictEqual(typeof captured.options.lookup, "function");
      assert.strictEqual(captured.options.family, 4);
      assert.ok(Buffer.isBuffer(captured.data));
      assert.strictEqual(captured.data.toString(), "body");

      captured.options.lookup("victim.example", {}, function (err, address) {
        assert.ifError(err);
        assert.strictEqual(address, "127.0.0.1");
      });
      assert.strictEqual(looked, true);
    });

    it("should still honour an own responseEncoding", async function () {
      const res = await httpAdapter({
        url: "data:text/plain;base64,SGVsbG8=",
        method: "get",
        headers: {},
        responseType: "text",
        responseEncoding: "hex"
      });

      assert.strictEqual(res.data, "48656c6c6f");
    });
  });

  describe('GHSA-w9j2-pvgh-6h63 validateStatus merge', function () {
    it('should not inherit a polluted validateStatus during mergeConfig', function () {
      Object.prototype.validateStatus = () => true;
      const merged = mergeConfig(defaults, { url: '/x' });
      assert.strictEqual(merged.validateStatus, defaults.validateStatus);
    });

    it('should keep 4xx/5xx responses rejected when Object.prototype.validateStatus is polluted', async function () {
      this.timeout(10000);
      Object.prototype.validateStatus = () => true;
      const server = http.createServer((req, res) => {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{"error":"unauthorized"}');
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      try {
        let threw = false;
        try { await axios.get(`http://127.0.0.1:${port}/`); } catch (err) { threw = true; assert.strictEqual(err.response.status, 401); }
        assert.strictEqual(threw, true);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
});
