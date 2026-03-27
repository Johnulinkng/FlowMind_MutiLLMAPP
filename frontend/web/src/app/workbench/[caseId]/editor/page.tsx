import React from "react";
import DualPaneCanvas from "@/components/editor/DualPaneCanvas";

export default async function EditorPage({ params }: { params: Promise<{ caseId: string }> }) {
  const resolvedParams = await params;
  return <DualPaneCanvas caseId={resolvedParams.caseId} />;
}
