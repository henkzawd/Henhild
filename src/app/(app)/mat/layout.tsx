import { PageHeader } from "@/components/page-header";
import { MatTabs } from "./mat-tabs";

export default function MatLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader title="Mat" />
      <MatTabs />
      {children}
    </>
  );
}
