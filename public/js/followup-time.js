(function (root) {
    'use strict';

    function kigaliDateKey(now) {
        const date = now instanceof Date ? now : new Date(now);
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Africa/Kigali',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(date);
    }

    function kigaliDayBounds(now) {
        const key = kigaliDateKey(now);
        return {
            start: new Date(key + 'T00:00:00+02:00'),
            end: new Date(key + 'T23:59:59.999+02:00'),
        };
    }

    function classifyFollowups(tasks, now) {
        const bounds = kigaliDayBounds(now);
        const today = [];
        const overdue = [];
        const upcoming = [];
        const list = Array.isArray(tasks) ? tasks : [];

        for (const task of list) {
            if (!task || !task.dueAt) continue;
            const status = String(task.status || '').toLowerCase();
            if (status === 'completed' || status === 'cancelled') continue;
            const due = new Date(task.dueAt);
            if (Number.isNaN(due.getTime())) continue;

            if (due < bounds.start) overdue.push(task);
            else if (due > bounds.end) upcoming.push(task);
            else today.push(task);
        }

        return { today, overdue, upcoming, bounds };
    }

    const api = { kigaliDateKey, kigaliDayBounds, classifyFollowups };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.DMFollowup = api;
})(typeof window !== 'undefined' ? window : globalThis);