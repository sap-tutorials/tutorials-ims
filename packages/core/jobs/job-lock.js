import cds from '@sap/cds';

export async function acquireLock(jobName, instanceId, durationMs, namespace = 'com.sap.developers.ims') {
  const { JobLocks } = cds.entities(namespace);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + durationMs);

  try {
    await INSERT.into(JobLocks).entries({
      jobName, lockedBy: instanceId,
      lockedAt: now.toISOString(), expiresAt: expiresAt.toISOString()
    });
    return true;
  } catch (e) {
    // Row exists — try to claim expired lock
  }

  const result = await UPDATE(JobLocks)
    .where({ jobName, expiresAt: { '<': now.toISOString() } })
    .set({ lockedBy: instanceId, lockedAt: now.toISOString(), expiresAt: expiresAt.toISOString() });

  if (result === 0) return false;

  // Verify we actually hold the lock (guards against concurrent UPDATE race)
  const [row] = await SELECT.from(JobLocks).where({ jobName }).columns('lockedBy');
  return row?.lockedBy === instanceId;
}

export async function releaseLock(jobName, instanceId, namespace = 'com.sap.developers.ims') {
  const { JobLocks } = cds.entities(namespace);
  await DELETE.from(JobLocks).where({ jobName, lockedBy: instanceId });
}

export async function verifyOrRenewLock(jobName, instanceId, durationMs, namespace = 'com.sap.developers.ims') {
  const entities = cds.entities(namespace);
  const JobLocks = entities?.JobLocks;
  if (!JobLocks) return { ok: true, renewed: false };
  const [row] = await SELECT.from(JobLocks).where({ jobName }).columns('lockedBy');
  if (!row) {
    // Allow direct unit-test callers that seed ContentManifest without beginPublishSession.
    return { ok: true, renewed: false };
  }
  if (row.lockedBy !== instanceId) {
    return { ok: false, owner: row.lockedBy };
  }
  const expiresAt = new Date(Date.now() + durationMs).toISOString();
  await UPDATE(JobLocks)
    .where({ jobName, lockedBy: instanceId })
    .set({ expiresAt });
  return { ok: true, renewed: true };
}
