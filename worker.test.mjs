import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./worker.mjs";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
const price = (value) => ({ currencyCode: "USD", value });
const plan = "26sk10b-v1-us";
const ram = "ram-32g-ecc-2400",
  disk = "softraid-2x4000sa";
const name = "KS-1-B | Intel Xeon D-2123IT";
function offer(planCode, amount = 0) {
  return {
    planCode,
    prices: ["renew", "installation"].map((cap) => ({
      pricingMode: "default",
      capacities: [cap],
      duration: cap === "renew" ? "P1M" : "P0D",
      price: price(amount),
      priceInUcents: amount * 1e8,
    })),
  };
}

// Real SQLite, simulated D1 and OVH. No network calls.
function fixture(t, opts = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  t.after(() => db.close());
  const env = {
    MODE: "buy",
    BUY_UNTIL: new Date(Date.now() + 60000).toISOString(),
    OVH_AK: "mock",
    OVH_AS: "mock",
    OVH_CK: "mock",
    DB: {
      prepare(sql) {
        const q = db.prepare(sql);
        return { first: () => q.get(), bind: (...args) => ({ run: () => ({ meta: q.run(...args) }) }) };
      },
    },
  };
  const calls = [];
  let count = 0;
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    const path = url.split("/1.0")[1];
    const data = body && JSON.parse(body);
    calls.push({ path, method, data });
    const reply = (x) =>
      Response.json(x, { headers: { Date: new Date().toUTCString(), Age: opts.age ?? 0 } });
    if (path.startsWith("/dedicated/")) {
      if (!path.endsWith(plan)) return reply([]);
      const storage = opts.storage ?? disk;
      const availability = opts.lost && count++ > 0 ? "unavailable" : "1H-low";
      return reply([
        {
          fqn: [plan, ram, storage].join("."),
          planCode: plan,
          memory: ram,
          storage,
          datacenters: [{ datacenter: "vin", availability }],
        },
      ]);
    }
    if (path === "/order/cart") return reply({ cartId: "example-cart-id", items: [] });
    if (path.endsWith("/configuration")) return reply(data);
    if (path.endsWith("/assign")) return reply({});
    if (path.endsWith("/checkout")) {
      if (method === "POST") {
        if (opts.timeout) throw Error("timeout");
        return reply({ orderId: 42 });
      }
      return reply({
        prices: { withoutTax: price(48), tax: price(3), withTax: price(51) },
        details: [
          { quantity: 1, detailType: "INSTALLATION", description: name, totalPrice: price(24) },
          {
            quantity: 1,
            detailType: "DURATION",
            description: opts.description ?? name + " - 1 month",
            totalPrice: price(24),
          },
        ],
      });
    }
    if (method === "POST")
      return reply({
        itemId: ++id,
        settings: data,
        duration: "P1M",
        prices: [{ label: "TOTAL", price: price(data.itemId ? 0 : 24) }],
      });
    if (path.endsWith("/eco")) return reply([offer(plan, opts.rate ?? 24)]);
    if (path.includes("/options?"))
      return reply([
        offer(ram + "-" + plan),
        offer(disk + "-" + plan),
        offer("bandwidth-500-ks-gen0-us"),
      ]);
    return reply({ cartId: "example-cart-id", items: [1, 2, 3, 4] });
  });
  let id = 0;
  return {
    db,
    env,
    run: () => worker.scheduled({}, env),
    calls,
    orders: () => calls.filter((x) => x.method === "POST" && x.path.endsWith("/checkout")),
    state: () => db.prepare("SELECT * FROM guard").get(),
  };
}
test("default only reads public stock", async (t) => {
  const f = fixture(t);
  await worker.scheduled({}, {});
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every((c) => c.method === "GET" && c.path.startsWith("/dedicated/")));
});
test("expired, stale or wrong disk cannot open a cart", async (t) => {
  for (const opts of [{ age: 100 }, { storage: "softraid-2x500nvme" }, {}]) {
    const f = fixture(t, opts);
    if (!Object.keys(opts).length) f.env.BUY_UNTIL = "2020-01-01T00:00:00Z";
    await f.run();
    assert.ok(f.calls.every((c) => c.method === "GET"));
  }
});
for (const opts of [{ rate: 25 }, { description: "Wrong model" }, { lost: true }]) {
  test("refuses " + JSON.stringify(opts), async (t) => {
    const f = fixture(t, opts);
    await assert.rejects(f.run(), /rate changed|quantity or plan|stock lost/);
    assert.equal(f.orders().length, 0);
    assert.equal(f.state().phase, "ready");
  });
}
test("missing cart IDs with exact descriptions, concurrent and repeated runs", async (t) => {
  const f = fixture(t);
  await Promise.all([f.run(), f.run()]);
  f.db.exec(schema);
  await f.run();
  assert.equal(f.state().order_id, "42");
  assert.equal(f.orders().length, 1);
  assert.equal(f.orders()[0].data.autoPayWithPreferredPaymentMethod, true);
});
test("ambiguous checkout remains sealed", async (t) => {
  const f = fixture(t, { timeout: true });
  await assert.rejects(f.run(), /timeout/);
  f.db.exec(schema);
  f.db.exec("UPDATE guard SET lease=0");
  await f.run();
  assert.equal(f.state().phase, "sealed");
  assert.equal(f.orders().length, 1);
});
