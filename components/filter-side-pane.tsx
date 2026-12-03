"use client";

// A filter pane that sits beside the page's main view and pushes it aside
// (the list narrows) instead of covering it. On a phone-width screen, where
// there's no room beside the list, it opens as a drawer over it. Used by
// the Transactions and Scheduled filter panes (components/finance/).

import React, { useEffect, useState } from "react";
import { Button, Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from "@heroui/react";
import { FaTimes } from "react-icons/fa";

/** The width at which the sidebar appears: from there the pane goes beside the list. */
const WIDE = "(min-width: 768px)";

function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(WIDE);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return wide;
}

export function FilterSidePane({
  isOpen,
  onClose,
  title = "Filters",
  footer,
  pane,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  /** The footer: "12 shown", Reset. */
  footer?: React.ReactNode;
  /** The filters. */
  pane: React.ReactNode;
  /** The page's main view. */
  children: React.ReactNode;
}) {
  const wide = useWide();
  return <SidePaneLayout {...{ isOpen, onClose, title, footer, pane, wide }}>{children}</SidePaneLayout>;
}

function SidePaneLayout({
  isOpen,
  onClose,
  title,
  footer,
  pane,
  wide,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  footer?: React.ReactNode;
  pane: React.ReactNode;
  wide: boolean;
  children: React.ReactNode;
}) {
  if (!wide) {
    return (
      <>
        {children}
        <Drawer isOpen={isOpen} onOpenChange={(open) => !open && onClose()} placement="right" size="sm" scrollBehavior="inside">
          <DrawerContent>
            <DrawerHeader>{title}</DrawerHeader>
            <DrawerBody className="gap-6">{pane}</DrawerBody>
            <DrawerFooter className="items-center">
              {footer}
              <Button color="primary" onPress={onClose}>
                Done
              </Button>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
      </>
    );
  }
  return (
    <div className="flex gap-4 items-start">
      <div className="min-w-0 flex-1">{children}</div>
      {isOpen && (
        <aside className="w-80 shrink-0 sticky top-4 max-h-[calc(100vh-2rem)] flex flex-col rounded-xl border border-default-200 bg-content1 shadow-sm">
          <div className="flex items-center justify-between px-4 py-3 border-b border-default-200">
            <span className="font-semibold text-sm">{title}</span>
            <Button size="sm" variant="light" isIconOnly aria-label="Close filters" onPress={onClose}>
              <FaTimes size={12} />
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-6">{pane}</div>
          {footer && <div className="flex items-center gap-2 px-4 py-3 border-t border-default-200">{footer}</div>}
        </aside>
      )}
    </div>
  );
}
