import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import App from '../App';
import { useEditorStore } from '../store/useEditorStore';

describe('Homepage & Shelf Studio — Three-Pane UI5 Horizon Shell', () => {
  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
  });

  it('renders the Top ShellBar, Left Outline, Center Canvas Stage, and Right Property Inspector', () => {
    render(<App />);

    expect(screen.getByTestId('editor-shell-header')).toBeTruthy();
    expect(screen.getByTestId('pane-outline')).toBeTruthy();
    expect(screen.getByTestId('pane-canvas')).toBeTruthy();
    expect(screen.getByTestId('pane-inspector')).toBeTruthy();
    expect(screen.getByTestId('guardrail-status-pill').textContent).toContain('Guardrails OK');
  });

  it('lists all 8 portal workspaces in the Workspace Switcher and switches cleanly', () => {
    render(<App />);

    const switcher = screen.getByTestId('workspace-switcher');
    const options = switcher.querySelectorAll('ui5-option');
    expect(options.length).toBe(8);

    act(() => {
      useEditorStore.getState().selectWorkspace('verb-ai');
    });

    expect(screen.getByTestId('pane-canvas').textContent).toContain('Extend with AI');
    expect(screen.getByTestId('pane-canvas').textContent).toContain('/ai/');
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.contentDocument?.body.textContent).toContain(
      'Featured: Building AI Agents with Joule Studio',
    );
  });

  it('switches responsive viewport widths (1440px / 768px / 375px) and Light/Dark canvas theme', () => {
    render(<App />);

    const frame = screen.getByTestId('canvas-viewport-frame');
    expect(frame.getAttribute('data-viewport')).toBe('desktop');
    expect(frame.style.maxWidth).toBe('1440px');
    expect(frame.getAttribute('data-canvas-theme')).toBe('light');

    fireEvent.click(screen.getByTestId('viewport-tablet'));
    expect(frame.getAttribute('data-viewport')).toBe('tablet');
    expect(frame.style.maxWidth).toBe('768px');

    fireEvent.click(screen.getByTestId('viewport-mobile'));
    expect(frame.getAttribute('data-viewport')).toBe('mobile');
    expect(frame.style.maxWidth).toBe('375px');

    fireEvent.click(screen.getByTestId('btn-canvas-theme'));
    expect(frame.getAttribute('data-canvas-theme')).toBe('dark');
  });

  it('supports adding sections, toggling visibility, and Undo/Redo controls', () => {
    render(<App />);

    const initialCount = useEditorStore.getState().present.sections.length;
    const undoBtn = screen.getByTestId('btn-undo') as HTMLButtonElement;
    expect(Boolean(undoBtn.disabled)).toBe(true);

    fireEvent.click(screen.getByTestId('btn-add-custom-shelf'));
    expect(useEditorStore.getState().present.sections.length).toBe(initialCount + 1);
    expect(Boolean((screen.getByTestId('btn-undo') as HTMLButtonElement).disabled)).toBe(false);

    fireEvent.click(screen.getByTestId('btn-undo'));
    expect(useEditorStore.getState().present.sections.length).toBe(initialCount);

    fireEvent.click(screen.getByTestId('btn-redo'));
    expect(useEditorStore.getState().present.sections.length).toBe(initialCount + 1);
  });

  it('disables Publish for standard Admins by default and unlocks for SuperAdmins / promoted Admins', () => {
    render(<App />);

    const publishBtn = screen.getByTestId('btn-publish-layout') as HTMLButtonElement;
    expect(Boolean(publishBtn.disabled)).toBe(true);
    expect(publishBtn.textContent).toContain('Publish (SuperAdmin)');
    expect(screen.queryByTestId('btn-publish-policy')).toBeNull();

    // SuperAdmin unlocks Publish + sees Policy button
    act(() => {
      useEditorStore.getState().setCapabilities({ isSuperAdmin: true });
    });
    expect(Boolean((screen.getByTestId('btn-publish-layout') as HTMLButtonElement).disabled)).toBe(
      false,
    );
    expect(screen.getByTestId('btn-publish-layout').textContent).toContain('Publish / Schedule');
    expect(screen.getByTestId('btn-publish-policy')).toBeTruthy();

    // Promoted standard Admin (editorAllowAdminPublish = true) can publish without Policy button
    act(() => {
      useEditorStore.getState().setCapabilities({
        isSuperAdmin: false,
        editorAllowAdminPublish: true,
      });
    });
    expect(Boolean((screen.getByTestId('btn-publish-layout') as HTMLButtonElement).disabled)).toBe(
      false,
    );
    expect(screen.queryByTestId('btn-publish-policy')).toBeNull();
  });
});
