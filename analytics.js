function compare(days, metric) {
    const recent = days.slice(-7), previous = days.slice(-14, -7);
    const sum = list => list.reduce((n, d) => n + d[metric], 0);
    const current = sum(recent), before = sum(previous);
    const result = { current, previous: before, change: before ? (current - before) / before * 100 : null };
    if ([...recent, ...previous].some(d => !d.recorded)) result.incomplete = true;
    return result;
}
if (typeof module !== 'undefined') module.exports = { compare };

if (typeof window !== 'undefined') {
    let report;
    let metric = 'stands';
    const duration = seconds => `${Math.floor(seconds / 3600)}小时${Math.floor(seconds % 3600 / 60)}分${Math.floor(seconds % 60)}秒`;
    const cell = (row, value, tag = 'td') => {
        const el = document.createElement(tag);
        el.textContent = value;
        row.appendChild(el);
    };
    function table(id, headings, data) {
        const element = document.getElementById(id);
        element.replaceChildren();
        const head = element.createTHead().insertRow();
        headings.forEach(h => cell(head, h, 'th'));
        const body = element.createTBody();
        data.forEach(values => { const row = body.insertRow(); values.forEach(v => cell(row, v)); });
    }
    function setAnalyticsVisible(visible) {
        document.getElementById('analytics').hidden = !visible;
        const entry = document.querySelector('.analytics-entry');
        entry.textContent = visible ? '⌂ 首页' : '▥ 统计';
        entry.title = visible ? '返回首页' : '近 30 天统计与比对';
        entry.setAttribute('aria-label', entry.title);
    }
    window.closeAnalytics = () => setAnalyticsVisible(false);
    window.toggleAnalytics = () => {
        if (document.getElementById('analytics').hidden) return window.openAnalytics();
        window.closeAnalytics();
    };
    window.openAnalytics = async () => {
        setAnalyticsVisible(true);
        document.getElementById('analysisStatus').textContent = '正在读取本地记录…';
        try {
            if (!ipcRenderer) throw new Error('请在桌面应用内查看统计');
            report = await ipcRenderer.invoke('user-data', 'report');
            const days = report.days;
            const recorded = days.filter(d => d.recorded);
            const sum = key => days.reduce((n, d) => n + d[key], 0);
            document.getElementById('analysisStatus').textContent = `${days[0].date} — ${days.at(-1).date} · ${recorded.length} 天有记录（含今日）`;
            document.getElementById('analysisSummary').textContent = `站立 ${sum('stands')} 次 · 完成 ${sum('completed')} 次 · 跳过 ${sum('skipped')} 次\n累计站立 ${duration(sum('stand_seconds'))}\n累计久坐 ${duration(sum('sit_seconds'))}\n有记录日均站立 ${recorded.length ? (sum('stands') / recorded.length).toFixed(1) : '—'} 次`;
            table('dailyTable', ['日期', '站立/完成/跳过', '站立时长', '久坐时长'], [...days].reverse().map(d => [d.date.slice(5) + (d.legacy ? ' *' : ''), d.recorded ? `${d.stands}/${d.completed}/${d.skipped}` : '无记录', d.recorded ? duration(d.stand_seconds) : '—', d.recorded ? duration(d.sit_seconds) : '—']));
            const labels = { active: '进行中', completed: '完成', skipped: '跳过', interrupted: '中断' };
            table('sessionTable', ['开始 → 结束', '结果', '实际 / 计划'], report.sessions.map(s => [new Date(s.started_at).toLocaleString('zh-CN', { hour12: false }) + ' → ' + (s.ended_at ? new Date(s.ended_at).toLocaleTimeString('zh-CN', { hour12: false }) : '进行中'), labels[s.status], `${duration(s.actual_seconds)} / ${duration(s.planned_seconds)}`]));
            document.getElementById('sessionEmpty').hidden = report.sessions.length > 0;
            table('settingsTable', ['变更时间', '设置快照'], report.settings.map(s => [new Date(s.changed_at).toLocaleString('zh-CN', { hour12: false }), describeSettings(JSON.parse(s.settings_json))]));
            document.getElementById('databasePath').textContent = '数据库：' + report.path;
            window.drawTrend(metric);
        } catch (error) { document.getElementById('analysisStatus').textContent = '读取失败：' + error.message; }
    };
    function describeSettings(s) {
        return `间隔 ${s.sitInterval} 分，休息 ${s.restDuration} 分；声音${s.sound ? '开' : '关'}，循环${s.loop ? '开' : '关'}；监控${s.timeLimit ? s.timeStart + '–' + s.timeEnd : '全天'}；排除时段${s.exclLimit ? s.exclStart + '–' + s.exclEnd : '关'}；周期 ${s.exclCycle}；节假日${s.exclHoliday ? '开' : '关'}；大小周 ${s.altType}（锚点 ${s.altAnchor || '无'}）`;
    }
    window.drawTrend = key => {
        metric = key;
        if (!report) return;
        const days = report.days;
        const isTime = key !== 'stands';
        const value = d => isTime ? d[key] / 60 : d[key];
        const max = Math.max(1, ...days.map(value));
        const chart = document.getElementById('trend');
        chart.replaceChildren();
        const svg = (tag, attrs, text) => {
            const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
            Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
            if (text !== undefined) el.textContent = text;
            chart.appendChild(el);
            return el;
        };
        [0, 0.5, 1].forEach(r => {
            const y = 150 - r * 120;
            svg('line', { x1: 38, x2: 328, y1: y, y2: y, stroke: '#ffffff22' });
            svg('text', { x: 2, y: y + 4, fill: '#b9bfd0', 'font-size': 10 }, (max * r).toFixed(isTime ? 1 : 0));
        });
        let previous;
        days.forEach((d, i) => {
            const x = 38 + i * 10, y = 150 - value(d) / max * 120;
            if (d.recorded) {
                if (previous) svg('line', { x1: previous.x, y1: previous.y, x2: x, y2: y, stroke: '#72b5ff', 'stroke-width': 2 });
                const dot = svg('circle', { cx: x, cy: y, r: 3, fill: '#72b5ff' });
                const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
                title.textContent = `${d.date}：${value(d).toFixed(isTime ? 1 : 0)}${isTime ? '分钟' : '次'}`;
                dot.appendChild(title);
                previous = { x, y };
            } else previous = null;
            if ([0, 7, 14, 21, 29].includes(i)) svg('text', { x: x, y: 174, fill: '#b9bfd0', 'font-size': 10, 'text-anchor': 'middle' }, d.date.slice(5));
        });
        document.getElementById('trendUnit').textContent = isTime ? '单位：分钟' : '单位：次';
        const c = compare(days, key);
        document.getElementById('comparison').textContent = c.incomplete ? '最近 7 天 vs 前 7 天：记录不足，暂不计算变化率。' : `最近 7 天 ${isTime ? duration(c.current) : c.current + '次'}，前 7 天 ${isTime ? duration(c.previous) : c.previous + '次'}；${c.change === null ? '前期为零，无可用变化率' : '变化 ' + (c.change > 0 ? '+' : '') + c.change.toFixed(1) + '%' }。含今日，今日尚未结束。`;
    };
}
