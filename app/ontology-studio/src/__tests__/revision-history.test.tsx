import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RevisionHistoryDrawer from '../components/drawers/RevisionHistoryDrawer';
import { computeLineDiff } from '../lib/revision-diff';
import { useOntologyStore } from '../store/useOntologyStore';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
} from '@tutorials/ontology/rdf-model.js';
import * as api from '../api/ontology-api';

const REV1_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:Concept a owl:Class ;
  rdfs:label "Concept" .
`;

const REV2_TURTLE = `@prefix kg: <https://developers.sap.com/kg/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

kg:Concept a owl:Class ;
  rdfs:label "SAP Concept" .

kg:Portfolio a owl:Class ;
  rdfs:label "Portfolio" .
`;

function seedAdminStore() {
  const parsed = parseTurtleToModel(REV2_TURTLE);
  useOntologyStore.setState({
    quadStore: parsed.store,
    turtleSource: REV2_TURTLE,
    prefixes: parsed.prefixes,
    activeSlug: 'core',
    revisionNumber: 2,
    mode: 'admin',
    session: {
      authenticated: true,
      canEditOntology: true,
      userId: 'admin@sap.com',
    },
    workspace: {
      ID: 'ws-core',
      slug: 'core',
      title: 'Core Ontology',
      description: null,
      ontologyIri: 'https://developers.sap.com/kg/ontology/core',
      tboxGraphIri: 'https://developers.sap.com/kg/ontology/core',
      aboxGraphIri: 'https://developers.sap.com/kg/tutorials-v3',
      defaultPrefix: 'kg',
      defaultNamespace: 'https://developers.sap.com/kg/',
      prefixesJson: JSON.stringify(parsed.prefixes),
      isSystemSeeded: true,
      isPublic: true,
      currentRevision: 2,
      classCount: 2,
      propertyCount: 0,
      tripleCount: 4,
      validationErrors: 0,
      modifiedAt: null,
    },
    classes: extractClasses(parsed.store, parsed.prefixes),
    objectProperties: extractObjectProperties(parsed.store, parsed.prefixes),
    datatypeProperties: extractDatatypeProperties(parsed.store, parsed.prefixes),
  });
}

describe('computeLineDiff (#3473 PR 5)', () => {
  it('reports zero changes for identical strings', () => {
    const diff = computeLineDiff(REV1_TURTLE, REV1_TURTLE);
    expect(diff.hasChanges).toBe(false);
    expect(diff.addedCount).toBe(0);
    expect(diff.removedCount).toBe(0);
  });

  it('computes accurate added, removed, and context lines', () => {
    const diff = computeLineDiff(REV1_TURTLE, REV2_TURTLE);
    expect(diff.hasChanges).toBe(true);
    expect(diff.removedCount).toBe(1); // rdfs:label "Concept" .
    expect(diff.addedCount).toBe(4); // rdfs:label "SAP Concept" . + blank + kg:Portfolio block
    expect(diff.lines.some((l) => l.type === 'remove' && l.text.includes('"Concept"'))).toBe(true);
    expect(diff.lines.some((l) => l.type === 'add' && l.text.includes('kg:Portfolio'))).toBe(true);
  });
});

describe('RevisionHistoryDrawer Component (#3473 PR 5)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useOntologyStore.getState().resetForTests();
  });

  it('lists revisions, fetches historical turtleSource, renders unified diff, and performs 1-click rollback', async () => {
    seedAdminStore();

    const listSpy = vi.spyOn(api, 'fetchOntologyRevisions').mockResolvedValue([
      {
        ID: 'r2',
        revisionNumber: 2,
        commitMessage: 'Add Portfolio class',
        contentHash: 'abcdef1234567890',
        tripleCount: 4,
        createdAt: '2026-12-15T12:00:00Z',
        createdBy: 'admin@sap.com',
      },
      {
        ID: 'r1',
        revisionNumber: 1,
        commitMessage: 'Initial core seed',
        contentHash: '1122334455667788',
        tripleCount: 2,
        createdAt: '2026-12-14T10:00:00Z',
        createdBy: 'system',
      },
    ]);

    const detailSpy = vi.spyOn(api, 'fetchOntologyRevisionDetail').mockImplementation(
      async (_slug, revNum) => ({
        ID: `r${revNum}`,
        revisionNumber: revNum,
        turtleSource: revNum === 1 ? REV1_TURTLE : REV2_TURTLE,
        commitMessage: revNum === 1 ? 'Initial core seed' : 'Add Portfolio class',
        contentHash: revNum === 1 ? '1122334455667788' : 'abcdef1234567890',
        tripleCount: revNum === 1 ? 2 : 4,
        createdAt: '2026-12-14T10:00:00Z',
        createdBy: 'system',
      })
    );

    const rollbackSpy = vi.spyOn(api, 'rollbackOntologyRevisionApi').mockResolvedValue({
      slug: 'core',
      revisionNumber: 3,
      contentHash: '1122334455667788',
      turtleSource: REV1_TURTLE,
      classCount: 1,
      propertyCount: 0,
      tripleCount: 2,
      validationErrors: 0,
      syncedToKge: true,
    });

    render(<RevisionHistoryDrawer open={true} onClose={vi.fn()} />);

    // Both revisions load and historical Revision #1 is auto-selected for diffing
    await waitFor(() => {
      expect(screen.getByTestId('revision-row-2')).toBeTruthy();
      expect(screen.getByTestId('revision-row-1')).toBeTruthy();
      expect(screen.getByTestId('revision-diff-view')).toBeTruthy();
    });
    expect(listSpy).toHaveBeenCalledWith('core', 30);
    expect(detailSpy).toHaveBeenCalledWith('core', 1);
    expect(screen.getByTestId('revision-diff-stats').textContent).toContain('+4');
    expect(screen.getByTestId('revision-diff-stats').textContent).toContain('-1');

    // Click Restore #1 -> shows inline confirmation
    fireEvent.click(screen.getByTestId('revision-restore-btn'));
    expect(screen.getByTestId('revision-rollback-confirm')).toBeTruthy();

    // Confirm rollback -> calls CAP endpoint and updates useOntologyStore
    fireEvent.click(screen.getByTestId('confirm-revision-rollback-btn'));

    await waitFor(() => {
      expect(rollbackSpy).toHaveBeenCalledWith({ slug: 'core', revisionNumber: 1 });
      expect(useOntologyStore.getState().revisionNumber).toBe(3);
    });

    const state = useOntologyStore.getState();
    expect(state.turtleSource).toBe(REV1_TURTLE);
    expect(state.lastOrigin).toBe('load');
    expect(state.isDirty).toBe(false);
    expect(state.classes.map((c) => c.curie)).toEqual(['kg:Concept']);
    expect(state.notice?.design).toBe('Positive');
    expect(state.notice?.text).toContain('Restored Revision #1 as new Revision #3');
    // Verify no duplicate list refresh fired on rollback (1 initial + 1 post-rollback = 2)
    expect(listSpy).toHaveBeenCalledTimes(2);
  });

  it('warns explicitly about unsaved local edits before confirming rollback when isDirty is true', async () => {
    seedAdminStore();
    useOntologyStore.setState({ isDirty: true });

    vi.spyOn(api, 'fetchOntologyRevisions').mockResolvedValue([
      {
        ID: 'r2',
        revisionNumber: 2,
        commitMessage: 'Current',
        contentHash: 'abcdef1234567890',
        tripleCount: 4,
        createdAt: '2026-12-15T12:00:00Z',
        createdBy: 'admin@sap.com',
      },
      {
        ID: 'r1',
        revisionNumber: 1,
        commitMessage: 'Initial',
        contentHash: '1122334455667788',
        tripleCount: 2,
        createdAt: '2026-12-14T10:00:00Z',
        createdBy: 'system',
      },
    ]);
    vi.spyOn(api, 'fetchOntologyRevisionDetail').mockResolvedValue({
      ID: 'r1',
      revisionNumber: 1,
      turtleSource: REV1_TURTLE,
      commitMessage: 'Initial',
      contentHash: '1122334455667788',
      tripleCount: 2,
      createdAt: '2026-12-14T10:00:00Z',
      createdBy: 'system',
    });

    render(<RevisionHistoryDrawer open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('revision-restore-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('revision-restore-btn'));
    const warn = screen.getByTestId('revision-rollback-dirty-warning');
    expect(warn.textContent).toContain('unsaved local edits');
    expect(warn.textContent).toContain('discard');
  });

  it('displays error strip cleanly when listOntologyRevisions fails', async () => {
    seedAdminStore();
    vi.spyOn(api, 'fetchOntologyRevisions').mockRejectedValue(
      new Error('KnowledgeGraph.Admin role required')
    );

    render(<RevisionHistoryDrawer open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('revisions-error').textContent).toContain(
        'KnowledgeGraph.Admin role required'
      );
    });
  });
});
