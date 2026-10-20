// 在隔离的临时用户目录中验证真实 Electron IPC、页面和 SQLite，不触碰个人数据。
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-e2e-'));
app.setPath('userData', root);
setTimeout(() => { console.error('Electron integration test timed out'); app.exit(1); }, 25000).unref();
require.cache[require.resolve('../updater')] = { exports: { initUpdater() {} } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.on('browser-window-created', (_, win) => {
    win.webContents.once('did-finish-load', async () => {
        if (!win.webContents.getURL().endsWith('/index.html')) return;
        const run = code => win.webContents.executeJavaScript(code);
        try {
            for (let i = 0; i < 50; i++) {
                if (await run("localStorage.getItem('sitReminder') !== null")) break;
                await sleep(100);
            }
            await sleep(100);
            assert.equal(await run("Math.abs(innerHeight - document.querySelector('.app').getBoundingClientRect().bottom - 16) <= 1"), true);
            assert.equal(await run("document.querySelector('.analytics-entry').getBoundingClientRect().right <= innerWidth"), true);
            await run("document.getElementById('sndTog').checked=false; document.getElementById('restVal').textContent='1'; save(); startRest()");
            await sleep(1300);
            await run("ipcRenderer.send('tray-action','skip')");
            await sleep(150);
            let report = await run("ipcRenderer.invoke('user-data','report')");
            assert.equal(report.sessions[0].status, 'skipped');
            assert.ok(report.sessions[0].actual_seconds >= 1);
            assert.equal(report.sessions[0].planned_seconds, 60);
            await run("ipcRenderer.send('show-rest-reminder',2,2/60)");
            await sleep(2300);
            report = await run("ipcRenderer.invoke('user-data','report')");
            assert.equal(report.sessions[0].status, 'completed');
            await run('openAnalytics()');
            assert.equal(await run("document.getElementById('analytics').hidden"), false);
            assert.equal(await run("document.querySelectorAll('#dailyTable tbody tr').length"), 30);
            assert.equal(await run("document.querySelectorAll('#sessionTable tbody tr').length"), 2);
            await run("drawTrend('sit_seconds')");
            assert.ok((await run("document.getElementById('comparison').textContent")).includes('记录不足'));
            const shot = await win.webContents.capturePage();
            fs.writeFileSync('/tmp/stand-analytics.png', shot.toPNG());
            await run('closeAnalytics()');
            assert.equal(await run("document.getElementById('analytics').hidden"), true);
            assert.ok(fs.readFileSync(path.join(root, 'user-data.sqlite')).subarray(0, 16).toString().includes('SQLite format 3'));
            console.log('PASS: Electron entry, SQLite IPC, skipped/completed sessions, settings, 30-day table, trend, return');
            app.exit(0);
        } catch (error) { console.error(error); app.exit(1); }
    });
});
require('../main');
