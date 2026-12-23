# Spitzer's Express app: setup guide

Setup takes about an hour, plus a few days for the texting approval in step 4. You need a computer for setup. The driver only ever uses his phone.

You'll create five free or cheap accounts and copy a few keys into one place (Vercel). Keep a note open while you go and paste each key into it as you get it.

| Service | What it does | Cost |
|---|---|---|
| **Supabase** | Stores customers, jobs, payments and photos, and handles sign-in | Free plan is enough to start |
| **Vercel** | Runs the app and gives you the web link | Free (Hobby) plan |
| **Twilio** | Sends the automatic photo texts | About $1.15/month for the number, about 2–3¢ per photo text, and a one-time texting registration fee (step 4) |
| **OpenAI** | Turns voice memos into jobs | Usually less than 1¢ per memo. Add $5 credit. |
| **Resend** | Emails invoices | Free up to 3,000 emails/month. Needs a domain, like spitzersexpress.com. |

---

## 1. Put the code on GitHub

1. Make a free account at **github.com**.
2. Click **+ → New repository**, name it `spitzers-express`, choose **Private**, and click **Create**.
3. Click **uploading an existing file** and drag in everything from the `spitzers-express` folder, but **not** the `node_modules` folder. Click **Commit changes**.

## 2. Supabase (database and sign-in)

1. Go to **supabase.com** → **Start your project** → **New project**. Name it `spitzers-express`, pick a strong database password (save it), and choose region **East US**.
2. When it's ready, open **SQL Editor** → **New query**. Open `supabase/schema.sql`, copy all of it, paste it in, and click **Run**. You should see "Success".
3. Open **Authentication → Sign In / Providers**:
   - Leave **Email** turned on.
   - Turn **off** "Allow new users to sign up". This means nobody else can create an account.
4. Open **Authentication → Users → Add user → Create new user**. Enter the driver's email and a password, tick **Auto Confirm User**, and save. Do the same for yourself if you want access.
5. Open **Project Settings → API** and copy these three values into your note:
   - **Project URL** → `NEXT_PUBLIC_SUPABASE_URL`
   - **anon public** key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - **service_role** key → `SUPABASE_SERVICE_ROLE_KEY` (keep this one secret)

## 3. OpenAI (voice memos)

1. Go to **platform.openai.com**, sign up, then open **Settings → Billing** and add $5 credit.
2. Open **API keys → Create new secret key** and copy it → `OPENAI_API_KEY`.

## 4. Twilio (automatic photo texts)

1. Sign up at **twilio.com** and upgrade the account (add a card). Trial accounts can only text your own phone.
2. Open **Phone Numbers → Buy a number**, search area code **845**, tick **SMS** and **MMS**, and buy one.
3. **Register for US texting (required).** US carriers block business texts from unregistered numbers. Open **Messaging → Regulatory Compliance → A2P 10DLC** and register as a **Sole Proprietor** (or Standard Brand if the business has an EIN).
   - Campaign use case: "Delivery notifications".
   - Sample message: "Spitzer's Express: your delivery at 52 Bakertown Rd was completed at 2:15 PM. Photo attached. Questions? 845-781-6392"
   - Approval usually takes a few days. Twilio charges small one-time and monthly registration fees and shows the exact amounts before you submit.
   - Until it's approved, the app still saves photos. Texts show "failed" and can be resent from the job page later.
4. On the Twilio **Console** home page, copy:
   - **Account SID** → `TWILIO_ACCOUNT_SID`
   - **Auth Token** → `TWILIO_AUTH_TOKEN`
   - The number you bought, written like `+18455551234` → `TWILIO_FROM_NUMBER`

## 5. Resend (invoice emails, optional but recommended)

1. Sign up at **resend.com**. Open **Domains → Add domain** and follow the steps to add the DNS records at whoever sells you the domain (GoDaddy, Namecheap, etc.).
2. Open **API Keys → Create** and copy it → `RESEND_API_KEY`.
3. Choose the sending address, for example `invoices@spitzersexpress.com` → `INVOICE_FROM_EMAIL`.
4. If you want a copy of every invoice, put that email in `INVOICE_BCC_EMAIL`.

You can skip this step and add it later. Everything else works without it.

## 6. Vercel (puts the app online)

1. Go to **vercel.com** → **Sign up with GitHub**.
2. Click **Add New → Project** and import `spitzers-express`.
3. Before clicking Deploy, open **Environment Variables** and add each of these:

