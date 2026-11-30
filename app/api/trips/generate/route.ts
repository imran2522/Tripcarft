import { NoObjectGeneratedError, TypeValidationError } from "ai";
import { ObjectId } from "mongodb";
import { z } from "zod";

import { auth } from "@/auth";
import { AI_QUOTA_BUSY_MESSAGE, isRateLimitError } from "@/lib/ai/errors";
import { saveItineraryDays } from "@/lib/db/itineraryDays";
import {
  countTripsCreatedToday,
  DAILY_TRIP_LIMIT,
} from "@/lib/db/usage";
import type { Trip } from "@/lib/db/types";
import {
  clientPromise,
  getDestinations,
  getItineraryDays,
  getTrips,
} from "@/lib/mongodb";
import {
  citySlug,
  getOrCreateDestinationGuide,
} from "@/lib/rag/destinationGuides";
import { generateItinerary } from "@/lib/rag/generateItinerary";
import type { GuideContextChunk } from "@/lib/rag/retrieve";

// Retrieval and model generation both run inside this request.
export const maxDuration = 60;

const dateSchema = z
  .union([z.iso.datetime({ offset: true }), z.iso.date()])
  .transform((value) => new Date(value));

const tripBriefSchema = z
  .strictObject({
    cities: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(100)
          .refine((city) => citySlug(city).length > 0),
      )
      .min(1)
      .max(20),
    startDate: dateSchema,
    endDate: dateSchema,
    interests: z.array(z.string().trim().min(1)).max(20),
    budget: z.enum(["low", "mid", "high"]),
    notes: z.string().max(4000).optional(),
  })
  .refine((brief) => brief.endDate > brief.startDate, {
    message: "endDate must be after startDate.",
    path: ["endDate"],
  })
  .refine(
    (brief) =>
      Math.floor(
        (Date.UTC(
          brief.endDate.getUTCFullYear(),
          brief.endDate.getUTCMonth(),
          brief.endDate.getUTCDate(),
        ) -
          Date.UTC(
            brief.startDate.getUTCFullYear(),
            brief.startDate.getUTCMonth(),
            brief.startDate.getUTCDate(),
          )) /
          86_400_000,
      ) < 31,
    {
      message: "A trip cannot exceed 31 calendar days.",
      path: ["endDate"],
    },
  );

const requestSchema = z.strictObject({
  brief: tripBriefSchema,
});

function isShortDestinationGuideError(error: unknown): boolean {
  const validationError = NoObjectGeneratedError.isInstance(error)
    ? error.cause
    : error;
  if (
    !TypeValidationError.isInstance(validationError) ||
    !(validationError.cause instanceof z.ZodError)
  ) {
    return false;
  }

  return validationError.cause.issues.some(
    (issue) =>
      issue.path[0] === "chunks" &&
      issue.path[2] === "text" &&
      issue.message === "Guide chunks must contain 30 to 120 words.",
  );
}

