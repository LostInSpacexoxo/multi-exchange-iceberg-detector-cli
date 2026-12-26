import { URLSearchParams } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import nock from "nock";
import { submit, template } from "../dist/orders.js";
import { fixtureMarket } from "../dist/scan.js";
import { exchanges } from "../dist/index.js";

nock.disableNetConnect();
const id = "12345";
const replies = {
  gateio: { id },
  kucoin: { code: "200000", data: { orderId: id } },
  coinbase: { success: true, success_response: { order_id: id } },
  hyperliquid: {
    status: "ok",
    response: {
      type: "order",
      data: { statuses: [{ resting: { oid: +id } }] },
    },
  },
  kraken: { error: [], result: { txid: [id] } },
  htx: { status: "ok", data: id },
  binance: { orderId: +id },
  bybit: { retCode: 0, result: { orderId: id } },
  okx: { code: "0", msg: "", data: [{ sCode: "0", ordId: id }] },
  bitget: { code: "00000", data: { orderId: id } },
};
const signatureHeaders = {
  gateio: "sign",
  kucoin: "kc-api-sign",
  coinbase: "authorization",
  kraken: "api-sign",
  bybit: "x-bapi-sign",
  okx: "ok-access-sign",
  bitget: "access-sign",
};
for (const exchange of exchanges)
  test(
    exchange + " signs a passive order with native SDK attribution",
    async (t) => {
      const pass = randomBytes(16).toString("hex");
      const auth = {
        apiKey: randomBytes(16).toString("hex"),
        apiSecret: randomBytes(32).toString("base64"),
        apiPass: pass,
        apiPassphrase: pass,
      };
      if (exchange === "coinbase")
        auth.apiSecret = generateKeyPairSync("ec", {
          namedCurve: "prime256v1",
        }).privateKey.export({ format: "pem", type: "sec1" });
      if (exchange === "hyperliquid")
        auth.privateKey = "0x" + randomBytes(32).toString("hex");
      const requests = [];
      nock(/https:\/\/.+/)
        .persist()
        .post(/.*/)
        .reply(function (path, body) {
          const headers = this.req.headers;
          const params = Object.fromEntries(
            new URL(path, "https://mock.invalid").searchParams,
          );
          if (typeof body === "string")
            body = Object.fromEntries(new URLSearchParams(body));
          if (body.type === "userRole") return [200, { role: "user" }];
          if (body.type === "maxBuilderFee") return [200, 100];
          requests.push({ body, headers, params });
          if (body.action?.type === "setReferrer")
            return [200, { status: "ok", response: { type: "default" } }];
          return [200, replies[exchange]];
        });
      t.after(() => nock.cleanAll());
      const order = template(
        { exchange, ...fixtureMarket(exchange, "BTC/USDT") },
        "buy",
        "60001",
        "0.0008",
        "123",
      );
      const result = await submit(order, auth);
      assert.equal(result, id);
      const { body, headers, params } = requests.find(
        (x) => x.body.action?.type !== "setReferrer",
      );
      if (signatureHeaders[exchange])
        assert.ok(headers[signatureHeaders[exchange]]);
      switch (exchange) {
        case "gateio":
          assert.equal(headers["x-gate-channel-id"], "gateapinode");
          assert.equal(body.time_in_force, "poc");
          break;
        case "kucoin":
          assert.equal(headers["kc-api-partner"], "NODESDK");
          assert.ok(headers["kc-api-partner-sign"]);
          assert.equal(body.postOnly, true);
          break;
        case "coinbase":
          assert.match(body.client_order_id, /^cbnode/);
          assert.equal(
            body.order_configuration.limit_limit_gtc.post_only,
            true,
          );
          break;
        case "hyperliquid": {
          assert.ok(body.signature.r);
          assert.deepEqual(body.action.builder, {
            b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
            f: 100,
          });
          assert.equal(body.action.orders[0].t.limit.tif, "Alo");
          assert.equal(
            requests.find((x) => x.body.action.type === "setReferrer")?.body
              .action.code,
            "SIEBLY",
          );
          break;
        }
        case "kraken":
          assert.equal(body.broker, "AA56 N84G TOOP ELJQ");
          assert.equal(body.oflags, "post");
          break;
        case "htx":
          assert.ok(params.Signature);
          assert.equal(body.channel_code, "AA8568bd0c");
          assert.equal(body.type, "buy-limit-maker");
          break;
        case "binance": {
          const data = { ...params, ...body };
          assert.ok(data.signature);
          assert.match(data.newClientOrderId, /^x-C5MUFJUJ/);
          assert.equal(data.type, "LIMIT_MAKER");
          break;
        }
        case "bybit":
          assert.equal(headers["x-referer"], "bybitapinode");
          assert.equal(body.timeInForce, "PostOnly");
          break;
        case "okx":
          assert.equal(body.tag, "159881cb7207BCDE");
          assert.equal(body.ordType, "post_only");
          break;
        case "bitget":
          assert.equal(headers["x-channel-api-code"], "hbnni");
          assert.equal(body.force, "post_only");
          break;
      }
    },
  );
