export default function migrate(sql: SqlStorage) {
  // Existing first-day saves used midnight as the sleep end while the
  // demo stopped before that boundary. Keep the recorded sleep intact.
  sql.exec("UPDATE routine_state SET until_time = ? WHERE occupied = 'sleep' AND until_time = ?",
    111600, 86400);
}
