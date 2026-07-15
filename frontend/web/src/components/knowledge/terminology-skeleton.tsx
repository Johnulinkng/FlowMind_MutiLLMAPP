import styles from "./table.module.css";

export function TerminologySkeleton() {
  return (
    <div className={styles.panelRoot} aria-label="正在加载术语库" aria-busy="true">
      <div className={styles.skeletonActionBar}>
        <span className={`${styles.skeletonLine} ${styles.skeletonSearch}`} />
        <span className={`${styles.skeletonLine} ${styles.skeletonPill}`} />
        <span className={`${styles.skeletonLine} ${styles.skeletonButton}`} />
      </div>
      <div className={styles.skeletonTable}>
        <div className={styles.skeletonHeader} />
        {Array.from({ length: 7 }, (_, index) => (
          <div className={styles.skeletonRow} key={index}>
            <span className={styles.skeletonLine} />
            <span className={styles.skeletonLine} />
            <span className={styles.skeletonLine} />
            <span className={styles.skeletonLine} />
          </div>
        ))}
      </div>
    </div>
  );
}
