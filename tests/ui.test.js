const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { openStore } = require('../storage');

test('real page renders SQLite report, settings, charts, missing days and return', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-ui-'));
    const store = await openStore(path.join(dir, 'user.sqlite'));
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost', pretendToBeVisual: true });
    const context = dom.getInternalVMContext();
    let fail = false;
    dom.window.require = () => ({ ipcRenderer: {
        on() {}, send() {},
        async invoke(channel, action, data) {
            if (fail) throw new Error('disk unavailable');
            if (action === 'migrate') return store.migrate(data);
            if (action === 'settings') return store.settings(data);
            if (action === 'current-settings') return null;
            if (action === 'report') return store.report();
        }
    } });
    try {
        vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context, { filename: path.resolve(__dirname, '../index.html') });
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../analytics.js'), 'utf8'), context, { filename: path.resolve(__dirname, '../analytics.js') });
        await new Promise(resolve => setTimeout(resolve, 30));
        const entry = dom.window.document.querySelector('.analytics-entry');
        assert.match(entry.textContent, /统计/);
        await dom.window.toggleAnalytics();
        assert.match(entry.textContent, /首页/);
        assert.equal(entry.getAttribute('aria-label'), '返回首页');
        assert.equal(dom.window.document.querySelectorAll('#dailyTable tbody tr').length, 30);
        assert.equal(dom.window.document.getElementById('sessionEmpty').hidden, false);
        store.sit(100);
        store.start(180);
        store.finish('skipped');
        await dom.window.openAnalytics();
        assert.match(dom.window.document.getElementById('sessionTable').textContent, /跳过/);
        assert.match(dom.window.document.getElementById('settingsTable').textContent, /间隔/);
        for (const metric of ['stands', 'sit_seconds', 'stand_seconds']) {
            dom.window.drawTrend(metric);
            const bars = dom.window.document.querySelectorAll('#trend rect');
            assert.equal(bars.length, 1);
            assert.ok(Number(bars[0].getAttribute('height')) > 0);
            assert.ok(bars[0].textContent.endsWith(metric === 'stands' ? '次' : '分钟'));
            assert.equal(dom.window.document.querySelectorAll('#trend line').length, 3);
        }
        assert.match(dom.window.document.getElementById('comparison').textContent, /记录不足/);
        assert.equal(dom.window.document.querySelector('.analysis-heading button'), null);
        await dom.window.toggleAnalytics();
        assert.match(entry.textContent, /统计/);
        assert.equal(dom.window.document.getElementById('analytics').hidden, true);
        fail = true;
        await dom.window.openAnalytics();
        assert.match(dom.window.document.getElementById('analysisStatus').textContent, /读取失败/);
    } finally { dom.window.close(); fs.rmSync(dir, { recursive: true }); }
});
