# Botly client

Use Node 22 or 24 and run `npm ci` in this directory.
Run `npm run dev` and open http://localhost:3000.
The home page and MDX documentation work without a backend.

For bots, creation and playground, create `.env.local` with the Clerk
publishable key and backend origin (without a trailing slash).

```dotenv
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
NEXT_PUBLIC_BASE_URL=
```

Both values are public and bundled at build time. Keep secret keys on the server.
Allow the frontend origin in the backend CORS settings and use the same Clerk instance.
Restart development after changes.

Deploy from `client` as a Next.js app using `npm run build` and `npm start`.
