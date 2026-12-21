const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen } = require('electron');
const path = require('path');
const updater = require('./updater');
const { openStore } = require('./storage');
let userStore;
let persistenceTimer;

// Windows：设置 AppUserModelId，使任务栏正确关联本应用并显示自定义图标（避免默认/空白图标）
if (process.platform === 'win32') {
    app.setAppUserModelId('com.standup.reminder');
}

let mainWindow = null;
let tray = null;
let trayWindow = null;
let isQuiting = false;

// 主进程管理的倒计时（不受窗口隐藏节流影响）
let restTimer = null;
let restRemain = 0;
let restTotal = 0;
let sitTimer = null;
let sitRemain = 0;
let sitInterval = 30;

function createWindow() {
    const isMac = process.platform === 'darwin';
    // Windows 标题栏会占用约 30px 高度，适当加高；同时不超过可用工作区，
    // 避免在高 DPI 缩放 / 小屏 Windows 上窗口高出屏幕、底部被裁切。
    const workArea = screen.getPrimaryDisplay().workArea;
    const baseHeight = isMac ? 840 : 880;
    const winHeight = Math.min(baseHeight, workArea.height - 16);

    mainWindow = new BrowserWindow({
        width: 420,
        height: winHeight,
        show: true,
        frame: true,
        title: '久坐提醒',
        // 运行时窗口图标（macOS 由 .icns 提供；Windows/Linux 显示在任务栏/标题栏）
        icon: path.join(__dirname, 'assets', 'jiuzuotixing.png'),
        // hiddenInset 仅 macOS 生效；Windows/Linux 使用标准标题栏
        titleBarStyle: isMac ? 'hiddenInset' : 'default',
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        backgroundColor: '#1a1a2e',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        }
    });

    mainWindow.loadFile(path.join(__dirname, 'index.html'));

    mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
        console.error('页面加载失败:', errorCode, errorDescription);
    });

    // 关闭窗口时隐藏到托盘而不是退出
    mainWindow.on('close', (event) => {
        if (!isQuiting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// 创建托盘弹出窗口（紧贴状态栏图标下方）
function createTrayWindow() {
    trayWindow = new BrowserWindow({
        width: 180,
        height: 220,
        show: false,
        frame: false,
        resizable: false,
        movable: false,
        fullscreenable: false,
        minimizable: false,
        maximizable: false,
        skipTaskbar: true,
        transparent: true,
        alwaysOnTop: true,
        hasShadow: false,
        backgroundColor: '#00000000',
        visibleOnAllWorkspaces: true,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        }
    });

    trayWindow.loadFile(path.join(__dirname, 'tray-modal.html'));

    // 点击窗口外部时关闭
    trayWindow.on('blur', () => {
        // 不自动关闭，由渲染进程控制
    });
}

function positionTrayWindow() {
    if (!trayWindow || !tray) return;
    const trayBounds = tray.getBounds();
    const winSize = trayWindow.getSize();
    const display = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y });
    const workArea = display.workArea;

    // 水平：居中于托盘图标，并限制在工作区内
    let x = Math.round(trayBounds.x + trayBounds.width / 2 - winSize[0] / 2);
    x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - winSize[0]));

    // 垂直：托盘在屏幕上半部（macOS 菜单栏）→ 弹窗显示在图标下方；
    //       托盘在屏幕下半部（Windows / Linux 任务栏）→ 弹窗显示在图标上方。
    //       原实现固定“显示在下方”，在 Windows 上会把弹窗推到任务栏之下而不可见。
    const trayMidY = trayBounds.y + trayBounds.height / 2;
    let y;
    if (trayMidY < workArea.y + workArea.height / 2) {
        y = Math.round(trayBounds.y + trayBounds.height + 4); // 图标下方
    } else {
        y = Math.round(trayBounds.y - winSize[1] - 4);        // 图标上方
    }
    // 兜底：始终限制在工作区内，保证弹窗完全可见
    y = Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - winSize[1]));

    trayWindow.setPosition(x, y, false);
}

function showTrayWindow(view) {
    if (!trayWindow || !tray) return;
    positionTrayWindow();
    trayWindow.webContents.send('show-' + view);
    trayWindow.show();
    trayWindow.focus();
}

function hideTrayWindow() {
    if (trayWindow && trayWindow.isVisible()) {
        trayWindow.hide();
    }
}

