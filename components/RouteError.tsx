"use client";

import { useEffect } from "react";
import styles from "../app/route-state.module.css";

export default function RouteError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error("Route segment failed to render:", error);
  }, [error]);

  return (
    <main className={styles.error}>
      <section className={styles.errorContent} role="alert">
        <span className={styles.errorEyebrow}>A LITTLE DETOUR</span>
        <h1>This page couldn&apos;t load.</h1>
        <p>Please try again. If the problem continues, come back in a moment.</p>
        <button className={styles.retryButton} type="button" onClick={retry}>
          Try again
        </button>
      </section>
    </main>
  );
}
