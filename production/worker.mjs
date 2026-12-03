import { callInventoryWriteTool, inventoryToolsFor, inventoryWriteRoute, inventoryWriteTarget } from "../src/inventory-write-routes.mjs";

// source/src/auth.ts
var sessionCookie = "__Host-inventory_session";
var lifetime = 14 * 24 * 60 * 60;
var encoder = new TextEncoder();
function matchesKey(input2, key) {
  if (!key || input2.length !== key.length) return false;
  const actual = encoder.encode(input2);
  const expected = encoder.encode(key);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) difference |= (actual[i] ?? 0) ^ expected[i];
  return difference === 0;
}
function accounts(env) {
  return JSON.parse(env.INVENTORY_ACCOUNT_HASHES || "{}");
}
function encode(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
async function signature(payload, accountHash, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return encode(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload + "." + accountHash))));
}
async function getUser(request, env) {
  const value = request.headers.get("Cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(sessionCookie + "="))?.slice(sessionCookie.length + 1);
  if (!value || value.length > 1024 || !env.INVENTORY_SESSION_SIGNING_KEY) return null;
  const [payload, proof, extra] = value.split(".");
  if (!payload || !proof || extra !== void 0) return null;
  try {
    const decoded = atob(payload.replaceAll("-", "+").replaceAll("_", "/"));
    const { email, expires } = JSON.parse(decoded);
    if (typeof email !== "string" || !Number.isSafeInteger(expires) || expires <= Date.now()) return null;
    const hash = accounts(env)[email];
    if (typeof hash !== "string" || !matchesKey(proof, await signature(payload, hash, env.INVENTORY_SESSION_SIGNING_KEY))) return null;
    return { email };
  } catch {
    return null;
  }
}
async function authorize(input2, env) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  const reject = () => Response.json({ error: "\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E2B\u0E23\u0E37\u0E2D\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" }, { status: 401, headers });
  const email = typeof input2.email === "string" ? input2.email.trim().toLowerCase() : "";
  const password = typeof input2.password === "string" ? input2.password : "";
  if (!email || email.length > 254 || !password || password.length > 256 || !env.INVENTORY_SESSION_SIGNING_KEY) return reject();
  const accountHash = accounts(env)[email];
  const digest2 = await crypto.subtle.digest("SHA-256", encoder.encode(password));
  const hash = Array.from(new Uint8Array(digest2), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (typeof accountHash !== "string" || !matchesKey(hash, accountHash)) return reject();
  const payload = encode(JSON.stringify({ email, expires: Date.now() + lifetime * 1e3 }));
  const proof = await signature(payload, accountHash, env.INVENTORY_SESSION_SIGNING_KEY);
  headers.set("Set-Cookie", `${sessionCookie}=${payload}.${proof}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${lifetime}`);
  return Response.json({ ok: true }, { headers });
}
function signOut() {
  return Response.json({ ok: true }, { headers: {
    "Cache-Control": "no-store",
    "Set-Cookie": `${sessionCookie}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`
  } });
}

// source/src/procurement-store.ts
function procurementStore(database) {
  async function add(table, rows) {
    const records = rows.map((row) => ({ id: String(row.id || crypto.randomUUID()), row }));
    await database.batch(records.map(({ id, row }) => database.prepare(
      "INSERT INTO inventory_test_procurement(collection, id, record) VALUES (?, ?, ?) ON CONFLICT DO NOTHING"
    ).bind(table, id, JSON.stringify({ ...row, id }))));
    return records.map(({ id }) => id);
  }
  return {
    add,
    async get(table, ids, _options) {
      return Promise.all(ids.map(async (id) => {
        const row = await database.prepare(
          "SELECT record FROM inventory_test_procurement WHERE collection = ? AND id = ?"
        ).bind(table, id).first();
        return row ? JSON.parse(row.record) : null;
      }));
    },
    async list(table, options) {
      const { results } = await database.prepare(
        "SELECT id, record FROM inventory_test_procurement WHERE collection = ? AND id > ? ORDER BY id LIMIT ?"
      ).bind(table, options.nextToken ?? "", options.limit + 1).all();
      const page = results.slice(0, options.limit);
      return {
        items: page.map((row) => JSON.parse(row.record)),
        nextToken: results.length > options.limit ? page.at(-1)?.id : void 0
      };
    },
    tx: {
      add,
      async update(table, rows, _options) {
        const results = await database.batch(rows.map(({ id, record }) => database.prepare(
          "UPDATE inventory_test_procurement SET record = json_patch(record, ?) WHERE collection = ? AND id = ?"
        ).bind(JSON.stringify(record), table, id)));
        return results.map((result) => result.meta.changes === 1);
      }
    }
  };
}

// source/src/procurement.ts
var json = (data) => Response.json(data);
var error = (message, status) => Response.json({ error: message }, { status });
var INITIAL_BUYER_NAMES = ["\u0E19\u0E34\u0E15\u0E22\u0E32", "\u0E19\u0E31\u0E0A\u0E0A\u0E32", "\u0E2B\u0E19\u0E36\u0E48\u0E07\u0E24\u0E17\u0E31\u0E22", "\u0E01\u0E23\u0E01\u0E19\u0E01", "\u0E21\u0E19\u0E39\u0E28\u0E31\u0E01\u0E14\u0E34\u0E4C", "\u0E27\u0E23\u0E32\u0E22\u0E38", "\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E1E\u0E23\u0E23\u0E13", "\u0E1E\u0E31\u0E17\u0E18\u0E23\u0E34\u0E19\u0E17\u0E23\u0E4C", "\u0E23\u0E31\u0E15\u0E19\u0E32\u0E20\u0E23\u0E13\u0E4C", "\u0E1E\u0E28\u0E01\u0E23", "\u0E1E\u0E31\u0E0A\u0E23\u0E32\u0E1E\u0E23\u0E23\u0E13", "\u0E08\u0E34\u0E19\u0E15\u0E19\u0E32", "\u0E2A\u0E21\u0E24\u0E17\u0E31\u0E22", "\u0E2A\u0E38\u0E23\u0E0A\u0E32\u0E15\u0E34", "\u0E01\u0E31\u0E25\u0E22\u0E32\u0E23\u0E31\u0E15\u0E19\u0E4C", "\u0E1E\u0E34\u0E0A\u0E0D\u0E4C\u0E2A\u0E38\u0E01\u0E32\u0E19\u0E15\u0E4C", "\u0E2A\u0E38\u0E0A\u0E32\u0E15\u0E34"];
function procurement(database, owner) {
  const db = procurementStore(database);
  const invKey = (value) => "inv-" + value;
  const normalizeInventory = (value) => String(value ?? "").trim().replace(/[–—−]/g, "-").replace(/\s+/g, "").toUpperCase();
  const validInventory = (value) => /^\d{2}-\d{4,6}$/.test(value);
  const text = (v, max) => String(v ?? "").trim().slice(0, max);
  const email = (v) => text(v, 200).toLowerCase();
  const date2 = (v) => {
    const s = text(v, 10);
    if (!s) return "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E08\u0E32\u0E01\u0E1B\u0E0F\u0E34\u0E17\u0E34\u0E19");
    const [y, m, d] = s.split("-").map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d || y < 2020 || y > 2120) {
      throw new Error("\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07");
    }
    return s;
  };
  const todayIso = () => (/* @__PURE__ */ new Date()).toISOString();
  async function getStaffRows() {
    const all = [];
    let cursor;
    for (let i = 0; i < 4; i++) {
      const page = await db.list("procurement_staff_v1", { limit: 100, ...cursor ? { nextToken: cursor } : {} });
      all.push(...page.items);
      cursor = page.nextToken;
      if (!cursor) break;
    }
    return all;
  }
  async function managerAllowed(user) {
    const me = email(user?.email);
    if (me === owner) return true;
    if (!me) return false;
    const staff = await getStaffRows();
    return staff.some((s) => s.active && s.role === "manager" && email(s.email) === me);
  }
  function staffAllowed(user, record) {
    const me = email(user?.email);
    if (!me) return false;
    if (record.assignedEmail) return email(record.assignedEmail) === me;
    return Boolean(user?.name && text(user.name, 140) === record.assignedTo);
  }
  async function findProgress(inventory) {
    const [found] = await db.get("procurement_progress_v1", [invKey(inventory)], { consistent: true });
    return found;
  }
  async function patchProgress(inventory, change) {
    const id = invKey(inventory);
    if (!await findProgress(inventory)) {
      await db.tx.add("procurement_progress_v1", [{ id, inventory }]);
    }
    const [updated] = await db.tx.update("procurement_progress_v1", [
      { id, record: change }
    ], { patch: true });
    return updated;
  }
  async function listProgress() {
    const records = [];
    let cursor;
    for (let i = 0; i < 12; i++) {
      const page = await db.list("procurement_progress_v1", {
        limit: 250,
        ...cursor ? { nextToken: cursor } : {}
      });
      records.push(...page.items);
      cursor = page.nextToken;
      if (!cursor) break;
    }
    return json({ items: records, hasMore: Boolean(cursor), manualTracking: true });
  }
  async function listStaff() {
    let staff = await getStaffRows();
    if (staff.length === 0) {
      await db.add("procurement_staff_v1", INITIAL_BUYER_NAMES.map((name) => ({
        name,
        email: "",
        role: "buyer",
        active: true,
        updatedAt: todayIso(),
        updatedBy: "initial-roster"
      })));
      staff = await getStaffRows();
    }
    return json({ items: staff.filter((s) => s.active !== false).sort((a, b) => a.name.localeCompare(b.name, "th")) });
  }
  async function saveStaff(body2, user) {
    if (!await managerAllowed(user)) return error("\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E2B\u0E31\u0E27\u0E2B\u0E19\u0E49\u0E32\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D\u0E2B\u0E23\u0E37\u0E2D\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19\u0E17\u0E35\u0E48\u0E08\u0E31\u0E14\u0E01\u0E32\u0E23\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E44\u0E14\u0E49", 403);
    const b = body2 || {};
    const id = text(b.id, 100);
    const name = text(b.name, 140);
    const memberEmail = email(b.email);
    const role = b.role === "manager" ? "manager" : "buyer";
    if (!name || name.length < 2) return error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48", 400);
    if (memberEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(memberEmail)) return error("\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    if (role === "manager" && email(user?.email) !== owner) return error("\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25\u0E23\u0E30\u0E1A\u0E1A\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19\u0E17\u0E35\u0E48\u0E41\u0E15\u0E48\u0E07\u0E15\u0E31\u0E49\u0E07\u0E2B\u0E31\u0E27\u0E2B\u0E19\u0E49\u0E32\u0E44\u0E14\u0E49", 403);
    const all = await getStaffRows();
    if (all.some((s) => s.name === name && s.id !== id)) return error("\u0E21\u0E35\u0E0A\u0E37\u0E48\u0E2D\u0E19\u0E35\u0E49\u0E2D\u0E22\u0E39\u0E48\u0E43\u0E19\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E41\u0E25\u0E49\u0E27", 409);
    if (memberEmail && all.some((s) => email(s.email) === memberEmail && s.id !== id)) return error("\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E19\u0E35\u0E49\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E01\u0E31\u0E1A\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E2D\u0E37\u0E48\u0E19\u0E41\u0E25\u0E49\u0E27", 409);
    const record = { name, email: memberEmail, role, active: b.active !== false, updatedAt: todayIso(), updatedBy: email(user?.email) };
    if (id) {
      if (!all.some((s) => s.id === id)) return error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48", 404);
      const [ok] = await db.tx.update("procurement_staff_v1", [{ id, record }], { patch: true });
      return ok ? json({ ok: true, id }) : error("\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08", 409);
    }
    const [createdId] = await db.add("procurement_staff_v1", [record]);
    return createdId ? json({ ok: true, id: createdId }) : error("\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08", 500);
  }
  async function assignProgress(body2, user) {
    if (!await managerAllowed(user)) return error("\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E2B\u0E31\u0E27\u0E2B\u0E19\u0E49\u0E32\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D\u0E2B\u0E23\u0E37\u0E2D\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19\u0E17\u0E35\u0E48\u0E21\u0E2D\u0E1A\u0E2B\u0E21\u0E32\u0E22\u0E07\u0E32\u0E19\u0E44\u0E14\u0E49", 403);
    const b = body2 || {};
    const inventory = normalizeInventory(b.inventory);
    const staffId = text(b.staffId, 100);
    if (!validInventory(inventory)) return error("\u0E40\u0E25\u0E02 Inventory \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    const [person] = await db.get("procurement_staff_v1", [staffId]);
    if (!person || person.active === false || person.role !== "buyer") return error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D\u0E08\u0E32\u0E01\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23", 400);
    const old = await findProgress(inventory);
    if (old?.assignedTo === person.name && email(old.assignedEmail) === email(person.email)) return json({ ok: true, inventory, unchanged: true });
    const ok = await patchProgress(inventory, {
      inventory,
      assignedTo: person.name,
      assignedEmail: email(person.email),
      assignedAt: todayIso(),
      assignedBy: email(user?.email),
      acceptedAt: "",
      acceptedBy: "",
      updatedAt: todayIso(),
      updatedBy: email(user?.email)
    });
    return ok ? json({ ok: true, inventory }) : error("\u0E21\u0E2D\u0E1A\u0E2B\u0E21\u0E32\u0E22\u0E07\u0E32\u0E19\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E42\u0E2B\u0E25\u0E14\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E2B\u0E21\u0E48", 409);
  }
  async function acceptProgress(body2, user) {
    const b = body2 || {};
    const inventory = normalizeInventory(b.inventory);
    if (!validInventory(inventory)) return error("\u0E40\u0E25\u0E02 Inventory \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    const old = await findProgress(inventory);
    if (!old?.assignedTo) return error("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E01\u0E32\u0E23\u0E21\u0E2D\u0E1A\u0E2B\u0E21\u0E32\u0E22\u0E07\u0E32\u0E19\u0E19\u0E35\u0E49", 400);
    if (!staffAllowed(user, old)) return error("\u0E1A\u0E31\u0E0D\u0E0A\u0E35\u0E19\u0E35\u0E49\u0E44\u0E21\u0E48\u0E15\u0E23\u0E07\u0E01\u0E31\u0E1A\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E17\u0E35\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A\u0E21\u0E2D\u0E1A\u0E2B\u0E21\u0E32\u0E22 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2B\u0E49\u0E2B\u0E31\u0E27\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E41\u0E25\u0E30\u0E2D\u0E35\u0E40\u0E21\u0E25", 403);
    if (old.acceptedAt) return json({ ok: true, alreadyAccepted: true });
    const ok = await patchProgress(inventory, {
      acceptedAt: todayIso(),
      acceptedBy: email(user?.email),
      updatedAt: todayIso(),
      updatedBy: email(user?.email)
    });
    return ok ? json({ ok: true }) : error("\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E23\u0E31\u0E1A\u0E07\u0E32\u0E19\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08", 409);
  }
  const dateFields = [
    "specificationSentAt",
    "specificationReturnedAt",
    "directorSentAt",
    "directorReturnedAt",
    "purchaseOrderDate",
    "deliveryDueDate",
    "deliveredAt",
    "inspectedAt",
    "resultSentAt",
    "resultReturnedAt",
    "sentToFinanceAt"
  ];
  const textFields = [
    "requestNo",
    "fileNo",
    "projectNo",
    "fileNo2",
    "purchaseOrderNo",
    "procurementMethod",
    "supplier",
    "note"
  ];
  async function saveProgressDetails(body2, user) {
    const b = body2 || {};
    const inventory = normalizeInventory(b.inventory);
    if (!validInventory(inventory)) return error("\u0E40\u0E25\u0E02 Inventory \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    const old = await findProgress(inventory);
    if (!old?.assignedTo) return error("\u0E43\u0E2B\u0E49\u0E2B\u0E31\u0E27\u0E2B\u0E19\u0E49\u0E32\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D\u0E21\u0E2D\u0E1A\u0E2B\u0E21\u0E32\u0E22\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E01\u0E48\u0E2D\u0E19", 400);
    const isManager = await managerAllowed(user);
    if (!isManager && !staffAllowed(user, old)) return error("\u0E41\u0E01\u0E49\u0E44\u0E02\u0E44\u0E14\u0E49\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E40\u0E08\u0E49\u0E32\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E1C\u0E39\u0E49\u0E23\u0E31\u0E1A\u0E21\u0E2D\u0E1A\u0E2B\u0E21\u0E32\u0E22\u0E2B\u0E23\u0E37\u0E2D\u0E2B\u0E31\u0E27\u0E2B\u0E19\u0E49\u0E32\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D", 403);
    if (!old.acceptedAt && !isManager) return error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E34\u0E4A\u0E01\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E23\u0E31\u0E1A\u0E07\u0E32\u0E19\u0E01\u0E48\u0E2D\u0E19\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D", 400);
    const patch = {};
    try {
      for (const k of dateFields) {
        if (Object.prototype.hasOwnProperty.call(b, k)) patch[k] = date2(b[k]);
      }
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : "\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    }
    for (const k of textFields) {
      if (Object.prototype.hasOwnProperty.call(b, k)) patch[k] = text(b[k], k === "note" ? 2e3 : 250);
    }
    if (Object.prototype.hasOwnProperty.call(b, "purchaseAmount")) {
      const amount = b.purchaseAmount === "" || b.purchaseAmount == null ? null : Number(b.purchaseAmount);
      if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > 1e11)) return error("\u0E27\u0E07\u0E40\u0E07\u0E34\u0E19\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
      patch.purchaseAmount = amount;
    }
    if (patch.deliveredAt && patch.purchaseOrderDate && patch.deliveredAt < patch.purchaseOrderDate) return error("\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E2A\u0E48\u0E07\u0E21\u0E2D\u0E1A\u0E15\u0E49\u0E2D\u0E07\u0E44\u0E21\u0E48\u0E01\u0E48\u0E2D\u0E19\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E43\u0E1A\u0E2A\u0E31\u0E48\u0E07\u0E0B\u0E37\u0E49\u0E2D", 400);
    if (patch.inspectedAt && patch.deliveredAt && patch.inspectedAt < patch.deliveredAt) return error("\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E15\u0E23\u0E27\u0E08\u0E23\u0E31\u0E1A\u0E15\u0E49\u0E2D\u0E07\u0E44\u0E21\u0E48\u0E01\u0E48\u0E2D\u0E19\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E2A\u0E48\u0E07\u0E21\u0E2D\u0E1A", 400);
    patch.updatedAt = todayIso();
    patch.updatedBy = email(user?.email);
    const ok = await patchProgress(inventory, patch);
    return ok ? json({ ok: true }) : error("\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E31\u0E14\u0E0B\u0E37\u0E49\u0E2D\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08", 409);
  }
  return { listProgress, listStaff, saveStaff, assignProgress, acceptProgress, saveProgressDetails };
}

// source/src/read-api.mjs
var TABLE = "inventory_test_register";
var YEAR = "(CASE WHEN received_year < 100 THEN received_year + 1957 WHEN received_year > 2400 THEN received_year - 543 ELSE received_year END)";
var DATE = `printf('%04d-%02d-%02d', ${YEAR}, received_month, received_day)`;
var FY = `(${YEAR} + CASE WHEN received_month >= 10 THEN 544 ELSE 543 END)`;
var FUND_YEAR = "(CASE WHEN trim(fund_year) GLOB '[0-9][0-9]' THEN CAST(fund_year AS INTEGER)+2500 WHEN trim(fund_year) GLOB '[0-9][0-9][0-9][0-9]' THEN CASE WHEN CAST(fund_year AS INTEGER)<2400 THEN CAST(fund_year AS INTEGER)+543 ELSE CAST(fund_year AS INTEGER) END ELSE NULL END)";
var COLUMNS = `CAST(id AS TEXT) AS id, seq, inventory_no AS inventory, item, unit, keyed,
  received_day AS day, received_month AS month, received_year AS year, ${DATE} AS receivedDate,
  category, fund, fund_year AS fundYear, ${FY} AS fiscalYear, amount, note, officer, source`;
var response = (data, status = 200, extra = {}) => Response.json(data, { status, headers: {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  ...extra
} });
var bad = (message) => {
  throw new Error(message);
};
function integer(value, name, min, max) {
  if (!/^\d+$/.test(value ?? "")) bad(`Invalid ${name}`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) bad(`Invalid ${name}`);
  return n;
}
function date(value, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) bad(`Invalid ${name}: use YYYY-MM-DD (CE)`);
  const d = /* @__PURE__ */ new Date(value + "T00:00:00Z");
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value || Number(value.slice(0, 4)) < 1900 || Number(value.slice(0, 4)) > 2200) bad(`Invalid ${name}`);
  return value;
}
function year(value, name) {
  const y = integer(value, name, 0, 2700);
  if (value.length === 2) return y + 2500;
  if (value.length !== 4 || y < 1900) bad(`Invalid ${name}`);
  return y < 2400 ? y + 543 : y;
}
function filters(params, daily) {
  const allowed = /* @__PURE__ */ new Set(["q", "inventory", "item", "unit", "fund", "fundYear", "fiscalYear", "receivedDate", "from", "to", "date", "page", "pageSize"]);
  for (const [name] of params) {
    if (!allowed.has(name)) bad(`Unknown parameter: ${name}`);
    if (params.getAll(name).length !== 1) bad(`Repeated parameter: ${name}`);
  }
  if (!daily && params.has("date")) bad("date is only supported by /daily; use receivedDate");
  if (daily && (!params.get("date") || params.has("receivedDate") || params.has("from") || params.has("to"))) bad("Daily requires date; do not combine with other dates");
  const clauses = ["status = 'active'"];
  const args = [];
  const add = (sql, ...values) => {
    clauses.push(sql);
    args.push(...values);
  };
  for (const [name, column] of [["inventory", "inventory_no"], ["item", "item"], ["unit", "unit"], ["fund", "fund"]]) {
    if (!params.has(name)) continue;
    const value = params.get(name).trim();
    if (!value || value.length > 200) bad(`Invalid ${name}`);
    add(`instr(lower(${column}), lower(?)) > 0`, value);
  }
  if (params.has("q")) {
    const q = params.get("q").trim();
    if (!q || q.length > 200) bad("Invalid q");
    const columns = ["inventory_no", "item", "unit", "fund", "note", "officer"];
    add("(" + columns.map((c) => `instr(lower(${c}), lower(?)) > 0`).join(" OR ") + ")", ...columns.map(() => q));
  }
  if (params.has("fundYear")) add(`${FUND_YEAR} = ?`, year(params.get("fundYear"), "fundYear"));
  if (params.has("fiscalYear")) add(`${FY} = ?`, year(params.get("fiscalYear"), "fiscalYear"));
  const received = daily ? params.get("date") : params.get("receivedDate");
  if (received !== null) {
    if (params.has("from") || params.has("to")) bad("Use receivedDate or from/to, not both");
    add(`${DATE} = ?`, date(received, daily ? "date" : "receivedDate"));
  }
  for (const [name, op] of [["from", ">="], ["to", "<="]]) if (params.has(name)) add(`${DATE} ${op} ?`, date(params.get(name), name));
  if (params.has("from") && params.has("to") && params.get("from") > params.get("to")) bad("from must not be after to");
  const page = params.has("page") ? integer(params.get("page"), "page", 1, 1e6) : 1;
  const pageSize = params.has("pageSize") ? integer(params.get("pageSize"), "pageSize", 1, 500) : 100;
  return { where: "WHERE " + clauses.join(" AND "), args, page, pageSize };
}
async function authenticated(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") ?? "");
  if (!match || !/^[a-f0-9]{64}$/.test(env.INVENTORY_READ_TOKEN_SHA256 ?? "")) return false;
  const digest2 = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(match[1]));
  const hex = Array.from(new Uint8Array(digest2), (b) => b.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= hex.charCodeAt(i) ^ env.INVENTORY_READ_TOKEN_SHA256.charCodeAt(i);
  return diff === 0;
}
async function readApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/api/v1" && !path.startsWith("/api/v1/")) return null;
  if (!await authenticated(request, env)) return response({ error: "Unauthorized" }, 401, { "WWW-Authenticate": 'Bearer realm="inventory-read"' });
  if (request.method !== "GET") return response({ error: "Read-only API: only GET is allowed" }, 405, { Allow: "GET" });
  if (!["/api/v1/inventory", "/api/v1/daily", "/api/v1/summary"].includes(path)) return response({ error: "Not found" }, 404);
  let f;
  try {
    f = filters(url.searchParams, path === "/api/v1/daily");
  } catch (e) {
    return response({ error: e.message }, 400);
  }
  const { where, args, page, pageSize } = f;
  try {
    if (path === "/api/v1/summary") {
      const summary = await env.DB.prepare(`SELECT COUNT(*) AS total, ROUND(COALESCE(SUM(amount),0),2) AS totalAmount,
        COUNT(DISTINCT unit) AS unitCount, MIN(${DATE}) AS firstReceivedDate, MAX(${DATE}) AS lastReceivedDate FROM ${TABLE} ${where}`).bind(...args).first();
      return response({ ...summary, source: "Cloudflare Inventory", readOnly: true });
    }
    const [count, rows] = await env.DB.batch([
      env.DB.prepare(`SELECT COUNT(*) AS total FROM ${TABLE} ${where}`).bind(...args),
      env.DB.prepare(`SELECT ${COLUMNS} FROM ${TABLE} ${where} ORDER BY ${YEAR}, received_month, received_day, seq, id LIMIT ? OFFSET ?`).bind(...args, pageSize, (page - 1) * pageSize)
    ]);
    const total = count.results[0].total;
    return response({ items: rows.results, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), source: "Cloudflare Inventory", readOnly: true });
  } catch {
    return response({ error: "Inventory read failed" }, 500);
  }
}