function createTray() {
    // 使用应用图标作为托盘图标（macOS 菜单栏不再显示“久坐”文字）
    const iconPath = path.join(__dirname, 'assets', 'jiuzuotixing.png');
    let icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
        // 兜底：16x16 深色实心圆模板图标
        icon = nativeImage.createFromBuffer(Buffer.from(
            '89504e470d0a1a0a0000000d49484452000000100000001008060000001ff3ff610000001a49444154789c636001000000050001a5f645400000000049454e44ae426082',
            'hex'
        ));
        icon.setTemplateImage(true);
    }

    // macOS 菜单栏：图标过大，缩小到菜单栏常规尺寸（数值可按需调整）
    if (process.platform === 'darwin') {
        icon = icon.resize({ width: 18, height: 18 });
    }

    tray = new Tray(icon);
    tray.setToolTip('久坐提醒');

    updateTrayMenu();

    // 点击托盘图标：显示并聚焦主窗口（不再隐藏；隐藏请用窗口关闭按钮或托盘菜单）
    tray.on('click', () => {
        if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
        }
    });
}

function updateTrayMenu() {
    const contextMenu = Menu.buildFromTemplate([
        {
            label: '显示主窗口',
            click: () => {
                if (mainWindow) {
                    mainWindow.show();
                    mainWindow.focus();
                }
            }
        },
        {
            label: '隐藏主窗口',
            click: () => {
                if (mainWindow) {
                    mainWindow.hide();
                }
            }
        },
        {
            label: '检查更新',
            click: () => updater.checkUpdates(true)
        },
        { type: 'separator' },
        {
            label: '退出',
            accelerator: 'Cmd+Q',
            click: () => {
                isQuiting = true;
                app.quit();
            }
        }
    ]);

    if (tray) {
        tray.setContextMenu(contextMenu);
    }
}

// IPC：渲染进程通知弹出久坐提醒
ipcMain.on('show-sit-reminder', () => {
    showTrayWindow('sit');
});

// IPC：渲染进程启动/停止久坐计时（主进程接管，不受窗口隐藏节流影响）
// 监控时段配置（主进程据此决定是否计时）：一个监控时段 + 一个非监控时段
let sitWindowEnabled = true;
let sitStart = '09:00', sitEnd = '18:00';
let sitExclEnabled = false;
let sitExclStart = '12:00', sitExclEnd = '13:00';
// 排除周期：off=全年（不按天排除）、weekend=双休（周六周日）、sunday=单休（周日）、altweek=大小周
let sitCycle = 'off';
// 节假日：独立叠加层（可与周期组合），为 true 时额外跳过法定节假日
let sitHoliday = false;
// 大小周：altType=锚点周类型（big 大周/双休，small 小周/单休），altAnchor=锚点日（YYYY-MM-DD），每周自动翻转
let sitAltType = 'big';
let sitAltAnchor = null;

// 判断 cur（当天分钟数）是否落在 [start, end) 时段内，支持跨夜（start > end）
function inRange(cur, start, end) {
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    const st = sh * 60 + sm, en = eh * 60 + em;
    return st <= en ? (cur >= st && cur < en) : (cur >= st || cur < en);
}

// 节假日/补班数据外置于 holidays.json（按年维护；下划线开头的键为说明字段，忽略）
const holidayData = require('./holidays.json');

// 将 { 'YYYY': ['MM-DD', ...] } 展开为 'YYYY-MM-DD' 集合
function flatDateSet(map) {
    const set = new Set();
    for (const [year, dates] of Object.entries(map || {})) {
        if (year.startsWith('_')) continue;
        for (const d of dates) set.add(year + '-' + d);
    }
    return set;
}

// 法定节假日（仅放假当日，不含调休上班日）：节假日开关开启时跳过提醒
const HOLIDAYS = flatDateSet(holidayData.holidays);
// 调休补班日（周末但需上班）：视为工作日，不按双休/单休/大小周排除
const WORKDAYS = flatDateSet(holidayData.workdays);

function pad2(n) { return String(n).padStart(2, '0'); }

// 判断给定日期是否为法定节假日（按 'YYYY-MM-DD' 匹配）
function isHoliday(date) {
    return HOLIDAYS.has(date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()));
}

// 判断给定日期是否为调休补班日（按 'YYYY-MM-DD' 匹配）
function isMakeupWorkday(date) {
    return WORKDAYS.has(date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()));
}

// 取 date 所在周的周一（周一为一周起点）
function mondayOf(date) {
    const m = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
    return m;
}

