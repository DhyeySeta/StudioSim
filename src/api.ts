// StudioSim local data layer.
// The hosted version talks to a server database; this local version stores
// everything in the browser's localStorage so the site works fully offline
// on your own laptop. Saved sets, reviews, users, share codes and catalog
// items all persist in this browser on this computer — share codes therefore
// only open in this same browser, not on someone else's laptop.

type Scene = { id: number; name: string; data: string; updated_at: string };
type Review = { id: number; sceneId: number | null; sceneName: string; author: string; text: string; status: "comment" | "approved" | "changes"; created_at: string };
type User = { id: number; name: string; email: string; role: "owner" | "reviewer" | "admin"; passwordHash: string };
type Share = { id: number; sceneId: number | null; sceneName: string; token: string; revoked: boolean; created_at: string };
type Catalog = { id: number; name: string; kind: string; widthFt: number; depthFt: number };
type DB = { scenes: Scene[]; reviews: Review[]; users: User[]; shares: Share[]; catalog: Catalog[]; nextId: number };

const KEY = "studiosim-local-db-v1";
function load(): DB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const db = JSON.parse(raw) as DB;
      // Backfill sceneId on legacy name-only reviews/shares, but only when
      // the name belongs to exactly one saved set — never guess between
      // same-named sets.
      for (const row of [...db.reviews, ...db.shares]) {
        if (row.sceneId == null) row.sceneId = legacySceneIdByName(db, row.sceneName);
      }
      return db;
    }
  } catch { /* fresh db */ }
  return { scenes: [], reviews: [], users: [], shares: [], catalog: [], nextId: 1 };
}
/* Storage errors must reach the caller: a swallowed quota/blocked-storage
   failure would show "Saved" while the work is actually lost. */
function save(db: DB) { localStorage.setItem(KEY, JSON.stringify(db)); }
const now = () => new Date().toISOString();
/* Prototype password hashing, mirroring the hosted version: per-user random
   salt + PBKDF2-HMAC-SHA-256 (210,000 iterations) via WebCrypto, stored as
   "pbkdf2-sha256$<iterations>$<saltHex>$<hashHex>". Class-prototype exercise
   only — there is no StudioSim login, roles demonstrate the workflow, and
   production authentication must run server-side with bcrypt or Argon2.
   If WebCrypto is unavailable we fail honestly instead of storing a
   placeholder/fake hash. Legacy rows hold a bare unsalted SHA-256 hex
   digest (or the old "local-only" placeholder, which can never verify);
   a successful legacy check upgrades the row to salted PBKDF2. */
