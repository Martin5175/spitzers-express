# Spitzer's Express 

Phone-first delivery app for a one-driver courier: jobs, voice memos and pasted WhatsApp messages, jobs read from a customer's Google Doc, daily routes sorted quickest-first with live traffic and Google Maps links, delivery texts with or without a photo, payments, balances and invoices. Gemsli books deliveries through an API ([docs/gemsli-api.md](docs/gemsli-api.md)), gets Spitzer's Express box labels for its Zebra printer, and the driver scans boxes in and out with the phone camera.

**To get it running, follow [SETUP.md](SETUP.md).**

Built with Next.js, Supabase (database, sign-in, photo storage), Twilio (photo texts), OpenAI (voice memos) and Resend (invoice emails). Hosted on Vercel.

- `supabase/schema.sql`: run once in Supabase to create the database
- `app/`: screens and server routes
- `lib/`: logic for route areas, Maps links, suggestions, payment splitting and sheet import
- `app/api/v1/`: the API Gemsli calls; `app/scan/`: the box scanner
- `npm test`: tests for that logic
