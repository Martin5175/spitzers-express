"use client";
import { useCallback, useEffect, useState } from "react";

type Key = { id: string; label: string | null; prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null };
type Me = {
  email: string; name: string; api_base: string; tracking_base: string; has_vercel_key: boolean; keys: Key[];
  webhook: { url: string | null; secret: string | null; set_by_spitzers: boolean };
  recent_events: { event: string; status: string; attempts: number; last_error: string | null; created_at: string }[];
  recent: { reference: string; tracking_number: string; tracking_url: string; delivery_date: string; status: string; recipient_name: string }[];
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "never");

async function call(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok && j.ok !== false, ...j };
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn sm" onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>
      {done ? "Copied ✓" : "Copy"}
    </button>
  );
}

/** Client portal: API customers sign in with an emailed code and make their own API keys. */
export default function Portal() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<"loading" | "out" | "in">("loading");

  const load = useCallback(async () => {
    const r = await fetch("/api/portal/me", { cache: "no-store" });
    if (r.status === 401) { setState("out"); setMe(null); return; }
    setMe(await r.json());
    setState("in");
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="pub">
      <header className="pub-top">
        <div className="pub-brand">
          <img src="/logo.png" alt="" />
          <span className="grow">Spitzer&apos;s Express<small>Client portal</small></span>
          {state === "in" && <button className="btn sm ghost" onClick={async () => { await call("/api/portal/logout", "POST"); load(); }}>Sign out</button>}
        </div>
      </header>
      <main className="pub-page">
        {state === "loading" && <p className="muted">Loading…</p>}
        {state === "out" && <SignIn onIn={load} />}
        {state === "in" && me && <Dashboard me={me} reload={load} />}
      </main>
      <footer className="pub-foot">Spitzer&apos;s Express Messenger Service · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></footer>
    </div>
  );
}

function SignIn({ onIn }: { onIn: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await call("/api/portal/login", "POST", { email });
    setBusy(false);
    setMsg({ ok: r.ok, text: r.message || "Something went wrong." });
    if (r.ok) setSent(true);
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await call("/api/portal/verify", "POST", { email, code });
    setBusy(false);
    if (r.ok) onIn();
    else setMsg({ ok: false, text: r.message || "That code didn't work." });
  }

  return (
    <>
      <h1 className="pub-h1">Sign in</h1>
      <p className="muted">For businesses that send deliveries to Spitzer&apos;s Express through the API. Make your API keys and set where status updates go.</p>
      {!sent ? (
        <form className="card" onSubmit={send}>
          <label className="f"><span>Your work email</span>
            <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          {msg && <div className={"note " + (msg.ok ? "ok" : "bad")} style={{ marginTop: 12 }}>{msg.text}</div>}
          <button className="btn primary block" style={{ marginTop: 14 }} disabled={busy}>{busy ? "Sending…" : "Email me a sign-in code"}</button>
        </form>
      ) : (
        <form className="card" onSubmit={verify}>
          {msg && <div className={"note " + (msg.ok ? "ok" : "bad")}>{msg.text}</div>}
          <label className="f"><span>6-digit code sent to {email}</span>
            <input className="input pub-mono" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required style={{ fontSize: 26, letterSpacing: 6 }} />
          </label>
          <button className="btn primary block" style={{ marginTop: 14 }} disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          <button type="button" className="link" onClick={() => { setSent(false); setCode(""); setMsg(null); }}>Use another email or send a new code</button>
        </form>
      )}
      <p className="muted small" style={{ marginTop: 16 }}>No access yet? Ask Spitzer&apos;s Express to add your email.</p>
    </>
  );
}

