# TripGenie

**TripGenie** is an AI-assisted travel discovery, route-optimized itinerary planning, and realtime group collaboration platform built for Vietnam travel.

- **Live Web:** https://tripgenie-vn.vercel.app

---

## System Architecture

```mermaid
flowchart LR
    Client["Browser (Next.js App Router)"] -->|"Same-Origin /api/v1/*\n(HttpOnly Cookies)"| Proxy["Next.js Reverse Proxy\n(next.config.ts)"]
    Proxy -->|"Server-side BACKEND_API_URL"| API["NestJS Modular API"]
    API --> PG[("PostgreSQL\nPostGIS · pgvector · pg_trgm")]
    API --> Redis[("Redis\nPub/Sub · BullMQ · Cache · Blacklist")]
    API --> Ext["External Providers\nGemini · OSRM · Open-Meteo · Nominatim · Brevo"]
```

### Architectural Decisions
- **Same-Origin Reverse Proxy:** All browser requests hit `/api/v1/*` on the Next.js origin and are rewritten server-side to NestJS, keeping backend origins hidden from client bundles and allowing `HttpOnly` JWT cookies without cross-origin friction.
- **Resilient AI + Deterministic Fallbacks:** LLM-driven workflows (itinerary synthesis, semantic search, RAG) are strictly grounded in database entities and paired with deterministic fallbacks so external API timeouts or quota limits never break core user flows.
- **Trust-Boundary Sanitization & Defense-in-Depth:** External crawled payloads, uploaded media, community content, and rendered structured data (`JSON-LD`) are validated and sanitized at service boundaries.

---

## Core Features & Engineering Highlights

### 1. Hybrid Spatial & Semantic Place Discovery
- **Single-Brain Query Parser:** Bilingual (`vi`/`en`) server-side NLP parser extracts coordinates, radius constraints, spatial anchors (areas and landmarks with tone-compatibility checks), and category intents while preserving clean Vietnamese diacritics.
- **3-Step Retrieval Pipeline:**
  1. **Lexical & Spatial SQL:** `pg_trgm` GIN matching combined with PostGIS `ST_DWithin` spatial filtering and local-timezone open-now evaluation.
  2. **Semantic Vector Fallback (`pgvector`):** Triggered when descriptive or mood queries yield zero lexical matches, locking spatial and category constraints onto cosine-similarity search.
  3. **Graceful SQL Relaxation:** Relaxes soft keywords while preserving area, category, and quality filters so searches degrade cleanly.
- **Interactive Maps & Place Insights:** MapLibre/VietMap integration, OSRM multi-mode routing with Haversine fallback, bilingual place details, and trust-boundary sanitized external reviews and amenities separated from native TripGenie UGC.

### 2. Hybrid AI Itinerary Engine
- **Candidate Curation:** Queries active places within area bounding boxes, applies Bayesian quality scoring and brand-chain deduplication, and balances category quotas across sightseeing, dining, and leisure stops.
- **Geographic Day Clustering:** Projects coordinates for deterministic **Farthest-First + Lloyd K-Means** clustering per trip day, followed by role-minimum rebalancing so each day maintains balanced meal and activity coverage.
- **AI Synthesis & Deterministic Fallback:** Prompts Gemini strictly with curated `placeId` pools and weather guidance; falls back seamlessly to a deterministic slot-based planner (`buildFallbackPlan`) if LLM generation fails or times out.
- **Route Optimization, Transit & Budgeting:**
  - **Day Route Optimizer:** Permutes stops per day using **Branch-and-Bound DFS** (or **Greedy** for larger stops), minimizing weighted travel distance, time-slot role penalties, and closed-hours penalties while preserving schedule windows.
  - **Intercity Transit Strategies:** Strategy-based evaluation across flight, train, bus, and road modes with island/ferry hub awareness.
  - **Bottom-Up Budgeting:** Aggregates stop costs, group lodging capacity, and transport estimates into a breakdown scaled by party size.