const PBKDF2_ITERATIONS = 210_000;
const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => new Uint8Array((hex.match(/.{2}/g) ?? []).map((h) => parseInt(h, 16)));
function requireWebCrypto(): SubtleCrypto {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.getRandomValues !== "function")
    throw new Error("Secure hashing (WebCrypto) is unavailable here, so the password was NOT stored. Try a modern browser over HTTPS or localhost.");
  return globalThis.crypto.subtle;
}
async function hashPassword(password: string): Promise<string> {
  const subtle = requireWebCrypto();
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(new Uint8Array(bits))}`;
}
const timingSafeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
/** Returns "pbkdf2" | "legacy" on match, null otherwise. */
async function checkPassword(password: string, stored: string): Promise<"pbkdf2" | "legacy" | null> {
  const subtle = requireWebCrypto();
  const parts = stored.split("$");
  if (parts.length === 4 && parts[0] === "pbkdf2-sha256") {
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 2_000_000) return null;
    const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: fromHex(parts[2] ?? ""), iterations }, key, 256);
    return timingSafeEqual(toHex(new Uint8Array(bits)), parts[3] ?? "") ? "pbkdf2" : null;
  }
  if (/^[0-9a-f]{64}$/.test(stored)) {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(password));
    return timingSafeEqual(toHex(new Uint8Array(digest)), stored) ? "legacy" : null;
  }
  return null;
}
/* Legacy rows (pre-sceneId) link by name only when exactly one saved set has
   that name; an ambiguous or missing name never guesses. */
function legacySceneIdByName(db: DB, sceneName: string): number | null {
  const rows = db.scenes.filter((s) => s.name === sceneName);
  return rows.length === 1 ? rows[0]!.id : null;
}
/* Rows for one set: linked by ID, plus legacy name-only rows when that name
   belongs to exactly this set (so same-named sets never share reviews). */
function legacyNameForScene(db: DB, sceneId: number): string | null {
  const scene = db.scenes.find((s) => s.id === sceneId);
  if (!scene) return null;
  return legacySceneIdByName(db, scene.name) === sceneId ? scene.name : null;
}
function rowsForScene<T extends { sceneId: number | null; sceneName: string }>(
  db: DB, rows: T[], sceneId: number | null, sceneName: string,
): T[] {
  if (sceneId != null) {
    const legacyName = legacyNameForScene(db, sceneId);
    return rows.filter((r) => r.sceneId === sceneId ||
      (legacyName != null && r.sceneId == null && r.sceneName === legacyName));
  }
  /* Unsaved set: only its own not-yet-linked rows, never a saved
     namesake's ID-linked ones. */
  return rows.filter((r) => r.sceneId == null && r.sceneName === sceneName);
}
/* The name inside the stored document must match the row name, or opening
   the set (and the next autosave) resurrects the old name after a
   rename/copy. Rewrite scene.name in the doc on every save. */
function withInternalName(data: string, name: string): string {
  try {
    const parsed = JSON.parse(data);
    if (parsed && typeof parsed === "object" && parsed.scene && typeof parsed.scene === "object")
      return JSON.stringify({ ...parsed, scene: { ...parsed.scene, name } });
  } catch { /* leave unparseable data untouched */ }
  return data;
}

export const api = {
  async listScenes(_: object) {
    const db = load();
    return { scenes: [...db.scenes].sort((a, b) => b.updated_at.localeCompare(a.updated_at)) };
  },
  async saveScene(args: { id: number | null; name: string; data: string }) {
    const db = load();
    const data = withInternalName(args.data, args.name);
    /* A brand-new set may claim legacy name-only reviews/codes only when no
       other saved set already uses this name — never steal a namesake's. */
    const claimLegacy = args.id == null &&
      db.scenes.filter((s) => s.name === args.name).length === 0;
    let row = args.id != null ? db.scenes.find((s) => s.id === args.id) : undefined;
    if (args.id != null && !row)
      throw new Error("That saved set no longer exists — save it as a new set instead.");
    if (row) {
      row.name = args.name; row.data = data; row.updated_at = now();
      /* Keep the display snapshot current after a rename; the ID link is
         what actually keeps reviews and share codes attached. */
      for (const r of [...db.reviews, ...db.shares])
        if (r.sceneId === row.id) r.sceneName = args.name;
    } else {
      row = { id: db.nextId++, name: args.name, data, updated_at: now() };
      db.scenes.push(row);
      if (claimLegacy) {
        for (const r of [...db.reviews, ...db.shares])
          if (r.sceneId == null && r.sceneName === args.name) r.sceneId = row.id;
      }
    }
    save(db);
    return { scene: { ...row } };
  },
  async deleteScene(args: { id: number }) {
    const db = load(); db.scenes = db.scenes.filter((s) => s.id !== args.id); save(db);
    return { ok: true };
  },
  async listReviews(args: { sceneId: number | null; sceneName: string; token?: string }) {
    const db = load();
    return { reviews: rowsForScene(db, db.reviews, args.sceneId, args.sceneName)
      .sort((a, b) => b.id - a.id)
      .map(({ id, author, text, status, created_at }) => ({ id, author, text, status, created_at })) };
  },
  async addReview(args: { sceneId: number | null; sceneName: string; author: string; text: string; status: "comment" | "approved" | "changes"; token?: string }) {
    const db = load();
    let sceneName = args.sceneName;
    if (args.sceneId != null) {
      const scene = db.scenes.find((s) => s.id === args.sceneId);
      if (!scene) throw new Error("That set no longer exists, so the review was not saved.");
      sceneName = scene.name;
    }
    const row: Review = { id: db.nextId++, sceneId: args.sceneId, sceneName, author: args.author, text: args.text, status: args.status, created_at: now() };
    db.reviews.push(row); save(db);
    return { id: row.id };
  },
  async listUsers(_: object) {
    const db = load();
    return { users: db.users.map(({ id, name, email, role }) => ({ id, name, email, role })) };
  },
  async addUser(args: { name: string; email: string; role: "owner" | "reviewer" | "admin"; password: string }) {
    if (!args.name.trim() || !args.email.includes("@") || args.password.length < 8)
      throw new Error("Name, a valid email and a password of 8+ characters are needed.");
    const db = load();
    const row: User = { id: db.nextId++, name: args.name.trim(), email: args.email.trim(), role: args.role, passwordHash: await hashPassword(args.password) };
    db.users.push(row); save(db);
    return { id: row.id };
  },
  /* Prototype check that a password matches a managed user's stored hash;
     upgrades legacy unsalted hashes on success. Not a login, no session. */
  async verifyUserPassword(args: { email: string; password: string }) {
    const db = load();
    const user = db.users.find((u) => u.email === args.email.trim());
    if (!user) return { ok: false, upgraded: false, message: "No managed user with that email." };
    const match = await checkPassword(args.password, user.passwordHash);
    if (!match) return { ok: false, upgraded: false, message: "Password does not match the stored hash." };
    if (match === "legacy") {
      user.passwordHash = await hashPassword(args.password);
      save(db);
      return { ok: true, upgraded: true, message: "Password matches — legacy unsalted hash upgraded to salted PBKDF2. (Prototype check, not a login.)" };
    }
    return { ok: true, upgraded: false, message: "Password matches the stored salted PBKDF2 hash. (Prototype check, not a login.)" };
  },
  async updateUserRole(args: { id: number; role: "owner" | "reviewer" | "admin" }) {
    const db = load(); const u = db.users.find((x) => x.id === args.id); if (u) u.role = args.role; save(db);
    return { ok: true };
  },
  async deleteUser(args: { id: number }) {
    const db = load(); db.users = db.users.filter((u) => u.id !== args.id); save(db);
    return { ok: true };
  },
  async createShareLink(args: { sceneId: number | null; sceneName: string }) {
    const db = load();
    /* A code must point at a real saved set by ID — never at a name that
       might not exist or might belong to a different set. */
    const scene = args.sceneId != null ? db.scenes.find((s) => s.id === args.sceneId) : undefined;
    if (!scene) throw new Error("Save this set first — share codes point at a saved set.");
    const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
    const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const row: Share = { id: db.nextId++, sceneId: scene.id, sceneName: scene.name, token, revoked: false, created_at: now() };
    db.shares.push(row); save(db);
    return { id: row.id, token: row.token };
  },
  async listShareLinks(args: { sceneId: number | null; sceneName: string }) {
    const db = load();
    if (args.sceneId == null) return { links: [] };
    return { links: rowsForScene(db, db.shares, args.sceneId, args.sceneName)
      .sort((a, b) => b.id - a.id)
      .map(({ id, token, revoked, created_at }) => ({ id, token, revoked, created_at })) };
  },
  async revokeShareLink(args: { id: number }) {
    const db = load(); const s = db.shares.find((x) => x.id === args.id); if (s) s.revoked = true; save(db);
    return { ok: true };
  },
  async resolveShareLink(args: { token: string }) {
    const db = load();
    const row = db.shares.find((s) => s.token === args.token.trim());
    if (!row) return { ok: false, sceneName: null, sceneId: null, data: null, message: "That share code is not recognised on this computer." };
    if (row.revoked) return { ok: false, sceneName: null, sceneId: null, data: null, message: "This share link has been revoked and no longer opens." };
    /* Resolve by ID (legacy codes by unambiguous name). A deleted set is
       an honest failure — never a fake "opened". */
    const sceneId = row.sceneId ?? legacySceneIdByName(db, row.sceneName);
    const scene = sceneId != null ? db.scenes.find((s) => s.id === sceneId) : undefined;
    if (!scene || !scene.data)
      return { ok: false, sceneName: null, sceneId: null, data: null, message: "That share code points at a set that no longer exists — ask the owner for a fresh code." };
    return { ok: true, sceneName: scene.name, sceneId: scene.id, data: scene.data, message: "Share code accepted." };
  },
  async listCatalog(_: object) {
    const db = load();
    return { items: db.catalog.map((c) => ({ ...c })) };
  },
  async addCatalogItem(args: { name: string; kind: string; widthFt: number; depthFt: number }) {
    const db = load();
    const row: Catalog = { id: db.nextId++, name: args.name, kind: args.kind, widthFt: args.widthFt, depthFt: args.depthFt };
    db.catalog.push(row); save(db);
    return { id: row.id };
  },
  async deleteCatalogItem(args: { id: number }) {
    const db = load(); db.catalog = db.catalog.filter((c) => c.id !== args.id); save(db);
    return { ok: true };
  },
};
