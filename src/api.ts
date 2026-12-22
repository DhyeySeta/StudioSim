// StudioSim local data layer.
// The hosted version talks to a server database; this local version stores
// everything in the browser's localStorage so the site works fully offline
// on your own laptop. Saved sets, reviews, users, share codes and catalog
// items all persist in this browser on this computer — share codes therefore
// only open in this same browser, not on someone else's laptop.

type Scene = { id: number; name: string; data: string; updated_at: string; ownerUserId?: number | null };
type Review = { id: number; sceneId: number | null; sceneName: string; author: string; text: string; status: "comment" | "approved" | "changes"; created_at: string };
type Role = "owner" | "reviewer" | "admin";
type User = { id: number; name: string; email: string; role: Role; passwordHash: string; active?: boolean };
type Session = { tokenHash: string; userId: number; expires_at: string };
type Share = { id: number; sceneId: number | null; sceneName: string; token: string; revoked: boolean; created_at: string };
type Catalog = { id: number; name: string; kind: string; widthFt: number; depthFt: number };
type DB = { scenes: Scene[]; reviews: Review[]; users: User[]; shares: Share[]; catalog: Catalog[]; sessions?: Session[]; nextId: number };

const KEY = "studiosim-local-db-v1";
function load(): DB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const db = JSON.parse(raw) as DB;
      db.scenes ??= []; db.reviews ??= []; db.users ??= []; db.shares ??= []; db.catalog ??= []; db.sessions ??= []; db.nextId ??= 1;
      for (const u of db.users) u.active ??= true;
      // Backfill sceneId on legacy name-only reviews/shares, but only when
      // the name belongs to exactly one saved set — never guess between
      // same-named sets.
      for (const row of [...db.reviews, ...db.shares]) {
        if (row.sceneId == null) row.sceneId = legacySceneIdByName(db, row.sceneName);
      }
      return db;
    }
  } catch { /* fresh db */ }
  return { scenes: [], reviews: [], users: [], shares: [], catalog: [], sessions: [], nextId: 1 };
}
/* Storage errors must reach the caller: a swallowed quota/blocked-storage
   failure would show "Saved" while the work is actually lost. */
function save(db: DB) { localStorage.setItem(KEY, JSON.stringify(db)); }
const now = () => new Date().toISOString();
/* Prototype password hashing, mirroring the hosted version: per-user random
   salt + PBKDF2-HMAC-SHA-256 (210,000 iterations) via WebCrypto, stored as
   "pbkdf2-sha256$<iterations>$<saltHex>$<hashHex>". Class-prototype exercise
   only — login/roles are a local prototype (demo credentials are public
   by design), and production authentication must run server-side with
   bcrypt or Argon2.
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


/* ---- Local-prototype auth: seeded demo accounts, sessions, role checks ----
   Mirrors the hosted version's semantics in localStorage. Demo accounts are
   public for the class demo and fully isolated: demo sessions only reach
   demo-created sets — never legacy/pre-login or registered users' sets;
   demo Administrator cannot manage real users or the shared catalog.
   Registered Owners see only their own sets; a real Administrator sees
   everything including legacy sets. */
const DEMO_USERS: { name: string; email: string; role: Role }[] = [
  { name: "Demo Owner", email: "owner@studiosim.demo", role: "owner" },
  { name: "Demo Reviewer", email: "reviewer@studiosim.demo", role: "reviewer" },
  { name: "Demo Administrator", email: "admin@studiosim.demo", role: "admin" },
];
const isDemo = (u: User) => u.email.endsWith("@studiosim.demo");
async function ensureDemoUsers(db: DB) {
  let changed = false;
  for (const d of DEMO_USERS) {
    if (!db.users.some((u) => u.email === d.email)) {
      db.users.push({ id: db.nextId++, ...d, active: true, passwordHash: await hashPassword("demo1234") });
      changed = true;
    }
  }
  if (changed) save(db);
}
const sha256Hex = async (text: string) =>
  toHex(new Uint8Array(await requireWebCrypto().digest("SHA-256", new TextEncoder().encode(text))));
