import { useCallback, useEffect, useRef, type ReactNode } from 'react';

let cachedSupportsDisplayTransition: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) return cachedSupportsDisplayTransition;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedSupportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedSupportsDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  ariaLabel?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  lightDismiss?: boolean;
  children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  labelledBy,
  ariaLabel,
  size = 'md',
  lightDismiss = true,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingRef = useRef(false);

  const animateClose = useCallback(
    async (notify = true) => {
      const dialog = dialogRef.current;
      if (!dialog || !dialog.open || closingRef.current) return;
      closingRef.current = true;
      try {
        if (!supportsTopLayerExit()) {
          dialog.setAttribute('data-closing', '');
          const animations = dialog.getAnimations({ subtree: true });
          if (animations.length > 0) {
            await Promise.race([
              Promise.allSettled(animations.map((anim) => anim.finished)),
              new Promise((resolve) => window.setTimeout(resolve, 400)),
            ]);
          }
          dialog.removeAttribute('data-closing');
        }
        if (dialog.open) {
          dialog.returnValue = '';
          dialog.close();
        }
      } finally {
        closingRef.current = false;
        if (notify) onClose();
      }
    },
    [onClose],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      dialog.removeAttribute('data-closing');
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void animateClose(false);
    }
  }, [open, animateClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const onCancel = (event: Event) => {
      event.preventDefault();
      void animateClose(true);
    };

    const onNativeClose = () => {
      dialog.returnValue = '';
      if (!closingRef.current && open) {
        onClose();
      }
    };

    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onNativeClose);

    // Fallback for browsers without native <dialog closedby="any"> support (e.g. Safari)
    let pressedOutside = false;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!lightDismiss) return;
      pressedOutside = isOutside(event);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!lightDismiss) return;
      if (pressedOutside && isOutside(event)) {
        pressedOutside = false;
        void animateClose(true);
      }
    };

    const hasNativeClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    if (!hasNativeClosedBy && lightDismiss) {
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
    }

    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onNativeClose);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [animateClose, lightDismiss, onClose, open]);

  return (
    <dialog
      ref={dialogRef}
      className={`app-dialog app-dialog-${size}`}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      {...(lightDismiss ? ({ closedby: 'any' } as Record<string, string>) : {})}
    >
      {open ? children : null}
    </dialog>
  );
}