### 3. AI Copilot & Realtime Group Collaboration
- **Tool-Calling AI Copilot:** Two-turn Gemini Function Calling architecture backed by a Strategy handler map across domain tools (`search_places`, `swap_activity`, `add_activity`, `remove_activity`, `move_activity`, `swap_days`, `change_destination`).
- **Human-in-the-Loop Proposals & Fast Swaps:** Defaults to `dryRun` proposal cards stored in chat history for explicit user review before persisting mutations; supports BullMQ background conversation summarization and zero-LLM quick alternative swaps within nearby radiuses.
- **Realtime Sync (`SSE` + Redis Pub/Sub):** Live itinerary synchronization across connected group members using per-itinerary RxJS `Subject` streams, Redis Pub/Sub fan-out, and proxy-safe heartbeats.
- **Role-Based Group Governance:** `EDITOR`/`VIEWER` access control, email invitations, idempotent voting (`toggleVote`), and optimistic-claim proposal resolution with automatic budget recalculation.

### 4. Agentic RAG Travel Advisor & Platform Capabilities
- **Agentic RAG Advisor:** Multi-turn tool-calling loop over chunked Vietnam travel knowledge stored in `pgvector`, using hybrid vector + trigram retrieval, CRAG-lite score-gap filtering, and live weather tool access.
- **Resilient SSE Streaming:** Streams responses incrementally and preserves partial message buffers if a connection drops or a user aborts mid-generation.
- **Security, Moderation & SEO:** `HttpOnly` JWT access/refresh rotation with Redis token revocation, Google OAuth, OTP email delivery, 3-tier community content moderation, admin crawler/enrichment jobs via BullMQ, and Next.js SEO (`robots.txt`, ISR `sitemap.xml`, canonical URLs, and XSS-safe Schema.org `JSON-LD`).

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS, TanStack Query, Zustand, MapLibre GL / VietMap, i18n (`vi`/`en`) |
| **Backend** | NestJS 11, TypeScript, Prisma ORM, class-validator, BullMQ, SSE (`RxJS`) |
| **Database & Cache** | PostgreSQL (`PostGIS`, `pgvector`, `pg_trgm`), Redis (Pub/Sub, Rate Limiting, Token Blacklist, Caching) |
| **AI & External APIs** | Google Gemini (Chat, Function Calling, Embeddings), OSRM, Open-Meteo, Nominatim, Brevo, Cloudinary |
| **Testing & Tooling** | Jest, Vitest, ESLint, GitHub Actions |

---

## Repository Structure

| Path | Purpose |
| :--- | :--- |
| `frontend/` | Next.js App Router web application, SEO routes, maps, and planner UI |
| `backend/` | Modular NestJS API, Prisma schema & migrations, AI engines, crawler & enrichment workers |
| `test/` | Frontend Vitest suites and shared test artifacts |
| `.github/` | GitHub Actions CI workflows |

---

## Local Development Setup

### Prerequisites
- Node.js 20 or newer
- npm
- Docker Desktop (for local PostgreSQL with PostGIS/`pgvector` and Redis)

### 1. Backend Setup

```bash
cd backend
npm install
npx prisma generate
docker compose up -d
```

Copy `backend/.env.example` to `backend/.env` and configure required database, Redis, JWT, and API credentials. When running both apps locally, set `PORT=3001` in `backend/.env` and run:

```bash
npm run start:dev
```

### 2. Frontend Setup

```bash
cd frontend
npm install
```

Copy `frontend/.env.example` to `frontend/.env.local`, configure your API proxy URL and domain-restricted VietMap key, then run:

```bash
npm run dev
```

The frontend runs at `http://localhost:3000`.

> Never commit real API keys, OAuth credentials, JWT secrets, or database connection strings.

---

## Verification

**Backend:**

```bash
cd backend
npm test
npm run build
```

**Frontend:**

```bash
cd frontend
npx tsc --noEmit
npm test
npm run lint
npm run build
```

---

## Branches

- `main`: Production-ready release branch.
- `develop`: Active integration branch.

## License

See [LICENSE](LICENSE).
