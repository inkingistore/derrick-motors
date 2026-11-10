import { describe, it, expect } from 'vitest';

// Load the browser module into a CommonJS-compatible export.
const mod = require('../../public/js/followup-time.js');

describe('follow-up classification', () => {
    const now = new Date('2026-11-09T10:00:00+02:00'); // 08:00 UTC, Kigali morning

    it('classifies a task due later today', () => {
        const tasks = [{ id: 1, dueAt: '2026-11-09T12:00:00Z', status: 'open' }]; // 14:00 Kigali
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(1);
        expect(r.overdue).toHaveLength(0);
        expect(r.upcoming).toHaveLength(0);
    });

    it('classifies a task due shortly after Kigali midnight', () => {
        const tasks = [{ id: 2, dueAt: '2026-11-09T00:30:00+02:00', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(1);
    });

    it('classifies a task due shortly before Kigali midnight', () => {
        const tasks = [{ id: 3, dueAt: '2026-11-09T23:30:00+02:00', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(1);
    });

    it('classifies an overdue task', () => {
        const tasks = [{ id: 4, dueAt: '2026-11-08T12:00:00Z', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.overdue).toHaveLength(1);
    });

    it('classifies an upcoming task', () => {
        const tasks = [{ id: 5, dueAt: '2026-11-10T12:00:00Z', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.upcoming).toHaveLength(1);
    });

    it('excludes completed tasks', () => {
        const tasks = [{ id: 6, dueAt: '2026-11-09T12:00:00Z', status: 'completed' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(0);
        expect(r.overdue).toHaveLength(0);
        expect(r.upcoming).toHaveLength(0);
    });

    it('excludes cancelled tasks', () => {
        const tasks = [{ id: 7, dueAt: '2026-11-09T12:00:00Z', status: 'cancelled' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(0);
    });

    it('excludes tasks without dueAt', () => {
        const tasks = [{ id: 8, status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(0);
    });

    it('excludes invalid dueAt', () => {
        const tasks = [{ id: 9, dueAt: 'not-a-date', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(0);
    });

    it('classifies consistently regardless of browser timezone', () => {
        const tasks = [{ id: 10, dueAt: '2026-11-09T23:30:00+02:00', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(1);
    });

    it('handles exact start of today boundary', () => {
        const tasks = [{ id: 11, dueAt: '2026-11-09T00:00:00+02:00', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.today).toHaveLength(1);
    });

    it('handles exact start of tomorrow boundary', () => {
        const tasks = [{ id: 12, dueAt: '2026-11-10T00:00:00+02:00', status: 'open' }];
        const r = mod.classifyFollowups(tasks, now);
        expect(r.upcoming).toHaveLength(1);
    });
});