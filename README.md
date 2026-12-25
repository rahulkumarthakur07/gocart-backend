# Yetiwize Backend

Express REST API for Yetiwize with Prisma and PostgreSQL.

- **Local:** `npm run dev` → [http://localhost:4000](http://localhost:4000)
- **Health:** `GET /health` and `GET /api/health`
- **Production:** [https://api.yetiwize.com](https://api.yetiwize.com)

## Setup

```bash
cp .env.example .env
npm install
npm run db:generate
npm run db:migrate:deploy
npm run db:seed
npm run dev
```

## Environment variables

See `.env.example` and `.env.production.example`. Required: `JWT_SECRET`, `DATABASE_URL`, `DIRECT_URL`, `CORS_ORIGIN`.

## cPanel deployment (Prabhu Host)

Full steps: **[CPANEL_DEPLOYMENT.md](./CPANEL_DEPLOYMENT.md)**

| cPanel setting | Value |
|----------------|--------|
| Startup file | `app.js` |
| Alternate | `npm start` → `src/index.js` |

## Seeded logins

| Role | Email | Password |
|------|--------|----------|
| Admin | `admin@gocart.local` | `Admin123!` |
| Vendor | `happyshop@gocart.local` | `Vendor123!` |
| Vendor | `techbazaar@gocart.local` | `Vendor123!` |
| Vendor (`npm run db:seed:demo`) | `generalfootwear@gocart.local` | `Vendor123!` |
| Vendor (`npm run db:seed:demo`) | `urbanwear@gocart.local` | `Vendor123!` |
| Customer | `customer@gocart.local` | `Customer123!` |

## License

MIT