import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SKILLS_DIR = path.join(ROOT, 'skills');
const CLAUDE_SKILLS_DIR = path.join(ROOT, '.claude', 'skills');
const TPL_DIR = path.join(CLAUDE_SKILLS_DIR, 'provision-tutorial-repo', 'templates');
const SYNC_SCRIPT = path.join(ROOT, 'scripts', 'sync-author-skills-to-repos.sh');

const MAX_DESCRIPTION_LENGTH = 1024;

function normalizeLf(str) {
  return str.replace(/\r\n/g, '\n');
}

/**
 * Parses a multi-line bash array definition `VAR=(\n  "a"\n  "b"\n)` line-by-line
 * so parentheses inside comments cannot truncate the array.
 */
function parseBashArray(scriptText, varName) {
  const lines = normalizeLf(scriptText).split('\n');
  const startIdx = lines.findIndex((line) => new RegExp(`^\\s*${varName}=\\(\\s*$`).test(line));
  if (startIdx === -1) return [];
  const items = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === ')') break;
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = trimmed.match(/^"([^"]+)"/);
    if (m) items.push(m[1]);
  }
  return items;
}

describe('Published & author AI skills parity (#3456)', () => {
  const syncText = fs.readFileSync(SYNC_SCRIPT, 'utf8');
  const sourceSkills = parseBashArray(syncText, 'SOURCE_SKILLS');
  const contribExtraSkills = parseBashArray(syncText, 'CONTRIB_EXTRA_SKILLS');
  const allDistributedSkills = [...sourceSkills, ...contribExtraSkills];

  const publishedSkillDirs = fs
    .readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  it('includes all expected author skills in SOURCE_SKILLS and handles single-repo quiz sync', () => {
    expect(sourceSkills).toEqual([
      'sap-tutorial-author',
      'sap-tutorial-branching',
      'sap-tutorial-freshness-upgrade',
      'sap-blog-to-tutorial',
      'sap-architecture-center-to-tutorial',
      'sap-tutorial-author-onboarding',
    ]);
    expect(contribExtraSkills).toEqual([
      'sap-tutorial-quiz-and-grading',
      'tutorial-qa-to-prod',
    ]);
    expect(syncText).toContain('skills+=("sap-tutorial-quiz-and-grading")');
  });

  it('gives every published skill valid YAML frontmatter (name, description <= 1024 chars)', () => {
    expect(publishedSkillDirs.length).toBeGreaterThanOrEqual(12);
    for (const slug of publishedSkillDirs) {
      const skillPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
      expect(fs.existsSync(skillPath), `Missing ${skillPath}`).toBe(true);
      const raw = fs.readFileSync(skillPath, 'utf8');
      const parsed = matter(raw);
      expect(parsed.data.name, `Frontmatter name mismatch in ${slug}`).toBe(slug);
      expect(typeof parsed.data.description, `Missing description in ${slug}`).toBe('string');
      const desc = parsed.data.description.trim();
      expect(desc.length, `Empty description in ${slug}`).toBeGreaterThan(20);
      expect(desc.length, `Description > ${MAX_DESCRIPTION_LENGTH} chars in ${slug}`).toBeLessThanOrEqual(
        MAX_DESCRIPTION_LENGTH
      );
      expect(parsed.content.trim().length, `Empty body in ${slug}`).toBeGreaterThan(100);
    }
  });

  it('mirrors every distributed author skill byte-for-byte between skills/ and .claude/skills/ with valid YAML', () => {
    for (const slug of allDistributedSkills) {
      const pubPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
      const claudePath = path.join(CLAUDE_SKILLS_DIR, slug, 'SKILL.md');
      expect(fs.existsSync(pubPath), `Missing ${pubPath}`).toBe(true);
      expect(fs.existsSync(claudePath), `Missing ${claudePath}`).toBe(true);
      const pubText = normalizeLf(fs.readFileSync(pubPath, 'utf8'));
      const claudeText = normalizeLf(fs.readFileSync(claudePath, 'utf8'));
      expect(claudeText).toBe(pubText);
      const parsedMirror = matter(claudeText);
      expect(parsedMirror.data.name).toBe(slug);
    }
  });

  it('prevents SOURCE_SKILLS from containing broken relative links to contrib-only skills', () => {
    for (const slug of sourceSkills) {
      const text = fs.readFileSync(path.join(SKILLS_DIR, slug, 'SKILL.md'), 'utf8');
      for (const extra of contribExtraSkills) {
        expect(
          text,
          `${slug} links directly to contrib-only skill ../${extra}/SKILL.md (dead in legacy public source repos)`
        ).not.toContain(`../${extra}/SKILL.md`);
      }
    }
  });

  it('documents all distributed skills in AGENTS templates and links every published skill in skills/README.md', () => {
    const sourceTpl = fs.readFileSync(path.join(TPL_DIR, 'AGENTS.source.md'), 'utf8');
    const singleTpl = fs.readFileSync(path.join(TPL_DIR, 'AGENTS.single-repo.md'), 'utf8');
    const contribTpl = fs.readFileSync(path.join(TPL_DIR, 'AGENTS.contribution.md'), 'utf8');
    const readme = fs.readFileSync(path.join(SKILLS_DIR, 'README.md'), 'utf8');

    for (const slug of sourceSkills) {
      expect(sourceTpl, `AGENTS.source.md missing ${slug}`).toContain(`.claude/skills/${slug}/SKILL.md`);
      expect(singleTpl, `AGENTS.single-repo.md missing ${slug}`).toContain(`.claude/skills/${slug}/SKILL.md`);
      expect(contribTpl, `AGENTS.contribution.md missing ${slug}`).toContain(`.claude/skills/${slug}/SKILL.md`);
    }
    expect(singleTpl).toContain('.claude/skills/sap-tutorial-quiz-and-grading/SKILL.md');
    for (const slug of contribExtraSkills) {
      expect(contribTpl, `AGENTS.contribution.md missing ${slug}`).toContain(`.claude/skills/${slug}/SKILL.md`);
    }
    for (const slug of publishedSkillDirs) {
      expect(readme, `skills/README.md missing table link for ${slug}`).toContain(`](${slug}/SKILL.md)`);
    }
  });
});
