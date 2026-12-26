import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { connection } from "next/server";
import { LoginForm } from "@/components/auth/AuthForms";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.auth.loginTitle,
    description: catalog.pages.auth.loginLead,
    robots: { index: false, follow: false },
  };
}

export default async function LoginPage() {
  await connection();
  const { pages } = await getResolvedSiteCopyCached();
  return (
    <div className="py-[var(--spacing-1)]">
      <BreadcrumbBar items={[{ label: pages.auth.loginTitle }]} />
      <LoginForm />
    </div>
  );
}
