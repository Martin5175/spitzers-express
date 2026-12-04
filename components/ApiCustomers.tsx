"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "@/components/Shell";
import { sb } from "@/lib/supabase-browser";

type Client = { id: string; name: string; contact_id: string; login_emails: string[]; pickup_address: string | null; webhook_url: string | null; uses_env_settings: boolean };

const splitEmails = (t: string) => [...new Set(t.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))];

/**
 * Settings: businesses that book deliveries through the API.
 * Add a business and the emails that may sign in; they make their own API keys at /portal.
 */
export default function ApiCustomers() {
  const [list, setList] = useState<Client[]>([]);
  const [missing, setMissing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", emails: "", pickup: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await sb().from("api_clients").select("*").order("name");
    if (error) { setMissing(true); return; }
    setList((data || []) as Client[]);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function add() {
    const name = form.name.trim();
    if (!name) return;
    setBusy(true);
    try {
      // Use the customer with that name if there is one, so its jobs and payments stay together
      const { data: found } = await sb().from("contacts").select("id, name").ilike("name", name.replace(/[%_]/g, "\\$&")).limit(1);
      let contactId = found?.[0]?.id as string | undefined;
      if (!contactId) {
        const { data, error } = await sb().from("contacts").insert({ name, photo_text_to: "none", notes: "Sends deliveries through the API." }).select("id").single();
        if (error) throw error;
        contactId = data.id;
      }
      const { error } = await sb().from("api_clients").insert({ name, contact_id: contactId, login_emails: splitEmails(form.emails), pickup_address: form.pickup.trim() || null });
      if (error) throw new Error(error.code === "23505" ? `${name} is already an API customer.` : error.message);
      setForm({ name: "", emails: "", pickup: "" });
      setAdding(false);
      toast(`${name} added`);
      load();
    } catch (e: any) {
      toast(e?.message || "Couldn't add");
    } finally {
      setBusy(false);
    }
  }

  async function save(c: Client, patch: Partial<Client>) {
    const { error } = await sb().from("api_clients").update(patch).eq("id", c.id);
    toast(error ? "Couldn't save" : "Saved");
    load();
  }

  async function remove(c: Client) {
    if (!confirm(`Remove ${c.name} as an API customer? All keys they made stop working right away. Their deliveries and jobs stay.`)) return;
    await sb().from("api_clients").delete().eq("id", c.id);
    load();
  }

  const portal = typeof window !== "undefined" ? `${window.location.origin}/portal` : "/portal";

  return (
    <>
      <div className="h2">API customers</div>
      {missing ? (
        <div className="note warn small">Run <b>supabase/update-5-tracking-portal.sql</b> in Supabase → SQL Editor once to turn this on.</div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            Businesses that book deliveries through the API. Add their emails, then send them the portal link: they sign in with a code by email and make their own API keys. You never handle their keys.
          </p>
          <div className="card row" style={{ padding: 10 }}>
            <div className="grow small pub-mono" style={{ wordBreak: "break-all" }}>{portal}</div>
            <button className="btn sm" onClick={() => navigator.clipboard.writeText(portal).then(() => toast("Link copied"))}>Copy link</button>
          </div>
          {list.map((c) => (
            <div key={c.id} className="card" style={{ marginTop: 8 }}>
              <div className="row">
                <div className="card-title grow">{c.name}</div>
                <button className="link" style={{ color: "var(--red)" }} onClick={() => remove(c)}>Remove</button>
              </div>
              <label className="f"><span>Emails that can sign in (comma between them)</span>
                <input className="input" defaultValue={c.login_emails.join(", ")} onBlur={(e) => {
                  const v = splitEmails(e.target.value);
                  if (v.join(",") !== c.login_emails.join(",")) save(c, { login_emails: v });
                }} />
              </label>
              <label className="f"><span>Pickup address</span>
                <input className="input" defaultValue={c.pickup_address || ""} placeholder={c.uses_env_settings ? "From GEMSLI_PICKUP_ADDRESS or the customer's saved address" : "The customer's saved address is used if empty"} onBlur={(e) => {
                  const v = e.target.value.trim() || null;
                  if (v !== c.pickup_address) save(c, { pickup_address: v });
                }} />
              </label>
              <div className="muted small" style={{ marginTop: 8 }}>
                Status updates: {c.webhook_url ? <span className="pub-mono">{c.webhook_url}</span> : c.uses_env_settings ? "set in Vercel (GEMSLI_WEBHOOK_URL)" : "not set yet (they set it in the portal)"}
                {c.uses_env_settings && <><br />Also accepts the key in Vercel (GEMSLI_API_KEY) until you remove it there.</>}
              </div>
            </div>
          ))}
          {!adding ? (
            <button className="btn block" style={{ marginTop: 8 }} onClick={() => setAdding(true)}>+ Add API customer</button>
          ) : (
            <div className="card" style={{ marginTop: 8 }}>
              <label className="f" style={{ marginTop: 0 }}><span>Business name (shown on labels and the tracking page)</span>
                <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Little Gems" />
              </label>
              <label className="f"><span>Emails that can sign in</span>
                <input className="input" value={form.emails} onChange={(e) => setForm({ ...form, emails: e.target.value })} placeholder="dev@example.com, office@example.com" />
              </label>
              <label className="f"><span>Pickup address (optional)</span>
                <input className="input" value={form.pickup} onChange={(e) => setForm({ ...form, pickup: e.target.value })} />
              </label>
              <div className="btn-row" style={{ marginTop: 12 }}>
                <button className="btn ghost" onClick={() => setAdding(false)}>Cancel</button>
                <button className="btn primary" disabled={busy || !form.name.trim()} onClick={add}>Add</button>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
