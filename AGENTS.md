# Set up the buyer

1. Run `node --test` on Node.js 24. Use a new module Worker with [worker.mjs](worker.mjs), a recent compatibility date, logs enabled and cron `* * * * *`. Leave `MODE` unset. Verify a scheduled run in the logs. Watch mode only reads public inventory.
2. Confirm the target against [OVH US Eco](https://eco.us.ovhcloud.com/) and [availability](https://api.us.ovhcloud.com/1.0/dedicated/server/datacenter/availabilities?planCode=26sk10b-v1-us). The example uses a US account, monthly billing, no OS and free hardware options. For another SKU, check the constants, add-on codes and required configuration in `prepare()`, quote descriptions and tests. Prices are in USD cents.
3. For automatic checkout, bind one persistent D1 database as `DB` and apply [schema.sql](schema.sql). All sites share that database. Never start a second live copy with a fresh database.
4. Use [OVH US API credentials](https://api.us.ovhcloud.com/createToken/) scoped to `POST /order/cart/*/assign`, `GET /order/cart/*/checkout` and `POST /order/cart/*/checkout`. Store the application key, application secret and consumer key as Worker secrets `OVH_AK`, `OVH_AS`, `OVH_CK`. Keep them out of chat, Git and logs.
5. Get explicit approval for one purchase, the locations, recurring price, setup, maximum tax, preferred payment method and deadline. Only then set `BUY_UNTIL` to the agreed UTC timestamp (ISO 8601 ending in Z) and `MODE=buy`. Remove `MODE` to return to watching.

Check `SELECT phase, site, order_id FROM guard WHERE id=1`. Pre-checkout errors can retry after five minutes. A sealed row means a charge may exist. A submitted row means OVH returned an order ID. Verify payment and delivery in OVH. Never clear the lock automatically.
