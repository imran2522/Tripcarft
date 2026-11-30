import styles from "../app/route-state.module.css";

export default function RouteLoading({ message }: { message: string }) {
  return (
    <main className={styles.loading}>
      <div className={styles.loadingContent} role="status" aria-live="polite" aria-busy="true">
        <span className={styles.spinner} aria-hidden="true" />
        <p>{message}</p>
      </div>
    </main>
  );
}
