const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

function localDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function openStore(file, clock = () => new Date()) {
    const SQL = await initSqlJs({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') });
    const db = new SQL.Database(fs.existsSync(file) ? fs.readFileSync(file) : undefined);
    db.run(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    const rows = (sql, params = []) => {
        const stmt = db.prepare(sql);
        try {
            stmt.bind(params);
            const result = [];
            while (stmt.step()) result.push(stmt.getAsObject());
            return result;
        } finally { stmt.free(); }
    };
    const flush = () => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file + '.tmp', Buffer.from(db.export()));
        fs.renameSync(file + '.tmp', file);
    };
    // 异常退出后只采用最后心跳时间，不把离线时间算作站立。
    db.run("UPDATE standing_sessions SET status='interrupted', ended_at=last_seen_at, end_reason='app_restarted' WHERE status='active'");
    let currentSettings = rows('SELECT settings_json FROM settings_history ORDER BY id DESC LIMIT 1')[0]?.settings_json || '{}';
    const event = (type, details = {}) => db.run(
        'INSERT INTO activity_events(occurred_at,local_date,event_type,details_json) VALUES(?,?,?,?)',
        [clock().toISOString(), localDate(clock()), type, JSON.stringify({ ...details, utcOffsetMinutes: -clock().getTimezoneOffset() })]);
    function heartbeat() {
        const active = rows("SELECT * FROM standing_sessions WHERE status='active'")[0];
        if (!active) return;
        const seconds = Math.min(active.planned_seconds, Math.max(0, Math.floor((clock() - new Date(active.started_at)) / 1000)));
        db.run('UPDATE standing_sessions SET last_seen_at=?,actual_seconds=? WHERE id=?', [clock().toISOString(), seconds, active.id]);
    }
    function finish(status, reason = status) {
        if (!['completed', 'skipped', 'interrupted'].includes(status)) throw new Error('Invalid standing status');
        heartbeat();
        db.run("UPDATE standing_sessions SET ended_at=?,status=?,end_reason=? WHERE status='active'", [clock().toISOString(), status, reason]);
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
    return { flush, heartbeat, report,
        event(type, details) { event(type, details); flush(); },
        settings(value) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid settings');
            const json = JSON.stringify(value);
            if (json === currentSettings) return;
            db.run('INSERT INTO settings_history(changed_at,settings_json) VALUES(?,?)', [clock().toISOString(), json]);
            event('settings_changed', { previous: JSON.parse(currentSettings), current: value });
            currentSettings = json;
            flush();
        },
        migrate(value) {
            if (rows("SELECT value FROM metadata WHERE key='legacy_migrated'").length) return;
            if (value && /^\d{4}-\d{2}-\d{2}$/.test(value.date)) {
                db.run("INSERT OR IGNORE INTO daily_activity(local_date,sit_seconds,legacy_stands,source) VALUES(?,?,?,'legacy')",
                    [value.date, Math.max(0, Math.round(Number(value.totalSit || 0) * 60)), Math.max(0, Number(value.standCount || 0))]);
            }
            db.run("INSERT INTO metadata VALUES('legacy_migrated','1')");
            flush();
        },
        sit(seconds = 1) {
            if (!Number.isInteger(seconds) || seconds < 0) throw new Error('Invalid sitting seconds');
            db.run('INSERT INTO daily_activity(local_date,sit_seconds) VALUES(?,?) ON CONFLICT(local_date) DO UPDATE SET sit_seconds=sit_seconds+excluded.sit_seconds', [localDate(clock()), seconds]);
        },
        start(seconds) {
            if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 1800) throw new Error('Invalid planned duration');
            if (rows("SELECT id FROM standing_sessions WHERE status='active'").length) return;
            const now = clock().toISOString();
            db.run("INSERT INTO standing_sessions(local_date,started_at,last_seen_at,utc_offset_minutes,planned_seconds,status,settings_json) VALUES(?,?,?,?,?,'active',?)", [localDate(clock()), now, now, -clock().getTimezoneOffset(), seconds, currentSettings]);
            flush();
        }, finish };
}
module.exports = { openStore };
