-- 时间戳为 UTC ISO 8601，local_date 为事件发生时的本地日期。
-- 站立仅依据用户点击，不能证明实际姿态。旧版汇总不伪造明细。
PRAGMA user_version = 1;
CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings_history (
    id INTEGER PRIMARY KEY, changed_at TEXT NOT NULL, settings_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS standing_sessions (
    id INTEGER PRIMARY KEY, local_date TEXT NOT NULL,
    started_at TEXT NOT NULL, ended_at TEXT, last_seen_at TEXT NOT NULL,
    utc_offset_minutes INTEGER NOT NULL,
    planned_seconds INTEGER NOT NULL CHECK(planned_seconds > 0),
    actual_seconds INTEGER NOT NULL DEFAULT 0 CHECK(actual_seconds >= 0),
    status TEXT NOT NULL CHECK(status IN ('active','completed','skipped','interrupted')),
    end_reason TEXT, settings_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS standing_date ON standing_sessions(local_date);
CREATE TABLE IF NOT EXISTS daily_activity (
    local_date TEXT PRIMARY KEY, sit_seconds INTEGER NOT NULL DEFAULT 0,
    legacy_stands INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'recorded'
);
CREATE TABLE IF NOT EXISTS activity_events (
    id INTEGER PRIMARY KEY, occurred_at TEXT NOT NULL, local_date TEXT NOT NULL,
    event_type TEXT NOT NULL, details_json TEXT NOT NULL
);