const publicUser = (u: User) => ({ id: u.id, name: u.name, email: u.email, role: u.role });
async function startSession(db: DB, user: User) {
  const bytes = new Uint8Array(32); globalThis.crypto.getRandomValues(bytes);
  const token = toHex(bytes);
  const expires_at = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  db.sessions = (db.sessions ?? []).filter((x) => new Date(x.expires_at).getTime() > Date.now());
  db.sessions.push({ tokenHash: await sha256Hex(token), userId: user.id, expires_at });
  save(db);
  return { token, expires_at, user: publicUser(user) };
}
async function sessionUser(db: DB, authToken?: string): Promise<User | null> {
  if (!authToken) return null;
  const hash = await sha256Hex(authToken);
  const sess = (db.sessions ?? []).find((x) => timingSafeEqual(x.tokenHash, hash));
  if (!sess || new Date(sess.expires_at).getTime() <= Date.now()) return null;
  const user = db.users.find((u) => u.id === sess.userId);
  return user && user.active !== false ? user : null;
}
async function requireRole(db: DB, authToken: string | undefined, roles: Role[]): Promise<User> {
  const user = await sessionUser(db, authToken);
  if (!user) throw new Error("Please sign in to do that.");
  if (!roles.includes(user.role))
    throw new Error(user.role === "reviewer"
      ? "Reviewers are read-only — only the owner can edit sets."
      : "Your role cannot do that.");
  return user;
}
const canAccessScene = (db: DB, user: User, scene: Scene) => {
  if (scene.ownerUserId === user.id) return true;
  /* Legacy ownerless sets: real Administrator only — never a demo session. */
  if (scene.ownerUserId == null) return user.role === "admin" && !isDemo(user);
  if (user.role === "admin" && !isDemo(user)) return true;
  /* Demo Administrator sees the demo dataset only (demo-owned sets). */
  if (user.role === "admin" && isDemo(user))
    return db.users.some((u) => u.id === scene.ownerUserId && isDemo(u));
  return false;
};
function requireSceneAccess(db: DB, user: User, scene: Scene | undefined): Scene {
  if (!scene) throw new Error("That saved set no longer exists — save it as a new set instead.");
  if (!canAccessScene(db, user, scene)) throw new Error("That set belongs to another account — sign in as its owner (or open it with a share code as Reviewer).");
  return scene;
}
const shareSceneId = (db: DB, token?: string): number | null => {
  if (!token) return null;
  const row = db.shares.find((x) => x.token === token.trim() && !x.revoked);
  return row ? (row.sceneId ?? legacySceneIdByName(db, row.sceneName)) : null;
};

