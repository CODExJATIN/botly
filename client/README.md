# Botly client

Use Node 24 and run `npm ci` here. Start the [API](../server/README.md)
and run `npm run dev`. Open http://localhost:3000/bots to sign in.
The homepage and documentation work without the API.

Next.js forwards /frontend-api and /bot-api to http://127.0.0.1:8001.
For a different API, set BOTLY_API_ORIGIN in client/.env.local before
building. Use the API origin without a trailing slash. The browser uses
same-origin requests. Keep signing keys and database credentials on the server.

Run `npm run lint`, `npm run build` and `npm start` for production.