function Dashboard({ me, reload }: { me: Me; reload: () => void }) {
  const [label, setLabel] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyErr, setKeyErr] = useState("");
  const [url, setUrl] = useState(me.webhook.url || "");
  const [hookMsg, setHookMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const live = me.keys.filter((k) => !k.revoked_at);

  async function makeKey(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setKeyErr("");
    const r = await call("/api/portal/keys", "POST", { label });
    setBusy(false);
    if (r.key) { setNewKey(r.key); setLabel(""); reload(); }
    else setKeyErr(r.error || "Couldn't make the key.");
  }
  async function revoke(k: Key) {
    if (!confirm(`Turn off the key ${k.prefix}…${k.label ? ` (${k.label})` : ""}? Anything still using it will stop working right away.`)) return;
    await call(`/api/portal/keys?id=${k.id}`, "DELETE");
    reload();
  }
  async function saveHook(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setHookMsg(null);
    const r = await call("/api/portal/webhook", "POST", { url });
    setBusy(false);
    setHookMsg(r.ok ? { ok: true, text: url.trim() ? "Saved. Updates go to this address now." : "Removed." } : { ok: false, text: r.message || "Couldn't save." });
    reload();
  }
  async function hook(body: object, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true); setHookMsg(null);
    const r = await call("/api/portal/webhook", "POST", body);
    setBusy(false);
    setHookMsg({ ok: r.ok, text: r.message || (r.ok ? "Done." : "Didn't work.") });
    reload();
  }

  return (
    <>
      <h1 className="pub-h1">{me.name}</h1>
      <p className="muted small" style={{ marginTop: -8 }}>Signed in as {me.email}</p>

      <div className="h2">API keys</div>
      <div className="card">
        <p style={{ marginTop: 0 }}>Send a key with every request as <code>Authorization: Bearer YOUR_KEY</code> to <b className="pub-mono">{me.api_base}</b>.</p>
        <p className="muted small"><a className="link" href="/api/portal/guide" target="_blank">Read the API guide</a> (booking, labels, tracking, status updates).</p>
        {newKey && (
          <div className="note ok" style={{ marginBottom: 12 }}>
            <b>Your new key. Copy it now: it won&apos;t be shown again.</b>
            <div className="row" style={{ marginTop: 8 }}><div className="pub-key grow">{newKey}</div><Copy text={newKey} /></div>
            <button className="link" onClick={() => setNewKey(null)}>I saved it</button>
          </div>
        )}
        <form className="row wrap" onSubmit={makeKey}>
          <input className="input grow" placeholder="Name for the key (e.g. ApparelMagic live)" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} style={{ minWidth: 200 }} />
          <button className="btn primary" disabled={busy}>Make a new key</button>
        </form>
        {keyErr && <div className="note bad" style={{ marginTop: 10 }}>{keyErr}</div>}
        {live.length > 0 && (
          <table style={{ marginTop: 12 }}>
            <thead><tr><th>Key</th><th>Made</th><th>Last used</th><th></th></tr></thead>
            <tbody>
              {live.map((k) => (
                <tr key={k.id}>
                  <td><span className="pub-mono">{k.prefix}…</span>{k.label && <div className="muted small">{k.label}</div>}</td>
                  <td className="small">{when(k.created_at)}</td>
                  <td className="small">{when(k.last_used_at)}</td>
                  <td className="right"><button className="link" style={{ color: "var(--red)" }} onClick={() => revoke(k)}>Turn off</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {me.has_vercel_key && <p className="muted small" style={{ marginBottom: 0 }}>The key Spitzer&apos;s Express sent you before still works too. To change keys: make a new one here, switch your system to it, then ask Spitzer&apos;s Express to remove the old one.</p>}
      </div>

      <div className="h2">Status updates (webhook)</div>
      <div className="card">
        <p style={{ marginTop: 0 }}>We send a <code>POST</code> to this address whenever a delivery is picked up, arriving soon, delivered or cancelled.</p>
        {me.webhook.set_by_spitzers && <div className="note info" style={{ marginBottom: 10 }}>Updates go to the address Spitzer&apos;s Express set up for you, signed with the secret you were sent. Save an address here to take it over.</div>}
        <form onSubmit={saveHook}>
          <label className="f" style={{ marginTop: 0 }}><span>Your webhook address</span>
            <input className="input" type="url" placeholder="https://your-server.com/spitzers-webhook" value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <button className="btn primary" style={{ marginTop: 10 }} disabled={busy}>Save address</button>
        </form>
        {me.webhook.secret && (
          <>
            <label className="f"><span>Signing secret (check X-Spitzers-Signature with it)</span></label>
            <div className="row"><div className="pub-key grow">{me.webhook.secret}</div><Copy text={me.webhook.secret} /></div>
            <button className="link" onClick={() => hook({ rotate: true }, "Make a new signing secret? Updates are signed with the new one right away, so change it on your server too.")}>Make a new secret</button>
          </>
        )}
        {(me.webhook.url || me.webhook.set_by_spitzers) && (
          <div style={{ marginTop: 10 }}><button className="btn sm" disabled={busy} onClick={() => hook({ test: true })}>Send a test update</button></div>
        )}
        {hookMsg && <div className={"note " + (hookMsg.ok ? "ok" : "bad")} style={{ marginTop: 10 }}>{hookMsg.text}</div>}
        {me.recent_events.length > 0 && (
          <>
            <div className="muted small" style={{ marginTop: 14, fontWeight: 700 }}>Last updates sent</div>
            <table>
              <tbody>
                {me.recent_events.map((ev, i) => (
                  <tr key={i}>
                    <td className="small">{when(ev.created_at)}</td>
                    <td className="small pub-mono">{ev.event}</td>
                    <td className="small">{ev.status === "sent" ? "✓ sent" : ev.status === "failed" ? `✗ gave up: ${ev.last_error || ""}` : `retrying (${ev.attempts})${ev.last_error ? `: ${ev.last_error}` : ""}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>

      <div className="h2">Recent deliveries</div>
      <div className="card">
        {me.recent.length === 0 ? <p className="muted" style={{ margin: 0 }}>None yet.</p> : (
          <table>
            <thead><tr><th>Reference</th><th>Tracking</th><th>Date</th><th>Status</th></tr></thead>
            <tbody>
              {me.recent.map((r) => (
                <tr key={r.tracking_number}>
                  <td>{r.reference}<div className="muted small">{r.recipient_name}</div></td>
                  <td><a className="link pub-mono" href={r.tracking_url} target="_blank" rel="noreferrer">{r.tracking_number}</a></td>
                  <td className="small">{r.delivery_date}</td>
                  <td className="small">{r.status.replace("_", " ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
