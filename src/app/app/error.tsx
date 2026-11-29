"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { errorMessage } from "./_client/data/format";
import { buttonClass, PageState } from "./_client/ui/ui";

export default function WorkspaceError({ error, retry }: { error: unknown; retry: () => void }) {
  const tester = usePathname().startsWith("/app/tester");
  return (
    <PageState title="This page didn’t load" actions={(
      <>
        <button type="button" className={buttonClass("primary")} onClick={retry}>Try again</button>
        <Link href={tester ? "/app/tester" : "/app"} className={buttonClass()}>{tester ? "Back to tasks" : "Back to checks"}</Link>
      </>
    )}>
      {errorMessage(error)}
    </PageState>
  );
}
