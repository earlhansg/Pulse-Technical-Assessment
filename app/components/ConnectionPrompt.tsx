"use client";

import { useEffect, useId, useRef } from "react";

// Reusable centered prompt for "someone wants to connect" and
// "someone wants to start video".
//
// A native modal <dialog> (#32): showModal() puts it in the top layer and makes the page behind
// it inert, so Tab stays on its buttons and keys can't pan the map or reach the chat. Focus
// starts on Decline, not Accept: the video prompt can open while the user is typing in chat, and
// an Enter meant for "send" must not turn their camera on (accepting also exposes their network
// address to the stranger). The parent closes it by unmounting.
export default function ConnectionPrompt({
  title,
  subtitle,
  acceptLabel,
  declineLabel,
  onAccept,
  onDecline,
}: {
  title: string;
  subtitle?: string;
  acceptLabel: string;
  declineLabel: string;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const declineRef = useRef<HTMLButtonElement>(null);
  // One answer per prompt: Escape plus a click, or a double click, must not send two replies.
  const answeredRef = useRef(false);
  const titleId = useId();
  const subtitleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    answeredRef.current = false;
    if (!dialog.open) dialog.showModal();
    declineRef.current?.focus();
    return () => {
      // Our own close below fires `close`, which must not count as a decline.
      answeredRef.current = true;
      if (dialog.open) dialog.close();
      // The browser only restores focus when close() runs while the dialog is still in the
      // document, and React may already have removed it, so put focus back ourselves.
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  function answer(run: () => void) {
    if (answeredRef.current) return;
    answeredRef.current = true;
    run();
  }
  const accept = () => answer(onAccept);
  const decline = () => answer(onDecline);

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        decline();
      }}
      // The browser closed it anyway (a close watcher can skip preventDefault on a repeated
      // Escape): that is a decline. `close` is async, so the one from our own cleanup can land
      // after a StrictMode remount has reopened the dialog; an open dialog didn't close.
      onClose={() => {
        if (!dialogRef.current?.open) decline();
      }}
      className="m-auto w-[calc(100%-3rem)] max-w-xs rounded-card border surface-float p-6 text-center text-fg backdrop:bg-scrim"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      {subtitle && (
        <p id={subtitleId} className="mt-1 text-sm text-fg-muted">
          {subtitle}
        </p>
      )}
      <div className="mt-5 flex gap-3">
        <button
          ref={declineRef}
          type="button"
          onClick={decline}
          className="min-h-11 flex-1 rounded-pill border border-line-strong px-4 py-2 text-sm font-medium text-fg-secondary hover:border-line-hover"
        >
          {declineLabel}
        </button>
        <button
          type="button"
          onClick={accept}
          className="min-h-11 flex-1 rounded-pill bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:bg-accent-hover"
        >
          {acceptLabel}
        </button>
      </div>
    </dialog>
  );
}
