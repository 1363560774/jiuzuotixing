const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('SQLite persists settings, migration, sitting and completed/skipped/interrupted sessions', async () => {
    const { openStore } = require('../storage');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-test-'));
    const file = path.join(dir, 'user.sqlite');
    let now = new Date('2026-10-20T10:00:00+08:00');
    let store = await openStore(file, () => now);
    const settings = { sitInterval: 30, restDuration: 3 };
    store.migrate({ date: '2026-10-19', standCount: 2, totalSit: 60 });
    store.migrate({ date: '2026-10-19', standCount: 2, totalSit: 60 });
    store.settings(settings);
    store.settings(settings);
    store.sit(10);
    store.start(180);
    now = new Date(now.getTime() + 45000);
    store.finish('skipped');
    store.finish('completed'); // duplicate delivery must not create a record
    store.start(180);
    now = new Date(now.getTime() + 180000);
    store.finish('completed');
    store.start(180);
    store.flush();
    store.close();
    store = await openStore(file, () => now);
    const report = store.report();
    assert.equal(report.days.length, 30);
    const today = report.days.at(-1);
    assert.equal(today.stands, 3);
    assert.equal(today.completed, 1);
    assert.equal(today.skipped, 1);
    assert.equal(today.sit_seconds, 10);
    assert.equal(today.stand_seconds, 225);
    assert.equal(report.days.at(-2).stands, 2);
    assert.equal(report.days.at(-2).sit_seconds, 3600);
    assert.equal(report.sessions[0].status, 'interrupted');
    assert.equal(report.sessions[1].actual_seconds, 180);
    assert.equal(report.sessions[2].actual_seconds, 45);
    assert.equal(JSON.parse(report.sessions[2].settings_json).restDuration, 3);
    assert.equal(report.settings.length, 1);
    assert.throws(() => store.start(-1));
    assert.throws(() => store.finish('made-up'));
    store.close();
    fs.rmSync(dir, { recursive: true });
});

test('idle writes nothing and 24 hours of minute checkpoints use under 10 MB of WAL', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const { openStore } = require('../storage');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-test-'));
    const file = path.join(dir, 'user.sqlite');
    const store = await openStore(file, () => new Date(2026, 9, 20, 10));
    const reader = new DatabaseSync(file);
    const bytes = () => fs.statSync(file + '-wal').size;
    const initial = bytes();
    for (let i = 0; i < 1440; i++) {
        store.heartbeat();
        store.flush();
    }
    assert.equal(bytes(), initial);
    // 保持读快照，防止自动检查点复用 WAL 空间，便于统计累计写入。
    reader.exec('BEGIN; SELECT * FROM daily_activity');
    for (let i = 0; i < 1440; i++) {
        store.sit(60);
        store.flush();
    }
    const written = bytes() - initial;
    assert.ok(written > 0 && written < 10_000_000, String(written));
    reader.exec('COMMIT');
    assert.equal(reader.prepare('SELECT sit_seconds FROM daily_activity').get().sit_seconds, 86400);
    reader.close();
    store.close();
    fs.rmSync(dir, { recursive: true });
});
