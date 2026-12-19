import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';

export interface ActionMenuItem {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  destructive?: boolean;
}

interface MobileActionMenuProps {
  title?: string;
  ariaLabel?: string;
  items: ActionMenuItem[];
}

const MoreDotsIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="12" cy="5" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="12" cy="19" r="2" />
  </svg>
);

export function MobileActionMenu({ title, ariaLabel = 'More actions', items }: MobileActionMenuProps) {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  return (
    <>
      <button
        type="button"
        className="icon-btn mobile-actions-trigger"
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen(true);
        }}
        onMouseDown={(e) => e.stopPropagation()}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
      >
        <MoreDotsIcon />
      </button>

      {isOpen &&
        createPortal(
          <div
            className="action-sheet-backdrop"
            onClick={(e) => {
              e.stopPropagation();
              setIsOpen(false);
            }}
          >
            <div
              className="action-sheet-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={title || ariaLabel}
              onClick={(e) => e.stopPropagation()}
            >
              {title && <div className="action-sheet-title">{title}</div>}
              <div className="action-sheet-list">
                {items.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className={`action-sheet-item ${item.destructive ? 'destructive' : ''}`}
                    onClick={() => {
                      setIsOpen(false);
                      item.onClick();
                    }}
                  >
                    <span className="action-sheet-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                    <span className="action-sheet-label">{item.label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="action-sheet-cancel"
                onClick={() => setIsOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
