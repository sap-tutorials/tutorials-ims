import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { entities } = vi.hoisted(() => ({ entities: vi.fn(() => ({ Tutorials: 'Tutorials' })) }));
vi.mock('@sap/cds', () => ({ default: { entities } }));
import { canReadTutorial } from '../../srv/lib/tutorial-authorization.js';

describe('tutorial direct-read authorization', () => {
  let metadata;
  let where;
  const reader = { is: () => false };
  const author = { is: role => role === 'Tutorial.PreRelease' };

  beforeEach(() => {
    entities.mockImplementation(() => ({ Tutorials: 'Tutorials' }));
    metadata = { status: 'ACTIVE', visibility: 'LISTED' };
    where = vi.fn(async () => metadata);
    vi.stubGlobal('SELECT', { one: { from: () => ({ columns: () => ({ where }) }) } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['LISTED', 'UNLISTED', null])('preserves direct access for visibility %s', async visibility => {
    metadata.visibility = visibility;
    expect(await canReadTutorial('Public-Tutorial', reader)).toBe(true);
    expect(where.mock.calls[0][1]).toBe('public-tutorial');
  });

  it('requires the existing role and rechecks metadata instead of caching authorization', async () => {
    expect(await canReadTutorial('tutorial', reader)).toBe(true);
    metadata.visibility = 'ROLE_GATED';
    expect(await canReadTutorial('tutorial', reader)).toBe(false);
    expect(await canReadTutorial('tutorial', author)).toBe(true);
    expect(await canReadTutorial('tutorial', null)).toBe(false);
  });

  it.each(['INACTIVE', 'DELETED'])('denies %s even to prerelease readers', async status => {
    metadata.status = status;
    expect(await canReadTutorial('tutorial', author)).toBe(false);
  });

  it('fails closed for missing metadata and lookup failures', async () => {
    metadata = null;
    expect(await canReadTutorial('unknown', author)).toBe(false);
    where.mockRejectedValue(new Error('DB unavailable'));
    expect(await canReadTutorial('tutorial', author)).toBe(false);
  });
});
