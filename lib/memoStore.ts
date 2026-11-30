"use client";
// Keeps a voice memo on the phone while it's being made, so the driver can leave the app
// (or go to another screen) and come back: recorded parts and jobs waiting to be checked survive.
// Stored in the phone's browser database; if that's unavailable it falls back to memory.
import type { Draft } from "./jobs-core";

export type MemoPart = { id: string; blob: Blob; secs: number; at: number; text?: string | null; failed?: boolean };
export type PendingReview = { drafts: Draft[]; idx: number; transcript: string };

const DB = "spitzers-memo", PARTS = "parts", KV = "kv";
const mem = { parts: [] as MemoPart[], pending: null as PendingReview | null };

function db(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(PARTS, { keyPath: "id" });
        r.result.createObjectStore(KV);
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
  const d = await db();
  if (!d) return undefined;
  return new Promise((res) => {
    try {
      const tx = d.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => res(req ? (req.result as T) : undefined);
      tx.onerror = () => res(undefined);
    } catch { res(undefined); }
  });
}

function changed() {
  try { window.dispatchEvent(new Event("memo-changed")); } catch {}
}

export async function getParts(): Promise<MemoPart[]> {
  const list = await run<MemoPart[]>(PARTS, "readonly", (s) => s.getAll());
  return (list ?? mem.parts).slice().sort((a, b) => a.at - b.at);
}

export async function savePart(p: MemoPart) {
  mem.parts = [...mem.parts.filter((x) => x.id !== p.id), p];
  await run(PARTS, "readwrite", (s) => s.put(p));
  changed();
}

export async function removePart(id: string) {
  mem.parts = mem.parts.filter((x) => x.id !== id);
  await run(PARTS, "readwrite", (s) => s.delete(id));
  changed();
}

export async function clearParts() {
  mem.parts = [];
  await run(PARTS, "readwrite", (s) => s.clear());
  changed();
}

export async function getPending(): Promise<PendingReview | null> {
  const v = await run<PendingReview>(KV, "readonly", (s) => s.get("pending"));
  return v ?? mem.pending;
}

export async function setPending(p: PendingReview | null) {
  mem.pending = p;
  await run(KV, "readwrite", (s) => (p ? s.put(p, "pending") : s.delete("pending")));
  changed();
}