export const api = {
  async authLogin(args: { email: string; password: string }) {
    const db = load(); await ensureDemoUsers(db);
    const user = db.users.find((u) => u.email === args.email.trim().toLowerCase());
    if (!user) return { ok: false, session: null, message: "No account with that email — create one or use a demo account." };
    if (user.active === false) return { ok: false, session: null, message: "This account has been deactivated by an administrator." };
    const match = await checkPassword(args.password, user.passwordHash);
    if (!match) return { ok: false, session: null, message: "Wrong password — try again." };
    if (match === "legacy") user.passwordHash = await hashPassword(args.password);
    const session = await startSession(db, user);
    return { ok: true, session, message: `Signed in as ${user.name}.` };
  },
  async authRegister(args: { name: string; email: string; password: string; role: "owner" | "reviewer" }) {
    const email = args.email.trim().toLowerCase();
    if (!args.name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || args.password.length < 8)
      return { ok: false, session: null, message: "Name, a valid email and a password of 8+ characters are needed." };
    if (args.role !== "owner" && args.role !== "reviewer")
      return { ok: false, session: null, message: "Self-registration is for Owner or Reviewer; administrators are created by an administrator." };
    const db = load(); await ensureDemoUsers(db);
    if (email.endsWith("@studiosim.demo"))
      return { ok: false, session: null, message: "That email domain is reserved for the public demo accounts — use your own email." };
    if (db.users.some((u) => u.email === email))
      return { ok: false, session: null, message: "That email already has an account — sign in instead." };
    const user: User = { id: db.nextId++, name: args.name.trim(), email, role: args.role, active: true, passwordHash: await hashPassword(args.password) };
    db.users.push(user);
    const session = await startSession(db, user);
    return { ok: true, session, message: `Account created — signed in as ${user.name}.` };
  },
  async authMe(args: { token: string }) {
    const db = load(); await ensureDemoUsers(db);
    const user = await sessionUser(db, args.token);
    return { user: user ? publicUser(user) : null };
  },
  async authLogout(args: { token: string }) {
    const db = load();
    const hash = await sha256Hex(args.token);
    db.sessions = (db.sessions ?? []).filter((x) => x.tokenHash !== hash);
    save(db);
    return { ok: true };
  },
  async listScenes(args: { authToken?: string }) {
    const db = load();
    const user = await sessionUser(db, args.authToken);
    if (!user || user.role === "reviewer") return { scenes: [] };
    return { scenes: db.scenes.filter((sc) => canAccessScene(db, user, sc))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(({ id, name, data, updated_at }) => ({ id, name, data, updated_at })) };
  },
  async saveScene(args: { id: number | null; name: string; data: string; authToken?: string }) {
    const db = load();
    const user = await requireRole(db, args.authToken, ["owner", "admin"]);
    const data = withInternalName(args.data, args.name);
    /* A brand-new set may claim legacy name-only reviews/codes only when no
       other saved set already uses this name — never steal a namesake's. */
    const claimLegacy = args.id == null && !isDemo(user) &&
      db.scenes.filter((s) => s.name === args.name).length === 0;
    let row = args.id != null ? db.scenes.find((s) => s.id === args.id) : undefined;
    if (args.id != null) row = requireSceneAccess(db, user, row);
    if (row) {
      row.name = args.name; row.data = data; row.updated_at = now();
      /* Keep the display snapshot current after a rename; the ID link is
         what actually keeps reviews and share codes attached. */
      for (const r of [...db.reviews, ...db.shares])
        if (r.sceneId === row.id) r.sceneName = args.name;
    } else {
      row = { id: db.nextId++, name: args.name, data, updated_at: now(), ownerUserId: user.id };
      db.scenes.push(row);
      if (claimLegacy) {
        for (const r of [...db.reviews, ...db.shares])
          if (r.sceneId == null && r.sceneName === args.name) r.sceneId = row.id;
      }
    }
    save(db);
    return { scene: { id: row.id, name: row.name, data: row.data, updated_at: row.updated_at } };
  },
  async deleteScene(args: { id: number; authToken?: string }) {
    const db = load();
    const user = await requireRole(db, args.authToken, ["owner", "admin"]);
    requireSceneAccess(db, user, db.scenes.find((s) => s.id === args.id));
    db.scenes = db.scenes.filter((s) => s.id !== args.id); save(db);
    return { ok: true };
  },
  async listReviews(args: { sceneId: number | null; sceneName: string; token?: string; authToken?: string }) {
    const db = load();
    const user = await sessionUser(db, args.authToken);
    if (!user && shareSceneId(db, args.token) == null && args.sceneId != null)
      return { reviews: [] };
    return { reviews: rowsForScene(db, db.reviews, args.sceneId, args.sceneName)
      .sort((a, b) => b.id - a.id)
      .map(({ id, author, text, status, created_at }) => ({ id, author, text, status, created_at })) };
  },
  async addReview(args: { sceneId: number | null; sceneName: string; author: string; text: string; status: "comment" | "approved" | "changes"; token?: string; authToken?: string }) {
    const db = load();
    const user = await sessionUser(db, args.authToken);
    if (!user && shareSceneId(db, args.token) !== args.sceneId)
      throw new Error("Sign in (or open a valid share code) to comment.");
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
  async listUsers(args: { authToken?: string }) {
    const db = load(); await ensureDemoUsers(db);
    const me = await requireRole(db, args.authToken, ["admin"]);
    const rows = isDemo(me) ? db.users.filter((u) => isDemo(u)) : db.users;
    return { users: rows.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: u.active !== false })) };
  },
  async addUser(args: { name: string; email: string; role: Role; password: string; authToken?: string }) {
    if (!args.name.trim() || !args.email.includes("@") || args.password.length < 8)
      throw new Error("Name, a valid email and a password of 8+ characters are needed.");
    const db = load(); await ensureDemoUsers(db);
    const me = await requireRole(db, args.authToken, ["admin"]);
    if (isDemo(me)) throw new Error("The public demo Administrator is isolated to demo accounts and cannot create real users — sign in as a real Administrator to add users.");
    const email = args.email.trim().toLowerCase();
    if (db.users.some((u) => u.email === email)) throw new Error("That email already has an account.");
    const row: User = { id: db.nextId++, name: args.name.trim(), email, role: args.role, active: true, passwordHash: await hashPassword(args.password) };
    db.users.push(row); save(db);
    return { id: row.id };
  },
  /* Admin prototype check that a password matches a managed user's stored
     hash; upgrades legacy unsalted hashes on success. */
  async verifyUserPassword(args: { email: string; password: string; authToken?: string }) {
    const db = load(); await ensureDemoUsers(db);
    const me = await requireRole(db, args.authToken, ["admin"]);
    const user = db.users.find((u) => u.email === args.email.trim());
    if (!user || (isDemo(me) && !isDemo(user))) return { ok: false, upgraded: false, message: "No managed user with that email." };
    const match = await checkPassword(args.password, user.passwordHash);
    if (!match) return { ok: false, upgraded: false, message: "Password does not match the stored hash." };
    if (match === "legacy") {
      user.passwordHash = await hashPassword(args.password);
      save(db);
      return { ok: true, upgraded: true, message: "Password matches — legacy unsalted hash upgraded to salted PBKDF2. (Prototype check.)" };
    }
    return { ok: true, upgraded: false, message: "Password matches the stored salted PBKDF2 hash. (Prototype check.)" };
  },
  async updateUserRole(args: { id: number; role: Role; authToken?: string }) {
    const db = load(); await ensureDemoUsers(db);
    const me = await requireRole(db, args.authToken, ["admin"]);
    const u = db.users.find((x) => x.id === args.id);
    if (!u || (isDemo(me) && !isDemo(u))) throw new Error("That user no longer exists.");
    if (u.id === me.id && args.role !== "admin") throw new Error("You cannot demote yourself.");
    if (u.role === "admin" && args.role !== "admin" &&
        db.users.filter((x) => x.role === "admin" && x.active !== false).length <= 1)
      throw new Error("Cannot demote the last administrator.");
    u.role = args.role; save(db);
    return { ok: true };
  },
  async setUserActive(args: { id: number; active: boolean; authToken?: string }) {
    const db = load(); await ensureDemoUsers(db);
    const me = await requireRole(db, args.authToken, ["admin"]);
    const u = db.users.find((x) => x.id === args.id);
    if (!u || (isDemo(me) && !isDemo(u))) throw new Error("That user no longer exists.");
    if (u.id === me.id && !args.active) throw new Error("You cannot deactivate yourself.");
    if (!args.active && u.role === "admin" &&
        db.users.filter((x) => x.role === "admin" && x.active !== false).length <= 1)
      throw new Error("Cannot deactivate the last administrator.");
    u.active = args.active;
    if (!args.active) db.sessions = (db.sessions ?? []).filter((x) => x.userId !== u.id);
    save(db);
    return { ok: true };
  },
  async deleteUser(args: { id: number; authToken?: string }) {
    const db = load(); await ensureDemoUsers(db);
    const me = await requireRole(db, args.authToken, ["admin"]);
    const u = db.users.find((x) => x.id === args.id);
    if (!u || (isDemo(me) && !isDemo(u))) throw new Error("That user no longer exists.");
    if (u.id === me.id) throw new Error("You cannot delete yourself.");
    if (u.role === "admin" &&
        db.users.filter((x) => x.role === "admin" && x.active !== false).length <= 1)
      throw new Error("Cannot delete the last administrator.");
    db.users = db.users.filter((x) => x.id !== args.id);
    db.sessions = (db.sessions ?? []).filter((x) => x.userId !== args.id);
    save(db);
    return { ok: true };
  },
  async createShareLink(args: { sceneId: number | null; sceneName: string; authToken?: string }) {
    const db = load();
    const user = await requireRole(db, args.authToken, ["owner", "admin"]);
    /* A code must point at a real saved set by ID — never at a name that
       might not exist or might belong to a different set. */
    const found = args.sceneId != null ? db.scenes.find((s) => s.id === args.sceneId) : undefined;
    if (!found) throw new Error("Save this set first — share codes point at a saved set.");
    const scene = requireSceneAccess(db, user, found);
    const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
    const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const row: Share = { id: db.nextId++, sceneId: scene.id, sceneName: scene.name, token, revoked: false, created_at: now() };
    db.shares.push(row); save(db);
    return { id: row.id, token: row.token };
  },
  async listShareLinks(args: { sceneId: number | null; sceneName: string; authToken?: string }) {
    const db = load();
    const user = await sessionUser(db, args.authToken);
    if (!user || user.role === "reviewer") return { links: [] };
    if (args.sceneId == null) return { links: [] };
    return { links: rowsForScene(db, db.shares, args.sceneId, args.sceneName)
      .sort((a, b) => b.id - a.id)
      .map(({ id, token, revoked, created_at }) => ({ id, token, revoked, created_at })) };
  },
  async revokeShareLink(args: { id: number; authToken?: string }) {
    const db = load();
    const user = await requireRole(db, args.authToken, ["owner", "admin"]);
    const s = db.shares.find((x) => x.id === args.id);
    if (!s) throw new Error("That share link no longer exists.");
    if (s.sceneId != null) requireSceneAccess(db, user, db.scenes.find((x) => x.id === s.sceneId));
    s.revoked = true; save(db);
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
  async addCatalogItem(args: { name: string; kind: string; widthFt: number; depthFt: number; authToken?: string }) {
    const db = load();
    const me = await requireRole(db, args.authToken, ["admin"]);
    if (isDemo(me)) throw new Error("The public demo Administrator cannot change the shared gear catalog — sign in as a real Administrator.");
    const row: Catalog = { id: db.nextId++, name: args.name, kind: args.kind, widthFt: args.widthFt, depthFt: args.depthFt };
    db.catalog.push(row); save(db);
    return { id: row.id };
  },
  async deleteCatalogItem(args: { id: number; authToken?: string }) {
    const db = load();
    const me = await requireRole(db, args.authToken, ["admin"]);
    if (isDemo(me)) throw new Error("The public demo Administrator cannot change the shared gear catalog — sign in as a real Administrator.");
    db.catalog = db.catalog.filter((c) => c.id !== args.id); save(db);
    return { ok: true };
  },
};