```
NEXT_PUBLIC_SUPABASE_URL        (from step 2)
NEXT_PUBLIC_SUPABASE_ANON_KEY   (from step 2)
SUPABASE_SERVICE_ROLE_KEY       (from step 2)
ALLOWED_EMAILS                  driver@email.com,your@email.com
OPENAI_API_KEY                  (from step 3)
TWILIO_ACCOUNT_SID              (from step 4)
TWILIO_AUTH_TOKEN               (from step 4)
TWILIO_FROM_NUMBER              (from step 4)
RESEND_API_KEY                  (from step 5)
INVOICE_FROM_EMAIL              (from step 5)
INVOICE_BCC_EMAIL               (optional)
CRON_SECRET                     any long random text, e.g. mash the keyboard for 30 characters
BUSINESS_NAME                   Spitzer's Express Messenger Service
BUSINESS_PHONE                  845-781-6392
```

4. Click **Deploy**. After a minute or two you get a link like `spitzers-express.vercel.app`. That link is the app.
5. Optional: under **Settings → Domains** you can use your own address, like `app.spitzersexpress.com`.

Weekly invoices go out automatically every **Friday at 9 AM**, for deliveries of the last 7 days, to customers set to "weekly invoice", and to any job marked "wants an invoice". Every invoice email has the invoice attached as a PDF.

## 7. Put it on the driver's phone

1. Open the link on his phone and sign in.
2. Add it to the home screen:
   - **iPhone:** in Safari, tap **Share → Add to Home Screen**.
   - **Android:** in Chrome, tap **⋮ → Add to Home screen**.
3. The first time he records a voice memo or takes a photo, tap **Allow** for the microphone and camera.

He stays signed in. From then on it opens like a normal app.

## 8. Bring in the old Google Sheet

1. On a computer, open the Google Sheet and choose **File → Download → Microsoft Excel (.xlsx)**.
2. In the app, open **⚙️ Settings → Import from Google Sheet** and pick the file.
3. Check the **"Same customer?"** list. It combines spellings like "Balabosta / Bolbusta / Balebusta". Untick any that are really different customers.
4. Tap **Import**.

What the import does:

- The Google Sheet is never changed.
- Card numbers, expiry dates and security codes are removed and never saved.
- Old notes are kept on each job.
- Anything unclear goes to **Settings → Things to check**. That includes lump-sum payments, payments without a method, merged names, and the old "Open Balances" figures so you can compare them.
- Running the import twice won't create duplicates.

---

## 9. Update 3: text without photo, Google Doc jobs, route sorting, WhatsApp

Run this once first: in Supabase → **SQL Editor → New query**, paste all of `supabase/update-3-doc-whatsapp-route.sql` and click **Run**.

### Delivered: photo or text only
Nothing to set up. When he taps **✓ Delivered**, he picks:
- **📷 Take photo**: the photo is texted, same as before.
- **💬 Send text without photo**: the same message goes out, minus "Photo attached".
- **Delivered, don't send a text**.

### Google Sheet / Google Doc jobs (a customer writes jobs in a shared sheet or doc)
**Use a Google Sheet.** The app adds a **Jobs** tab with fixed columns, so it reads each row exactly as written and never guesses. A Google Doc still works, but AI has to work out what each line means.

**The Jobs tab: one row = one job**

| Date | Pickup Name | Pickup Address | Pickup Phone | Drop-off Name | Drop-off Address | Drop-off Phone | Items | Price | Notes | Job # | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 12/24 | Horowitz | 12 Quickway Unit 303, Monroe | 845-555-9876 | Tversky | 1234 47th St, Brooklyn | 845-555-1234 | 2 boxes | 35 | Ring bell | *app* | *app* |

- **Must be filled in:** Date, Pickup Address, Drop-off Address. Everything else is optional. No price = the price of the same trip last time.
- **Pickup Phone** and **Drop-off Phone** are shown to the driver with a Call button. The app does not text them. A Jobs tab made before these columns: open the customer and tap **Add the phone columns**.
- **Job #** and **Status** are filled in by the app. Status shows what's wrong ("Fix: drop-off address is missing"), or Received, Picked up, Delivered.
- Only a **delivered** job is crossed out. To cross out the pickup name and address at pickup, and the drop-off name and address at delivery, turn on **Cross out pickup and drop-off separately** on that customer's page. It is for customers whose own system sends the messages, so the app doesn't text for their sheet jobs. Everyone else gets texts as usual.
- **To change a job:** edit its row. It updates the job until pickup. After pickup the Status says to call.
- **To cancel:** type `Cancel` in Status (before pickup). Deleting the row does not cancel the job.
- Rows can be sorted, moved or copied. A copied row becomes a new job. Don't change the headings.

