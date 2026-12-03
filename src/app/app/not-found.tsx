"use client";

import Link from "next/link";
import { buttonClass, PageState } from "./_client/ui/ui";

export default function WorkspaceNotFound() {
  return (
    <PageState title="Nothing at this address" actions={(
      <>
        <Link href="/app" className={buttonClass("primary")}>Checks</Link>
        <Link href="/app/tester" className={buttonClass()}>Tasks</Link>
      </>
    )}>
      The link may be old or cut off.
    </PageState>
  );
}
