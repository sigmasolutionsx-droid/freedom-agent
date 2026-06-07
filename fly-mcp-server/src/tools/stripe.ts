/**
 * Freedom Agent — Stripe Tools
 * Customers, payments, subscriptions, billing portal, refunds
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import Stripe from "stripe";

export function registerStripeTools(server: McpServer, stripeKey: string): void {
  const stripe = new Stripe(stripeKey, { apiVersion: "2025-02-24.acacia" });

  // ── stripe.list_customers ─────────────────────────────────────────────────
  server.registerTool(
    "stripe.list_customers",
    {
      title: "List Stripe Customers",
      description: "Search and list customers from Stripe. Filter by email or query string.",
      inputSchema: z.object({
        email:  z.string().email().optional().describe("Filter by exact email"),
        query:  z.string().optional().describe("Stripe search query (e.g. 'name:\"Jerry\"')"),
        limit:  z.number().int().min(1).max(100).default(25)
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async ({ email, query, limit }) => {
      try {
        let customers: Stripe.Customer[];
        if (query) {
          const res = await stripe.customers.search({ query, limit });
          customers = res.data;
        } else {
          const params: Stripe.CustomerListParams = { limit };
          if (email) params.email = email;
          const res = await stripe.customers.list(params);
          customers = res.data;
        }
        const out = customers.map(c => ({
          id: c.id, email: c.email, name: c.name, created: c.created,
          balance: c.balance, currency: c.currency,
          metadata: c.metadata
        }));
        return { content: [{ type: "text", text: JSON.stringify(out) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── stripe.get_customer ───────────────────────────────────────────────────
  server.registerTool(
    "stripe.get_customer",
    {
      title: "Get Customer Details",
      description: "Retrieve full customer record including subscriptions and payment methods.",
      inputSchema: z.object({
        customer_id: z.string().describe("Stripe customer ID (cus_...)")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ customer_id }) => {
      try {
        const customer = await stripe.customers.retrieve(customer_id, {
          expand: ["subscriptions", "default_source"]
        });
        return { content: [{ type: "text", text: JSON.stringify(customer) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── stripe.create_customer ────────────────────────────────────────────────
  server.registerTool(
    "stripe.create_customer",
    {
      title: "Create Stripe Customer",
      description: "Create a new customer record in Stripe.",
      inputSchema: z.object({
        email:    z.string().email(),
        name:     z.string().optional(),
        phone:    z.string().optional(),
        metadata: z.record(z.string()).optional().describe("Key-value metadata")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ email, name, phone, metadata }) => {
      const customer = await stripe.customers.create({ email, name, phone, metadata });
      return { content: [{ type: "text", text: JSON.stringify({ id: customer.id, email: customer.email }) }] };
    }
  );

  // ── stripe.list_subscriptions ─────────────────────────────────────────────
  server.registerTool(
    "stripe.list_subscriptions",
    {
      title: "List Subscriptions",
      description: "List active or all subscriptions, optionally filtered by customer.",
      inputSchema: z.object({
        customer_id: z.string().optional().describe("Filter by Stripe customer ID"),
        status:      z.enum(["active","canceled","past_due","trialing","all"]).default("active"),
        limit:       z.number().int().min(1).max(100).default(25)
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ customer_id, status, limit }) => {
      const params: Stripe.SubscriptionListParams = { limit };
      if (customer_id) params.customer = customer_id;
      if (status !== "all") params.status = status as Stripe.SubscriptionListParams.Status;

      const res = await stripe.subscriptions.list(params);
      const out = res.data.map(s => ({
        id: s.id, customer: s.customer, status: s.status,
        current_period_end: s.current_period_end,
        items: s.items.data.map(i => ({ price_id: i.price.id, product: i.price.product }))
      }));
      return { content: [{ type: "text", text: JSON.stringify(out) }] };
    }
  );

  // ── stripe.cancel_subscription ────────────────────────────────────────────
  server.registerTool(
    "stripe.cancel_subscription",
    {
      title: "Cancel Subscription",
      description: "Cancel a subscription immediately or at period end.",
      inputSchema: z.object({
        subscription_id: z.string().describe("Stripe subscription ID (sub_...)"),
        at_period_end:   z.boolean().default(true).describe("Cancel at end of billing period (true) or immediately")
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ subscription_id, at_period_end }) => {
      let result: Stripe.Subscription;
      if (at_period_end) {
        result = await stripe.subscriptions.update(subscription_id, { cancel_at_period_end: true });
      } else {
        result = await stripe.subscriptions.cancel(subscription_id);
      }
      return { content: [{ type: "text", text: JSON.stringify({ id: result.id, status: result.status, cancel_at_period_end: result.cancel_at_period_end }) }] };
    }
  );

  // ── stripe.create_payment_link ────────────────────────────────────────────
  server.registerTool(
    "stripe.create_payment_link",
    {
      title: "Create Payment Link",
      description: "Generate a Stripe payment link for a price ID.",
      inputSchema: z.object({
        price_id:   z.string().describe("Stripe Price ID (price_...)"),
        quantity:   z.number().int().min(1).default(1),
        metadata:   z.record(z.string()).optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ price_id, quantity, metadata }) => {
      const link = await stripe.paymentLinks.create({
        line_items: [{ price: price_id, quantity }],
        metadata: metadata ?? {}
      });
      return { content: [{ type: "text", text: JSON.stringify({ id: link.id, url: link.url }) }] };
    }
  );

  // ── stripe.create_refund ──────────────────────────────────────────────────
  server.registerTool(
    "stripe.create_refund",
    {
      title: "Issue Refund",
      description: "Refund a charge, partially or fully.",
      inputSchema: z.object({
        charge_id: z.string().describe("Stripe charge ID (ch_...)"),
        amount:    z.number().int().optional().describe("Amount in cents (omit for full refund)"),
        reason:    z.enum(["duplicate","fraudulent","requested_by_customer"]).optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ charge_id, amount, reason }) => {
      const params: Stripe.RefundCreateParams = { charge: charge_id };
      if (amount) params.amount = amount;
      if (reason) params.reason = reason;
      const refund = await stripe.refunds.create(params);
      return { content: [{ type: "text", text: JSON.stringify({ id: refund.id, status: refund.status, amount: refund.amount }) }] };
    }
  );

  // ── stripe.get_mrr ────────────────────────────────────────────────────────
  server.registerTool(
    "stripe.get_mrr",
    {
      title: "Get MRR Summary",
      description: "Calculate monthly recurring revenue from active subscriptions.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async () => {
      let mrr = 0;
      let hasMore = true;
      let startingAfter: string | undefined;

      while (hasMore) {
        const params: Stripe.SubscriptionListParams = { status: "active", limit: 100 };
        if (startingAfter) params.starting_after = startingAfter;
        const page = await stripe.subscriptions.list(params);

        for (const sub of page.data) {
          for (const item of sub.items.data) {
            const price = item.price;
            const amount = price.unit_amount ?? 0;
            if (price.recurring?.interval === "year") {
              mrr += Math.round(amount / 12);
            } else if (price.recurring?.interval === "month") {
              mrr += amount;
            }
          }
        }

        hasMore = page.has_more;
        if (page.data.length) startingAfter = page.data[page.data.length - 1].id;
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({ mrr_cents: mrr, mrr_dollars: (mrr / 100).toFixed(2) })
        }]
      };
    }
  );
}
