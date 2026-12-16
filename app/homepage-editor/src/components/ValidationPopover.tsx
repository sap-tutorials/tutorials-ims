import { Button } from '@ui5/webcomponents-react/Button';
import { Popover } from '@ui5/webcomponents-react/Popover';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import type { ValidationDiagnostic } from '@tutorials/homepage-layout';
import { useEditorStore } from '../store/useEditorStore';

interface ValidationPopoverProps {
  opener: string;
  open: boolean;
  onClose: () => void;
}

export default function ValidationPopover({
  opener,
  open,
  onClose,
}: ValidationPopoverProps) {
  const validation = useEditorStore((s) => s.validation);
  const selectSection = useEditorStore((s) => s.selectSection);
  const selectSlot = useEditorStore((s) => s.selectSlot);
  const runServerValidation = useEditorStore((s) => s.runServerValidation);
  const serverConnected = useEditorStore((s) => s.serverConnected);

  const handleJump = (diag: ValidationDiagnostic) => {
    if (diag.sectionId && diag.slotId) {
      selectSlot(diag.sectionId, diag.slotId);
    } else if (diag.sectionId) {
      selectSection(diag.sectionId);
    }
    onClose();
  };

  return (
    <Popover
      opener={opener}
      open={open}
      onClose={onClose}
      headerText={`Guardrail Validation (${validation.errorCount} error(s), ${validation.warningCount} warning(s))`}
      data-testid="validation-popover"
    >
      <div className="hp-validation-popover">
        {validation.diagnostics.length === 0 ? (
          <Text data-testid="validation-all-clear">
            All guardrails passed. This workspace is ready to publish.
          </Text>
        ) : (
          <ul className="hp-validation-list" data-testid="validation-diagnostics-list">
            {validation.diagnostics.map((diag, idx) => {
              const canJump = Boolean(diag.sectionId);
              return (
                <li
                  key={`${diag.code}-${diag.fieldPath}-${idx}`}
                  className={`hp-validation-item hp-validation-item--${diag.severity}`}
                  data-testid={`validation-item-${diag.code}`}
                >
                  <div className="hp-validation-item__top">
                    <Tag colorScheme={diag.severity === 'error' ? '2' : '1'}>
                      {diag.severity === 'error' ? 'ERROR' : 'WARN'}
                    </Tag>
                    <code className="hp-validation-item__code">{diag.code}</code>
                    {canJump && (
                      <Button
                        design="Transparent"
                        data-testid={`validation-jump-${idx}`}
                        onClick={() => handleJump(diag)}
                      >
                        Focus
                      </Button>
                    )}
                  </div>
                  <p className="hp-validation-item__msg">{diag.message}</p>
                  <span className="hp-validation-item__path">{diag.fieldPath}</span>
                </li>
              );
            })}
          </ul>
        )}

        {serverConnected && (
          <div className="hp-validation-popover__footer">
            <Button
              design="Default"
              data-testid="btn-run-server-validation"
              onClick={() => {
                void runServerValidation();
              }}
            >
              Verify Internal Links on Server
            </Button>
          </div>
        )}
      </div>
    </Popover>
  );
}
