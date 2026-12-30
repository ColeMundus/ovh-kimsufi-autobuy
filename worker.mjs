const API = "https://api.us.ovhcloud.com/1.0";
const sites = [
  ["26sk10b-v1-us", "vin"],
  ["26sk10b-v1-ca", "bhs"],
];
const memory = "ram-32g-ecc-2400",
  disk = "softraid-2x4000sa";
const product = "KS-1-B | Intel Xeon D-2123IT";
const monthly = 2400,
  setup = 2400,
  maxTax = 960; // USD cents

function check(ok, why) {
  if (!ok) throw new Error(why);
}

function cents(price) {
  check(
    price?.currencyCode === "USD" && Number.isFinite(price.value) && price.value >= 0,
    "invalid money",
  );
  const value = Math.round(price.value * 100);
  check(Number.isSafeInteger(value) && price.value === value / 100, "fractional cents");
  return value;
}

async function call(path, payload, keys) {
  const method = payload === undefined ? "GET" : "POST",
    body = method === "POST" ? JSON.stringify(payload) : "";
  const url = API + path;
  const headers = { Accept: "application/json", "Cache-Control": "no-cache" };
  if (body) headers["Content-Type"] = "application/json";
  if (keys) {
    const now = String(Math.floor(Date.now() / 1000));
    const plain = [keys.OVH_AS, keys.OVH_CK, method, url, body, now].join("+");
    const hash = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(plain));
    headers["X-Ovh-Signature"] =
      "$1$" + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
    headers["X-Ovh-Timestamp"] = now;
    headers["X-Ovh-Application"] = keys.OVH_AK;
    headers["X-Ovh-Consumer"] = keys.OVH_CK;
  }
  const res = await fetch(url, {
    method,
    body: body || undefined,
    headers,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  check(res.ok, "http " + res.status);
  if (path.startsWith("/dedicated/")) {
    check(
      Math.abs(Date.now() - Date.parse(res.headers.get("Date"))) < 90000 &&
        Number(res.headers.get("Age") || 0) < 60,
      "stale",
    );
  }
  const raw = await res.text();
  return raw ? JSON.parse(raw) : null;
}

async function stock([plan, dc]) {
  const rows = await call("/dedicated/server/datacenter/availabilities?planCode=" + plan);
  return rows.some(
    (x) =>
      x.planCode === plan &&
      x.fqn === [plan, memory, disk].join(".") &&
      x.memory === memory &&
      x.storage === disk &&
      x.datacenters.some((d) => d.datacenter === dc && /^1H-(low|high|medium)$/.test(d.availability)),
  );
}

function prices(list, code, rent = 0, fee = 0) {
  const matches = list.filter((row) => row.planCode === code);
  check(matches.length === 1, "missing plan");
  for (const cap of ["installation", "renew"]) {
    const amount = cap === "renew" ? rent : fee;
    const p = matches[0].prices.filter(
      (v) => v.pricingMode === "default" && v.capacities.includes(cap),
    );
    check(
      p.length === 1 &&
        p[0].duration === (cap === "renew" ? "P1M" : "P0D") &&
        p[0].priceInUcents === amount * 1000000 &&
        cents(p[0].price) === amount &&
        (cap !== "renew" || p[0].maximumRepeat == null),
      "rate changed",
    );
  }
}

async function prepare([plan, dc]) {
  const cart = await call("/order/cart", { ovhSubsidiary: "US", description: "Single KS-1-B monthly" });
  check(/^[a-z0-9-]{12,80}$/i.test(cart.cartId) && cart.items.length === 0, "new cart");
  const base = "/order/cart/" + cart.cartId;
  const addons = [memory + "-" + plan, disk + "-" + plan, "bandwidth-500-ks-gen0-" + plan.slice(-2)];
  const [servers, options] = await Promise.all([
    call(base + "/eco"),
    call(base + "/eco/options?planCode=" + plan),
  ]);
  prices(servers, plan, monthly, setup);
  for (const code of addons) prices(options, code);
  async function add(planCode, itemId) {
    const item = await call(base + "/eco" + (itemId ? "/options" : ""), {
      duration: "P1M",
      planCode,
      pricingMode: "default",
      quantity: 1,
      itemId,
    });
    check(
      Number.isSafeInteger(item.itemId) &&
        item.itemId > 0 &&
        item.settings.planCode === planCode &&
        item.settings.quantity === 1 &&
        item.settings.pricingMode === "default" &&
        item.duration === "P1M" &&
        cents(item.prices.find((p) => p.label === "TOTAL")?.price) === (itemId ? 0 : monthly),
      "item mismatch",
    );
    return item.itemId;
  }
  const root = await add(plan);
  for (const [label, value] of Object.entries({
    dedicated_datacenter: dc,
    region: "united_states",
    dedicated_os: "none_64.en",
  })) {
    const v = await call(base + "/item/" + root + "/configuration", { label, value });
    check(v.label === label && v.value === value, "configuration mismatch");
  }
  const ids = [root];
  for (const code of addons) ids.push(await add(code, root));
  const cartNow = await call(base);
  check(
    cartNow.cartId === cart.cartId &&
      cartNow.items.length === 4 &&
      new Set(ids).size === 4 &&
      ids.every((id) => cartNow.items.includes(id)),
    "cart mismatch",
  );
  return { base, root };
}

function quote(order, root) {
  const p = order.prices;
  const net = cents(p.withoutTax),
    tax = cents(p.tax),
    gross = cents(p.withTax);
  check(net === monthly + setup && gross === net + tax && tax <= maxTax, "wrong total");
  check(Array.isArray(order.details) && order.details.length > 0, "missing breakdown");
  let fees = 0,
    rent = 0;
  for (const row of order.details) {
    const amount = cents(row.totalPrice);
    if (!amount) continue;
    const desc = product + (row.detailType === "DURATION" ? " - 1 month" : "");
    const id = row.cartItemID ?? row.cartItemId;
    check(
      row.quantity === 1 &&
        (id === root || (id == null && row.description === desc)) &&
        amount === (row.detailType === "DURATION" ? monthly : setup) &&
        ["DURATION", "INSTALLATION"].includes(row.detailType),
      "quantity or plan",
    );
    if (row.detailType === "INSTALLATION") fees += amount;
    else rent += amount;
  }
  check(fees === setup && rent === monthly, "unexpected breakdown");
}

// Only the final checkout can spend money. Never undo the seal on an error.
export default {
  async scheduled(event, env) {
    const live = env.MODE === "buy";
    const deadline = Date.parse(env.BUY_UNTIL);
    if (live) {
      check(Number.isFinite(deadline), "set BUY_UNTIL to an ISO timestamp");
      if (Date.now() >= deadline) return;
      check(
        [env.OVH_AK, env.OVH_AS, env.OVH_CK].every((x) => x?.trim()),
        "missing OVH secrets",
      );
      const guard = await env.DB.prepare("SELECT phase,lease FROM guard WHERE id=1").first();
      check(guard, "apply schema.sql first");
      if (guard.phase !== "ready" || guard.lease > Date.now()) return;
    }
    const results = await Promise.allSettled(sites.map(stock));
    const site = sites.find((_, i) => results[i].value === true);
    if (results.some((r) => r.status === "rejected")) console.warn("Inventory check incomplete");
    if (!live) {
      console.log("Watch only", site?.[1] ?? "no verified stock");
      return;
    }
    if (!site) return;

    const token = crypto.randomUUID();
    const update = async (sql, ...args) =>
      (
        await env.DB.prepare(sql)
          .bind(...args)
          .run()
      ).meta.changes === 1;
    const claimed = await update(
      "UPDATE guard SET token=?, lease=?, site=? WHERE id=1 AND phase='ready' AND lease<=?",
      token,
      Date.now() + 300000,
      site[1],
      Date.now(),
    );
    if (!claimed) return;

    const { base, root } = await prepare(site);
    await call(base + "/assign", {}, env);
    const review = await call(base + "/checkout", undefined, env);
    quote(review, root);
    check(await stock(site), "stock lost");
    check(Date.now() < deadline, "expired");
    const sealed = await update(
      "UPDATE guard SET phase='sealed' WHERE id=1 AND phase='ready' AND token=? AND lease>?",
      token,
      Date.now(),
    );
    if (!sealed) return;

    const receipt = await call(
      base + "/checkout",
      { autoPayWithPreferredPaymentMethod: true, waiveRetractationPeriod: false },
      env,
    );
    check(Number.isSafeInteger(receipt?.orderId) && receipt.orderId > 0, "check OVH before any retry");
    check(
      await update(
        "UPDATE guard SET phase='submitted',order_id=? WHERE id=1 AND phase='sealed' AND token=?",
        String(receipt.orderId),
        token,
      ),
      "check OVH order history",
    );
    console.log("Order submitted", site[1], receipt.orderId);
  },
};
