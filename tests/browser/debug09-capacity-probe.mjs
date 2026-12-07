export async function attachCapacityProbe(api, admin) {
  const { DatabaseLifecycleService } =
    await import('../../apps/api/dist/core/database/database-lifecycle.service.js');
  const pool = api.get(DatabaseLifecycleService).requirePool();
  process.on('message', async (message) => {
    if (message !== 'debug09-capacity-sample') return;
    try {
      const snapshot = await admin.query(`SELECT count(*)::int connections,
      count(*) FILTER (WHERE usename='erp_app_runtime')::int runtime,
      count(*) FILTER (WHERE usename='erp_app_runtime' AND state='active')::int active,
      count(*) FILTER (WHERE usename='erp_app_runtime' AND wait_event_type='Lock')::int lock_waiters,
      max(extract(epoch FROM clock_timestamp()-xact_start)*1000) FILTER (WHERE usename='erp_app_runtime' AND state='active') active_xact_ms
      FROM pg_stat_activity WHERE datname=current_database()`);
      process.send({
        capacity: {
          timestamp: new Date().toISOString(),
          pid: process.pid,
          uptime: process.uptime(),
          pool: { size: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
          cpuUs: process.cpuUsage(),
          rssBytes: process.memoryUsage().rss,
          database: snapshot.rows[0],
        },
      });
    } catch (error) {
      process.send({ error: error.name });
    }
  });
}
