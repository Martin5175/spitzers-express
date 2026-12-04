# Spitzer's Express 

Phone-first delivery app for a one-driver courier: jobs, voice memos and pasted WhatsApp messages, jobs read from a customer's Google Doc, daily routes sorted quickest-first with live traffic and Google Maps links, delivery texts with or without a photo, payments, balances and invoices. Businesses like Gemsli book deliveries through an API ([docs/api.md](docs/api.md)), get Spitzer's Express box labels for their Zebra printer and a tracking number and public tracking link for every delivery, and make their own API keys in a client portal (`/portal`). The driver scans boxes in and out with the phone camera.

**To get it running, follow [SETUP.md](SETUP.md).**

Built with Next.js, Supabase (database, sign-in, photo storage), Twilio (photo texts), OpenAI (voice memos) and Resend (invoice emails). Hosted on Vercel.

- `supabase/schema.sql`: run once in Supabase to create the database
- `app/`: screens and server routes
- `lib/`: logic for route areas, Maps links, suggestions, payment splitting and sheet import
- `app/api/v1/`: the API customers call; `app/portal/`: the client portal; `app/track/`: public tracking pages; `app/scan/`: the box scanner
- `npm test`: tests for that logic
