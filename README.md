# TripCraft

TripCraft is an AI-assisted trip planner that turns a short travel brief into a day-by-day itinerary. It retrieves destination guide content from MongoDB Atlas, uses Gemini or optional Groq chat generation, and supports authenticated itinerary editing.

[![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/cloud/atlas)

## Current status

Implemented:

- Public landing page and trip-brief form
- Google OAuth sign-in and protected trip APIs
- MongoDB Atlas collections, validators, indexes, and seed data
- Gemini chat generation through the Vercel AI SDK
- Optional Groq text generation
- Google embedding generation and Atlas Vector Search retrieval
- Saved trips with an authenticated trip list and trip detail view
- Day-level conversational itinerary editing
- Public read-only share pages
- UTC daily usage limits

Planned:

- Share-link management controls in the user interface
- Production deployment
- Live travel, flight, hotel, and booking providers
- Broader destination coverage

## How it works

1. **Destination retrieval**

   The seed script stores destination summaries and guide passages in MongoDB. Each guide passage can include a Google embedding. Atlas Vector Search retrieves relevant chunks for itinerary generation and day editing.

2. **Itinerary generation**

   An authenticated request sends a trip brief to `POST /api/trips/generate`. Gemini or Groq generates the itinerary, Zod validates the result, and TripCraft saves the trip and separate day documents under the signed-in user's ID. Repeating an unchanged brief returns the existing saved trip.

3. **Conversational editing**

   `POST /api/trips/[id]/chat` revises one day using a fresh guide retrieval. It validates the revised day, saves the day and both chat-history entries in a MongoDB transaction, and then streams the assistant response and day update.

4. **Accounts and sharing**

   Auth.js protects the trip pages and trip APIs with Google OAuth. Read-only itinerary pages are available at `/share/[slug]` for trips with sharing enabled in the database.

## Features

- Public trip planner form
- Saved-trip collection at `/trips`
- Owned trip detail view at `/trips/[id]`
- Streaming, day-level chat editing
- Public share routes with itinerary metadata
- Idempotent trip generation for unchanged briefs
- Three generated trips per user per UTC day
- Twenty chat edits per user per UTC day
- On-demand guide generation for a destination not in the seed data

## Tech stack

| Layer | Implementation |
| --- | --- |
| Framework | Next.js 16 App Router |
| UI | React 19 |
| Language | TypeScript |
| Styling | CSS modules and global CSS |
| Database | MongoDB Atlas |
| Search | Atlas Vector Search |
| Text generation | Gemini with optional Groq fallback |
| Embeddings | Google Gemini embeddings |
| Auth | Auth.js with Google OAuth |

## Getting started

### Prerequisites

- Node.js 20+
- npm
- MongoDB Atlas with transaction support
- Google AI Studio credentials
- A Google OAuth 2.0 web application

### Install

```bash
git clone https://github.com/imran2522/Tripcarft.git
cd Tripcarft
npm install
cp .env.example .env.local
```

Set the values in `.env.local` as described below.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB Atlas connection string; required by the app and seed script |
| `MONGODB_DB` | Database name; defaults to `tripcraft` |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google AI API key for Gemini chat and embeddings |
| `AI_CHAT_PROVIDER` | Text provider: `google` or `groq`; defaults to `google` |
| `GEMINI_CHAT_MODEL` | Currently available Google chat model |
| `GROQ_API_KEY` | Groq API key when `AI_CHAT_PROVIDER=groq` |
| `GROQ_CHAT_MODEL` | Groq chat model |
| `EMBEDDING_MODEL` | Google embedding model; the example uses `gemini-embedding-2` |
| `EMBEDDING_DIMENSIONS` | Output dimensions for the embedding model; the example uses `768` |
| `AUTH_SECRET` | Random Auth.js secret |
| `AUTH_GOOGLE_ID` | Google OAuth client ID |
| `AUTH_GOOGLE_SECRET` | Google OAuth client secret |

Generate `AUTH_SECRET` with:

```bash
openssl rand -base64 32
```

Register `http://localhost:3000/api/auth/callback/google` as a Google OAuth redirect URI. Add the corresponding production callback URL when deploying. The OAuth credentials are separate from `GOOGLE_GENERATIVE_AI_API_KEY`.

Gemini is the default for chat and embeddings. Groq can replace Gemini for text generation only:

```bash
AI_CHAT_PROVIDER=groq
GROQ_API_KEY=...
GROQ_CHAT_MODEL=...
```

Groq does not provide embeddings, so guide retrieval still requires Google embedding settings.

## Seed data

Run the seed script:

```bash
npm run seed
```

The script upserts five destinations—Istanbul, Cappadocia, Lisbon, Kyoto, and Cairo—with six guide chunks each, and seeds an example Istanbul trip. It is safe to rerun.

Without `GOOGLE_GENERATIVE_AI_API_KEY`, guide text is stored without embeddings. Set the Google key and rerun the seed script to generate embeddings.

```bash
npm run seed -- --reset
```

`--reset` drops the `destinations`, `trips`, and `itineraryDays` collections before recreating the seed data. It is destructive.

Destination guides not present in MongoDB can be generated on demand with Gemini and saved for reuse. This requires `GEMINI_CHAT_MODEL`, `GOOGLE_GENERATIVE_AI_API_KEY`, `EMBEDDING_MODEL`, and `EMBEDDING_DIMENSIONS`. Generated guides are AI-created and should be checked for current venue details, prices, and schedules.

## Create the Atlas Vector Search index

TripCraft indexes the `guideChunks` array with `nestedRoot: "guideChunks"`. The checked-in definition is in [`docs/atlas-vector-index.json`](docs/atlas-vector-index.json):

```json
{
  "name": "destination-guide-chunks",
  "type": "vectorSearch",
  "fields": [
    {
      "type": "vector",
      "path": "guideChunks.embedding",
      "numDimensions": "${EMBEDDING_DIMENSIONS}",
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "country"
    },
    {
      "type": "filter",
      "path": "tags"
    }
  ],
  "nestedRoot": "guideChunks"
}
```

The JSON is a template because Atlas requires a numeric `numDimensions`. Render it with the configured environment:

```bash
node --env-file=.env.local -e 'const fs = require("node:fs"); const dimensions = process.env.EMBEDDING_DIMENSIONS; if (!/^[1-9]\d*$/.test(dimensions ?? "")) throw new Error("Set EMBEDDING_DIMENSIONS to a positive integer in .env.local"); const template = fs.readFileSync("docs/atlas-vector-index.json", "utf8"); process.stdout.write(template.replace("\"${EMBEDDING_DIMENSIONS}\"", dimensions));'
```

In Atlas:

1. Select the `destinations` collection in the `tripcraft` database.
2. Open the Search tab and choose **Create Search Index**.
3. Select the JSON editor and Vector Search index type.
4. Paste the rendered definition and name it `destination-guide-chunks`.
5. Wait until the index status is Active.

Changing the embedding model or dimension requires re-seeding and recreating the index to match.

## API endpoints

Sign in at `/api/auth/signin` before calling protected trip routes.

Generate a trip:

```bash
curl -X POST http://localhost:3000/api/trips/generate \
  -H "Content-Type: application/json" \
  -d '{"brief":{"cities":["Istanbul"],"startDate":"2027-05-10","endDate":"2027-05-12","interests":["food","history"],"budget":"mid","notes":"Keep the pace relaxed."}}'
```

The route returns `tripId` and generated `days`. An unchanged brief returns the existing trip and does not call the AI provider.

Edit one day:

```bash
curl -X POST http://localhost:3000/api/trips/{tripId}/chat \
  -H "Content-Type: application/json" \
  -d '{"dayNumber":2,"instruction":"Swap the afternoon activity for a slower neighborhood walk."}'
```

The chat route verifies trip ownership and returns an AI SDK UI message stream. After saving succeeds, it streams the assistant reply and a `data-day-update` payload containing the updated day. Authentication, validation, ownership, and daily-limit failures retain JSON responses. Provider failures after streaming starts use UI-message error parts.

Both protected routes allow 60 seconds for retrieval and model generation.

## Run locally

```bash
npm run dev
```

Open `http://localhost:3000`.

## Deployment

Deploy with the standard Next.js setup on Vercel. Add the environment variables from this README to Vercel and register the production callback:

```text
https://<your-domain>/api/auth/callback/google
```

For MongoDB Atlas, allow local and deployment network access and use a dedicated database user.

Production deployment and a production demo URL are still planned.

## Limitations

- A user-facing share-link toggle is not implemented yet.
- Destination data is seeded or AI-generated rather than sourced from live travel APIs.
- There is no booking flow, live pricing, or real-time availability.
- Free-tier database or model limits can cause intermittent availability.
- AI-generated guide and itinerary content should be checked before travel.

## License

No license has been added yet. Add a standard license file before public distribution.
