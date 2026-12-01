import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ObjectId } from "mongodb";
import type { ItineraryDay } from "@/lib/db/types";
import { getDestinations, getItineraryDays, getTrips } from "@/lib/mongodb";
import styles from "./share.module.css";

export const instant = false;

type SharedPageProps = {
  params: Promise<{ slug: string }>;
};

const getSharedItinerary = cache(async (slug: string) => {
  const trip = await (await getTrips()).findOne(
    {
      "share.enabled": true,
      "share.slug": slug,
      status: "generated",
    },
    {
      projection: {
        _id: 1,
        title: 1,
        "brief.cities": 1,
        "brief.startDate": 1,
        "brief.endDate": 1,
      },
    },
  );

  if (!trip) {
    return null;
  }

  const days = await (
    await getItineraryDays()
  )
    .find({ tripId: trip._id })
    .project<
      Pick<ItineraryDay, "dayNumber" | "date" | "destinationId" | "title" | "items">
    >({
      _id: 0,
      dayNumber: 1,
      date: 1,
      destinationId: 1,
      title: 1,
      items: 1,
    })
    .sort({ dayNumber: 1 })
    .toArray();

  const destinationIds = [
    ...new Set(days.map((day) => day.destinationId.toHexString())),
  ].map((id) => id);
  const destinations =
    destinationIds.length === 0
      ? []
      : await (
          await getDestinations()
        )
          .find({
            _id: {
              $in: destinationIds.map((id) => new ObjectId(id)),
            },
          })
          .project({ _id: 1, name: 1 })
          .toArray();

  return {
    trip,
    days,
    destinationNames: new Map(
      destinations.map((destination) => [
        destination._id.toHexString(),
        destination.name,
      ]),
    ),
  };
});

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function getDescription(cities: string[], dayCount: number): string {
  const destinations = cities.join(", ");
  return `${dayCount}-day itinerary for ${destinations}, with thoughtful ideas for sights, food, and local experiences.`;
}

export async function generateMetadata({
  params,
}: SharedPageProps): Promise<Metadata> {
  await connection();
  const { slug } = await params;
  const shared = await getSharedItinerary(slug);

  if (!shared) {
    return {
      title: "Itinerary not found",
      description: "This shared TripCraft itinerary is unavailable.",
    };
  }

  const description = getDescription(
    shared.trip.brief.cities,
    shared.days.length,
  );

  return {
    title: shared.trip.title,
    description,
    openGraph: {
      title: shared.trip.title,
      description,
      type: "website",
    },
    twitter: {
      card: "summary",
      title: shared.trip.title,
      description,
    },
  };
}

export default async function SharedTripPage({
  params,
}: SharedPageProps) {
  await connection();
  const { slug } = await params;
  const shared = await getSharedItinerary(slug);

  if (!shared) {
    notFound();
  }

  const { trip, days, destinationNames } = shared;

  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <Link className={styles.brand} href="/">
          tripcraft
        </Link>
        <Link className={styles.topbarLink} href="/">
          Plan your own trip <span aria-hidden="true">↗</span>
        </Link>
      </header>

      <section className={styles.intro}>
        <span className={styles.kicker}>A TRIPCRAFT ITINERARY</span>
        <h1>{trip.title}</h1>
        <p className={styles.summary}>
          {trip.brief.cities.join(", ")}
          {" · "}
          {formatDate(trip.brief.startDate)} – {formatDate(trip.brief.endDate)}
        </p>
        <p className={styles.description}>
          A thoughtful itinerary to help you find your own rhythm along the way.
        </p>
      </section>

      <section className={styles.itinerary} aria-label="Trip itinerary">
        {days.length === 0 ? (
          <p className={styles.empty}>This itinerary doesn&apos;t have any days yet.</p>
        ) : (
          days.map((day) => (
            <article className={styles.day} key={day.dayNumber}>
              <div className={styles.dayAside}>
                <span className={styles.dayNumber}>
                  DAY {String(day.dayNumber).padStart(2, "0")}
                </span>
                <time dateTime={day.date.toISOString()}>
                  {formatDate(day.date)}
                </time>
              </div>
              <div className={styles.dayContent}>
                <span className={styles.city}>
                  {destinationNames.get(day.destinationId.toHexString()) ??
                    trip.brief.cities[0] ??
                    "Destination"}
                </span>
                <h2>{day.title}</h2>
                <ul className={styles.activities}>
                  {day.items.map((item, index) => (
                    <li
                      className={styles.activity}
                      key={`${day.dayNumber}-${item.name}-${index}`}
                    >
                      {item.time && (
                        <time className={styles.activityTime}>
                          {item.time}
                        </time>
                      )}
                      <div>
                        <h3>{item.name}</h3>
                        <p>{item.description}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          ))
        )}
      </section>

      <footer className={styles.footer}>
        <span>Made for the way you want to wander.</span>
        <Link href="/">Create a trip with TripCraft <span aria-hidden="true">↗</span></Link>
      </footer>
    </main>
  );
}
