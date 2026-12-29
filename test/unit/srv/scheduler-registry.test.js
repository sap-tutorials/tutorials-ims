// test/unit/srv/scheduler-registry.test.js
//
// Unit tests for the JOB_REGISTRY chassis in srv/jobs/scheduler.js.
// Tests registry population, duplicate-name rejection, lockstep with
// registerJobs(), and cron-parser parse compat for every registered
// schedule (#958 replaced node-cron.validate with cron-parser.parse —
// the same lib already used by srv/lib/cron-firings.js).

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { CronExpressionParser } from 'cron-parser';

import {
  registerJob,
  registerJobs,
  runJobByName,
  _getJobRegistry,
  _resetJobRegistry,
} from '../../../srv/jobs/scheduler.js';

describe('scheduler — JOB_REGISTRY chassis', () => {
  beforeEach(() => {
    _resetJobRegistry();
  });

  it('registerJob populates JOB_REGISTRY', () => {
    registerJob({
      jobName: 'test-job-1',
      schedule: '0 0 * * *',
      ttlMs: 1000,
      description: 'unit test',
      fn: async () => 'ok',
    });
    const registry = _getJobRegistry();
    expect(registry.has('test-job-1')).toBe(true);
    expect(registry.get('test-job-1').schedule).toBe('0 0 * * *');
  });

  it('duplicate jobName throws', () => {
    registerJob({ jobName: 'dup', schedule: '0 0 * * *', ttlMs: 1000, description: 'x', fn: async () => 'a' });
    expect(() => registerJob({ jobName: 'dup', schedule: '0 1 * * *', ttlMs: 1000, description: 'x', fn: async () => 'b' })).toThrow(/Duplicate jobName/);
  });

  it('registerJobs() registers exactly 60 jobs (lockstep)', async () => {
    // The full registerJobs() schedules crons against node-cron. We run it
    // in a fresh test context; the test isolates by resetting the registry
    // in beforeEach and again in afterAll (below).
    registerJobs();
    // #916  adds kg-pagerank              (32 -> 33)
    // #917  adds kg-communities           (33 -> 34)
    // #918  adds kg-wcc                   (34 -> 35)
    // #948  adds kg-ondemand-drain        (35 -> 36)
    // #1032 adds kg-featured-topics       (36 -> 37)
    // #1033 adds community-blogs-fetch    (37 -> 38)
    // #1033 adds community-blogs-classify (38 -> 39)
    // #1031 adds reshuffle-video-rotation (39 -> 40)
    // #1034 adds fetch-news               (40 -> 41)
    // #1030 adds refresh-community-events (41 -> 42)
    // #1115 adds kg-retire-orphans        (42 -> 43)
    // #1126 adds kg-community-labels      (43 -> 44)
    // topics-discovery adds kg-topic-clusters (44 -> 45)
    // #1782 adds top-tutorials             (45 -> 46)
    // Task 9 adds freshness-corpus-embedding (46 -> 47)
    // Task 9 adds freshness-scan             (47 -> 48)
    // #2188 adds feedback-owner-digest        (48 -> 49)
    // #2184 adds semaphore-tag-sync            (49 -> 50)
    // #2311 adds fetch-devtoberfest-sessions    (50 -> 51)
    // #2312 adds fetch-teched-sessions           (51 -> 52)
    // #2312 adds refresh-teched-sessions         (52 -> 53)
    // #2426 adds generate-concept-definitions      (53 -> 54)
    // #2732 adds reconcile-completions               (54 -> 55)
    // #2787 adds url-health-check                   (55 -> 56)
    // #3446 adds naming-embedding-backfill          (56 -> 57)
    // #3476 adds joule-memory-deleted-cleanup       (57 -> 58)
    // #3474 adds homepage-layout-schedule           (58 -> 59)
    // #3664 adds cleanup-abap-workspaces            (59 -> 60)
    expect(_getJobRegistry().size).toBe(60);
    const names = [..._getJobRegistry().keys()];
    expect(names).toContain('cleanup-abap-workspaces');
    expect(names).toContain('homepage-layout-schedule');
    expect(names).toContain('joule-memory-deleted-cleanup');
    expect(names).toContain('naming-embedding-backfill');
    expect(names).toContain('fetch-help-docs');
    expect(names).toContain('fetch-community-events');
    expect(names).toContain('fetch-devtoberfest-sessions');
    expect(names).toContain('fetch-teched-sessions');
    expect(names).toContain('refresh-teched-sessions');
    expect(names).toContain('refresh-community-events');
    expect(names).toContain('kg-pagerank');
    expect(names).toContain('kg-communities');
    expect(names).toContain('kg-wcc');
    expect(names).toContain('kg-ondemand-drain');
    expect(names).toContain('kg-featured-topics');
    expect(names).toContain('community-blogs-fetch');
    expect(names).toContain('community-blogs-classify');
    expect(names).toContain('reshuffle-video-rotation');
    expect(names).toContain('fetch-news');
    expect(names).toContain('kg-retire-orphans');
    expect(names).toContain('kg-community-labels');
    expect(names).toContain('kg-topic-clusters');
    expect(names).toContain('top-tutorials');
    expect(names).toContain('freshness-corpus-embedding');
    expect(names).toContain('freshness-scan');
    expect(names).toContain('feedback-owner-digest');
    expect(names).toContain('semaphore-tag-sync');
    expect(names).toContain('reconcile-completions');
    expect(names).toContain('url-health-check');
  });

  it('runJobByName(unknownName) throws', async () => {
    await expect(runJobByName('does-not-exist')).rejects.toThrow(/Unknown jobName/);
  });

  it('every registered schedule parses via cron-parser', () => {
    registerJobs();
    const registry = _getJobRegistry();
    for (const job of registry.values()) {
      // cron-parser throws on invalid expressions; assert no throw.
      expect(
        () => CronExpressionParser.parse(job.schedule, { tz: 'UTC' }),
        `invalid cron for ${job.jobName}: ${job.schedule}`
      ).not.toThrow();
    }
  });

  afterAll(() => {
    _resetJobRegistry();
  });
});
