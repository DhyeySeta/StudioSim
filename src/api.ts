// StudioSim local data layer.
// The hosted version talks to a server database; this local version stores
// everything in the browser's localStorage so the site works fully offline
// on your own laptop. Saved sets, reviews, users, share codes and catalog
// items all persist in this browser on this computer.

type Scene = { id: number; name: string; data: string; updated_at: string };
type Review = { id: number; sceneName: string; author: string; text: string; status: "comment" | "approved" | "changes"; created_at: string };
type User = { id: number; name: string; email: string; role: "owner" | "reviewer" | "admin"; passwordHash: string };
type Share = { id: number; sceneName: string; token: string; revoked: boolean; created_at: string };
type Catalog = { id: number; name: string; kind: string; widthFt: number; depthFt: number };
type DB = { scenes: Scene[]; reviews: Review[]; users: User[]; shares: Share[]; catalog: Catalog[]; nextId: number };

const KEY = "studiosim-local-db-v1";
function load(): DB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as DB;
  } catch { /* fresh db */ }
  return { scenes: [], reviews: [], users: [], shares: [], catalog: [], nextId: 1 };
}
function save(db: DB) { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full */ } }
const now = () => new Date().toISOString();
async function hash(pw: string) {
  try {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pw));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch { return "local-only"; }
}

export const api = {
  async listScenes(_: object) {
    const db = load();
    return { scenes: [...db.scenes].sort((a, b) => b.updated_at.localeCompare(a.updated_at)) };
  },
  async saveScene(args: { id: number | null; name: string; data: string }) {
    const db = load();
    let row = args.id != null ? db.scenes.find((s) => s.id === args.id) : undefined;
    if (row) { row.name = args.name; row.data = args.data; row.updated_at = now(); }
    else { row = { id: db.nextId++, name: args.name, data: args.data, updated_at: now() }; db.scenes.push(row); }
    save(db);
    return { scene: { ...row } };
  },
  async deleteScene(args: { id: number }) {
    const db = load(); db.scenes = db.scenes.filter((s) => s.id !== args.id); save(db);
    return { ok: true };
  },
  async listReviews(args: { sceneName: string; token?: string }) {
    const db = load();
    return { reviews: db.reviews.filter((r) => r.sceneName === args.sceneName)
      .sort((a, b) => b.id - a.id)
      .map(({ id, author, text, status, created_at }) => ({ id, author, text, status, created_at })) };
  },
  async addReview(args: { sceneName: string; author: string; text: string; status: "comment" | "approved" | "changes"; token?: string }) {
    const db = load();
    const row: Review = { id: db.nextId++, sceneName: args.sceneName, author: args.author, text: args.text, status: args.status, created_at: now() };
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
    const row: User = { id: db.nextId++, name: args.name.trim(), email: args.email.trim(), role: args.role, passwordHash: await hash(args.password) };
    db.users.push(row); save(db);
    return { id: row.id };
  },
  async updateUserRole(args: { id: number; role: "owner" | "reviewer" | "admin" }) {
    const db = load(); const u = db.users.find((x) => x.id === args.id); if (u) u.role = args.role; save(db);
    return { ok: true };
  },
  async deleteUser(args: { id: number }) {
    const db = load(); db.users = db.users.filter((u) => u.id !== args.id); save(db);
    return { ok: true };
  },
  async createShareLink(args: { sceneName: string }) {
    const db = load();
    const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
    const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const row: Share = { id: db.nextId++, sceneName: args.sceneName, token, revoked: false, created_at: now() };
    db.shares.push(row); save(db);
    return { id: row.id, token: row.token };
  },
  async listShareLinks(args: { sceneName: string }) {
    const db = load();
    return { links: db.shares.filter((s) => s.sceneName === args.sceneName)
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
    const scene = [...db.scenes].filter((s) => s.name === row.sceneName).sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    return { ok: true, sceneName: row.sceneName, sceneId: scene?.id ?? null, data: scene?.data ?? null, message: "Share code accepted." };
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
