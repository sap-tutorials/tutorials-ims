// srv/prompt-optimizer-service.js
// CAP handler for PromptOptimizerService (/prompt-optimizer-api, #3477).

import cds from '@sap/cds';
import { isFlagEnabled } from './lib/feature-flags/db-flags.js';
import { checkRateLimit, clientIpFrom } from './lib/rate-limit/shared-limiter.js';
import { resolveDbUser, resolveUserSapId } from './lib/resolve-db-user.js';
import {
  ANALYZE_RATE_LIMIT_PER_MIN,
  GOVERNANCE_GUARDRAILS,
  JOULE_SOLUTION_TYPES,
  OPTIMIZE_RATE_LIMIT_PER_HOUR,
  SAP_DOMAINS,
  TARGET_RUNTIMES,
  TECH_PILLARS,
} from './lib/prompt-optimizer/constants.js';
import { getStarterGallery } from './lib/prompt-optimizer/starter-gallery.js';
import { runAnalyzePipeline, runOptimizePipeline } from './lib/prompt-optimizer/pipeline.js';

const { SELECT } = cds.ql;

function extractClientIp(req) {
  const httpReq = req?._?.req || req;
  return clientIpFrom(httpReq);
}

export default class PromptOptimizerService extends cds.ApplicationService {
  async init() {
    this.on('session', async (req) => {
      const featureEnabled = isFlagEnabled('PROMPT_OPTIMIZER_ENABLED');
      const uid = req.user?.id;
      const authenticated = Boolean(uid && uid !== 'anonymous');
      let memoryPlatformEnabled = false;

      // Platform-level boolean (zero user PII) — always returned so the SPA
      // behind AppRouter (where anonymous routes omit JWT forwarding) can
      // combine `/auth/user` authentication state with platform memory availability.
      if (featureEnabled) {
        try {
          const { ChatSettings } = cds.entities('com.sap.developers.ims') || {};
          if (ChatSettings) {
            const cfg = await SELECT.one.from(ChatSettings).columns('memoryEnabled');
            memoryPlatformEnabled = Boolean(cfg?.memoryEnabled);
          }
        } catch {
          memoryPlatformEnabled = false;
        }
      }

      return {
        featureEnabled,
        authenticated,
        aiSynthesisAvailable: featureEnabled && authenticated,
        memoryAvailable: authenticated && memoryPlatformEnabled,
        memoryPlatformEnabled,
        userId: authenticated ? uid : null,
        analyzeLimitPerMin: ANALYZE_RATE_LIMIT_PER_MIN,
        optimizeLimitPerHour: OPTIMIZE_RATE_LIMIT_PER_HOUR,
      };
    });

    this.on('catalog', async (req) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }

      const starters = await getStarterGallery();
      return {
        runtimes: TARGET_RUNTIMES.map((r) => ({
          id: r.id,
          label: r.label,
          shortLabel: r.shortLabel,
          description: r.description,
        })),
        domains: SAP_DOMAINS.map((d) => ({
          id: d.id,
          label: d.label,
          shortLabel: d.label,
          description: '',
        })),
        pillars: TECH_PILLARS.map((p) => ({
          id: p.id,
          label: p.label,
          shortLabel: p.label,
          description: p.canonicalName,
        })),
        guardrails: GOVERNANCE_GUARDRAILS.map((g) => ({
          id: g.id,
          label: g.label,
          shortLabel: g.shortLabel,
          description: g.rule,
        })),
        jouleSolutionTypes: JOULE_SOLUTION_TYPES.map((s) => ({
          id: s.id,
          label: s.label,
          shortLabel: s.label,
          description: s.description,
        })),
        starters: starters.map((s) => ({
          id: s.id,
          title: s.title,
          category: s.category,
          targetRuntime: s.targetRuntime,
          domains: s.domains,
          pillars: s.pillars,
          guardrails: s.guardrails,
          prompt: s.prompt,
          jouleWizardJson: s.jouleWizard ? JSON.stringify(s.jouleWizard) : null,
          liveReferences: s.liveReferences,
        })),
      };
    });

    this.on('analyze', async (req) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }

      const ip = extractClientIp(req);
      const rl = await checkRateLimit({
        tier: 'anon',
        clientKey: ip,
        routeClass: 'promptOptimizerAnalyze',
        windowMs: 60_000,
        max: ANALYZE_RATE_LIMIT_PER_MIN,
      });
      if (!rl.allowed) {
        return req.reject(429, `Rate limit exceeded for prompt analysis. Retry after ${rl.retryAfterSec}s.`);
      }

      try {
        return await runAnalyzePipeline(req.data || {});
      } catch (err) {
        if (err?.status === 400) return req.reject(400, err.message);
        throw err;
      }
    });

    this.on('optimize', async (req) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }

      const uid = req.user?.id;
      if (!uid || uid === 'anonymous') {
        return req.reject(401, 'Sign in to run SAP AI prompt synthesis.');
      }

      const sapId = resolveUserSapId(req.user) || uid;
      const rl = await checkRateLimit({
        tier: 'auth',
        clientKey: sapId,
        routeClass: 'promptOptimizerOptimize',
        windowMs: 60 * 60 * 1000,
        max: OPTIMIZE_RATE_LIMIT_PER_HOUR,
      });
      if (!rl.allowed) {
        return req.reject(429, `AI optimization quota reached (${OPTIMIZE_RATE_LIMIT_PER_HOUR}/hour). Retry after ${rl.retryAfterSec}s.`);
      }

      let dbUserId = null;
      if (req.data?.includeDeveloperMemory) {
        try {
          const dbUser = await resolveDbUser(req.user, ['ID']);
          dbUserId = dbUser?.ID ?? null;
        } catch {
          dbUserId = null;
        }
      }

      try {
        return await runOptimizePipeline(req.data || {}, { dbUserId });
      } catch (err) {
        if (err?.status === 400) return req.reject(400, err.message);
        throw err;
      }
    });

    await super.init();
  }
}
