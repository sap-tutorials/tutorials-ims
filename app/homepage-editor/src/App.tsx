import { useEffect } from 'react';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { PAGE_SLUGS, type PageSlug } from '@tutorials/homepage-layout';
import EditorShellBar from './components/EditorShellBar';
import SectionOutlineTree from './components/SectionOutlineTree';
import CanvasIframeStage from './components/CanvasIframeStage';
import PropertyInspectorPane from './components/PropertyInspectorPane';
import ConflictRecoveryDialog from './components/ConflictRecoveryDialog';
import { useEditorStore } from './store/useEditorStore';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'ui5-input' || tag === 'ui5-textarea') {
    return true;
  }
  return target.isContentEditable;
}

export default function App() {
  const notice = useEditorStore((s) => s.notice);
  const clearNotice = useEditorStore((s) => s.clearNotice);
  const selectWorkspace = useEditorStore((s) => s.selectWorkspace);
  const bootstrapFromServer = useEditorStore((s) => s.bootstrapFromServer);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const saveDraft = useEditorStore((s) => s.saveDraft);
  const workspaceMetaBySlug = useEditorStore((s) => s.workspaceMetaBySlug);

  // Sync optional ?page=<pageSlug> query parameter and bootstrap from CAP backend
  // (gracefully fails open to local default documents in standalone dev / unit tests)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initial = params.get('page') as PageSlug | null;
    const validInitial = initial && PAGE_SLUGS.includes(initial) ? initial : undefined;
    if (validInitial) {
      selectWorkspace(validInitial);
    }
    if (typeof window !== 'undefined' && !import.meta.env.VITEST) {
      void bootstrapFromServer(validInitial);
    }
  }, [selectWorkspace, bootstrapFromServer]);

  // Global keyboard shortcuts: Undo (Ctrl/Cmd+Z), Redo (Ctrl/Cmd+Shift+Z / Ctrl+Y), Save (Ctrl/Cmd+S)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 's') {
        e.preventDefault();
        void saveDraft();
        return;
      }

      // Preserve native text undo/redo when focus is inside an editable input
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) {
        return;
      }

      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo, saveDraft]);

  // Unsaved-changes browser navigation guard
  useEffect(() => {
    const hasAnyDirty = Object.values(workspaceMetaBySlug).some((m) => m.isDirty);
    if (!hasAnyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [workspaceMetaBySlug]);

  return (
    <div className="hp-editor-shell" data-testid="homepage-editor-shell">
      <EditorShellBar />

      {notice && (
        <div className="hp-notice-bar" data-testid="editor-notice-bar">
          <MessageStrip design={notice.design} onClose={clearNotice}>
            {notice.text}
          </MessageStrip>
        </div>
      )}

      <div className="hp-workbench">
        <SectionOutlineTree />
        <CanvasIframeStage />
        <PropertyInspectorPane />
      </div>

      <ConflictRecoveryDialog />
    </div>
  );
}
