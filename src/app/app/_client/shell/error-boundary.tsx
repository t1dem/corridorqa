"use client";

import { catchError, type ErrorInfo } from "next/error";
import WorkspaceErrorState from "../../error";

function ShellErrorFallback(_props: {}, { error, retry }: ErrorInfo) {
  return <WorkspaceErrorState error={error} retry={retry} />;
}

export const ShellErrorBoundary = catchError(ShellErrorFallback);
