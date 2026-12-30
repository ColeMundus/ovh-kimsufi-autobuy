# OVH Kimsufi autobuyer

A Cloudflare Worker that checks OVHcloud US stock every minute and can order one dedicated server when it restocks. **Watch-only by default.** No dependencies or public HTTP endpoint.

The example targets a KS-1-B with 32 GB RAM, 2 × 4 TB HDD and 500 Mbps, first in Vint Hill, then Beauharnois. It expects $24/month plus $24 setup and allows up to $9.60 tax on the first payment.

## Give this to your agent

> Set up https://github.com/ColeMundus/ovh-kimsufi-autobuy following AGENTS.md. Start in watch mode. Verify the exact server, locations and price with me before enabling automatic payment.

## How it works

1. A cron trigger runs [worker.mjs](worker.mjs). It matches the datacenter, RAM and disks against fresh OVH inventory.
2. In buy mode it builds a cart, checks renewal, setup, add-ons and tax, then rechecks stock.
3. A shared [D1 row](schema.sql) locks before the payment request. If OVH returns an order ID, the Worker saves it and stops buying.

**Buy mode can charge your preferred payment method and start a recurring subscription.** If checkout times out, the lock stays sealed. Check [OVH orders](https://console.us.ovhcloud.com/) before trying again. Stopping the Worker does not cancel a server.

Run `node --test` with Node.js 24 for offline tests.