**Adding the next customer (template)**

Once, on a computer: get [jobs-template.xlsx](public/jobs-template.xlsx) (also on the customer page), open it in Google Drive, choose **File → Save as Google Sheets**, then **Share → Anyone with the link → Viewer**. In the app, paste its link under **New customer? Send them the template**.

For each new customer: open the customer → **📄 sends jobs in a Google Doc or Sheet…** → **📤 Send the setup message**. They make their own copy, share it with the app's email, and send back the link. Paste it and tap **Link**. Every customer needs their own copy: never link the template itself.

**Setup (once)**

1. Go to **console.cloud.google.com**. Create a project (or use the one from address suggestions).
2. Open **APIs & Services → Library**, and **Enable** both **Google Docs API** and **Google Sheets API**.
3. Open **IAM & Admin → Service Accounts → Create service account**. Name it `spitzers-docs`, click **Done** (no roles needed).
4. Click the new account → **Keys → Add key → Create new key → JSON**. A file downloads.
5. In Vercel, add `GOOGLE_SERVICE_ACCOUNT_JSON` and paste the **whole contents** of that file. Redeploy.
6. In the app, open the customer → **📄 sends jobs in a Google Doc…**. It shows the email to invite. It looks like `spitzers-docs@your-project-id.iam.gserviceaccount.com` (also in the JSON file, as `client_email`). Ask the office to **Share** the doc with that email as an **Editor** (Editor is needed to cross lines out).
7. Paste the link and tap **Link**. In a Google Sheet, the Jobs tab appears by itself. **Already linked a sheet before?** Open the customer and tap **Set up the Jobs tab**.

