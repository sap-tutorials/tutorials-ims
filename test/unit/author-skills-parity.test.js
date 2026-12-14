import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SKILLS_DIR = path.join(ROOT, 'skills');
const CLAUDE_SKILLS_DIR = path.join(ROOT, '.claude', 'skills');
const TPL_DIR = path.join(CLAUDE_SKILLS_DIR, 'provision-tutorial-repo', 'templates');
const SYNC_SCRIPT = path.join(ROOT, 'scripts', 'sync-author-skills-to-repos.sh');

function normalizeLf(str) {
  return str.replace(/\r\n/g, '\n');
}

function parseBashArray(scriptText, varName) {
  const re = new RegExp(`${varName}=\\(([^)]*)\\)`, 'm');
  const m = scriptText.match(re);
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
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

  it('includes the three new author skills in SOURCE_SKILLS', () => {
    expect(sourceSkills).toEqual(
      expect.arrayContaining([
        'sap-tutorial-author',
        'sap-tutorial-branching',
        'sap-tutorial-freshness-upgrade',
        'sap-blog-to-tutorial',
        'sap-architecture-center-to-tutorial',
        'sap-tutorial-author-onboarding',
      ])
    );
  });

  it('gives every published skill valid YAML frontmatter matching its directory slug', () => {
    expect(publishedSkillDirs.length).toBeGreaterThanOrEqual(12);
    for (const slug of publishedSkillDirs) {
      const skillPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
      expect(fs.existsSync(skillPath), `Missing ${skillPath}`).toBe(true);
      const raw = fs.readFileSync(skillPath, 'utf8');
      const parsed = matter(raw);
      expect(parsed.data.name, `Frontmatter name mismatch in ${slug}`).toBe(slug);
      expect(typeof parsed.data.description, `Missing description in ${slug}`).toBe('string');
      expect(parsed.data.description.trim().length, `Empty description in ${slug}`).toBeGreaterThan(20);
      expect(parsed.content.trim().length, `Empty body in ${slug}`).toBeGreaterThan(100);
    }
  });

  it('mirrors every distributed author skill byte-for-byte between skills/ and .claude/skills/', () => {
    for (const slug of allDistributedSkills) {
      const pubPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
      const claudePath = path.join(CLAUDE_SKILLS_DIR, slug, 'SKILL.md');
      expect(fs.existsSync(pubPath), `Missing ${pubPath}`).toBe(true);
      expect(fs.existsSync(claudePath), `Missing ${claudePath}`).toBe(true);
      expect(normalizeLf(fs.readFileSync(claudePath, 'utf8'))).toBe(
        normalizeLf(fs.readFileSync(pubPath, 'utf8'))
      );
    }
  });

  it('documents all distributed skills in AGENTS templates and indexes all published skills in skills/README.md', () => {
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
      expect(readme, `skills/README.md missing ${slug}`).toContain(`\`${slug}\``);
    }
  });
});
