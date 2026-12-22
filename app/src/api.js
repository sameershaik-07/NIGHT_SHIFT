import http from "node:http";
import crypto from "node:crypto";
import {
  validateTicket,
  rankTickets,
  staleTickets,
  STATUSES
} from "./tickets.js";
import { buildDigest, isEscalated } from "./handover.js";
import { clamp, fingerprint, formatDuration } from "./util.js";

function requestId() {
  return crypto.randomUUID().slice(0, 8);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid JSON payload"));
      }
    });
    req.on("error", reject);
  });
}

function sendError(res, status, message, id) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: message, requestId: id }));
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

export function createApp(store, options = {}) {
  const token = options.token ?? process.env.SHIFT_API_TOKEN ?? crypto.randomUUID();

  return http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const id = requestId();

    try {
      if (method === "GET" && path === "/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "handover",
          requestId: id,
          uptime: formatDuration(process.uptime() / 60)
        });
        return;
      }

      if (method === "GET" && path === "/tickets") {
        const status = url.searchParams.get("status");
        const limit = clamp(Number(url.searchParams.get("limit") ?? 50), 1, 100);
        let tickets = store.all();
        if (status) {
          tickets = tickets.filter((ticket) => ticket.status === status);
        }
        const ranked = rankTickets(tickets).slice(0, limit);
        sendJson(res, 200, { count: ranked.length, tickets: ranked });
        return;
      }

      if (method === "GET" && path === "/tickets/stale") {
        const stale = staleTickets(store.all(), new Date().toISOString());
        sendJson(res, 200, { count: stale.length, tickets: stale });
        return;
      }

      if (method === "GET" && path === "/handover") {
        const shift = url.searchParams.get("shift") ?? "night";
        const digest = buildDigest(store.all(), {
          nowIso: new Date().toISOString(),
          shift
        });
        sendJson(res, 200, { digest, generatedBy: id });
        return;
      }

      if (method === "POST" && path === "/tickets") {
        if (req.headers["x-shift-token"] !== token) {
          sendError(res, 401, "unauthorized", id);
          return;
        }
        const body = await readJson(req);
        const print = fingerprint(body);
        const existing = store.all().find((ticket) => ticket.fingerprint === print);
        if (existing) {
          sendJson(res, 200, { ticket: existing, requestId: id, deduplicated: true });
          return;
        }
        let validated;
        try {
          validated = validateTicket({
            ...body,
            createdAt: body.createdAt ?? new Date().toISOString()
          });
        } catch (error) {
          sendError(res, 400, error.message, id);
          return;
        }
        const ticket = store.create({ ...validated, fingerprint: print });
        sendJson(res, 201, { ticket, requestId: id });
        return;
      }

      const statusMatch = path.match(/^\/tickets\/(\d+)\/status$/);
      if (method === "POST" && statusMatch) {
        if (req.headers["x-shift-token"] !== token) {
          sendError(res, 401, "unauthorized", id);
          return;
        }
        const ticketId = Number(statusMatch[1]);
        const body = await readJson(req);
        if (body.status && !STATUSES.includes(body.status)) {
          sendError(res, 400, "unknown status", id);
          return;
        }
        const updated = store.update(ticketId, {
          status: body.status,
          owner: body.owner
        });
        if (!updated) {
          sendError(res, 404, "not found", id);
          return;
        }
        sendJson(res, 200, {
          ticket: updated,
          requestId: id,
          escalated: isEscalated(updated)
        });
        return;
      }

      sendError(res, 404, "not found", id);
    } catch (error) {
      const isBadJson = error.message === "invalid JSON payload";
      if (isBadJson) {
        sendError(res, 400, error.message, id);
      } else {
        sendError(res, 500, "internal error", id);
      }
    }
  });
}
