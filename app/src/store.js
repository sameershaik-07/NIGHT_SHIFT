import fs from "node:fs";
import path from "node:path";
import { nextTicketNumber } from "./tickets.js";

/**
 * File-backed ticket store. Writes are atomic (tmp file + rename) so a crash
 * mid-write never leaves a truncated data file.
 */
export function createStore(filePath) {
  const tickets = new Map();
  let nextId = 1;

  function load() {
    try {
      if (!fs.existsSync(filePath)) {
        return;
      }
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw);
      for (const ticket of parsed.tickets ?? []) {
        tickets.set(ticket.id, ticket);
        nextId = Math.max(nextId, ticket.id + 1);
      }
    } catch (error) {
      console.warn(`handover store: ignoring unreadable data at ${filePath}: ${error.message}`);
    }
  }

  function save() {
    const payload = { tickets: [...tickets.values()] };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
    fs.renameSync(tmp, filePath);
  }

  return {
    load,
    save,
    all() {
      return [...tickets.values()];
    },
    get(id) {
      return tickets.get(id) ?? null;
    },
    create(ticket) {
      const record = {
        ...ticket,
        id: nextId++,
        number: ticket.number ?? nextTicketNumber([...tickets.values()])
      };
      tickets.set(record.id, record);
      save();
      return record;
    },
    update(id, patch) {
      const existing = tickets.get(id);
      if (!existing) {
        return null;
      }
      const cleanPatch = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined)
      );
      const updated = { ...existing, ...cleanPatch, id };
      tickets.set(id, updated);
      save();
      return updated;
    }
  };
}
