// srv/lib/code-check-spec-publish.js
// Handler for POST /content/code-check-specs
// Bearer-auth protected (CONTENT_API_KEY) via contentAuthMiddleware.
// Upserts CodeCheckSpecs rows; carry-forward semantics — specs not in the
// payload are NOT deleted (matches RepoCatalog behavior).

import cds from '@sap/cds';
import {
  STAGED_ARTIFACT_KINDS,
  loadStagedItems,
  upsertStagedItem,
  deleteStagedItems,
} from './staged-rules-vr-answers.js';

const LOG = cds.log('code-check-publish');
const STORED_IN_IMS_SENTINEL = '@stored-in-ims';

function isStoredSentinel(val) {
  return typeof val === 'string' && val.trim() === STORED_IN_IMS_SENTINEL;
}

export async function codeCheckSpecPublishHandler(req, res) {
  const body = req.body;
  if (!body || !Array.isArray(body.specs)) {
    return res.status(400).json({ error: 'invalid_body' });
  }

  // Validate ALL specs first — fail-fast — before any DB writes.
  for (const s of body.specs) {
    if (!s
        || typeof s.slug !== 'string' || !s.slug
        || typeof s.stepNumber !== 'number'
        || typeof s.goal !== 'string' || !s.goal) {
      return res.status(400).json({ error: 'invalid_spec' });
    }
  }

  const { Tutorials, CodeCheckSpecs } = cds.entities('com.sap.developers.ims');
  const stageIfMissing = Boolean(body.stageIfMissing);
  const stageOnly = Boolean(body.stageOnly);

  const skipped = [];
  let upserted = 0;
  let staged = 0;

  try {
    for (const s of body.specs) {
      const slug = s.slug.toLowerCase();

      // SELECT.one returns the row directly (not an array) or undefined.
      // slug-canonical: pre-canonicalized
      const tut = await SELECT.one.from(Tutorials).where({ slug });
      if (!tut && !stageIfMissing && !stageOnly) {
        skipped.push(slug);
        continue;
      }

      if (stageOnly || !tut) {
        // [#3420 / #3421 / #3483] Stage CodeCheck spec by slug without mutating
        // live Production CodeCheckSpecs until merge + Production publish.
        let stagedRef = s.referenceSolution || null;
        if (isStoredSentinel(stagedRef)) {
          const prevStaged = await loadStagedItems(cds.db, slug, STAGED_ARTIFACT_KINDS.CODECHECK_SPEC);
          const match = prevStaged.find((it) => it.itemKey === String(s.stepNumber));
          if (match?.payload?.referenceSolution && !isStoredSentinel(match.payload.referenceSolution)) {
            stagedRef = match.payload.referenceSolution;
          } else if (tut) {
            const liveRow = await SELECT.one.from(CodeCheckSpecs).where({
              tutorial_ID: tut.ID,
              stepNumber: s.stepNumber,
            });
            stagedRef =
              liveRow?.referenceSolution && !isStoredSentinel(liveRow.referenceSolution)
                ? liveRow.referenceSolution
                : null;
          } else {
            stagedRef = null;
          }
        }
        await upsertStagedItem(
          cds.db,
          slug,
          STAGED_ARTIFACT_KINDS.CODECHECK_SPEC,
          String(s.stepNumber),
          s.stepNumber,
          {
            stepNumber: s.stepNumber,
            goal: s.goal,
            language: s.language || null,
            hints: Array.isArray(s.hints) ? s.hints : null,
            allowFileUpload: Boolean(s.allowFileUpload || (Array.isArray(s.files) && s.files.length > 0)),
            files: Array.isArray(s.files) ? s.files : null,
            referenceSolution: stagedRef,
          },
        );
        staged++;
        continue;
      }

      const existing = await SELECT.one.from(CodeCheckSpecs).where({
        tutorial_ID: tut.ID, stepNumber: s.stepNumber
      });

      // [#3421 / #3420 / #3483] When sanitized single-repo rules.vr carries `@stored-in-ims` under
      // ###ReferenceSolution, prefer a newly staged PR solution FIRST (promoting it on merge)
      // before falling back to the existing live server-stored solution, and never store the
      // literal sentinel string.
      let resolvedRef;
      if (isStoredSentinel(s.referenceSolution)) {
        const stagedItems = await loadStagedItems(cds.db, slug, STAGED_ARTIFACT_KINDS.CODECHECK_SPEC);
        const stagedMatch = stagedItems.find((it) => it.itemKey === String(s.stepNumber));
        if (
          stagedMatch?.payload?.referenceSolution &&
          !isStoredSentinel(stagedMatch.payload.referenceSolution)
        ) {
          resolvedRef = stagedMatch.payload.referenceSolution;
        } else if (existing && existing.referenceSolution && !isStoredSentinel(existing.referenceSolution)) {
          resolvedRef = existing.referenceSolution;
        } else {
          resolvedRef = null;
        }
      } else {
        resolvedRef = s.referenceSolution || null;
      }

      const fields = {
        goal: s.goal,
        language: s.language || null,
        hints: Array.isArray(s.hints) ? JSON.stringify(s.hints) : null,
        allowFileUpload: Boolean(s.allowFileUpload || (Array.isArray(s.files) && s.files.length > 0)),
        files: Array.isArray(s.files) ? JSON.stringify(s.files) : null,
        referenceSolution: resolvedRef,
        hasReference: Boolean(resolvedRef),
      };

      // No DELETE in this loop or anywhere else in this handler — carry-forward
      // semantics: specs absent from a payload are RETAINED, matching RepoCatalog.
      if (existing) {
        await UPDATE(CodeCheckSpecs).set(fields).where({
          tutorial_ID: tut.ID, stepNumber: s.stepNumber
        });
      } else {
        await INSERT.into(CodeCheckSpecs).entries({
          tutorial_ID: tut.ID,
          stepNumber: s.stepNumber,
          ...fields
        });
      }
      await deleteStagedItems(cds.db, slug, STAGED_ARTIFACT_KINDS.CODECHECK_SPEC, String(s.stepNumber));
      upserted++;
    }
  } catch (err) {
    LOG.error('code-check-spec-publish failed', err.message);
    return res.status(500).json({ error: 'persist_failed', message: err.message });
  }

  LOG.info('code-check-spec-publish', { upserted, staged, skipped: skipped.length });
  return res.status(200).json(
    stageIfMissing || stageOnly ? { upserted, staged, skipped } : { upserted, skipped },
  );
}
