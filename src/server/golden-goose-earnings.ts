export interface GoldenGooseD1Statement {
  bind(...values: unknown[]): GoldenGooseD1Statement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export interface GoldenGooseD1 {
  prepare(sql: string): GoldenGooseD1Statement;
  batch?<T = unknown>(statements: GoldenGooseD1Statement[]): Promise<T[]>;
}

export interface GoldenGooseBalance {
  commissionTotalMinor: number;
  availableMinor: number;
  pendingMinor: number;
  onHoldMinor: number;
  forfeitedMinor: number;
}

/** D1 gg_clicks is the only Golden Goose earnings ledger. Only released funds are payable. */
export async function getCreatorGoldenGooseBalance(
  db: GoldenGooseD1,
  creatorId: string,
): Promise<GoldenGooseBalance> {
  const row = await db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN status='converted' AND currency='USD'
        THEN ROUND(COALESCE(payout_minor,0)*0.25) ELSE 0 END),0) AS commission_total_minor,
      COALESCE(SUM(CASE WHEN status='converted' AND currency='USD'
        THEN MIN(COALESCE(released_minor,0), ROUND(COALESCE(payout_minor,0)*0.25)) ELSE 0 END),0) AS available_minor,
      COALESCE(SUM(CASE WHEN status='converted' AND currency='USD' AND forfeited_at IS NULL
        THEN MAX(0, ROUND(COALESCE(payout_minor,0)*0.25)-COALESCE(released_minor,0)) ELSE 0 END),0) AS pending_minor,
      COALESCE(SUM(CASE WHEN status='converted' AND currency='USD' AND hold_flag=1 AND forfeited_at IS NULL
        THEN MAX(0, ROUND(COALESCE(payout_minor,0)*0.25)-COALESCE(released_minor,0)) ELSE 0 END),0) AS on_hold_minor,
      COALESCE(SUM(CASE WHEN status='converted' AND currency='USD' AND forfeited_at IS NOT NULL
        THEN MAX(0, ROUND(COALESCE(payout_minor,0)*0.25)-COALESCE(released_minor,0)) ELSE 0 END),0) AS forfeited_minor
    FROM gg_clicks WHERE creator_id=? AND is_share_seed=0
  `).bind(creatorId).first<Record<string, number>>();
  return {
    commissionTotalMinor: Number(row?.commission_total_minor || 0),
    availableMinor: Number(row?.available_minor || 0),
    pendingMinor: Number(row?.pending_minor || 0),
    onHoldMinor: Number(row?.on_hold_minor || 0),
    forfeitedMinor: Number(row?.forfeited_minor || 0),
  };
}

/** Release only clean, old conversions. Report gating is mandatory: if the reports
 * table is not installed yet, fail closed and release nothing. */
export async function releaseEligibleGoldenGooseEarnings(
  db: GoldenGooseD1,
  afterHours = 168,
): Promise<number> {
  try {
    if (!db.batch) return 0;
    const rows = await db.prepare(`
      SELECT e.event_key,e.click_id,e.creator_id,
        MAX(0,e.commission_minor-COALESCE(e.released_minor,0)) AS amount_minor
      FROM gg_earning_events e
      INNER JOIN gg_clicks c ON c.click_id=e.click_id
      WHERE e.released_at IS NULL
        AND e.created_at <= datetime('now', '-' || ? || ' hours')
        AND c.status='converted' AND c.currency='USD'
        AND c.hold_flag=0 AND c.forfeited_at IS NULL
        AND COALESCE(c.review_flag,'')=''
        AND NOT EXISTS (SELECT 1 FROM gg_reports r WHERE r.click_id=c.click_id)
      ORDER BY e.created_at ASC
    `).bind(Math.max(1, Math.floor(afterHours))).all<{
      event_key: string; click_id: string; creator_id: string; amount_minor: number;
    }>();
    let released = 0;
    for (const row of rows.results) {
      const amount = Math.max(0, Number(row.amount_minor || 0));
      if (!amount) continue;
      const actionId = crypto.randomUUID();
      await db.batch([
        db.prepare(`UPDATE gg_earning_events SET released_minor=commission_minor,released_at=CURRENT_TIMESTAMP
          WHERE event_key=? AND released_at IS NULL AND commission_minor-COALESCE(released_minor,0)=?`)
          .bind(row.event_key, amount),
        db.prepare(`UPDATE gg_clicks SET released_minor=COALESCE(released_minor,0)+?
          WHERE click_id=? AND status='converted' AND hold_flag=0 AND forfeited_at IS NULL
          AND COALESCE(review_flag,'')='' AND EXISTS (
            SELECT 1 FROM gg_earning_events WHERE event_key=? AND released_at IS NOT NULL
          ) AND NOT EXISTS (SELECT 1 FROM gg_reports WHERE click_id=?)
          AND NOT EXISTS (SELECT 1 FROM gg_admin_actions WHERE click_id=? AND action='release' AND note=?)`)
          .bind(amount, row.click_id, row.event_key, row.click_id, row.click_id, row.event_key),
        db.prepare(`INSERT INTO gg_admin_actions
          (action_id,click_id,creator_id,action,amount_minor,reason,note,admin_id)
          SELECT ?,?,?, 'release', ?, 'auto-release after 7 days', ?, 'system'
          WHERE changes() > 0`)
          .bind(actionId, row.click_id, row.creator_id, amount, row.event_key),
      ]);
      released += amount;
    }
    return released;
  } catch {
    // Fail closed until the reports and per-event ledger migrations are installed.
    return 0;
  }
}
