import { describe, it, expect } from 'vitest';
import { buildTutorialLinks, isSingleRepoMigrated } from '../../srv/lib/tutorial-links.js';

describe('buildTutorialLinks', () => {
  const base = { status: 'ACTIVE', slug: 'my-tut', owner: 'sap-tutorials', repo: 'unmigrated-fixture-repo', branch: 'main' };

  it('builds all 8 fields for an ACTIVE row with a full catalog entry', () => {
    expect(buildTutorialLinks(base)).toEqual({
      sourceRepoUrl:    'https://github.com/sap-tutorials/unmigrated-fixture-repo/tree/main/tutorials/my-tut',
      sourceRepoLabel:  'sap-tutorials/unmigrated-fixture-repo',
      contribRepoUrl:   'https://github.com/sap-tutorials/unmigrated-fixture-repo-Contribution/tree/main/tutorials/my-tut',
      contribRepoLabel: 'sap-tutorials/unmigrated-fixture-repo-Contribution',
      qaPreviewUrl:     '/tutorials-qa/my-tut',
      qaPreviewLabel:   'View QA Preview',
      mainPreviewUrl:   '/tutorials/my-tut',
      mainPreviewLabel: 'View Live Tutorial',
    });
  });

  it('returns all-undefined for a non-ACTIVE row', () => {
    const out = buildTutorialLinks({ ...base, status: 'INACTIVE' });
    expect(Object.values(out).every((v) => v === undefined)).toBe(true);
  });

  it('sets QA/main but not GitHub links when repo is missing', () => {
    const out = buildTutorialLinks({ status: 'ACTIVE', slug: 'my-tut', owner: null, repo: null, branch: null });
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
    expect(out.sourceRepoUrl).toBeUndefined();
    expect(out.contribRepoUrl).toBeUndefined();
  });

  it('defaults owner to sap-tutorials and branch to main when null', () => {
    const out = buildTutorialLinks({ status: 'ACTIVE', slug: 'my-tut', owner: null, repo: 'Tutorials', branch: null });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/Tutorials/tree/main/tutorials/my-tut');
    expect(out.sourceRepoLabel).toBe('sap-tutorials/Tutorials');
  });

  it('returns all-undefined when slug is missing', () => {
    const out = buildTutorialLinks({ status: 'ACTIVE', slug: null, owner: 'x', repo: 'y', branch: 'main' });
    expect(Object.values(out).every((v) => v === undefined)).toBe(true);
  });

  it('omits contribRepoUrl/Label when singleRepo is true (#1729)', () => {
    const out = buildTutorialLinks({ ...base, repo: 'developer-advocates', singleRepo: true });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/developer-advocates/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
  });

  it('omits the retired Contribution link for the meta-tutorials pilot by default (#1729)', () => {
    expect(isSingleRepoMigrated('meta-tutorials')).toBe(true);
    expect(isSingleRepoMigrated('meta-tutorials-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'meta-tutorials' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/meta-tutorials/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for community by default (#1729)', () => {
    expect(isSingleRepoMigrated('community')).toBe(true);
    expect(isSingleRepoMigrated('community-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'community' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/community/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for data-warehouse-cloud by default (#1729)', () => {
    expect(isSingleRepoMigrated('data-warehouse-cloud')).toBe(true);
    expect(isSingleRepoMigrated('data-warehouse-cloud-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'data-warehouse-cloud' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/data-warehouse-cloud/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for eda by default (#1729)', () => {
    expect(isSingleRepoMigrated('eda')).toBe(true);
    expect(isSingleRepoMigrated('eda-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'eda' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/eda/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for sap-conversational-ai by default (#1729)', () => {
    expect(isSingleRepoMigrated('sap-conversational-ai')).toBe(true);
    expect(isSingleRepoMigrated('sap-conversational-ai-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'sap-conversational-ai' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/sap-conversational-ai/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for sap-btp-sdk-android by default (#1729)', () => {
    expect(isSingleRepoMigrated('sap-btp-sdk-android')).toBe(true);
    expect(isSingleRepoMigrated('sap-btp-sdk-android-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'sap-btp-sdk-android' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/sap-btp-sdk-android/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for xpa-tutorials by default (#1729)', () => {
    expect(isSingleRepoMigrated('xpa-tutorials')).toBe(true);
    expect(isSingleRepoMigrated('xpa-tutorials-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'xpa-tutorials' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/xpa-tutorials/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for sap-btp-sdk-ios by default (#1729)', () => {
    expect(isSingleRepoMigrated('sap-btp-sdk-ios')).toBe(true);
    expect(isSingleRepoMigrated('sap-btp-sdk-ios-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'sap-btp-sdk-ios' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/sap-btp-sdk-ios/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for btp-dev-guidance by default (#1729)', () => {
    expect(isSingleRepoMigrated('btp-dev-guidance')).toBe(true);
    expect(isSingleRepoMigrated('btp-dev-guidance-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'btp-dev-guidance' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/btp-dev-guidance/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for sap-build-apps by default (#1729)', () => {
    expect(isSingleRepoMigrated('sap-build-apps')).toBe(true);
    expect(isSingleRepoMigrated('sap-build-apps-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'sap-build-apps' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/sap-build-apps/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for sap-mobile-development-kit by default (#1729)', () => {
    expect(isSingleRepoMigrated('sap-mobile-development-kit')).toBe(true);
    expect(isSingleRepoMigrated('sap-mobile-development-kit-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'sap-mobile-development-kit' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/sap-mobile-development-kit/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for btp-foundation by default (#1729)', () => {
    expect(isSingleRepoMigrated('btp-foundation')).toBe(true);
    expect(isSingleRepoMigrated('btp-foundation-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'btp-foundation' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/btp-foundation/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for btp-adai by default (#1729)', () => {
    expect(isSingleRepoMigrated('btp-adai')).toBe(true);
    expect(isSingleRepoMigrated('btp-adai-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'btp-adai' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/btp-adai/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for sap-build-process-automation by default (#1729)', () => {
    expect(isSingleRepoMigrated('sap-build-process-automation')).toBe(true);
    expect(isSingleRepoMigrated('sap-build-process-automation-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'sap-build-process-automation' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/sap-build-process-automation/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for abap-core-development by default (#1729)', () => {
    expect(isSingleRepoMigrated('abap-core-development')).toBe(true);
    expect(isSingleRepoMigrated('abap-core-development-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'abap-core-development' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/abap-core-development/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });

  it('omits the retired Contribution link for Tutorials by default (#1729)', () => {
    expect(isSingleRepoMigrated('Tutorials')).toBe(true);
    expect(isSingleRepoMigrated('Tutorials-Contribution')).toBe(true);
    const out = buildTutorialLinks({ ...base, repo: 'Tutorials' });
    expect(out.sourceRepoUrl).toBe('https://github.com/sap-tutorials/Tutorials/tree/main/tutorials/my-tut');
    expect(out.contribRepoUrl).toBeUndefined();
    expect(out.contribRepoLabel).toBeUndefined();
    expect(out.qaPreviewUrl).toBe('/tutorials-qa/my-tut');
    expect(out.mainPreviewUrl).toBe('/tutorials/my-tut');
  });
});