export async function POST(request: Request): Promise<Response> {
  const sessionUser = (await auth())?.user;
  if (!sessionUser?.id) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      return Response.json(
        { error: "Request body must be valid JSON." },
        { status: 400 },
      );
    }

    throw error;
  }

  const parsedRequest = requestSchema.safeParse(body);
  if (!parsedRequest.success) {
    return Response.json(
      { error: "Invalid trip brief.", issues: parsedRequest.error.issues },
      { status: 400 },
    );
  }

  try {
    const brief = parsedRequest.data.brief;
    const trips = await getTrips();
    const existingTrip = await trips.findOne({
      ownerId: sessionUser.id,
      "brief.cities": brief.cities,
      "brief.startDate": brief.startDate,
      "brief.endDate": brief.endDate,
      "brief.interests": brief.interests,
      "brief.budget": brief.budget,
      "brief.notes":
        brief.notes === undefined ? { $exists: false } : brief.notes,
    });

    if (existingTrip) {
      const savedDays = await (
        await getItineraryDays()
      )
        .find({ tripId: existingTrip._id, ownerId: sessionUser.id })
        .sort({ dayNumber: 1 })
        .toArray();
      const destinationIds = [
        ...new Map(
          savedDays.map((day) => [
            day.destinationId.toHexString(),
            day.destinationId,
          ]),
        ).values(),
      ];
      if (savedDays.length === 0) {
        throw new Error(
          "The saved itinerary is incomplete and cannot be reused.",
        );
      }

      const destinations = await (
        await getDestinations()
      )
        .find({ _id: { $in: destinationIds } })
        .project({ _id: 1, name: 1 })
        .toArray();
      const destinationNames = new Map(
        destinations.map(({ _id, name }) => [_id.toHexString(), name]),
      );
      const days = savedDays.map((day) => {
        const city = destinationNames.get(day.destinationId.toHexString());
        if (!city) {
          throw new Error(
            "The saved itinerary references an unavailable destination.",
          );
        }

        return {
          dayNumber: day.dayNumber,
          city,
          title: day.title,
          items: day.items,
        };
      });

      return Response.json(
        {
          tripId: existingTrip._id.toHexString(),
          days,
        },
        { status: 200 },
      );
    }

    const tripsCreatedToday = await countTripsCreatedToday(sessionUser.id);
    if (tripsCreatedToday >= DAILY_TRIP_LIMIT) {
      return Response.json(
        { error: "Daily trip limit reached. Try again tomorrow." },
        { status: 429 },
      );
    }

    const citiesBySlug = new Map(
      brief.cities.map((city) => [citySlug(city), city]),
    );
    const citySlugs = [...citiesBySlug.keys()];
    const destinations = await (
      await getDestinations()
    )
      .find({ slug: { $in: citySlugs } })
      .project({ _id: 1, slug: 1 })
      .toArray();
    const destinationIds = new Map(
      destinations.map(({ _id, slug }) => [slug, _id]),
    );
    const unmatchedCities = [...citiesBySlug].filter(
      ([slug]) => !destinationIds.has(slug),
    );
    const additionalGuideChunks: GuideContextChunk[] = [];
    for (const [slug, city] of unmatchedCities) {
      const guide = await getOrCreateDestinationGuide(city);
      destinationIds.set(slug, guide.destination._id);
      additionalGuideChunks.push(...guide.chunks);
    }

    const days = await generateItinerary(brief, additionalGuideChunks);
    const dayDestinationIds = days.map(({ city }) => {
      const destinationId = destinationIds.get(citySlug(city));
      if (!destinationId) {
        throw new Error(`No destination guide found for ${city}.`);
      }

      return destinationId;
    });
    const tripId = new ObjectId();
    const now = new Date();
    const trip: Trip = {
      _id: tripId,
      ownerId: sessionUser.id,
      title: `${brief.cities.join(", ")} trip`,
      brief,
      destinationIds: [
        ...new Map(
          dayDestinationIds.map((destinationId) => [
            destinationId.toHexString(),
            destinationId,
          ]),
        ).values(),
      ],
      status: "generated",
      share: { enabled: false },
      chatHistory: [],
      createdAt: now,
      updatedAt: now,
    };

    const client = await clientPromise;
    const dbSession = client.startSession();
    try {
      await dbSession.withTransaction(async () => {
        await (await getTrips()).insertOne(trip, { session: dbSession });
        await saveItineraryDays(
          tripId,
          sessionUser.id,
          days.map((day, index) => ({
            dayNumber: day.dayNumber,
            date: new Date(
              Date.UTC(
                brief.startDate.getUTCFullYear(),
                brief.startDate.getUTCMonth(),
                brief.startDate.getUTCDate() + day.dayNumber - 1,
              ),
            ),
            destinationId: dayDestinationIds[index],
            title: day.title,
            items: day.items,
          })),
          dbSession,
        );
      });
    } finally {
      await dbSession.endSession();
    }

    return Response.json(
      { tripId: tripId.toHexString(), days },
      { status: 201 },
    );
  } catch (error) {
    console.error("Trip itinerary generation and save failed:", error);
    if (isRateLimitError(error)) {
      return Response.json({ error: AI_QUOTA_BUSY_MESSAGE }, { status: 429 });
    }
    if (isShortDestinationGuideError(error)) {
      return Response.json(
        {
          error:
            "The generated destination guide did not meet the content requirements. Each section must contain at least 30 words. Please try again.",
        },
        { status: 502 },
      );
    }

    return Response.json(
      { error: "Unable to generate and save the itinerary." },
      { status: 500 },
    );
  }
}
