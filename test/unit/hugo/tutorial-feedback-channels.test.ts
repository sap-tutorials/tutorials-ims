// test/unit/hugo/tutorial-feedback-channels.test.ts
// #3149 Phase 1: unify and clarify the 3 feedback/help channels (Rating, GitHub Issue, SAP Community)
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const tutorialLayout = readFileSync(path.join(root, 'hugo/layouts/tutorials/u1-object-page.html'), 'utf8');
const headerPartial = readFileSync(path.join(root, 'hugo/layouts/partials/header.html'), 'utf8');
const feedbackSharePartial = readFileSync(path.join(root, 'hugo/layouts/partials/feedback-share.html'), 'utf8');

describe('tutorial feedback, issues & Q&A channels (#3149 Phase 1)', () => {
  it('renames the anchor tab and section heading to "Feedback, Issues & Q&A" while preserving #op-discussion hooks', () => {
    expect(tutorialLayout).toContain('id="op-discussion"');
    expect(tutorialLayout).toContain('<ui5-tab data-section="discussion" text="Feedback, Issues &amp; Q&amp;A"></ui5-tab>');
    expect(tutorialLayout).toContain('<h2 class="op-section__heading">Feedback, Issues &amp; Q&amp;A</h2>');
    expect(tutorialLayout).not.toContain('<h2 class="op-section__heading">Discussion</h2>');
  });

  it('presents all 3 channels side-by-side in #op-discussion with clear guidance', () => {
    expect(tutorialLayout).toContain('data-testid="feedback-channels"');
    expect(tutorialLayout).toContain('1. Rate this tutorial');
    expect(tutorialLayout).toContain('2. Report a content issue');
    expect(tutorialLayout).toContain('3. Ask a question');
    expect(tutorialLayout).toContain('Submit detailed feedback');
    expect(tutorialLayout).toContain("openTutorialGithubIssue('{{ .Params.slug }}')");
    expect(tutorialLayout).toContain("openTutorialCommunitySearch('{{ .Params.slug }}')");
    expect(tutorialLayout).toContain('openTutorialCommunityAsk()');
  });

  it('removes the raw-slug Khoros search and legacy answers.sap.com URL from tutorial templates', () => {
    expect(tutorialLayout).not.toContain('searchpage/tab/message?q={{ .Params.slug }}');
    expect(headerPartial).not.toContain('answers.sap.com/questions/ask.html');
  });

  it('aligns the top Share & feedback popover with the 3 channels', () => {
    expect(headerPartial).toContain('Give feedback (anonymous)');
    expect(headerPartial).toContain('Report issue on GitHub');
    expect(headerPartial).toContain('Discuss in Community');
    expect(headerPartial).toContain('data-action="tutorial-github-issue"');
    expect(headerPartial).toContain('data-action="tutorial-community-search"');
  });

  it('defines the global GitHub issue and SAP Community URL builders in feedback-share.html', () => {
    expect(feedbackSharePartial).toContain('window.buildTutorialGithubIssueUrl');
    expect(feedbackSharePartial).toContain('window.openTutorialGithubIssue');
    expect(feedbackSharePartial).toContain('window.buildTutorialCommunitySearchUrl');
    expect(feedbackSharePartial).toContain('window.openTutorialCommunitySearch');
    expect(feedbackSharePartial).toContain('window.openTutorialCommunityAsk');
  });
});