// 大小周：以锚点周为基准，按经过的周数自动顺延交替（偶数周同型，奇数周翻转）
function effectiveAltType(date) {
    const t = sitAltType === 'small' ? 'small' : 'big';
    if (!sitAltAnchor) return t;
    const a = mondayOf(date), b = mondayOf(new Date(sitAltAnchor + 'T00:00:00'));
    const weeks = Math.round((a.getTime() - b.getTime()) / (7 * 24 * 3600 * 1000));
    return Math.abs(weeks) % 2 === 1 ? (t === 'big' ? 'small' : 'big') : t;
}

function inWindow() {
    // 监控时段总开关关闭：全天计时
    if (!sitWindowEnabled) return true;
    const now = new Date();
    const dow = now.getDay(); // 0=周日，6=周六
    // 排除周期（按周）：关=全年；双休=周六周日；单休=周日；大小周=按周自动交替
    // 调休补班日（如国庆前的周日补班）视为工作日，跳过按周排除
    if (!isMakeupWorkday(now)) {
        if (sitCycle === 'weekend') {
            if (dow === 0 || dow === 6) return false;
        } else if (sitCycle === 'sunday') {
            if (dow === 0) return false;
        } else if (sitCycle === 'altweek') {
            // 大小周：大周=双休（周六周日），小周=单休（周日），按周自动交替
            if (effectiveAltType(now) === 'big') {
                if (dow === 0 || dow === 6) return false;
            } else {
                if (dow === 0) return false;
            }
        }
    }
    // 节假日：独立叠加层，可与任意周期组合
    if (sitHoliday && isHoliday(now)) return false;
    const cur = now.getHours() * 60 + now.getMinutes();
    // 不在监控时段内：不计时
    if (!inRange(cur, sitStart, sitEnd)) return false;
    // 命中非监控时段：不计时
    if (sitExclEnabled && inRange(cur, sitExclStart, sitExclEnd)) return false;
    return true;
}

function tickSit() {
    if (!inWindow()) {
        // 时段外：倒计时重置为满，不累计久坐时长、不提醒
        const full = sitInterval * 60;
        if (sitRemain !== full) sitRemain = full;
        if (mainWindow) mainWindow.webContents.send('sit-window-paused', sitRemain);
        return;
    }
    userStore.sit();
    sitRemain--;
    if (mainWindow) mainWindow.webContents.send('update-sit-sync', sitRemain);
    if (sitRemain <= 0) {
        clearInterval(sitTimer);
        sitTimer = null;
        userStore.event('reminder_shown');
        mainWindow.webContents.send('tray-action', 'sit-time-up');
    }
}

function startSitTimer(interval) {
    sitInterval = interval;
    sitRemain = interval * 60;
    if (sitTimer) clearInterval(sitTimer);
    sitTimer = setInterval(tickSit, 1000);
}

ipcMain.on('set-sit-window', (event, cfg) => {
    if (cfg && typeof cfg === 'object') {
        sitWindowEnabled = !!cfg.enabled;
        if (cfg.start) sitStart = String(cfg.start);
        if (cfg.end) sitEnd = String(cfg.end);
        sitExclEnabled = !!cfg.excl;
        if (cfg.exclStart) sitExclStart = String(cfg.exclStart);
        if (cfg.exclEnd) sitExclEnd = String(cfg.exclEnd);
        if (cfg.cycle) sitCycle = String(cfg.cycle);
        if (typeof cfg.holiday === 'boolean') sitHoliday = cfg.holiday;
        if (cfg.altType === 'small' || cfg.altType === 'big') sitAltType = cfg.altType;
        if (cfg.altAnchor) sitAltAnchor = String(cfg.altAnchor);
    }
});

ipcMain.on('start-sit-timer', (event, interval) => {
    userStore.event('sit_timer_started', { interval });
    startSitTimer(interval);
});

ipcMain.on('stop-sit-timer', (event, reason) => {
    const action = reason === 'reset' ? 'timer_reset' : 'monitor_stopped';
    userStore.finish('interrupted', action);
    userStore.event(action);
    if (restTimer) { clearInterval(restTimer); restTimer = null; }
    hideTrayWindow();
    if (sitTimer) { clearInterval(sitTimer); sitTimer = null; }
});

ipcMain.on('restart-sit-timer', (event, interval) => {
    userStore.event('sit_timer_restarted', { interval });
    startSitTimer(interval);
});

