<p align="center">
  <img src="docs/banner.png" alt="The Yichud App. One tap shows everyone where you are, so a Shomer can come to you." width="100%">
</p>

# The Yichud App

Need a Shomer? Open the app, tap one button, and a red circle shows everyone your general area. Shomrim who accept get your exact location. There's no account and no sign-up.

- **Website:** https://theyichudapp.goodshabbos.workers.dev
- **Android:** [The Yichud App on Google Play](https://play.google.com/store/apps/details?id=com.theyichudapp)
- **Contact and sponsorship:** goodshabbos@protonmail.com

> **Anyone can accept.** The map shows only a general area, but anyone who accepts a shmira, or has its link, can see the exact location, address, notes and photo until the request ends. Don't include door codes or anything else you wouldn't want a stranger to see. The app doesn't check who anyone is, and isn't an emergency service.

## Screenshots

| 1. Find yourself on the map | 2. Say where you are and how to get in | 3. Choose when to be removed |
|:---:|:---:|:---:|
| <img src="store/screenshot-1-map.png" alt="Map with a red You are here drop and the I need a Shomer button" width="240"> | <img src="store/screenshot-2-address.png" alt="Form with the address, how to get in, and a Take a photo button" width="240"> | <img src="store/screenshot-3-time.png" alt="Choices of 15 minutes, 30 minutes, 1 hour, 2 hours, or I'll come back to remove it" width="240"> |

| 4. Send your link | 5. Your dot is live | 6. What a helper sees |
|:---:|:---:|:---:|
| <img src="docs/share.jpg" alt="Your position is live, with a link to copy" width="240"> | <img src="docs/live.jpg" alt="Map with a live dot, a countdown and a Remove my position button" width="240"> | <img src="docs/details.jpg" alt="Someone needs a Shomer, with the address, how to get in, and Report or hide" width="240"> |

Screenshots 1 to 3 show Google Maps. Screenshots 4 to 6 show the free backup map and use made-up details.

## What it does

**If you need a Shomer**
- The map zooms to your location and marks it "You are here".
- Your address is filled in for you, and you can correct it.
- You must say how to get in. A photo is optional.
- You choose 15 minutes, 30 minutes, 1 hour, 2 hours, or "I'll come back to remove it", which ends after 12 hours at most.
- You see the name of each Shomer who accepts, and can remove or report them.
- You get a short link, such as `/s/k3mx7pq2wd`, that opens your exact request.
- Tap **Job complete** when you're done. Everyone who accepted is told.

**If you can help**
- Areas appear and disappear live, and the app tells you while it's open if one is near you.
- Tap an area, enter your first name and accept to see the exact spot, address, how to get in, and any photo.
- An area stays open for more Shomrim to join until the job is complete.
- Turn on notifications to hear when the job is complete, even with the app closed.
- **Report or hide** reports a request, or hides that person's requests from you.

## How it's built

| Part | Made with |
|---|---|
| Web app | TypeScript and [Vite](https://vite.dev), with no framework |
| Map | Google Maps, with [Leaflet](https://leafletjs.com) and [OpenStreetMap](https://www.openstreetmap.org) as the backup |
| Address lookup | Google Geocoding, with OpenStreetMap's Nominatim as the backup |
| Database and live updates | [Supabase](https://supabase.com) (Postgres, Realtime and pg_cron) |
| Hosting and notifications | [Cloudflare Workers](https://workers.cloudflare.com) and Web Push |
| Android app | Trusted Web Activity: a thin wrapper that opens the website full screen |

Because the Android app shows the website, most changes reach it as soon as the website is published.

### Project layout

```
index.html            The app's screens
privacy.html          Privacy policy
rules.html            Rules and child safety standards
src/
  main.ts             App logic
  map-google.ts       Google map
  map-osm.ts          Backup map
  address.ts          Address lookup
  photo.ts            Shrinks photos before sending
  device.ts           Random ID for this device
  backend-supabase.ts Live database
  backend-demo.ts     Test mode, no database needed
  push.ts             Turns on notifications
worker/               Sends notifications
supabase/             Database setup, updates and tests
android/              Android wrapper
public/               Icon, manifest, headers, Android app link
store/                Google Play text and pictures
docs/                 Banner and extra pictures for this README
```

## Run it on your computer

You need Node.js 22.19 or newer.

```sh
git clone https://github.com/GoodShabbos/the-yichud-app.git
cd the-yichud-app
npm install
npm run dev
```

With no settings, the app runs in **test mode**: it uses the free map, and requests are visible only in your own browser. Add `?user=2` to the address in a second tab to act as another person.

### Settings

Copy `.env.example` to `.env.local` and fill it in. Git ignores `.env.local`.

| Setting | What it's for |
|---|---|
| `VITE_GOOGLE_MAPS_KEY` | One Google Maps key. Leave it blank to use the free map. |
| `VITE_SUPABASE_URL` | Your Supabase project address |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Your Supabase **publishable** key, never the secret key |
| `VITE_PUSH_PUBLIC_KEY` | Public half of your notification key pair. Leave it blank to turn notifications off. |

Notifications also need five Cloudflare secrets: `PUSH_PRIVATE_KEY`, `PUSH_PUBLIC_KEY`, `OUTBOX_KEY`, `SUPABASE_URL` and `SUPABASE_KEY`. Keep them in `.env.worker`, which Git ignores. In `supabase/update-3.sql`, replace the long fingerprint in `take_outbox` with the SHA-256 of your own `OUTBOX_KEY`.

- Every `VITE_` setting ends up in the public website, so restrict your Google key to your own web address.
- Enter only one key in `VITE_GOOGLE_MAPS_KEY`. Two keys there are read as a single invalid key.
- The code also reads `VITE_GOOGLE_MAPS_KEYS`. Leave it blank: using several keys to get past Google's limits is against Google's terms.
- For a public app, use a standard key with billing and a daily cap. Google's Demo Keys aren't meant for live apps.

### Set up the database

1. Create a **new** Supabase project used only for this app.
2. In its SQL Editor, run these files once each, in this order:
   1. `supabase/schema.sql`
   2. `supabase/update-1.sql` (photos, short links and required notes)
   3. `supabase/update-2.sql` (reporting, hiding and banning)
   4. `supabase/update-3.sql` (general areas, accepting and notifications)

### Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app on your computer |
| `npm test` | Tests the database rules and notification encryption, with no Supabase project needed |
| `npm run build` | Checks the code and builds the website into `dist` |
| `npm run build:demo` | Builds a test-mode version into `dist-demo` |
| `npm run deploy` | Builds the website and publishes it to Cloudflare |

## Publish your own copy

**Website:** change `name` in `wrangler.jsonc`, sign in with `npx wrangler login`, then run `npm run deploy`. Update the contact details in `index.html`, `privacy.html` and `rules.html`.

**Android:**
1. Change `host`, `namespace` and `applicationId` in `android/app/build.gradle`.
2. Put your app's name and signing fingerprints in `public/.well-known/assetlinks.json`, then publish the website. Without this, Android shows an address bar.
3. Create your own signing key and an `android/keystore.properties` file with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`.
4. Raise `versionCode` for every upload, then build:

```sh
cd android
./gradlew bundleRelease
```

Never commit the signing key or `keystore.properties`, and keep a private backup of both. `build-release.sh` is a version of this command for one particular Windows PC.

## Privacy and safety

- **No accounts, ads or analytics.** Each device has a random ID, and the database stores only a scrambled (hashed) copy.
- **Automatic deletion.** Requests stop showing when their time runs out. A clean-up job runs every minute to delete them, along with their photos.
- **Database-enforced rules.** Only the device that made a request can remove it through the app.
- **Limits on misuse.** One live request per device, and up to 10 requests an hour per device or 30 per internet connection.
- **Reports** are kept for 30 days.

Read the [privacy policy](https://theyichudapp.goodshabbos.workers.dev/privacy) and the [rules](https://theyichudapp.goodshabbos.workers.dev/rules).

### Handling reports

The app doesn't alert anyone to new reports, so check them regularly in the Supabase SQL Editor:

```sql
select * from private.reports order by created_at desc;
```

To remove a request and ban the device that made it, use the report's number:

```sql
select private.ban(123);
```

## Known limits

- Nobody is verified, whether they're asking or helping.
- Location accuracy depends on the device. Computers can be a long way off.
- Dots appear only while the app is open. There are no notifications.
- OpenStreetMap's public servers are meant for light use, so a busy app needs a sturdier backup map.

## Licence

No licence has been chosen yet, so all rights are reserved. Email goodshabbos@protonmail.com to ask about reusing the code.