How it works (the points about lines and guessing are for a Google Doc, or a sheet without the Jobs tab):
- The app checks the doc when he opens **Today**, and every 2 minutes while it's open. **🔄 Check the doc now** on the customer page checks right away.
- It waits until the office has stopped typing for a minute, so a half-written job isn't picked up.
- If the doc only says where to deliver, the job picks up from that customer's usual pickup address.
- Anything unclear (no price, a name it didn't know) shows up in **Settings → Things to check**.
- If the office edits a line after it became a job, no second job is made. It shows in **Things to check** instead.
- **Undo** on a delivery removes the cross-out.
- Optional, to check even when the app is closed: make a free account at **cron-job.org** and add a job every 5 minutes calling `https://YOUR-APP/api/cron/inbox` with the header `Authorization: Bearer YOUR_CRON_SECRET`. (Vercel's free plan can only run its own scheduled jobs once a day.)
- Tip: if the office sends their own texts to their customers, set this customer's **Delivery photo text goes to** to **Don't text**.

### Best order from where he is (live traffic)
**📍 Best order from where I am** on Today puts the stops in the quickest order from his location. It also has one button per area. Areas still go in this order: Monroe → Monsey → **Borough Park → Williamsburg**. Each area starts where the last one ended, and a drop-off never comes before its own pickup. The Google Maps buttons then open the route in that order.

- **With live traffic (recommended):** in Google Cloud, enable **Routes API** on the same project as `GOOGLE_MAPS_API_KEY` (see "Better address suggestions" below). One driver stays well inside Google's free monthly allowance.
- **Without a Google key**, it sorts by distance instead (no traffic).

### WhatsApp messages → jobs
WhatsApp doesn't let apps read his own chats or groups. He has three ways to get a message in:

1. **Copy and paste (works now, free):** in WhatsApp press and hold the message → **Copy** (select several to copy them together). In the app tap **+ New Job → 🎤 Voice → 📋 Paste a WhatsApp message**. He checks the job and taps **Looks good**.
2. **Share (Android, works now, free):** after adding the app to the home screen, press and hold the message → **Share** → **Spitzer's**. It opens with the job already read.
3. **Forward to the business WhatsApp number (automatic):** jobs are added without opening the app, and he gets a WhatsApp reply listing them. Text and voice notes both work.
   1. In Twilio: **Messaging → Senders → WhatsApp senders**, and register **the same Twilio number you already text from** (no new number needed). Twilio walks you through linking a Meta Business account and verifies the number by itself. Approval can take a few days. The number can't already be in use on a WhatsApp app. Afterwards, check that the number still sends texts and still has the call setting from "Forward calls" below, because WhatsApp setup can change it.
   2. In the sender's settings, set **Webhook URL for incoming messages** to `https://YOUR-APP/api/whatsapp` (method POST).
   3. In Vercel, add `WHATSAPP_ALLOWED_NUMBERS` with the driver's phone (and the office's), comma separated, e.g. `8455551234,8455556789`. Messages from any other number are ignored. Also add `PUBLIC_APP_URL` with the app's address, e.g. `https://spitzers-express.vercel.app`. Redeploy.
   4. Save the business number in his phone. To add a job, he forwards the customer's message to that number.

   Cost: Twilio charges about half a cent per WhatsApp message each way. Replies to messages he sends are free on WhatsApp's side.

   Why not a WhatsApp group? WhatsApp's API only allows groups for businesses with an "Official Business Account" (the verified badge), which a small business usually can't get. The business number also can't join a group someone else made. Forwarding to the number does the same job.

### Forward calls to the business number
Customers who call the Twilio number can ring through to another phone.

1. In Vercel, add `CALL_FORWARD_TO` with the phone that should ring, e.g. `8455551234`, and `PUBLIC_APP_URL` if it isn't there yet. Redeploy.
2. In Twilio: **Phone Numbers → Manage → Active numbers →** click the number **→ Voice configuration → A call comes in → Webhook**, set `https://YOUR-APP/api/call`, method **HTTP POST**, and **Save**.

The caller's own number shows on the phone that rings. If nobody answers in about 25 seconds, the caller hears a short message. Cost: about 2¢ per minute (Twilio charges for the incoming call and the forwarded call).

---

## 10. Update 4: Gemsli books deliveries, box labels, box scanning

Gemsli enters deliveries in its own system. Spitzer's Express gives back a label for every box, which Gemsli prints on its Zebra 4×6 printer. The driver scans the boxes at pickup and at delivery, and Gemsli's server is told when each delivery is picked up, arriving soon and delivered.

1. In Supabase → **SQL Editor → New query**, paste all of `supabase/update-4-gemsli.sql` and click **Run**.
2. In Vercel, add these and redeploy:
   ```
   GEMSLI_API_KEY          a long random password for Gemsli, e.g. 40 random letters and numbers
   GEMSLI_WEBHOOK_URL      the address on Gemsli's server that gets status updates (Gemsli gives you this)
   GEMSLI_WEBHOOK_SECRET   another long random password, shared with Gemsli, to sign the updates
   PUBLIC_APP_URL          the app's address, e.g. https://spitzers-express.vercel.app (if not there already)
   ```
   Optional: `GEMSLI_PICKUP_ADDRESS` (Gemsli's pickup address, if it isn't saved on the Gemsli customer), `GEMSLI_CUSTOMER_NAME` (if the customer is saved under a different name than "Gemsli").
3. Send Gemsli's developer `docs/api.md`, the app's address, `GEMSLI_API_KEY` and `GEMSLI_WEBHOOK_SECRET`. Send the keys privately, not in a group chat. (For new API customers, use the client portal in section 11 instead: you don't send keys at all.)
4. So status updates that didn't go through are retried even when the app is closed, set up the 5-minute **cron-job.org** call to `/api/cron/inbox` described under "Google Doc / Google Sheet jobs" above (skip if it's already set up).

How it works:
- Every delivery Gemsli books for a day lands on **one job** for Gemsli that day: one pickup at Gemsli, and a drop-off per address. The job's price is all of Gemsli's prices added up; Gemsli's price is used as is.
- The first time Gemsli books, the app makes a **Gemsli** customer if there isn't one, with photo texts turned off (Gemsli tells its own customers). Save Gemsli's pickup address on that customer.
- Gemsli can book days ahead. Those deliveries show on that day in **Today**.
- Each label has a **huge box number** (counted 1, 2, 3 … through the whole day), a **black shape for the day** (circle Sun, square Mon, triangle Tue, diamond Wed, star Thu, hexagon Fri), the address, and a **QR code**.
- Reading photos uses the same OpenAI key as voice memos (about a tenth of a cent per photo without a QR code). Photos where the phone finds the QR code don't cost anything.

## 11. Update 5: tracking numbers, tracking page, client portal

Every API delivery gets a **tracking number** (like `SX7KQ4M9TZ2HAB`) and a **public tracking link** the customer's own customers can open on a phone with no login. API customers now **sign in to a client portal and make their own API keys**, so you never send a key again.

1. In Supabase → **SQL Editor → New query**, paste all of `supabase/update-5-tracking-portal.sql` and click **Run**. Deliveries already booked (including test ones) get a tracking number too.
2. The portal emails a sign-in code with **Resend**, so `RESEND_API_KEY` and `INVOICE_FROM_EMAIL` must be set (section 5).
3. Optional, in Vercel:
   ```
   TRACKING_BASE_URL   the address tracking links start with, e.g. https://www.spitzersexpress.com
                       (only if that domain points at this app in Vercel → Settings → Domains; otherwise leave it out
                       and links use PUBLIC_APP_URL)
   PORTAL_SECRET       any long random text, signs portal sign-ins (made from the Supabase key if left out)
   ```
   Redeploy.

**Adding an API customer:** in the app go to **⚙️ Settings → API customers → + Add API customer**. Type the business name (shown on labels and the tracking page) and the emails of the people who may sign in. Then send them the portal link shown there (`https://YOUR-APP/portal`). They:
- sign in with their email and a 6-digit code sent to it,
- make API keys (shown once; they can make new ones and turn old ones off),
- set the address that gets status updates and see the signing secret, send a test update,
- read the API guide, and see their recent deliveries with tracking links.

To take someone's access away, remove their email (or the whole customer) in Settings. Removing the customer turns off every key they made.

**Gemsli:** its old key and webhook settings in Vercel (`GEMSLI_*`) keep working. Add Gemsli in **Settings → API customers** with the same name as its customer (e.g. "Gemsli") and its developers' emails, and they can sign in too. Once Gemsli has switched to a key from the portal and set its webhook there, you can delete `GEMSLI_API_KEY`, `GEMSLI_WEBHOOK_URL` and `GEMSLI_WEBHOOK_SECRET` from Vercel.

**What the tracking page shows:** status (scheduled, picked up, arriving soon, delivered), delivery date, the time delivered, boxes scanned at the door and your delivery photo for that stop. It shows the recipient's name and address and the business it came from, never the price or phone numbers. A box's QR code opens the job for you (signed in) and the tracking page for anyone else.

## How he uses it day to day

- **🚚 Today:** all stops for the day, split into Monroe / Monsey / Borough Park / Williamsburg, each with an **Open in Google Maps** button. Tap **📍 Best order from where I am** to sort them quickest-first with live traffic. Tap **✓ Picked up** at a pickup. At a drop-off, tap **✓ Delivered** and choose **📷 Take photo** (texted with the photo) or **💬 Send text without photo**. Use the ↑ ↓ arrows to change the order by hand.
- **➕ New Job:** pick the customer, tap one of their **usual trips**, check the price, and tap **Add**.
- **🎤 Voice:** tap the mic and say the jobs, or tap **📋 Paste a WhatsApp message**. Check each one and tap **Looks good**. Yellow boxes are guesses from past trips that he didn't say in the memo.
- **👥 Customers:** phone numbers, usual trips, saved prices, what they owe, and who gets the photo text.
- **💵 Money:** today's totals, who owes money, record a payment (one payment can cover many jobs), and send invoices (last 7 days, open balance only, or dates and jobs you choose).
- **📦 Gemsli boxes:** at Gemsli, open the pickup (on **Today** or in the job) and tap **📷 Scan boxes in**. The camera stays open: tap the orange button for each label, one after the other, without waiting. Each photo is read while he takes the next. The top shows **14 of 20** and which numbers are missing. When all boxes are scanned, the pickup is marked done by itself. A box for another day or another address gets a warning and a buzz. If a photo won't read, tap the box number in the grid or type it. At each drop-off, tap **📷 Scan boxes**, then **✓ Delivered** as usual. Opening an area's route in Google Maps tells Gemsli those deliveries are arriving soon.

## Optional: better address suggestions (Google)

Address suggestions work out of the box using free OpenStreetMap data. For Google-quality results:
1. Go to **console.cloud.google.com**, create a project, and turn on **Places API (New)**.
2. Open **APIs & Services → Credentials → Create credentials → API key**.
3. In Vercel, add `GOOGLE_MAPS_API_KEY` with that key and redeploy.

Google gives a large free monthly allowance, which one driver won't use up.

For **📍 Best order with live traffic**, also turn on **Routes API** in the same project. The same key is used.

## If something goes wrong

- **Photo text failed:** open the job and look under the photo for the reason, then tap **Resend**. The usual causes are a customer with no phone number saved, or Twilio registration still pending.
- **Voice memo didn't work:** check the OpenAI credit balance. He can always use **⌨️ Type it** instead.
- **Forgot password:** in Supabase → Authentication → Users, click the user and choose **Send password recovery**, or set a new password.
