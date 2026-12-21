const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function localDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function openStore(file, clock = () => new Date()) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL');
    db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    const rows = (sql, params = []) => db.prepare(sql).all(...params);
    // 每秒的计时更新留在 SQLite 页缓存中，保存时只提交变更页。
    function write(sql, params = []) {
        if (!db.isTransaction) db.exec('BEGIN');
        db.prepare(sql).run(...params);
    }
    function flush() {
        if (db.isTransaction) db.exec('COMMIT');
    }
    function close() {
        flush();
        db.close();
    }
    // 异常退出后只采用最后心跳时间，不把离线时间算作站立。
    write("UPDATE standing_sessions SET status='interrupted', ended_at=last_seen_at, end_reason='app_restarted' WHERE status='active'");
    let currentSettings = rows('SELECT settings_json FROM settings_history ORDER BY id DESC LIMIT 1')[0]?.settings_json || '{}';
    const event = (type, details = {}) => write(
        'INSERT INTO activity_events(occurred_at,local_date,event_type,details_json) VALUES(?,?,?,?)',
        [clock().toISOString(), localDate(clock()), type, JSON.stringify({ ...details, utcOffsetMinutes: -clock().getTimezoneOffset() })]);
    function heartbeat() {
        const active = rows("SELECT * FROM standing_sessions WHERE status='active'")[0];
        if (!active) return;
        const seconds = Math.min(active.planned_seconds, Math.max(0, Math.floor((clock() - new Date(active.started_at)) / 1000)));
        write('UPDATE standing_sessions SET last_seen_at=?,actual_seconds=? WHERE id=?', [clock().toISOString(), seconds, active.id]);
    }
    function finish(status, reason = status) {
        if (!['completed', 'skipped', 'interrupted'].includes(status)) throw new Error('Invalid standing status');
        heartbeat();
        write("UPDATE standing_sessions SET ended_at=?,status=?,end_reason=? WHERE status='active'", [clock().toISOString(), status, reason]);
        flush();
    }
    function report() {
        heartbeat();
        const days = Array.from({ length: 30 }, (_, i) => {
            const date = new Date(clock());
            date.setDate(date.getDate() - 29 + i);
            const key = localDate(date);
            const daily = rows('SELECT * FROM daily_activity WHERE local_date=?', [key])[0];
            const sessions = rows('SELECT * FROM standing_sessions WHERE local_date=?', [key]);
            return { date: key, recorded: !!daily || sessions.length > 0,
                stands: (daily?.legacy_stands || 0) + sessions.length,
                sit_seconds: daily?.sit_seconds || 0,
                stand_seconds: sessions.reduce((sum, s) => sum + s.actual_seconds, 0),
                completed: sessions.filter(s => s.status === 'completed').length,
                skipped: sessions.filter(s => s.status === 'skipped').length,
                legacy: daily?.source === 'legacy' };
        });
        return { days, sessions: rows('SELECT * FROM standing_sessions WHERE local_date>=? AND local_date<=? ORDER BY id DESC', [days[0].date, days[29].date]),
            settings: rows('SELECT * FROM settings_history ORDER BY id DESC LIMIT 100'), path: file };
    }
    flush();
    return { flush, close, heartbeat, report,
        event(type, details) { event(type, details); flush(); },
        settings(value) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid settings');
            const json = JSON.stringify(value);
            if (json === currentSettings) return;
            write('INSERT INTO settings_history(changed_at,settings_json) VALUES(?,?)', [clock().toISOString(), json]);
            event('settings_changed', { previous: JSON.parse(currentSettings), current: value });
            currentSettings = json;
            flush();
        },
        migrate(value) {
            if (rows("SELECT value FROM metadata WHERE key='legacy_migrated'").length) return;
            if (value && /^\d{4}-\d{2}-\d{2}$/.test(value.date)) {
                write("INSERT OR IGNORE INTO daily_activity(local_date,sit_seconds,legacy_stands,source) VALUES(?,?,?,'legacy')",
                    [value.date, Math.max(0, Math.round(Number(value.totalSit || 0) * 60)), Math.max(0, Number(value.standCount || 0))]);
            }
            write("INSERT INTO metadata VALUES('legacy_migrated','1')");
            flush();
        },
        sit(seconds = 1) {
            if (!Number.isInteger(seconds) || seconds < 0) throw new Error('Invalid sitting seconds');
            write('INSERT INTO daily_activity(local_date,sit_seconds) VALUES(?,?) ON CONFLICT(local_date) DO UPDATE SET sit_seconds=sit_seconds+excluded.sit_seconds', [localDate(clock()), seconds]);
        },
        start(seconds) {
            if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 1800) throw new Error('Invalid planned duration');
            if (rows("SELECT id FROM standing_sessions WHERE status='active'").length) return;
            const now = clock().toISOString();
            write("INSERT INTO standing_sessions(local_date,started_at,last_seen_at,utc_offset_minutes,planned_seconds,status,settings_json) VALUES(?,?,?,?,?,'active',?)", [localDate(clock()), now, now, -clock().getTimezoneOffset(), seconds, currentSettings]);
            flush();
        }, finish };
}
module.exports = { openStore };
