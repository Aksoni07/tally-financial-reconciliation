# Frontend

React + TypeScript + Vite + Tailwind CSS, with TanStack Query for data
fetching and Lucide React for icons. Talks only to the backend API in
`../src/api/` — never to the database or TallyPrime directly.

See the [project README](../README.md) for the full feature set, the
backend setup this depends on, and how to run both together.

## Setup

```bash
npm install
cp .env.example .env
```

`VITE_API_BASE_URL` in `.env` already defaults to the backend API's default
address (`http://localhost:4000`).

## Run

```bash
npm run dev
```

Opens on `http://localhost:5173`. Requires the backend API running
separately (`npm run api` from the project root).

## Build / typecheck / test

```bash
npm run build
npm test
```