// source/src/inventory-mcp.mjs
var ORIGIN = "https://uttaradit-inventory.manoosaki65.workers.dev";
var RESOURCE = ORIGIN + "/mcp";
var SCOPE = "inventory:read";
var TABLE2 = "inventory_mcp_oauth";
var now = () => Math.floor(Date.now() / 1e3);
var random = () => {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
var digest = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");
var challenge = async (s) => {
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
var json2 = (d, status = 200, headers = {}) => Response.json(d, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
var fail = (error3, status = 400) => json2({ error: error3 }, status);
var escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
var html = (body2, callback) => new Response(`<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15 Inventory \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A ChatGPT</title><main><h1>Inventory \u2192 ChatGPT</h1>${body2}</main></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": `default-src 'none'; form-action 'self'${callback ? ' ' + callback.origin + callback.pathname : ''}; base-uri 'none'; frame-ancestors 'none'`, "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" } });
function validRedirect(value) {
  try {
    const u = new URL(value);
    return u.origin === "https://chatgpt.com" && !u.hash && !u.username && !u.password && (u.pathname === "/connector_platform_oauth_redirect" || u.pathname === "/oauth/callback" || /^\/connector\/oauth\/[a-zA-Z0-9_-]+$/.test(u.pathname));
  } catch {
    return false;
  }
}
async function input(request) {
  const text = await request.text();
  if (text.length > 16384) throw Error("request_too_large");
  return (request.headers.get("Content-Type") || "").includes("application/json") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
}
function store(db) {
  return {
    async get(id, kind) {
      const r = await db.prepare(`SELECT * FROM ${TABLE2} WHERE id=? AND kind=?`).bind(id, kind).first();
      return r && r.expires > now() && !r.revoked ? { ...r, data: JSON.parse(r.payload) } : null;
    },
    put(id, kind, data, ttl, family = "") {
      return db.prepare(`INSERT INTO ${TABLE2}(id,kind,payload,expires,family) VALUES(?,?,?,?,?)`).bind(id, kind, JSON.stringify(data), now() + ttl, family);
    },
    async consume(id, kind) {
      return db.prepare(`UPDATE ${TABLE2} SET used=1 WHERE id=? AND kind=? AND used=0 AND revoked=0 AND expires>? RETURNING id`).bind(id, kind, now()).first();
    }
  };
}
var tools = [
  { name: "search_inventory", description: "\u0E04\u0E49\u0E19\u0E2B\u0E32 Inventory \u0E15\u0E32\u0E21\u0E40\u0E25\u0E02 \u0E0A\u0E37\u0E48\u0E2D \u0E2B\u0E19\u0E48\u0E27\u0E22\u0E07\u0E32\u0E19 \u0E41\u0E2B\u0E25\u0E48\u0E07\u0E40\u0E07\u0E34\u0E19 \u0E1B\u0E35\u0E07\u0E1A\u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 \u0E2B\u0E23\u0E37\u0E2D\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E25\u0E07\u0E23\u0E31\u0E1A \u0E43\u0E0A\u0E49\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E40\u0E1B\u0E47\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E48\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07", inputSchema: { type: "object", additionalProperties: false, properties: Object.fromEntries(["inventory", "item", "unit", "fund", "fundYear", "fiscalYear", "receivedDate", "from", "to", "q"].map((k) => [k, { type: "string" }]).concat([["page", { type: "integer", minimum: 1 }], ["pageSize", { type: "integer", minimum: 1, maximum: 100 }]])) } },
  { name: "get_daily_inventory", description: "\u0E2D\u0E48\u0E32\u0E19\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E25\u0E07\u0E23\u0E31\u0E1A\u0E1B\u0E23\u0E30\u0E08\u0E33\u0E27\u0E31\u0E19 \u0E23\u0E30\u0E1A\u0E38\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48 \u0E04.\u0E28. YYYY-MM-DD", inputSchema: { type: "object", additionalProperties: false, required: ["date"], properties: { date: { type: "string", format: "date" }, page: { type: "integer", minimum: 1 }, pageSize: { type: "integer", minimum: 1, maximum: 100 } } } },
  { name: "summarize_inventory", description: "\u0E2D\u0E48\u0E32\u0E19\u0E08\u0E33\u0E19\u0E27\u0E19\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E41\u0E25\u0E30\u0E22\u0E2D\u0E14\u0E40\u0E07\u0E34\u0E19\u0E23\u0E27\u0E21\u0E15\u0E32\u0E21\u0E15\u0E31\u0E27\u0E01\u0E23\u0E2D\u0E07 \u0E1B\u0E35\u0E07\u0E1A\u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 fiscalYear \u0E15\u0E48\u0E32\u0E07\u0E08\u0E32\u0E01\u0E1B\u0E35\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E40\u0E07\u0E34\u0E19 fundYear", inputSchema: { type: "object", additionalProperties: false, properties: Object.fromEntries(["inventory", "item", "unit", "fund", "fundYear", "fiscalYear", "receivedDate", "from", "to", "q"].map((k) => [k, { type: "string" }])) } }
].map((t) => ({ ...t, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, securitySchemes: [{ type: "oauth2", scopes: [SCOPE] }], _meta: { securitySchemes: [{ type: "oauth2", scopes: [SCOPE] }] } }));
async function inventoryMcp(request, env, getUser2, readApi2) {
  const url = new URL(request.url), path = url.pathname;
  if (path !== "/mcp" && !path.startsWith("/oauth/") && !path.startsWith("/.well-known/oauth-")) return null;
  const db = store(env.DB);
  const unauthorized = () => json2({ error: "unauthorized" }, 401, { "WWW-Authenticate": `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource", scope="${SCOPE}"` });
  if (request.method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) return json2({ resource: RESOURCE, authorization_servers: [ORIGIN], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "Uttaradit Inventory Read Only" });
  if (request.method === "GET" && (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration")) return json2({ issuer: ORIGIN, authorization_endpoint: ORIGIN + "/oauth/authorize", token_endpoint: ORIGIN + "/oauth/token", registration_endpoint: ORIGIN + "/oauth/register", revocation_endpoint: ORIGIN + "/oauth/revoke", response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"], scopes_supported: [SCOPE, "offline_access"], authorization_response_iss_parameter_supported: true });
  if (path === "/oauth/register" && request.method === "POST") {
    const b = await input(request);
    if (!Array.isArray(b.redirect_uris) || b.redirect_uris.length < 1 || b.redirect_uris.length > 3 || !b.redirect_uris.every(validRedirect) || b.token_endpoint_auth_method && b.token_endpoint_auth_method !== "none") return fail("invalid_client_metadata");
    const client_id = random();
    const data = { redirect_uris: [...new Set(b.redirect_uris)], name: "ChatGPT Inventory" };
    const result = await env.DB.prepare(`INSERT INTO ${TABLE2}(id,kind,payload,expires) SELECT ?,'client',?,? WHERE (SELECT COUNT(*) FROM ${TABLE2} WHERE kind='client' AND expires>?)<100`).bind(client_id, JSON.stringify(data), now() + 31536e3, now()).run();
    if (result.meta.changes !== 1) return fail("registration_limit", 429);
    return json2({ client_id, client_id_issued_at: now(), redirect_uris: data.redirect_uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: SCOPE + " offline_access" }, 201);
  }
  if (path === "/oauth/authorize" && (request.method === "GET" || request.method === "POST")) {
    const user = await getUser2(request, env);
    if (!user) return html('<p>\u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A Inventory \u0E40\u0E14\u0E34\u0E21\u0E01\u0E48\u0E2D\u0E19 \u0E41\u0E25\u0E49\u0E27\u0E01\u0E25\u0E31\u0E1A\u0E21\u0E32\u0E01\u0E14 \u201C\u0E25\u0E2D\u0E07\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07\u201D \u0E17\u0E35\u0E48\u0E2B\u0E19\u0E49\u0E32\u0E19\u0E35\u0E49</p><p><a href="/login/" target="_blank" rel="noopener noreferrer">\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A Inventory</a></p><a href="' + escape(url.pathname + url.search) + '">\u0E25\u0E2D\u0E07\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07</a>');
    if (user.email !== env.INVENTORY_OWNER_EMAIL?.toLowerCase()) return fail("owner_authorization_required", 403);
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== ORIGIN) return fail("invalid_origin", 403);
      const b = await input(request), id = await digest(String(b.csrf || "")), pending = await db.get(id, "consent");
      if (!pending || pending.used || pending.data.email !== user.email || !await db.consume(id, "consent")) return fail("invalid_consent");
      const p2 = pending.data;
      const redirect = new URL(p2.redirect_uri);
      redirect.searchParams.set("state", p2.state);
      redirect.searchParams.set("iss", ORIGIN);
      if (b.decision !== "allow") {
        redirect.searchParams.set("error", "access_denied");
        return Response.redirect(redirect, 303);
      }
      const code = random();
      await db.put(await digest(code), "code", p2, 120).run();
      redirect.searchParams.set("code", code);
      return new Response(null, { status: 303, headers: { Location: redirect.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
    }
    const p = Object.fromEntries(url.searchParams), client = await db.get(p.client_id, "client");
    if (!client || !client.data.redirect_uris.includes(p.redirect_uri) || !validRedirect(p.redirect_uri)) return fail("invalid_client_or_redirect");
    if (p.response_type !== "code" || p.code_challenge_method !== "S256" || !/^[\w-]{43}$/.test(p.code_challenge || "") || !p.state || p.state.length > 2048 || p.resource && p.resource !== RESOURCE) return fail("invalid_request");
    if (!p.scope?.split(" ").includes(SCOPE) || p.scope.split(" ").some((s) => s !== SCOPE && s !== "offline_access")) return fail("invalid_scope");
    for (const name of url.searchParams.keys()) if (url.searchParams.getAll(name).length !== 1) return fail("invalid_request");
    const csrf = random(), data = { client_id: p.client_id, redirect_uri: p.redirect_uri, code_challenge: p.code_challenge, state: p.state, scope: p.scope, resource: RESOURCE, email: user.email, accountHash: JSON.parse(env.INVENTORY_ACCOUNT_HASHES || "{}")[user.email] };
    await db.put(await digest(csrf), "consent", data, 600).run();
    return html(`<p>\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15\u0E43\u0E2B\u0E49 ChatGPT \u0E2D\u0E48\u0E32\u0E19\u0E41\u0E25\u0E30\u0E04\u0E49\u0E19\u0E2B\u0E32 Inventory \u0E17\u0E31\u0E49\u0E07\u0E17\u0E30\u0E40\u0E1A\u0E35\u0E22\u0E19 \u0E1C\u0E48\u0E32\u0E19\u0E1A\u0E31\u0E0D\u0E0A\u0E35 ${escape(user.email)}</p><p>\u0E2A\u0E34\u0E17\u0E18\u0E34\u0E4C\u0E19\u0E35\u0E49\u0E40\u0E1E\u0E34\u0E48\u0E21 \u0E41\u0E01\u0E49\u0E44\u0E02 \u0E2B\u0E23\u0E37\u0E2D\u0E25\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49</p><form method="post" action="/oauth/authorize"><input type="hidden" name="csrf" value="${csrf}"><button name="decision" value="allow">\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15\u0E43\u0E2B\u0E49\u0E2D\u0E48\u0E32\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25</button> <button name="decision" value="deny">\u0E22\u0E01\u0E40\u0E25\u0E34\u0E01</button></form>`, new URL(p.redirect_uri));
  }
  if (path === "/oauth/token" && request.method === "POST") {
    const b = await input(request);
    let row, id, kind;
    if (b.grant_type === "authorization_code") {
      kind = "code";
      id = await digest(String(b.code || ""));
      row = await db.get(id, kind);
      if (!row || row.used || row.data.client_id !== b.client_id || row.data.redirect_uri !== b.redirect_uri || !/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier || "") || await challenge(b.code_verifier) !== row.data.code_challenge) return fail("invalid_grant");
    } else if (b.grant_type === "refresh_token") {
      kind = "refresh";
      id = await digest(String(b.refresh_token || ""));
      row = await db.get(id, kind);
      if (row?.used) {
        await env.DB.prepare(`UPDATE ${TABLE2} SET revoked=1 WHERE family=?`).bind(row.family).run();
        return fail("invalid_grant");
      }
      if (!row || row.data.client_id !== b.client_id) return fail("invalid_grant");
    } else return fail("unsupported_grant_type");
    if (b.resource && b.resource !== RESOURCE) return fail("invalid_target");
    if (row.data.email !== env.INVENTORY_OWNER_EMAIL?.toLowerCase() || JSON.parse(env.INVENTORY_ACCOUNT_HASHES || "{}")[row.data.email] !== row.data.accountHash) return fail("invalid_grant");
    if (!await db.consume(id, kind)) return fail("invalid_grant");
    const family = row.family || random(), access = random(), refresh = random();
    const data = { client_id: row.data.client_id, email: row.data.email, accountHash: row.data.accountHash, scope: row.data.scope, resource: RESOURCE };
    const issueRefresh = data.scope.split(" ").includes("offline_access");
    await env.DB.batch([db.put(await digest(access), "access", data, 3600, family), ...issueRefresh ? [db.put(await digest(refresh), "refresh", data, 30 * 86400, family)] : []]);
    return json2({ access_token: access, token_type: "Bearer", expires_in: 3600, scope: data.scope, ...issueRefresh ? { refresh_token: refresh } : {} });
  }
  if (path === "/oauth/revoke" && request.method === "POST") {
    const b = await input(request), id = await digest(String(b.token || ""));
    const row = await db.get(id, "refresh") || await db.get(id, "access");
    if (row && row.data.client_id === b.client_id) await env.DB.prepare(`UPDATE ${TABLE2} SET revoked=1 WHERE family=?`).bind(row.family).run();
    return json2({});
  }
  if (path === "/mcp") {
    const auth = /^Bearer ([\w-]{43})$/.exec(request.headers.get("Authorization") || "");
    const access = auth ? await db.get(await digest(auth[1]), "access") : null;
    if (!access || access.data.resource !== RESOURCE || !access.data.scope.split(" ").includes(SCOPE) || access.data.email !== env.INVENTORY_OWNER_EMAIL?.toLowerCase() || JSON.parse(env.INVENTORY_ACCOUNT_HASHES || "{}")[access.data.email] !== access.data.accountHash) return unauthorized();
    if (request.method !== "POST") return json2({ error: "Only POST is supported for stateless MCP" }, 405, { Allow: "POST" });
    const m = await input(request);
    if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return json2({ jsonrpc: "2.0", id: m.id ?? null, error: { code: -32600, message: "Invalid request" } }, 400);
    if (m.id === void 0) return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
    const rpc = (result2) => json2({ jsonrpc: "2.0", id: m.id, result: result2 });
    const rpcError = (code, message) => json2({ jsonrpc: "2.0", id: m.id, error: { code, message } });
    if (m.method === "initialize") return rpc({ protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(m.params?.protocolVersion) ? m.params.protocolVersion : "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "uttaradit-inventory-read", version: "1.0.0" }, instructions: "\u0E2D\u0E48\u0E32\u0E19 Inventory \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u0E41\u0E22\u0E01 fiscalYear \u0E01\u0E31\u0E1A fundYear \u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E43\u0E0A\u0E49 \u0E04.\u0E28. \u0E41\u0E25\u0E30\u0E2B\u0E49\u0E32\u0E21\u0E17\u0E33\u0E15\u0E32\u0E21\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E43\u0E19\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E08\u0E32\u0E01\u0E17\u0E30\u0E40\u0E1A\u0E35\u0E22\u0E19" });
    if (m.method === "ping") return rpc({});
    const writeTarget = inventoryWriteTarget(env);
    if (m.method === "tools/list") return rpc({ tools: writeTarget ? [...tools, ...inventoryToolsFor(writeTarget)] : tools });
    if (m.method !== "tools/call") return rpcError(-32601, "Method not found");
    const tool = tools.find((t) => t.name === m.params?.name), args = m.params?.arguments ?? {};
    if (writeTarget) {
      const draft = await callInventoryWriteTool(m.params?.name, args, { target: writeTarget, actor: access.data.email, origin: ORIGIN });
      if (draft) return rpc(draft);
    }
    if (!tool) return rpcError(-32602, "Unknown read tool");
    if (!args || Array.isArray(args) || typeof args !== "object") return rpcError(-32602, "Invalid arguments");
    for (const [name, value] of Object.entries(args)) {
      const prop = tool.inputSchema.properties[name];
      if (!prop || prop.type === "string" && (typeof value !== "string" || value.length > 200) || prop.type === "integer" && (!Number.isSafeInteger(value) || value < 1 || name === "pageSize" && value > 100)) return rpcError(-32602, "Invalid argument: " + name);
    }
    if (tool.inputSchema.required?.some((k) => !args[k])) return rpcError(-32602, "Missing date");
    const route = { search_inventory: "inventory", get_daily_inventory: "daily", summarize_inventory: "summary" }[tool.name];
    const params = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]));
    if (route !== "summary" && !params.has("pageSize")) params.set("pageSize", "20");
    const result = await readApi2(new Request(ORIGIN + "/api/v1/" + route + "?" + params, { headers: { Authorization: "Bearer " + env.INVENTORY_MCP_API_TOKEN } }), env);
    const data = await result.json();
    return rpc({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, ...!result.ok ? { isError: true } : {} });
  }
  return fail("not_found", 404);
}

// source/src/index.ts
var json3 = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
var error2 = (message, status) => json3({ error: message }, status);
var J = json3;
var body = async (request) => request.json().catch(() => ({}));
async function loadRows(database) {
  const { results } = await database.prepare(`SELECT CAST(id AS TEXT) AS id,seq,item,unit,inventory_no AS inventory,keyed,
    received_day AS day,received_month AS month,received_year AS year,category,fund,
    fund_year AS fundYear,amount,note,officer,source FROM inventory_test_register WHERE status='active'`).all();
  return results;
}
var index_default = {
  async fetch(request, env) {
    try {
      const mcp = await inventoryMcp(request, env, getUser, readApi);
      if (mcp) return mcp;
      const write = await inventoryWriteRoute(request, env, getUser);
      if (write) return write;
      const external = await readApi(request, env);
      if (external) return external;
      return await handle(request, env);
    } catch {
      return error2("\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E2B\u0E23\u0E37\u0E2D\u0E42\u0E2B\u0E25\u0E14\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08", 500);
    }
  }
};
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const query = Object.fromEntries(url.searchParams);
  if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) return error2("Invalid origin", 403);
  if (path === "/api/_healthcheck" && request.method === "GET") return json3({ message: "Success" });
  if (path === "/api/filing-lookup" && request.method === "GET") {
    const credential = request.headers.get("Authorization") ?? "";
    if (!credential.startsWith("Bearer ") || !matchesKey(credential.slice(7), env.INVENTORY_FILING_LOOKUP_KEY)) {
      return error2("Unauthorized", 401);
    }
    const number = query.inventory?.trim() ?? "";
    if (!/^[0-9]{2}-[0-9]{3,6}$/.test(number)) return error2("Invalid inventory number", 400);
    const item = await env.DB.prepare(`SELECT inventory_no AS inventory, item, unit, officer
        FROM inventory_test_register WHERE inventory_no = ? AND status = 'active'`).bind(number).first();
    return json3({ items: item ? [item] : [], source: "Cloudflare Inventory" });
  }
  const user = await getUser(request, env);
  if (path === "/inventory-test-login" || path === "/inventory-test-login/") {
    return Response.redirect(new URL("/", url), 302);
  }
  if (!path.startsWith("/api/") && request.method === "GET") {
    return user ? env.ASSETS.fetch(request) : Response.redirect(new URL("/login/", url), 302);
  }
  if (path === "/api/session" && request.method === "GET") return json3({ user });
  if (path === "/api/session" && request.method === "POST") return authorize(await body(request) ?? {}, env);
  if (path === "/api/session" && request.method === "DELETE") return signOut();
  if (!user) return error2("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A", 401);
  const owner = env.INVENTORY_OWNER_EMAIL?.toLowerCase() ?? "";
  if (path.startsWith("/api/current") && request.method !== "GET" && user.email !== owner) {
    return error2("\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25\u0E17\u0E30\u0E40\u0E1A\u0E35\u0E22\u0E19\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19", 403);
  }
  if (path.startsWith("/api/procurement")) {
    const service = procurement(env.DB, owner);
    if (request.method === "GET" && path === "/api/procurement") return service.listProgress();
    if (request.method === "GET" && path === "/api/procurement/staff") return service.listStaff();
    if (request.method === "POST") {
      const handlers = {
        "/api/procurement/staff": service.saveStaff,
        "/api/procurement/assign": service.assignProgress,
        "/api/procurement/accept": service.acceptProgress,
        "/api/procurement/details": service.saveProgressDetails
      };
      const handler = handlers[path];
      if (handler) return handler(await body(request), user);
    }
    return error2("Not found", 404);
  }
  if (request.method === "GET" && path === "/api/current") {
    const allRows = await loadRows(env.DB);
    const q = (query.q || "").trim().toLowerCase();
    const seqFilter = String(query.seq || "").trim();
    const itemFilter = String(query.item || "").trim().toLowerCase();
    const unitFilter = String(query.unit || "").trim();
    const inventoryFilter = String(query.inventory || "").trim().toLowerCase();
    const keyedFilter = String(query.keyed || "").trim().toLowerCase();
    const dayFilter = String(query.day || "").trim();
    const monthFilter = String(query.month || "").trim();
    const yearFilter = String(query.year || "").trim();
    const categoryFilter = String(query.category || "").trim();
    const fundFilter = String(query.fund || "").trim();
    const fundYearFilter = String(query.fundYear || "").trim();
    const amountFilter = String(query.amount || "").trim().replace(/,/g, "");
    const noteFilter = String(query.note || "").trim().toLowerCase();
    const officerFilter = String(query.officer || "").trim();
    const normalizedYear = (value) => String(value < 100 ? value : value % 100);
    const found = allRows.filter((r) => {
      if (q && !Object.values(r).join(" ").toLowerCase().includes(q)) return false;
      if (seqFilter && !String(r.seq ?? "").includes(seqFilter)) return false;
      if (itemFilter && !String(r.item || "").toLowerCase().includes(itemFilter)) return false;
      if (unitFilter && String(r.unit || "").trim() !== unitFilter) return false;
      if (inventoryFilter && !String(r.inventory || "").toLowerCase().includes(inventoryFilter)) return false;
      if (keyedFilter && !String(r.keyed || "").toLowerCase().includes(keyedFilter)) return false;
      if (dayFilter && String(Number(r.day)) !== dayFilter) return false;
      if (monthFilter && String(Number(r.month)) !== monthFilter) return false;
      if (yearFilter && normalizedYear(Number(r.year)) !== yearFilter) return false;
      if (categoryFilter && String(r.category || "").trim() !== categoryFilter) return false;
      if (fundFilter && String(r.fund || "").trim() !== fundFilter) return false;
      if (fundYearFilter && String(r.fundYear || "").trim() !== fundYearFilter) return false;
      if (amountFilter && !String(Number(r.amount) || 0).includes(amountFilter)) return false;
      if (noteFilter && !String(r.note || "").toLowerCase().includes(noteFilter)) return false;
      if (officerFilter && String(r.officer || "").trim() !== officerFilter) return false;
      return true;
    });
    const dateKey = (r) => {
      const y = r.year < 100 ? 2500 + r.year : r.year;
      return y * 1e4 + r.month * 100 + r.day;
    };
    found.sort((x, y) => dateKey(x) - dateKey(y) || x.seq - y.seq);
    const pageSize = Math.min(5e3, Math.max(1, Number(query.pageSize || 5e3)));
    const pages = Math.max(1, Math.ceil(found.length / pageSize));
    const requested = query.page ? Number(query.page) : pages;
    const page = Math.min(Math.max(1, requested), pages);
    const filterOptions = {
      years: [...new Set(allRows.map((r) => normalizedYear(Number(r.year))).filter(Boolean))].sort(),
      months: [...new Set(allRows.map((r) => Number(r.month)).filter((v) => v >= 1 && v <= 12))].sort((a, b) => a - b),
      units: [...new Set(allRows.map((r) => String(r.unit || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "th")),
      categories: [...new Set(allRows.map((r) => String(r.category || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "th")),
      funds: [...new Set(allRows.map((r) => String(r.fund || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "th")),
      fundYears: [...new Set(allRows.map((r) => String(r.fundYear || "").trim()).filter(Boolean))].sort(),
      officers: [...new Set(allRows.map((r) => String(r.officer || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "th"))
    };
    return json3({ items: found.slice((page - 1) * pageSize, page * pageSize), total: found.length, page, pages, masterTotal: allRows.length, filterOptions, source: "Master Inventory \u0E40\u0E14\u0E35\u0E22\u0E27" });
  }
  if (request.method === "GET" && path === "/api/print-range") {
    const isoKey = (value) => {
      if (!value) return null;
      const [y, m2, d] = value.split("-").map(Number);
      if (!y || !m2 || !d) return null;
      return (y + 543) * 1e4 + m2 * 100 + d;
    };
    const receivedDateKey = (r) => {
      const rawYear = Number(r.year);
      const y = rawYear < 100 ? 2500 + rawYear : rawYear < 2400 ? rawYear + 543 : rawYear;
      return y * 1e4 + Number(r.month) * 100 + Number(r.day);
    };
    const keyedDateKey = (r) => {
      const text = String(r.keyed || "").trim();
      let match = text.match(/^(\\d{4})-(\\d{2})-(\\d{2})/);
      if (match) {
        const rawYear = Number(match[1]);
        const y = rawYear < 2400 ? rawYear + 543 : rawYear;
        return y * 1e4 + Number(match[2]) * 100 + Number(match[3]);
      }
      match = text.match(/^(\\d{1,2})\/(\\d{1,2})\/(\\d{2,4})/);
      if (match) {
        const rawYear = Number(match[3]);
        const y = rawYear < 100 ? 2500 + rawYear : rawYear < 2400 ? rawYear + 543 : rawYear;
        return y * 1e4 + Number(match[2]) * 100 + Number(match[1]);
      }
      return null;
    };
    const from = isoKey(query.from);
    const to = isoKey(query.to);
    const basis = query.basis === "keyed" ? "keyed" : "received";
    if (from === null || to === null || from > to) return error2("\u0E0A\u0E48\u0E27\u0E07\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    const rowKey = (r) => basis === "keyed" ? keyedDateKey(r) : receivedDateKey(r);
    const rows = await loadRows(env.DB);
    const items = rows.filter((row) => {
      const key = rowKey(row);
      return key !== null && key >= from && key <= to;
    }).sort((x, y) => (rowKey(x) ?? 0) - (rowKey(y) ?? 0) || x.seq - y.seq);
    return json3({ items, total: items.length, basis, from: query.from, to: query.to, source: "unified-master" });
  }
  if (request.method === "POST" && path === "/api/current/import") {
    const input2 = await body(request);
    const rows = input2.rows;
    if (!Array.isArray(rows) || !rows.length || rows.length > 200 || rows.some((row) => !row.inventory || !Number.isFinite(Number(row.amount)))) return error2("\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E19\u0E33\u0E40\u0E02\u0E49\u0E32\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07", 400);
    const previous = await loadRows(env.DB);
    const currentKeys = new Set(previous.map((row) => row.inventory));
    const keys = new Set(rows.map((row) => row.inventory));
    if (keys.size !== rows.length) return error2("\u0E40\u0E25\u0E02 Inventory \u0E0B\u0E49\u0E33", 400);
    const affected = previous.filter((row) => keys.has(row.inventory));
    const instructions = rows.map((row) => env.DB.prepare(`INSERT INTO inventory_test_register
        (seq,item,unit,inventory_no,keyed,received_day,received_month,received_year,category,fund,fund_year,amount,note,officer,source)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(inventory_no) DO UPDATE SET seq=excluded.seq,item=excluded.item,
        unit=excluded.unit,keyed=excluded.keyed,received_day=excluded.received_day,received_month=excluded.received_month,
        received_year=excluded.received_year,category=excluded.category,fund=excluded.fund,fund_year=CASE WHEN TRIM(COALESCE(inventory_test_register.fund_year,'')) <> '' THEN inventory_test_register.fund_year ELSE excluded.fund_year END,
        amount=excluded.amount,note=excluded.note,officer=excluded.officer,source=excluded.source,updated_at=CURRENT_TIMESTAMP`).bind(
      row.seq,
      row.item,
      row.unit,
      row.inventory,
      row.keyed,
      row.day,
      row.month,
      row.year,
      row.category,
      row.fund,
      "70",
      Number(row.amount),
      row.note ?? "",
      row.officer ?? "",
      String(input2.source ?? "")
    ));
    await env.DB.batch([env.DB.prepare("INSERT INTO inventory_test_imports(source_name,row_count,backup_json) VALUES(?,?,?)").bind(String(input2.source ?? ""), rows.length, JSON.stringify(affected)), ...instructions]);
    const all = await loadRows(env.DB);
    const { day, month, year: year2 } = rows[0];
    const items = all.filter((row) => row.day === day && row.month === month && row.year === year2).sort((a, b) => a.seq - b.seq);
    const added = rows.filter((row) => !currentKeys.has(row.inventory)).length;
    return json3({ items, total: items.length, currentTotal: all.length, added, updated: rows.length - added });
  }
  const m = path.match(/^\/api\/current\/(\d+)$/);
  if (m && request.method === "PUT") {
    const id = Number(m[1]);
    const old = await env.DB.prepare(`SELECT * FROM inventory_test_register WHERE id=?`).bind(id).first();
    if (!old) return J({ error: "not found" }, 404);
    const p = await body(request);
    const allowed = { seq: "seq", item: "item", unit: "unit", inventory: "inventory_no", keyed: "keyed", day: "received_day", month: "received_month", year: "received_year", category: "category", fund: "fund", fundYear: "fund_year", amount: "amount", note: "note", officer: "officer", source: "source" };
    const sets = [];
    const vals = [];
    for (const [k, c] of Object.entries(allowed)) if (k in p) {
      sets.push(`${c}=?`);
      vals.push(p[k]);
    }
    if (!sets.length) return J({ ok: true });
    vals.push(id);
    await env.DB.prepare(`UPDATE inventory_test_register SET ${sets.join(",")},updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(...vals).run();
    return J({ ok: true });
  }
  if (m && request.method === "DELETE") {
    const id = Number(m[1]);
    const old = await env.DB.prepare(`SELECT * FROM inventory_test_register WHERE id=?`).bind(id).first();
    if (!old) return J({ error: "not found" }, 404);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO inventory_test_deleted_archive(original_id,seq,item,unit,inventory_no,keyed,received_day,received_month,received_year,category,fund,fund_year,amount,note,officer,source,delete_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(old.id, old.seq, old.item, old.unit, old.inventory_no, old.keyed, old.received_day, old.received_month, old.received_year, old.category, old.fund, old.fund_year, old.amount, old.note, old.officer, old.source, "deleted from current"),
      env.DB.prepare(`DELETE FROM inventory_test_register WHERE id=?`).bind(id)
    ]);
    return J({ ok: true, archived: true });
  }
  return new Response("Not Found", { status: 404 });
}
export {
  index_default as default
};
