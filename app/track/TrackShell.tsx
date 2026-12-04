/** Header and footer for the public tracking pages (no sign-in, no driver menu). */
export default function TrackShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="pub">
      <header className="pub-top">
        <a href="/track" className="pub-brand">
          <img src="/logo.png" alt="" />
          <span>Spitzer&apos;s Express<small>Delivery tracking</small></span>
        </a>
      </header>
      <main className="pub-page">{children}</main>
      <footer className="pub-foot">
        Spitzer&apos;s Express Messenger Service{process.env.BUSINESS_PHONE ? ` · ${process.env.BUSINESS_PHONE}` : ""}
        <br />
        <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a>
      </footer>
    </div>
  );
}
