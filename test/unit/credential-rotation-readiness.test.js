import { describe, it, expect, vi } from 'vitest';
import { main, parseArgs, assertOperationalRotationAllowed } from '../../scripts/credential-rotation.mjs';
import { mainAiAuthor } from '../../scripts/lib/credential-rotation-ai-author.mjs';

// Entry-point regressions must never inherit the workstation's live CF/GitHub login.
vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(() => { throw new Error('External CLI disabled in readiness tests'); }),
}));

const RUN = '11111111-1111-4111-8111-111111111111';
const CONFIRM = ['--confirm', 'tutorial-system/dev', '--confirm-shared-ci', 'sap-tutorials/tutorials-ims', '--confirm-write-coordination', 'lease-required'];

describe('operational coordinated-rotation gate', () => {
  it.each(['apply', 'resume', 'retire'])('blocks legacy %s even with old acknowledgements before accessing any provider', async action => {
    const args = ['--consumer', 'ai-author', `--${action}`, ...(action === 'apply' ? [] : [RUN]), ...CONFIRM,
      '--confirm-current-key', 'old-key', '--confirm-consumers', 'ci-only'];
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled in readiness tests'));
    try {
      await expect(main(args)).rejects.toMatchObject({ code: 'COORDINATED_ROTATION_REQUIRED' });
      expect(fetcher).not.toHaveBeenCalled();
    } finally { fetcher.mockRestore(); }
  });
  it('guards the direct real-CI entry point too', async () => {
    await expect(mainAiAuthor({ action: 'apply' })).rejects.toMatchObject({ code: 'COORDINATED_ROTATION_REQUIRED' });
  });
  it('does not gate read-only plans or isolated canary actions', () => {
    expect(() => assertOperationalRotationAllowed(parseArgs(['--consumer', 'ai-author', '--plan']))).not.toThrow();
    for (const action of ['plan', 'apply', 'resume', 'abort']) {
      expect(() => assertOperationalRotationAllowed({ consumer: 'ai-core-canary', action })).not.toThrow();
    }
  });
  it('preserves explicit rollback of existing legacy runs, not new cutovers', () => {
    expect(() => assertOperationalRotationAllowed(parseArgs(['--consumer', 'ai-author', '--rollback', RUN, ...CONFIRM]))).not.toThrow();
  });
});