// 按首页实际内容收紧窗口，顶部卡片位置不变，底部保留 16px。
ipcMain.on('fit-home-window', (event, contentHeight) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || !Number.isInteger(contentHeight) || contentHeight < 400 || contentHeight > 1400) return;
    const [width, currentHeight] = mainWindow.getContentSize();
    const frameHeight = mainWindow.getSize()[1] - currentHeight;
    const workArea = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const height = Math.min(contentHeight, workArea.height - 16 - frameHeight);
    mainWindow.setContentSize(width, height);
});

// IPC：渲染进程通知弹出休息倒计时，主进程接管倒计时
ipcMain.on('show-rest-reminder', (event, restRem, restDuration) => {
    userStore.start(restRem);
    if (trayWindow && tray) {
        positionTrayWindow();
        trayWindow.webContents.send('show-rest', restRem, restDuration);
        trayWindow.show();
        trayWindow.focus();

        // 主进程接管倒计时
        restRemain = restRem;
        restTotal = restDuration * 60;
        if (restTimer) clearInterval(restTimer);
        restTimer = setInterval(() => {
            restRemain--;
            if (trayWindow && trayWindow.isVisible()) {
                trayWindow.webContents.send('update-rest', restRemain, restDuration);
            }
            // 同步给主窗口更新状态
            if (mainWindow) {
                mainWindow.webContents.send('update-rest-sync', restRemain);
            }
            userStore.heartbeat();
            if (restRemain <= 0) {
                userStore.finish('completed');
                clearInterval(restTimer);
                restTimer = null;
                hideTrayWindow();
                if (mainWindow) {
                    mainWindow.webContents.send('tray-action', 'rest-done');
                }
            }
        }, 1000);
    }
});

// IPC：关闭托盘弹窗
ipcMain.on('hide-tray-window', () => {
    userStore.finish('interrupted', 'rest_closed');
    if (restTimer) { clearInterval(restTimer); restTimer = null; }
    hideTrayWindow();
});

// IPC：处理弹窗按钮操作
ipcMain.on('tray-action', (event, type) => {
    if (type === 'skip') userStore.finish('skipped');
    if (type === 'dismiss') userStore.event('reminder_deferred');
    // 跳过休息或稍后提醒时，清除主进程倒计时
    if (type === 'skip' || type === 'dismiss') {
        if (restTimer) { clearInterval(restTimer); restTimer = null; }
    }
    hideTrayWindow();
    if (mainWindow) {
        mainWindow.webContents.send('tray-action', type);
    }
});

// 单实例锁
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (!mainWindow.isVisible()) {
                mainWindow.show();
            }
            mainWindow.focus();
        }
    });

    app.whenReady().then(async () => {
        userStore = await openStore(path.join(app.getPath('userData'), 'user-data.sqlite'));
        userStore.event('app_started', { version: app.getVersion(), platform: process.platform, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        persistenceTimer = setInterval(() => {
            try { userStore.heartbeat(); userStore.flush(); }
            catch (error) { console.error('数据库保存失败:', error); if (mainWindow) mainWindow.webContents.send('update-toast', '统计保存失败，请检查磁盘空间'); }
        }, 60000);
        ipcMain.handle('user-data', (event, action, payload) => {
            if (event.sender !== mainWindow?.webContents) throw new Error('Invalid sender');
            if (action === 'migrate') { userStore.migrate(payload); return; }
            if (action === 'settings') { userStore.settings(payload); return; }
            if (action === 'report') return userStore.report();
            if (action === 'current-settings') return userStore.report().settings[0]?.settings_json || null;
            throw new Error('Invalid data action');
        });
        // Windows/Linux：移除默认应用菜单栏（File/Edit/View/Window/Help 等对本应用无效的项）
        if (process.platform !== 'darwin') {
            Menu.setApplicationMenu(null);
        }

        createWindow();
        createTrayWindow();
        createTray();

        // 初始化检查更新（启动后自动检查一次）
        updater.initUpdater(() => mainWindow);

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            } else {
                mainWindow.show();
                mainWindow.focus();
            }
        });

        app.on('window-all-closed', () => {
            if (process.platform !== 'darwin') {
                app.quit();
            }
        });
    }).catch(error => {
        console.error('数据库初始化失败:', error);
        require('electron').dialog.showErrorBox('无法打开用户数据库', error.message);
        app.quit();
    });
}

app.on('before-quit', () => {
    isQuiting = true;
    clearInterval(persistenceTimer);
    clearInterval(sitTimer);
    clearInterval(restTimer);
    if (userStore) { userStore.finish('interrupted', 'app_quit'); userStore.event('app_quit'); userStore.close(); userStore = null; }
});
