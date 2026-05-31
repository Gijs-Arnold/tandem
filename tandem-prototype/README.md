# Tandem Prototype

Tandem is a private two-person mood, energy, daily chat, and optional cycle-sharing app prototype.

## Preview Locally

```powershell
npm.cmd run start
```

Then open:

```text
http://localhost:4173
```

For phone preview on the same Wi-Fi, use your computer's local IP address:

```text
http://192.168.2.19:4173
```

## Host The Prototype

This folder can be deployed as a static site on Vercel, Netlify, Cloudflare Pages, GitHub Pages, or any static web host.

Recommended quick path:

1. Create a GitHub repository.
2. Push this `tandem-prototype` folder.
3. Import the repository into Vercel.
4. Use `tandem-prototype` as the root directory.
5. Leave build command empty.
6. Leave output directory empty or set it to `.`.

## Supabase URL And Key

The hosted PWA uses two safe public Supabase values:

```text
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-or-publishable-key
```

This static app currently reads these public values from `config.js`.

In Supabase:

1. Open your project in the Supabase dashboard.
2. Open the project's **Connect** dialog, or go to **Settings > API Keys**.
3. Copy the **Project URL**. It should look like `https://abcxyz.supabase.co`.
4. Copy the public client key. This may be called **anon**, **publishable**, or **public** depending on the dashboard view.
5. Do not copy or share the `service_role` key.

If Supabase shows an **API URL** like this:

```text
https://abcxyz.supabase.co/rest/v1/
```

Use only the base part in the app:

```text
https://abcxyz.supabase.co
```

In Vercel:

No build step is needed for this static version. `config.js` is included directly.

## Important Limitation

The current hosted PWA now has frontend support for:

- Email/password login.
- One-use invite code pairing.
- Daily check-ins.
- Per-day chat and reactions.
- Optional cycle sharing with row-level privacy.

It does not yet include native push notifications or true iOS/Android widgets. Those still belong in the later Expo/native app build.

The draft database schema is in `supabase/schema.sql`.

Before the real app can save data, open Supabase SQL Editor, paste `supabase/schema.sql`, and run it once.

## Next Build Step

Deploy this folder on Vercel and run the Supabase schema once.
